# R8 rules for the release build (isMinifyEnabled = true in build.gradle.kts).
#
# Most rules come from the libraries themselves: R8 applies every library's shipped consumer
# rules automatically. This file holds only what the app adds on top.

# Readable stack traces: keep line numbers, and name every source file "SourceFile" so the
# original file names do not ship. Retrace a crash with the build's mapping file:
#   retrace app/build/outputs/mapping/directRelease/mapping.txt stacktrace.txt
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# OkHttp 4.9.0 (pulled in by the Telnyx SDK for its HTTP calls) has optional TLS back ends for
# BouncyCastle, Conscrypt and OpenJSSE. It picks one at run time only when that provider's
# classes are on the class path (Platform.findPlatform checks with Class.forName first), and
# none of them is in this app, so on Android it always uses its Android platform. 4.9.0's own
# rules cover only part of this; later OkHttp releases ship the same -dontwarn lines themselves.
# These silence warnings only: they keep nothing and change no code.
-dontwarn org.bouncycastle.jsse.**
-dontwarn org.conscrypt.**
-dontwarn org.openjsse.**
