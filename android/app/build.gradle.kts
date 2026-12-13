import groovy.json.JsonSlurper

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

val appId = "dev.n8builds.commshub"

/**
 * Firebase configuration.
 *
 * The real `google-services.json` holds project identifiers for the owner's Firebase project,
 * so it is gitignored and never committed. When it is missing, the build falls back to
 * `google-services.example.json` (clearly fake values) so the app still compiles and the unit
 * tests still run; that build cannot receive pushes, and the app says so on its status screen.
 *
 * Instead of the google-services Gradle plugin, the few values Firebase reads at start-up are
 * turned into string resources here. This is exactly what the plugin generates, without making
 * the build depend on a file that is not in the repository.
 */
val realFirebaseConfig = layout.projectDirectory.file("google-services.json").asFile
val exampleFirebaseConfig = layout.projectDirectory.file("google-services.example.json").asFile
val firebaseConfigFile = if (realFirebaseConfig.exists()) realFirebaseConfig else exampleFirebaseConfig
val pushConfigured = realFirebaseConfig.exists()

data class FirebaseValues(
    val appId: String,
    val apiKey: String,
    val projectId: String,
    val senderId: String,
    val storageBucket: String,
)

@Suppress("UNCHECKED_CAST")
fun readFirebaseValues(file: File, packageName: String): FirebaseValues {
    val root = JsonSlurper().parse(file) as Map<String, Any?>
    val projectInfo = root["project_info"] as Map<String, Any?>
    val clients = root["client"] as List<Map<String, Any?>>
    val client = clients.firstOrNull { entry ->
        val info = entry["client_info"] as Map<String, Any?>
        val android = info["android_client_info"] as Map<String, Any?>
        android["package_name"] == packageName
    } ?: throw GradleException(
        "${file.name} has no Android app with package name $packageName. " +
            "Register $packageName in the Firebase project and download the file again.",
    )
    val clientInfo = client["client_info"] as Map<String, Any?>
    val apiKeys = client["api_key"] as List<Map<String, Any?>>
    return FirebaseValues(
        appId = clientInfo["mobilesdk_app_id"] as String,
        apiKey = apiKeys.first()["current_key"] as String,
        projectId = projectInfo["project_id"] as String,
        senderId = projectInfo["project_number"] as String,
        storageBucket = (projectInfo["storage_bucket"] as String?).orEmpty(),
    )
}

val firebase = readFirebaseValues(firebaseConfigFile, appId)
if (!pushConfigured) {
    logger.lifecycle(
        "Comms Hub: app/google-services.json not found, building with the example Firebase " +
            "config. Incoming calls while the app is closed will not work in this build.",
    )
}

/**
 * Server configuration for sign-in.
 *
 * The app signs in with Google and gets its calling credentials from the Comms Hub Worker, so a
 * build needs two values. Neither is a secret, but both identify the owner's deployment, and the
 * repository is public, so they are never committed. Set them as Gradle properties (for example
 * in `~/.gradle/gradle.properties`) or environment variables:
 *
 * - `commsHub.hubUrl` / `COMMS_HUB_URL`: the Worker's https address that is not behind
 *   Cloudflare Access (its workers.dev address).
 * - `commsHub.googleServerClientId` / `COMMS_HUB_GOOGLE_SERVER_CLIENT_ID`: the "Web application"
 *   OAuth client id the Worker has as GOOGLE_SERVER_CLIENT_ID.
 *
 * Without them the build still compiles and runs, and the sign-in screen says what is missing.
 */
fun setting(property: String, env: String): String =
    providers.gradleProperty(property).orElse(providers.environmentVariable(env)).getOrElse("").trim()

val hubUrl = setting("commsHub.hubUrl", "COMMS_HUB_URL")
val googleServerClientId = setting("commsHub.googleServerClientId", "COMMS_HUB_GOOGLE_SERVER_CLIENT_ID")
if (hubUrl.isNotEmpty() && !hubUrl.startsWith("https://")) {
    throw GradleException("commsHub.hubUrl must start with https:// (got \"$hubUrl\").")
}
if (hubUrl.isEmpty() || googleServerClientId.isEmpty()) {
    logger.lifecycle(
        "Comms Hub: commsHub.hubUrl or commsHub.googleServerClientId is not set; " +
            "this build cannot sign in (see android/README.md, \"Server and Google sign-in\").",
    )
}

fun quoted(value: String): String = "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

/**
 * Release signing.
 *
 * The release key lives outside the repository (android/README.md, "Release build and signing").
 * The build reads where it is and how to open it from environment variables only, never from a
 * file in the repository and never from a Gradle property, and never prints a value:
 *
 * - `ANDROID_RELEASE_STORE_FILE`: absolute path of the PKCS12 keystore.
 * - `ANDROID_RELEASE_KEY_ALIAS`: the key's alias in it.
 * - `ANDROID_RELEASE_STORE_PASSWORD`: the keystore password (from pass, through `pass-env run`).
 * - `ANDROID_RELEASE_KEY_PASSWORD`: optional; a PKCS12 keystore has one password for the store
 *   and its key, so this defaults to the store password.
 *
 * Without them, debug builds, lint and every unit test (release variants included) still work;
 * only packaging a release APK or bundle stops, with the message below.
 */
val releaseStoreFile = providers.environmentVariable("ANDROID_RELEASE_STORE_FILE").getOrElse("").trim()
val releaseKeyAlias = providers.environmentVariable("ANDROID_RELEASE_KEY_ALIAS").getOrElse("").trim()
val releaseStorePassword = providers.environmentVariable("ANDROID_RELEASE_STORE_PASSWORD").getOrElse("")
val releaseKeyPassword = providers.environmentVariable("ANDROID_RELEASE_KEY_PASSWORD").getOrElse("")
    .ifEmpty { releaseStorePassword }
val releaseSigningProblem: String? = when {
    releaseStoreFile.isEmpty() || releaseKeyAlias.isEmpty() || releaseStorePassword.isEmpty() ->
        "Comms Hub: a release build needs the release key. Set ANDROID_RELEASE_STORE_FILE and " +
            "ANDROID_RELEASE_KEY_ALIAS, and run Gradle through pass-env for " +
            "ANDROID_RELEASE_STORE_PASSWORD (see android/README.md, \"Release build and signing\")."
    !File(releaseStoreFile).isFile ->
        "Comms Hub: ANDROID_RELEASE_STORE_FILE does not point to a file (see android/README.md, " +
            "\"Release build and signing\")."
    else -> null
}

android {
    namespace = appId
    compileSdk {
        version = release(37)
    }

    defaultConfig {
        applicationId = appId
        minSdk = 29
        targetSdk = 36
        versionCode = 13
        versionName = "0.1.12"

        // Phones only: the calling engine ships one native library per chip type, and the two
        // emulator ones (x86, x86_64) would make the app file about twice as large. Release
        // builds are for 64-bit ARM phones (every phone sold since about 2018, and the owner's),
        // because armeabi-v7a would add about 7.5 MB to every download; debug builds also keep
        // armeabi-v7a (see buildTypes).
        ndk {
            abiFilters += "arm64-v8a"
        }

        buildConfigField("boolean", "PUSH_CONFIGURED", pushConfigured.toString())
        buildConfigField("String", "HUB_URL", quoted(hubUrl.trimEnd('/')))
        buildConfigField("String", "GOOGLE_SERVER_CLIENT_ID", quoted(googleServerClientId))

        resValue("string", "google_app_id", firebase.appId)
        resValue("string", "google_api_key", firebase.apiKey)
        resValue("string", "project_id", firebase.projectId)
        resValue("string", "gcm_defaultSenderId", firebase.senderId)
        resValue("string", "google_storage_bucket", firebase.storageBucket)
    }

    /**
     * How the app reaches the phone. Both flavors keep the same application id and are signed
     * alike: debug builds with this PC's debug key, release builds with the release key.
     *
     * - `direct`: installed from an APK file. Has the in-app updater (`src/direct`) and the
     *   REQUEST_INSTALL_PACKAGES permission.
     * - `store`: for Google Play, which forbids an app updating itself. The updater code and the
     *   permission are absent: `src/store` holds a no-op with the same names.
     *
     * See android/README.md, "In-app updates".
     */
    flavorDimensions += "distribution"
    productFlavors {
        create("direct") {
            dimension = "distribution"
        }
        create("store") {
            dimension = "distribution"
        }
    }

    signingConfigs {
        if (releaseSigningProblem == null) {
            create("release") {
                storeFile = File(releaseStoreFile)
                storeType = "pkcs12"
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            ndk {
                abiFilters += "armeabi-v7a"
            }
        }
        release {
            // R8 shrinks and obfuscates the code; the resource shrinker then drops what no kept
            // code references. Every keep rule is explained in proguard-rules.pro. The mapping
            // file for each build is app/build/outputs/mapping/<variant>/mapping.txt.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
        resValues = true
    }

    lint {
        warningsAsErrors = false
        abortOnError = true
        checkDependencies = false
        // New library versions appear every week; that is Dependabot's job, not a lint failure.
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion")
        // Timber (pulled in by the Telnyx SDK) ships lint checks built for an old lint API.
        disable += "ObsoleteLintCustomCheck"
        // targetSdk stays at 36 until the app has been tried on an Android 17 phone;
        // raising it opts in to behavior changes that need a device test.
        disable += "OldTargetApi"
        // Phones only on purpose (see abiFilters): the app is not meant for ChromeOS or x86.
        disable += "ChromeOsAbiSupport"
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
        // Robolectric needs the app's resources for the screenshot tests.
        unitTests.isIncludeAndroidResources = true
        // The screenshot tests write their PNGs (app/build/screenshots); nothing is compared.
        unitTests.all { it.systemProperty("roborazzi.test.record", "true") }
    }

    // The app is English only; libraries ship about 90 translations of their own strings
    // (permission dialogs, Play services, Compose), which would only go unused.
    androidResources {
        localeFilters += "en"
    }

    packaging {
        // Native libraries are stored compressed in the APK and unpacked on install, which makes
        // the download smaller and the installed app bigger (see android/README.md).
        jniLibs.useLegacyPackaging = true
        // The same for the code: compressed in the APK, read once at install.
        dex.useLegacyPackaging = true
        resources.excludes += setOf("META-INF/DEPENDENCIES", "META-INF/AL2.0", "META-INF/LGPL2.1")
    }
}

/**
 * Stops a release APK or bundle from being packaged without the release key, with one clear
 * message, instead of quietly producing an unsigned file. Compiling, linting and unit-testing the
 * release variants do not depend on this, so they work without the key.
 */
val checkReleaseSigning = tasks.register("checkReleaseSigning") {
    val problem = releaseSigningProblem
    doLast {
        if (problem != null) throw GradleException(problem)
    }
}
tasks.matching { Regex("^package\\w*Release(Bundle)?$").matches(it.name) }.configureEach {
    dependsOn(checkReleaseSigning)
}

dependencies {
    implementation(libs.telnyx.webrtc)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.core.telecom)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.process)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    implementation(libs.kotlinx.coroutines.android)
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    implementation(libs.gson)
    // Confirming a meeting hold from its notification runs as expedited work, so it finishes after the tap.
    implementation(libs.androidx.work.runtime)
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play.services)
    implementation(libs.googleid)

    debugImplementation(libs.compose.ui.tooling)
    // Screenshot tests (Robolectric + Roborazzi) need the empty test activity in the debug manifest.
    debugImplementation(libs.compose.ui.test.manifest)

    constraints {
        // The Telnyx SDK pulls appcompat 1.2.0, which brings fragment 1.1.0. That version
        // mishandles Activity Result permission requests; require a current one.
        implementation(libs.androidx.fragment) {
            because("fragment < 1.3.0 breaks registerForActivityResult")
        }
    }

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.compose.ui.test.junit4)
}
