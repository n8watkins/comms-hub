# Comms Hub for Android

The calling app for the professional number.
It registers this phone with Telnyx as a SIP user, rings for incoming calls even when the phone is locked or the app is closed, and places outgoing calls from the professional number.
It is built on the official Telnyx Android WebRTC SDK (MIT), version 3.8.3, and its call handling started from the SDK's `samples/connection_service_app` (see `NOTICE`).

Version 1 does only this: sign in, registration status, incoming calls, the in-call screen, a dial pad, and the permission and battery checks.
Texting, call history and chat are for later lanes.

## Build environment

The toolchain lives in user space under `~/.local/share/android/`, with no system changes:

- `jdk/`: Eclipse Temurin JDK 17.0.21.1+2 (official Adoptium tarball, SHA-256 checked), about 320 MB.
- `sdk/`: Android command-line tools 23.0 (`cmdline-tools/latest`), `platforms/android-37.0`, `build-tools/36.0.0` and `platform-tools` (adb), about 510 MB.

Shell profiles are not changed.
Set these in the shell that builds:

```sh
export JAVA_HOME="$HOME/.local/share/android/jdk"
export ANDROID_HOME="$HOME/.local/share/android/sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
```

To set it up on another machine, unpack a JDK 17 tarball into `jdk/` and the command-line tools zip into `sdk/cmdline-tools/latest/`, then run:

```sh
yes | sdkmanager --licenses
sdkmanager --install "platforms;android-37.0" "build-tools;36.0.0" "platform-tools"
```

## Build, lint and test

From this folder:

```sh
./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
./gradlew lint                 # report in app/build/reports/lint-results-debug.html
./gradlew testDebugUnitTest    # JVM unit tests, no device needed
./gradlew --stop               # stop the Gradle daemon when done
```

Gradle is capped at a 2 GB heap and 4 workers in `gradle.properties`, because the build PC is shared.
On the owner's PC, run heavy builds through `devguard slot -- ./gradlew ...`.

The versions are pinned in `gradle/libs.versions.toml`: Android Gradle Plugin 9.4.1, Gradle 9.8.2 (wrapper with a checksum), Kotlin 2.4.21, Compose BOM 2026.09.00, Core-Telecom 1.1.0, Firebase BOM 35.1.0.
`compileSdk` is 37 because current Compose needs it; `targetSdk` stays at 36 until the app has been tried on an Android 17 phone; `minSdk` is 29 (Android 10).

## Firebase configuration

Incoming calls reach a closed app through Firebase Cloud Messaging, so a real build needs the Firebase file `google-services.json`.
This repository is public, so the real file is never committed: `app/google-services.json` is gitignored.

- With `app/google-services.json` present, the build uses it and push works.
- Without it, the build uses `app/google-services.example.json`, which holds clearly fake values.
  That build compiles, passes the tests and runs, but Telnyx cannot wake the phone: calls ring only while the app is open, and the Settings screen says so.

The build reads the file in `app/build.gradle.kts` and turns the five values Firebase needs into string resources, which is what the google-services Gradle plugin would generate.
The build fails with a clear message if the real file has no Android app with the package name `dev.n8builds.commshub`.

## How the app is put together

One Gradle module, `app`, package `dev.n8builds.commshub`:

| Package | What it holds |
| --- | --- |
| `AppGraph`, `CommsHubApp` | The objects for the whole process and the connection policy (below). No DI framework: the graph is small and explicit. |
| `telnyx` | `TelnyxSession` wraps the one `TelnyxClient`: connect, status for the status line, call events, and decline-from-push. `RegistrationStatus` and `TelnyxErrors` turn SDK errors into plain sentences. |
| `call` | `CallController` (the one place that decides what happens to a call), `CallState.kt` (the call as data plus `CallReducer`), `CallService` (phone-call foreground service), `CallNotifications` (ringing, ongoing and missed-call notifications), `CallActionReceiver` (Decline and Hang up from the notification). |
| `push` | `CommsHubMessagingService` (FCM), `PushMessageParser`, `FirebasePushTokens`. |
| `data` | `CredentialStore` with `KeystoreSecretCipher` (AES-256-GCM, key in the Android Keystore). |
| `phone` | `PhoneNumbers`: E.164 conversion and US display form. |
| `system` | `DeviceReadiness` (permissions, full-screen intent, battery) and `NetworkMonitor`. |
| `ui` | Compose screens: sign-in, home (status line and dial pad), settings, and the call screen. Material 3, light and dark, edge to edge, wallpaper colors on Android 12+. |

Connection policy:

- App on screen and signed in: registered with Telnyx over the socket.
- App in the background with no call: disconnected, so Telnyx delivers the next call as a push.
  Background ringing therefore always takes one path.
- A call in progress keeps the connection, whatever the app's state.
- When the network comes back, or the user taps Retry, the app connects again.

### What was taken from the Telnyx sample, and what changed

Kept: Android Telecom through Jetpack Core-Telecom `CallsManager.addCall` (on Android 14+ the platform's call API, on older versions a self-managed ConnectionService), a CallStyle notification with a full-screen intent, a call service, notification actions through a broadcast receiver, and "remember the answer until the push call's invite arrives".

Changed:

- One `CallController` and a pure reducer replace the sample's separate repository and manager, so every transition is unit tested.
- The service calls `startForeground` at once with a phone-call type, as Android requires after `startForegroundService`; the sample did not.
- Ringing uses the notification channel's ringtone with `FLAG_INSISTENT`, so silent and vibrate mode and Do Not Disturb apply; the SDK plays no ringtone of its own.
- "Missed call!" and "Answered Elsewhere" pushes are handled; the sample ignored the first and did not know the second.
- Declining a push call uses the SDK's dedicated decline client (`createDeclinePushClient` and `connectWithDeclinePush`), also when the process was restarted.
- Audio routing (earpiece, speaker, Bluetooth, wired headset) goes through Core-Telecom endpoints only, so Android moves the call when a headset connects or disconnects.
- Credentials are encrypted with a Keystore key, and the SDK log level is `NONE`, because SDK logs print the login message with the password.
- Removed: Hilt, data binding, the XML screens, the websocket message viewer, token login, sample credentials and placeholder numbers (`"00000"`), sample custom headers, timber, and the sample branding.

## How push works end to end

These facts are from the SDK source at 3.8.3 and Telnyx's docs (`docs-markdown/push-notification/` in the SDK repository, mirrored at developers.telnyx.com):

1. At login the app passes its FCM token in `CredentialConfig(fcmToken = ...)`.
   The SDK sends it as `push_device_token`, and Telnyx stores it for this SIP user (up to five devices).
2. A call to the SIP user while the app has no socket makes Telnyx send a high-priority FCM data message with `message` and `metadata` (a JSON string with `call_id`, `caller_name`, `caller_number`, `voice_sdk_id` and routing fields).
3. `CommsHubMessagingService` starts `CallService`, which posts the ringing notification, registers the call with Android Telecom, and calls `TelnyxClient.connect(credentialConfig, txPushMetaData = metadata)`.
4. After login the SDK sends `attachCall`, and Telnyx sends the invite on the new socket.
   If no invite arrives within 10 seconds, the SDK ends the pending call itself.
5. Answer: if the invite is not there yet, the answer waits for it, then `acceptCall` runs.
6. Decline: with the invite, `endCall`; without it, the dedicated decline client logs in with `decline_push: true`, and Telnyx ends the call for this phone.
7. "Missed call!" and "Answered Elsewhere" pushes stop the ringing; only the first shows a missed-call notification.

## Before a real call works: owner and operator steps

Do these in order.

1. **Firebase project (owner, in the Firebase console).**
   1. Create a Firebase project (Analytics is not needed).
   2. Add an Android app with package name `dev.n8builds.commshub` and nickname "Comms Hub".
      No SHA-1 is needed for messaging.
   3. Download `google-services.json` and place it at `android/app/google-services.json` on the build PC.
      It is gitignored; never commit it.
   4. In Project settings, Service accounts, choose "Generate new private key".
      Keep that JSON file only long enough for step 2.3, then delete it from the PC; it grants send rights for the project.
2. **Telnyx (owner or operator, in portal.telnyx.com).**
   1. SIP Connections: create a connection of type Credentials (for example "Comms Hub app").
      The app signs in as a telephony credential on this connection.
   2. Create a telephony credential on that connection (Telephony Credentials, or the API `POST /telephony_credentials` with the connection id).
      Its SIP username and password are what the app's sign-in screen asks for.
   3. API Keys, Credentials tab, Add, Android Credential: name it, and paste the whole service-account JSON from step 1.4 into "Project Account json".
   4. Open the SIP connection's settings, WebRTC tab, Android section, and select that push credential.
   5. Outbound Voice Profiles: assign a profile to the SIP connection, so the app can call out.
      Make sure the professional number is allowed as caller ID for calls from this connection.
3. **Build with the real config (operator, on the PC).**
   `./gradlew assembleDebug` with `app/google-services.json` in place, then install (next section).
4. **Sign in on the phone (owner).**
   Enter the SIP username, password and the professional number, then open Settings in the app and allow every row, including "Remove restriction" under Battery.
   On Samsung phones also set Comms Hub to "Unrestricted" under Battery and keep it out of "Sleeping apps".
5. **Make the Worker ring the app first (operator, in `worker/`, a separate pull request).**
   Today `call.initiated` answers every allowed call with the assistant.
   The change, after the block list, spam and spending checks:
   1. Do not answer the inbound call yet.
      Dial the app's SIP user with `POST /v2/calls`: `connection_id` = the Call Control application id, `to` = `sip:<sip username>@sip.telnyx.com`, `from` = the professional number (with `bridge_intent` it is replaced by the caller's number, so the app shows who is calling), `link_to` = the inbound call's control id, `bridge_intent` = true, `bridge_on_answer` = true, `timeout_secs` = about 25, and a `client_state` marking it as the app leg.
   2. If the app answers, Telnyx bridges the two legs, and the call is stored with a new route such as `app`.
   3. If the app leg ends without answering (`call.hangup` for that leg: declined, timeout, unreachable), answer the inbound call with the assistant exactly as today.
      Decline in the app ends the leg at once, so the caller goes straight to the receptionist.
   4. If the caller hangs up first, hang up the app leg; Telnyx then sends this phone the "Missed call!" push.
   5. Keep the cellular forward as a backup ring only if wanted: dial it in parallel or after the app leg, with the same fallback.
   The SIP domain, the exact hangup causes on the app leg, and whether `from` may be the caller's number on a non-bridged dial must be checked against the first real calls; the events table already records payload field names.

## Getting the APK onto the phone

The PC runs WSL2 on Windows; `adb` from `$ANDROID_HOME/platform-tools` runs inside WSL.

**adb over Wi-Fi (Android 11+), phone and PC on the same network:**

1. On the phone, enable Developer options (tap Build number seven times), then Wireless debugging, then "Pair device with pairing code".
2. In WSL: `adb pair <phone ip>:<pairing port>` and enter the six-digit code.
3. Still on the Wireless debugging screen, note the IP and port under "IP address and port", then `adb connect <phone ip>:<port>`.
4. `adb install -r app/build/outputs/apk/debug/app-debug.apk`.
5. If WSL cannot reach the phone (some VPN or firewall setups), run the same commands with the Windows platform-tools from PowerShell, using the APK path under `\\wsl$\`.

**Copy the APK:**

1. Copy `app/build/outputs/apk/debug/app-debug.apk` to `/mnt/c/Users/natha/Downloads/`.
2. Move it to the phone (Google Drive, Quick Share, or a USB cable).
3. Open it on the phone and allow "Install unknown apps" for the app that opens it.

A debug build is signed with this PC's debug key; installing a build from another PC requires uninstalling first.

## Manual test checklist on a real phone

Run each with the Worker change from step 5 deployed, and note what happened.

- [ ] Sign in with a wrong password: the screen says Telnyx rejected it, nothing is saved.
- [ ] Sign in correctly: the status line reads "Ready for calls on (xxx) xxx-xxxx".
- [ ] Settings: every row can be allowed; denying a permission twice then tapping Allow opens system settings.
- [ ] Phone locked, app in the background: a call rings with the system ringtone and fills the screen; Answer works without unlocking.
- [ ] App swiped away from Recents: same as above.
- [ ] Doze: screen off and unplugged for over an hour (or `adb shell dumpsys deviceidle force-idle`), then call: it rings within a few seconds.
- [ ] Silent mode and vibrate mode: no ringtone, vibration only as the system setting says; Do Not Disturb follows its rules for calls.
- [ ] Decline from the notification while locked: ringing stops at once and the caller reaches the receptionist right away.
- [ ] Decline from the full-screen call screen: same.
- [ ] Caller hangs up while ringing: ringing stops and a "Missed call" notification appears, with Call back.
- [ ] Let it ring out: the receptionist answers the caller, the phone stops ringing, and a missed call is shown.
- [ ] In a call: timer runs, Mute (the caller cannot hear you), Keypad tones reach an IVR, Speaker on and off, Hang up.
- [ ] Bluetooth: connect a headset during a call (audio moves to it), disconnect it (audio returns to the earpiece), and answer with the headset button.
- [ ] Wi-Fi to cellular handover mid-call (walk out of Wi-Fi range or turn Wi-Fi off): the screen shows "Reconnecting…" and the call continues.
- [ ] Outgoing call from the dial pad: the other phone shows the professional number; "Calling…", "Ringing…", then the timer.
- [ ] A cellular call arrives during a Comms Hub call, and the reverse: neither call breaks silently.
- [ ] Airplane mode on and off with the app open: the status line goes Offline with the reason, then back to Ready.

## Not settled yet

- Whether the push call's `call_id` equals the socket invite's call id: the app does not rely on it (it binds the first invite after a push), and cleanup pushes are matched on the push `call_id`.
- Whether Telnyx sends "Missed call!" to a phone that declined: the app ignores it then, because the call is no longer ringing.
- How quickly a push arrives on the owner's phone under Doze with the battery exemption: only a device test shows it.
- The Worker change in step 5 is described, not built: it belongs to the `worker/` lane.
