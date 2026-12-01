pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // The Telnyx Android WebRTC SDK is published through JitPack only.
        // Restrict JitPack to that one group so nothing else resolves from it.
        maven("https://jitpack.io") {
            content { includeGroup("com.github.team-telnyx") }
        }
    }
}

rootProject.name = "CommsHub"
include(":app")
