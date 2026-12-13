# R8 rules for the release build (isMinifyEnabled = true in build.gradle.kts).
#
# R8 applies every library's own shipped rules automatically. This file holds only what the app
# adds on top, each with its reason. No library needed a rule beyond its own:
#
# - Telnyx WebRTC SDK 3.8.3 (proguard.txt in its AAR): keeps all of com.telnyx.webrtc.sdk.**,
#   because it sends its login and call messages as Gson-serialized classes, plus Gson's
#   Signature and annotation attributes and TypeToken.
# - Telnyx WebRTC library 1.1.0, the Java bindings of the native engine (proguard.txt in its AAR):
#   keeps com.telnyx.webrtc.lib.** and org.jni_zero.**, which the native library looks up by
#   name from JNI_OnLoad. (The bindings live there, not in org.webrtc.)
# - Firebase Messaging: firebase-components keeps every ComponentRegistrar, which Firebase finds
#   by name from manifest meta-data. The messaging services (Firebase's and the app's
#   CommsHubMessagingService) are kept by the rules the build generates for every class the
#   merged manifest names.
# - Credential Manager 1.6.0 (credentials-play-services-auth): keeps
#   CredentialProviderPlayServicesImpl, which CredentialManager loads by name.
#   googleid 1.2.1 is called directly by the app and by that provider, so R8 sees every use.
# - Gson 2.12.0 (META-INF/proguard/gson.pro): keeps fields annotated with @SerializedName and
#   the no-argument constructor of their classes. The app's own Gson classes
#   (SessionStore.StoredSession and StoredCallingToken, and CallListCache.Stored and StoredCall,
#   which also hold the voicemail list) carry @SerializedName for that reason; every other JSON
#   the app reads or writes (HubApi, call history, contacts, block list, push messages) goes
#   through JsonObject, JsonParser or a Map of strings, not reflection (re-checked at 0.1.12, after
#   texting, person history, search, ring hours, notifications and unread counts were added).
#   New data classes that Gson reads or writes by reflection must carry @SerializedName on every
#   field too; StoredJsonShapeTest fails when one does not.
# - WorkManager (work-runtime): its shipped rules keep every ListenableWorker subclass's
#   (Context, WorkerParameters) constructor, which it calls by the class name it stores
#   (HoldConfirmWorker). Its input is a Data of strings.
# - Enums the app stores by name (CallKind, AudioStatus in the saved call list) are read back with
#   valueOf; R8 keeps an enum constant's name() string, and the default rules keep valueOf.
# - Firebase reads its generated strings by resource name: res/raw/keep.xml keeps them through
#   resource shrinking.
#
# How this was checked without a phone is in the pull request that turned shrinking on: every
# class the manifest names, every META-INF/services entry, every Telnyx SDK and binding class,
# and every class name inside the native library is present in the shrunk dex.

# Readable stack traces: keep line numbers, and name every source file "SourceFile" so the
# original file names do not ship. Retrace a crash with that build's mapping file
# (android/README.md, "Shrinking, and reading a crash").
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# OkHttp 4.9.0, which the Telnyx SDK uses for HTTP, has optional TLS back ends for BouncyCastle,
# Conscrypt and OpenJSSE. On Android, its Platform.findPlatform always picks the Android platform;
# those back ends are only tried on a desktop JVM that has the provider, and none is in this app.
# Its own rules in 4.9.0 do not cover them, so R8 reports the providers' classes as missing.
# These lines silence that report only: they keep nothing and change no code.
-dontwarn org.bouncycastle.jsse.**
-dontwarn org.conscrypt.**
-dontwarn org.openjsse.**
