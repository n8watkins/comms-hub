# Comms Hub for Android

The calling app for the professional number.
It registers this phone with Telnyx as a SIP user, rings for incoming calls even when the phone is locked or the app is closed, and places outgoing calls from the professional number.
The owner signs in with his Google account, as in the Hub; the Comms Hub Worker hands the app its calling credentials behind the scenes, so no Telnyx credential is ever typed into the phone.
It is built on the official Telnyx Android WebRTC SDK (MIT), version 3.8.3, and its call handling started from the SDK's `samples/connection_service_app` (see `NOTICE`).

Version 1 does only this: Google sign-in, registration status, incoming calls, the in-call screen, a dial pad, and the permission and battery checks.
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

## Server and Google sign-in

A build needs two values to sign in.
Neither is a secret, but both identify the owner's deployment and this repository is public, so they are never committed.
Set them as Gradle properties, for example in `~/.gradle/gradle.properties` on the build PC, or as environment variables:

| Gradle property | Environment variable | What it is |
| --- | --- | --- |
| `commsHub.hubUrl` | `COMMS_HUB_URL` | The Worker's `https://` address that is not behind Cloudflare Access (its workers.dev address). |
| `commsHub.googleServerClientId` | `COMMS_HUB_GOOGLE_SERVER_CLIENT_ID` | The "Web application" OAuth client id, the same value the Worker has as `GOOGLE_SERVER_CLIENT_ID`. |

Without them the build compiles and runs, and the sign-in screen says "Sign-in is not set up yet".

How signing in works:

1. The app first asks the Worker for a one-time nonce (`GET /api/auth/google`), so the owner is never sent to Google only to fail afterwards.
   The nonce is random, valid for five minutes and for one sign-in, and the Worker stores only its hash.
2. It opens Google's account chooser through Credential Manager ("Sign in with Google", the button flow), passes the nonce with `setNonce`, and gets a Google ID token issued for the server client id.
   Google copies the nonce into the token's `nonce` claim.
3. It sends that token once to `POST /api/auth/google`.
   The Worker checks it (signature, issuer, audience, the Android client in `azp`, expiry, verified email, that it is the owner's account, and that the nonce is one it issued and has not used) and answers with an app session: a revocable device token.
   A captured Google token is useless afterwards: its nonce is already spent.
4. The app keeps the session encrypted with its Android Keystore key, and never keeps the Google token.
5. Before every Telnyx login (opening the app, coming back online, a call push, declining a pushed call) it uses a Telnyx login token from `POST /api/calling/token`.
   It keeps the current one, encrypted, until 15 minutes before it expires (Telnyx issues them for 24 hours), so a call push does not wait for the Worker; while connected it logs in again with a new one 10 minutes before expiry, but never during a call.
   If Telnyx refuses a cached token, the app fetches a new one once before it reports a problem.
6. The business number for outgoing calls comes from the Worker (`BUSINESS_NUMBER`), in the sign-in answer and again from `/api/session` each time the app comes to the foreground.
7. Sign out (Settings) deletes the session on the Worker with `DELETE /api/devices/<id>`.
   If the Worker cannot be reached, the app keeps a note and deletes it as soon as it can, and it clears Credential Manager's state so the next sign-in shows the account chooser.
8. If the owner removes the phone in the Hub (Settings, Devices), the app's next request gets 401, and the app signs out and says "Signed out from the Hub".

The sign-in screen's states (ready, signing in, cancelled, not the allowed account, no network, server unreachable, no Google account, too many tries, not set up, signed out from the Hub) can all be seen without an account in debug builds:
`adb shell am start -n dev.n8builds.commshub/.ui.signin.SignInPreviewActivity --es state not_allowed` (states: `working`, `cancelled`, `revoked`, `not_allowed`, `offline`, `unreachable`, `no_account`, `rate_limited`, `not_set_up`, `other`).
That screen exists only in debug builds (`app/src/debug`).

## How the app is put together

One Gradle module, `app`, package `dev.n8builds.commshub`:

| Package | What it holds |
| --- | --- |
| `AppGraph`, `CommsHubApp` | The objects for the whole process and the connection policy (below). No DI framework: the graph is small and explicit. |
| `telnyx` | `TelnyxSession` wraps the one `TelnyxClient`: connect, status for the status line, call events, and decline-from-push. `RegistrationStatus` and `TelnyxErrors` turn SDK errors into plain sentences. The home status line is `HomeStatusResolver` (ui/home): "ready" means the phone will ring (push token and notifications), not that the socket is up. |
| `call` | `CallController` (the one place that decides what happens to a call), `CallState.kt` (the call as data plus `CallReducer`), `CallService` (phone-call foreground service), `CallNotifications` (ringing, ongoing and missed-call notifications), `CallActionReceiver` (Decline and Hang up from the notification). |
| `push` | `CommsHubMessagingService` (FCM), `PushMessageParser`, `FirebasePushTokens`. |
| `auth` | `GoogleSignIn` (Credential Manager) and `SignInProblem` (what the sign-in screen explains). |
| `hub` | `HubApi` and `HttpHubApi` (the Worker's sign-in, calling token, session and sign-out routes) and `CallingTokens` (Telnyx login tokens, cached until shortly before expiry). |
| `data` | `SessionStore` with `KeystoreSecretCipher` (AES-256-GCM, key in the Android Keystore): the app session, the current login token, a pending sign-out. |
| `phone` | `PhoneNumbers`: E.164 conversion and US display form. |
| `system` | `DeviceReadiness` (permissions, full-screen intent, battery) and `NetworkMonitor`. |
| `ui` | Compose screens: sign-in (one "Sign in with Google" button), home (status line and dial pad), settings, and the call screen. Material 3, light and dark, edge to edge, wallpaper colors on Android 12+. |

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
- The app logs in with a Telnyx login token from the Worker (`TokenConfig`), never with a SIP password; the session and the token are encrypted with a Keystore key, and the SDK log level is `NONE`, because SDK logs print the login message.
- Removed: Hilt, data binding, the XML screens, the websocket message viewer, credential (SIP password) login, sample credentials and placeholder numbers (`"00000"`), sample custom headers, timber, and the sample branding.

## How push works end to end

These facts are from the SDK source at 3.8.3 and Telnyx's docs (`docs-markdown/push-notification/` in the SDK repository, mirrored at developers.telnyx.com):

1. At login the app passes its FCM token in `TokenConfig(fcmToken = ...)`.
   The SDK sends it as `push_device_token`, and Telnyx stores it for this SIP user (up to five devices).
2. A call to the SIP user while the app has no socket makes Telnyx send a high-priority FCM data message with `message` and `metadata` (a JSON string with `call_id`, `caller_name`, `caller_number`, `voice_sdk_id` and routing fields).
3. `CommsHubMessagingService` starts `CallService`, which posts the ringing notification, registers the call with Android Telecom, and calls `TelnyxClient.connect(tokenConfig, txPushMetaData = metadata)` with the cached login token (or a new one from the Worker when it is close to expiry).
4. After login the SDK sends `attachCall`, and Telnyx sends the invite on the new socket.
   If no invite arrives within 10 seconds, the SDK ends the pending call itself.
5. Answer: if the invite is not there yet, the answer waits for it, then `acceptCall` runs.
6. Decline: with the invite, `endCall`; without it, the dedicated decline client logs in with `decline_push: true`, and Telnyx ends the call for this phone.
7. "Missed call!" and "Answered Elsewhere" pushes stop the ringing; only the first shows a missed-call notification.

## Setup, step by step: from nothing to a working app on the phone

This is the whole list, in order.
Do each step completely before the next one.
Steps 1 to 4 are in a web browser (phone or PC), steps 5 to 10 need the PC, and step 11 is on the phone.
You never type a secret into a chat or a file in this repository: values go into `pass` and the Worker with the commands shown.

**What it costs.**
Nothing in this list costs money.
Google Cloud OAuth clients are free, and no billing account is needed to make them.
Firebase's free Spark plan and Firebase Cloud Messaging (the push that wakes the phone) are free.
Installing the app yourself, without Google Play, needs no developer account (the 25 dollar Play Console fee is only for publishing in the store).
The only running costs are the ones the professional number already has at Telnyx: the number's rental and per-minute call charges.

### Google sign-in (steps 1 to 4)

1. Open https://console.cloud.google.com and sign in with the Google account you use for the Hub.
   Make or pick a project: tap the project name at the top, then "New project", name it "Comms Hub", then "Create".
   Make sure that project is the one named at the top before you go on.
2. Open the menu (three lines, top left), choose "APIs and services", then "OAuth consent screen" (it may be called "Google Auth Platform").
   If it says "Get started", tap it and fill in: app name "Comms Hub", your own email as the support email, audience "External", your email again as the contact, then agree and "Create".
   Under "Audience", add your own Google account under "Test users".
   The app asks only for your name and email, so Google needs no review, and "Testing" is fine for one person.
3. Create the server client: in the menu choose "Clients" (or "Credentials", then "Create credentials", then "OAuth client ID"), tap "Create client", set "Application type" to **Web application**, and name it "Comms Hub server".
   Leave the origins and redirect addresses empty and tap "Create".
   Copy the **Client ID** it shows (it ends in `.apps.googleusercontent.com`).
   Keep it where you can paste it in steps 6 and 7; this is the **server client id**.
4. Get the app's SHA-1 fingerprint, then create the Android client.
   1. On the PC, open a WSL terminal and run this one command:
      `~/.local/share/jdk/temurin-17/bin/keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android -keypass android | grep SHA1`
      (If that file is missing, run step 8 once first: the build makes it.)
   2. It prints one line that starts with `SHA1:`.
      Copy everything after `SHA1:`; it looks like twenty pairs of letters and digits with colons between them.
   3. Back in Google Cloud, "Clients", "Create client", set "Application type" to **Android**, name it "Comms Hub Android".
   4. Package name: `dev.n8builds.commshub`.
      SHA-1 certificate fingerprint: paste what you copied.
      Tap "Create".
   5. Copy the **Client ID** it shows; this is the **Android client id**.
   6. A build signed with another key (a release build, or a debug key from another PC) has a different SHA-1 and needs its own Android client with the same package name.

### Push (step 5)

5. Create the Firebase project, which is what wakes a closed app for a call.
   1. Open https://console.firebase.google.com and sign in with the same Google account.
   2. Tap "Create a project" (or "Add project"), pick the "Comms Hub" project from step 1 if it offers existing projects, or name a new one "Comms Hub".
      Turn Google Analytics off, then "Create project".
   3. On the project's home page tap the Android icon ("Add app").
      Android package name: `dev.n8builds.commshub`.
      App nickname: "Comms Hub".
      Leave the SHA-1 empty (push does not need it) and tap "Register app".
   4. Tap "Download google-services.json".
      Move it to `android/app/google-services.json` on the PC (in WSL: `cp /mnt/c/Users/natha/Downloads/google-services.json ~/projects/apps/comms-hub/android/app/`).
      This file is gitignored and is never committed.
      Skip the remaining "Add Firebase SDK" screens and tap "Continue to console".
   5. For Telnyx to send pushes you also need a service-account key: tap the gear icon, "Project settings", "Service accounts", "Generate new private key", "Generate key".
      A JSON file downloads.
      You paste it into Telnyx in step 6 and then delete it from the PC, because it can send messages for the project.

### Telnyx (step 6, one time, skip what already exists)

6. In https://portal.telnyx.com:
   1. "SIP Connections", create a connection of type "Credentials" named "Comms Hub app".
   2. On that connection create a telephony credential (menu "Telephony Credentials", or the API `POST /telephony_credentials` with the connection id).
      The credential's id is the Worker's `WEBRTC_CREDENTIAL_ID`; the SIP password is never typed anywhere.
   3. "API Keys", the "Credentials" tab, "Add", "Android Credential": name it, and paste the whole service-account JSON from step 5.5 into "Project Account json".
      Then delete that JSON file from the PC.
   4. Open the SIP connection's settings, the "WebRTC" tab, the "Android" section, and select that push credential.
   5. "Outbound Voice Profiles": assign a profile to the SIP connection so the app can call out, and make sure the professional number is allowed as caller ID.

### Where each value goes (steps 7 and 8)

7. Store the three Worker values in `pass`, then give them to the Worker.
   Run each of these in a WSL terminal in `~/projects/apps/comms-hub/worker`, once per line; each stores the value, and `pass-env set` asks you for the value without showing it:

   | Value | Where it comes from | Store it | Send it to the Worker |
   | --- | --- | --- | --- |
   | `GOOGLE_SERVER_CLIENT_ID` | the server client id, step 3 | `pass-env set comms-hub/GOOGLE_SERVER_CLIENT_ID` | `pass-env pipe comms-hub/GOOGLE_SERVER_CLIENT_ID -- npx wrangler secret put GOOGLE_SERVER_CLIENT_ID` |
   | `GOOGLE_ANDROID_CLIENT_ID` | the Android client id, step 4.5 | `pass-env set comms-hub/GOOGLE_ANDROID_CLIENT_ID` | `pass-env pipe comms-hub/GOOGLE_ANDROID_CLIENT_ID -- npx wrangler secret put GOOGLE_ANDROID_CLIENT_ID` |
   | `BUSINESS_NUMBER` | the professional number as `+1` and ten digits | `pass-env set comms-hub/BUSINESS_NUMBER` | `pass-env pipe comms-hub/BUSINESS_NUMBER -- npx wrangler secret put BUSINESS_NUMBER` |

   The Worker also needs `OWNER_EMAIL` and `WEBRTC_CREDENTIAL_ID` (step 6.2); set them the same way if the Hub does not have them yet.
   The Worker must be deployed with the `/api/auth/google` route, the nonce and migration 0012 (`npx wrangler d1 migrations apply comms-hub-calls --remote`); that is a separate request to whoever deploys it.
8. Put the two app values where the build reads them, in `~/.gradle/gradle.properties` on the PC (create the file if it is missing):

   ```properties
   commsHub.hubUrl=https://<the Worker's workers.dev address, not the Access-protected Hub address>
   commsHub.googleServerClientId=<the server client id from step 3>
   ```

   These two are not secrets, but they are never committed because this repository is public.
   Then build the app: in `~/projects/apps/comms-hub/android` run `./gradlew assembleDebug` (set up the build tools first as described under "Build environment").
   The app is `app/build/outputs/apk/debug/app-debug.apk`.

### Getting the app onto the phone (steps 9 to 11)

9. Copy the app to a place the phone can reach: `cp ~/projects/apps/comms-hub/android/app/build/outputs/apk/debug/app-debug.apk /mnt/c/Users/natha/Downloads/`, then upload it to Google Drive from Windows (drive.google.com, "New", "File upload").
10. On the phone open the Google Drive app, tap `app-debug.apk`, and tap "Open" or "Download" and then open the downloaded file.
    Android asks to allow installing from this source: tap "Settings", switch on "Allow from this source", go back, and tap "Install".
    If "Play Protect" warns that the app is unknown, tap "More details" and "Install anyway"; it is your own build.
    Prefer a cable or Wi-Fi install?
    See "Getting the APK onto the phone" below.
11. Open "Comms Hub" and tap "Sign in with Google".
    Choose the Google account from step 1.
    Then open Settings in the app and allow every row, including "Remove restriction" under Battery.
    On Samsung phones also set Comms Hub to "Unrestricted" under Battery and keep it out of "Sleeping apps".
    The status line should read "Ready for calls on (xxx) xxx-xxxx".

If sign-in says "This build has no server address or Google client id", step 8 is missing or was done after the build; redo the build.
If it says the account cannot use Comms Hub, the Google account is not the Hub's `OWNER_EMAIL`.
If it fails right after you choose the account, check that the Android client's package name and SHA-1 in step 4 match the app you installed.

## Then: make the Worker ring the app first (operator, in `worker/`, a separate pull request)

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

Run each with the Worker change from "Then: make the Worker ring the app first" deployed, and note what happened.

- [ ] Sign in with a Google account that is not the owner's: the screen says "This account cannot use Comms Hub", nothing is saved.
- [ ] Sign in with the owner's account: the status line reads "Ready for calls on (xxx) xxx-xxxx", and Settings shows the account and the caller ID.
- [ ] Remove the phone in the Hub (Settings, Devices), then reopen the app: it shows "Signed out from the Hub".
- [ ] Sign out in the app: the phone disappears from the Hub's Devices list.
- [ ] Leave the app closed for more than a day, then call: it still rings (the login token was renewed on its own).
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
- The Worker change in "Then: make the Worker ring the app first" is described, not built: it belongs to the `worker/` lane.
- Push and decline-push with a login token instead of a SIP password: SDK 3.8.3 accepts `TokenConfig` for both (`connect` and `connectWithDeclinePush`) and sends the FCM token the same way, but only a device test with the real credential shows that Telnyx stores the push token for a token login.
- Google's ID token for this app is expected to carry the server client id in `aud` and the Android client id in `azp`; the first real sign-in confirms it (the Worker logs `wrong_client` otherwise).
