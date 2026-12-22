import groovy.json.JsonSlurper

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

/** The code's package (the namespace of `R` and `BuildConfig`). It never changes. */
val codePackage = "app.commshub"

/** A build setting: a Gradle property (for example in `~/.gradle/gradle.properties`) or an environment variable. */
fun setting(property: String, env: String): String =
    providers.gradleProperty(property).orElse(providers.environmentVariable(env)).getOrElse("").trim()

/**
 * The application id the phone knows the app by. By default it is the code's package. A deployment that already
 * has the app installed under another id keeps it with `commsHub.applicationId` / `COMMS_HUB_APPLICATION_ID`,
 * so an update installs over the old app. The id must also be the package name of the Android app in
 * `google-services.json`.
 */
val appId = setting("commsHub.applicationId", "COMMS_HUB_APPLICATION_ID").ifEmpty { codePackage }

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

/**
 * The deployment's own line icons, `<set>-tile-72.png` (gitignored; see brand/README.md). They go in as assets, read
 * by `LineIcons`. Without the folder a line that names its own icon shows its initial instead.
 */
val localLineIcons = rootProject.layout.projectDirectory.dir("../brand/local/line-icons").asFile
logger.lifecycle(
    "Comms Hub: line icons from brand/local: " +
        (localLineIcons.list { _, name -> name.endsWith("-tile-72.png") }?.sorted()?.joinToString()?.ifEmpty { null } ?: "none"),
)

fun quoted(value: String): String = "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

android {
    namespace = codePackage
    compileSdk {
        version = release(37)
    }

    defaultConfig {
        applicationId = appId
        minSdk = 29
        targetSdk = 36
        versionCode = 16
        versionName = "0.1.15"

        // Phones only: the calling engine ships one native library per chip type, and the two
        // emulator ones (x86, x86_64) would make the app file about twice as large.
        ndk {
            abiFilters += listOf("arm64-v8a", "armeabi-v7a")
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
     * How the app reaches the phone. Both flavors keep the same application id and signing, so a
     * `direct` build installs over the debug build the owner already has.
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

    sourceSets.getByName("main").assets.srcDir(localLineIcons)

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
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

    packaging {
        resources.excludes += setOf("META-INF/DEPENDENCIES", "META-INF/AL2.0", "META-INF/LGPL2.1")
    }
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
