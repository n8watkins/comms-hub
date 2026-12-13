# Comms Hub for Android

The calling app for the professional number.
It registers this phone with Telnyx as a SIP user, rings for incoming calls even when the phone is locked or the app is closed, and places outgoing calls from the professional number.
The owner signs in with his Google account, as in the Hub; the Comms Hub Worker hands the app its calling credentials behind the scenes, so no Telnyx credential is ever typed into the phone.
It is built on the official Telnyx Android WebRTC SDK (MIT), version 3.8.3, and its call handling started from the SDK's `samples/connection_service_app` (see `NOTICE`).

Version 1 does only this: Google sign-in, registration status, incoming calls, the in-call screen, a dial pad, and the permission and battery checks.
Texting is built on the server and in the app, and switched off (`../docs/texting-api.md`); its screens stay hidden while `GET /api/status` says `texting: false` (see "Person history and texting").
Chat is for a later lane.

## Call history

The bottom tabs are Calls, Messages, Meetings and Keypad (four, so every label fits at 360 dp and font scale 1.3).
Contacts is not a tab: the "Search contacts" field at the top of the Calls tab opens the contacts list and its search, and the Keypad tab offers up to three people from the recent calls above the number (a tap fills the number in).

**Calls** (the home tab, with the connection status, the update card, the search field and the All and Missed chips) is the plain call log as cards under day headings, newest first.
The app uses the Worker's existing owner API with its device token: `GET /api/calls` (paged by `nextCursor`), `GET /api/calls/:id`, `GET /api/calls/:id/audio` (streamed with the token in the `Authorization` header, range requests) and `POST /api/calls/:id/seen`.
The server stays the only history.
The one thing kept on the phone is the first page of the list, encrypted like the session and deleted on sign-out, so the list still opens without a connection.
Details and audio are never stored; the player is released when the call screen closes, pauses when the app leaves the screen, and does not start while a call rings or is on.
"Call back" calls the number at once, from the business number.
A call the owner placed shows the number he called, labeled "You called".
Nothing from the history is written to the log.

**Messages** is an inbox of every call the owner did not take himself where the caller said something: the receptionist's conversations and recorded voicemails, one list, newest first, under day headings (`GET /api/calls?filter=messages`, the first page kept encrypted like the call list).
Each row has the avatar, who, the time, a labeled type ("Receptionist" or "Voicemail") with its own icon, two lines of preview (the receptionist's summary, or the start of the voicemail's words), an unread dot and a call button; the chips All, Receptionist and Voicemail narrow the loaded pages.
Opening a row marks it read.
While texting is off on the server, Messages are call conversations and voicemails only; with texting on, a Texts chip and the people the owner texts with join the list (see "Person history and texting").

**Search** starts from the "Search calls and messages" field at the top of the Messages tab and opens a search screen with the keyboard up.
One search finds calls by the caller's name or organization, number (in any format), the receptionist's summary, the conversation and the voicemail's words (`GET /api/search?q=`, done by the server, 20 results a page with a Load more button).
Results are cards with the type icon, who, the type and when, and a snippet with the match in bold; a tap opens the call screen, and Back returns to the results.
Typing waits 300 ms after the last key before asking, and a new letter cancels the request before it, so a slow answer to an old query never replaces the new results.
It asks only from 2 characters; the screen says so, says "Nothing found", and shows the failure with a Try again button.
Nothing from search is kept: no recent searches, no saved results, nothing written to the log, and the typed text is held in memory only and dropped when the screen closes.

**The call screen** (from Calls, Messages, Meetings and a contact's recent calls) shows who, then how it ended and, on the next line, when and how long, "Booked: <when>" when the call produced a meeting, then the actions as pills of one height (Call back filled, Block or Unblock and Save outlined, the block pill in the error color), a small card saying "Missed call. The caller left no message." for a missed call with nothing recorded (or "Blocked call. It never rang."), then the receptionist's summary as a compact card of at most three lines (a "More" toggle opens the whole summary with the next step and the details), then the conversation as a message thread: the caller's bubbles on the left, the receptionist's on the right, each side named once above its first bubble, selectable text.
A recording is pinned at the bottom of the screen, so it is never buried under the thread; a voicemail shows its player first, then its words as one bubble from the caller.

**Hours** (Settings, the first category) is when calls ring this phone and when the receptionist takes them (`GET` and `PUT /api/settings/ringing`, see the Worker README).
At the top, the server's own sentence says what a call does right now, such as "Ringing you now." or "The receptionist is taking calls: outside your hours."
The switch "Receptionist takes every call" is one tap and saves at once; while it is on, the schedules stay visible and say they are paused.
Under "When calls ring you" each named schedule is one row: its name, its days and times in the accent color ("Weekdays, 9 AM to 5 PM", "Fri, 10 PM to 2 AM next day"), a thin line, and its own switch, which also saves at once.
Schedules may overlap (any one that is on rings) and may run past midnight: an end at or before the start is on the next day, and the row says "next day".
"Add schedule" and a tap on a row open the schedule editor: a name, seven day circles (S M T W T F S), Start and End with Material 3's time picker, "Delete this schedule", and Cancel and Save pinned at the bottom.
Nothing in the editor is saved until Save; Back is Cancel; a refused or failed save says so in plain words and keeps the editor open with the edits.
Until the owner saves once, the server suggests one schedule from its quiet hours ("Ring me", every day, 8 AM to 9 PM) and the screen says nothing is saved yet; the first change saves it with the rest.
While the receptionist is taking calls, the Calls tab shows one line under the connection status with the server's sentence; tapping it opens Settings, Hours.
The code is in `ui/hours` (`ScheduleEditing` and `HoursText` are pure and unit tested, `HoursController` holds the state, `HoursSection` and `ScheduleEditorScreen` draw it) and `data/RingHours.kt`.
The app reads an answer from a Worker older than schedules (seven lists of windows) as schedules, but saves only in the new shape, so the Worker must be deployed before an app build with schedules goes out.

**Meetings** is a schedule (`GET /api/bookings?upcoming=1`).
Holds waiting for the owner come first under "Waiting for your OK", each with Confirm and Decline: `POST /api/bookings/:id/confirm` and `POST /api/bookings/:id/decline`, the routes the Hub's summary-email links use (`decideBooking`).
Confirm sends the invitation; Decline asks first and removes the hold from the calendar; the card changes only after the server accepted, and a refusal ("Google did not accept the confirmation", "already declined") is shown on the card.
Below, the confirmed meetings still to come, under day headings with time, length, reason and a call button; a tap opens the call that produced the meeting.
Each confirmed meeting also carries Reschedule and Cancel meeting.
Reschedule opens a Material 3 date picker, then a time picker, both on the meeting's current day and time, then a summary that shows the old and the new time and the unchanged length; only its "Move meeting" button sends `POST /api/bookings/:id/reschedule`.
Cancel meeting asks first, then sends `POST /api/bookings/:id/cancel`.
Neither the server nor the app tells the caller or the guest, so after either one a notice says "The caller is not told automatically. Call them back to let them know." with a Call back button that uses the same call starter as every other call button.
A meeting changes on screen only after the server accepted it (a moved one shows the time the server answered with), the list is asked again afterwards, and a refusal such as "Another meeting or hold is already at that time" is shown on the card in the server's words.
Nothing of the meetings is kept on the phone.
The spinner shows only for a pull to refresh; opening a tab loads quietly.

**Contacts** are the owner's Google contacts, read-only: `GET /api/contacts?q=` (search is done by the server) and `GET /api/contacts/:id`.
A contact shows its numbers (call, block or unblock each) and its latest calls, which open in the call screen.
Contacts are never kept on the phone.

**Blocking** works from the call screen (so also from a voicemail) and from a contact's numbers: `POST /api/blocked` and `DELETE /api/blocked/<number>`.
Blocking asks first; the number changes on screen only after the server accepted it.

## Person history and texting

The contract is `docs/texting-api.md` (it comes with the Worker's texting pull request).
The code is in `ui/people` (the person screen), `ui/texts` (conversations, the message box, the outbox, the part counter), `data/Texting.kt` and `data/ServerFeatures.kt`.

**The person history** is one screen per number: everything with that person as one thread, oldest at the top and the newest at the bottom like a chat, under day headings (`GET /api/people/<number>/history`, 30 items a page, older pages load as the owner scrolls up and keep his place).
The header has the avatar, the name (or the number), the number and company under it, and the Block and Save pills of the call screen.
Each call is an outlined card, never a bubble: the kind's icon in its color (missed, answered, "You called", receptionist, voicemail), the time and length, and the receptionist's one-line summary; a tap opens the usual call screen, and Back returns to the thread.
While texting is on, each text is a bubble in the call thread's style (the person's on the left, the owner's on the right), with its time, and under the owner's newest text its state.
At the bottom: Call, and while texting is on the message box beside it.
It opens from the name on the call screen ("History" with an arrow), from a number on a contact (the history icon), from a row's avatar on the Messages tab, from a text in search, and from a text notification.

**Hiding.** The app reads `GET /api/status` when it comes to the front and after sign-in, and keeps the answer as two flags in the plain settings file (so nothing flickers at start; signing out forgets them).
`status.texting` true shows texting; false or missing hides every texting screen, chip, badge, notification and channel, and no `/api/texts` request is made.
A status without the `texting` field at all means a Worker older than the person history, so its ways in are hidden too.
Any texting route that answers 404 `texting_off` hides texting at once, and a person history that answers 404 closes the screen quietly and hides the ways in; neither shows an error.

**Texting (hidden until the server switches it on).**
The Messages tab gains a fourth chip, Texts, with one row per person (`GET /api/texts/conversations`): the avatar, who, an unread dot, the time, a "Text" line with its icon ("Texted STOP" after a STOP), two lines of the newest text ("You: …" for the owner's) and a call button; All mixes these rows with the messages by time.
The Messages badge adds the unread texts (`counts.texts`).
A row opens that person's history, where the texts are; opening it marks them read (`POST /api/texts/conversations/<number>/read`) and takes their notification away.
The message box is rounded, grows to five lines, and sends with the button beside it (`POST /api/texts`).
It counts SMS parts by the server's rule (GSM-7: 160 in one part and 153 per part, the extension characters counting twice; anything else: 70 and 67) and stops typing at 4 parts (612 plain characters, 268 with an emoji); a paste is cut to what fits, and in the last sixth a small counter says how many are left.
In place of the box, a plain sentence when the number texted STOP, is on the block list, or is not a US or Canadian number.
A sent text shows at once with "Sending…", then the server's "Sent" or "Delivered" (the thread is asked again 3, 8, 20 and 45 seconds after a send, since there is no push for a status change).
A text that got no answer, or that the server refused, shows "Not sent. Tap to retry." with the reason ("No internet connection." or the server's own sentence); a retry sends the same `Idempotency-Key`, so it goes out at most once.
A text Telnyx refused shows "Not delivered. Tap to send again."; that is a new text with a new key.
Nothing typed is kept on the phone: the unsent words of each conversation live in memory only, and texts on their way are held in memory until the thread shows the server's copy.
A text notification (`hub_event: text`) fetches the text (`GET /api/texts/<id>`) and the contact's name, then shows "New text from <name or number>" with the words, on its own "Texts" channel (default importance); who and what stay off the lock screen until it is unlocked, and a tap opens that person.
The channel exists only while texting is on, and is removed when it goes off.
Search shows texts as results of their own (chat icon, "Text"), which open the person.

## Phone notifications and tab badges

Besides calls, the phone is told about three things, each with a notification (package `notify`):

- a receptionist conversation where the caller spoke, when its summary is ready;
- a voicemail;
- a meeting held for the owner's OK, with Confirm and Decline on the notification.

The Worker sends each as an FCM data message with the type and ids only (`hub_event`, `call_id`, `booking_id`; worker/README.md, "Phone notifications").
`CommsHubMessagingService` hands any message with `hub_event` to the `notify` package before the Telnyx parser runs, so call pushes take exactly the path they took before.
The app then fetches who and what over its authenticated API (`GET /api/calls/:id`, `GET /api/bookings?upcoming=1`), within eight seconds; a failed or slow fetch still shows a notification, with generic text.
Nothing is shown when the system notification permission is off or the app is signed out, for a message already opened in the app or the Hub, or for a hold already decided.

Two channels of their own: "Messages" (default importance: a sound, no pop-up) and "Meetings" (high: a pop-up, because a hold expires unless the owner decides).
Who and what stay off the lock screen until it is unlocked.
A message notification opens that message in the Messages tab; opening the message anywhere in the app (Calls or Messages) takes the notification away.
A hold notification opens the Meetings tab.
Confirm sends `POST /api/bookings/:id/confirm` from expedited background work (WorkManager), so it finishes after the tap even with the app closed; the notification says "Confirming…", then the outcome ("Confirmed", "Already decided", or a failure with the buttons back).
Decline never declines blind: it opens the Meetings tab with the usual "Decline?" question for that hold.
Deciding a hold in the app takes its notification away once the server answered.

The app registers its FCM id with the Worker (`PUT /api/push/token`, the same id Telnyx gets) after sign-in, when Firebase hands out a new id, and when the app comes to the front, but only when the id or the session changed since the Worker last accepted it.
Signing out needs no call: the server deletes the device row and the id with it, and the app removes its notifications and badges.

The Messages tab carries a badge with the number of messages not opened yet, and the Meetings tab one with the holds waiting for the owner's OK (none at zero, "99+" above 99).
The counts come from the server (`GET /api/counts`) and are asked again when a notification push arrives, when the app comes to the front, and after the owner opens a message or decides a hold.

The Settings screen has no notification rows: the two channels are switched in Android's own notification settings for the app, and the Settings screen belongs to another lane right now.

## Ringing

The app rings by itself, like the system phone app, instead of leaving the sound to the incoming-call notification.

- While an incoming call rings, `RingingController` (`call/RingingController.kt`) plays the chosen ringtone in a loop and vibrates one second on, one second off.
- It stops both the moment the call stops ringing, whatever stopped it: Answer or Decline here, a headset or car kit answering through Telecom, the caller hanging up, a "Missed call!" or "Answered Elsewhere" push, a failure.
- It follows the phone's settings (`call/RingPolicy.kt`): ringer on rings, and vibrates when "vibrate while ringing" is on; vibrate mode only vibrates; silent mode stays quiet.
- Do Not Disturb stays quiet unless it lets calls from anyone through, because the app cannot tell whether a caller is a contact without the contacts permission.
- Changing the ringer switch or Do Not Disturb while it rings takes effect at once.
- A volume key or the power button silences the ring and leaves the call ringing (below, "Volume keys and the power button").
- The ringtone plays through Android's `Ringtone` with ringtone audio attributes, so the ring volume applies; the vibration uses the ringtone vibration usage, so the phone's ring vibration strength applies.
- Neither takes audio focus or changes the audio mode, and both end with the process, since the player and the vibration belong to it.
- The incoming-call notification (channel `incoming_calls_v2`, "Incoming calls") is silent and does not vibrate; it only shows the call and opens the full-screen call screen.
  So where the call shows (below) never changes whether it rings.
  The old channel `incoming_calls_v1`, which carried the ringtone, is deleted at start, because a channel's sound cannot change once it exists.

Why: on the owner's phone, calls only vibrated, with the ringer on.
What the code showed:

- Telnyx SDK 3.8.3 runs `TelnyxClient.playRingtone` for every incoming invite before the app hears of it, even with no ringtone configured: it sets the audio mode to `MODE_RINGTONE` and turns the speakerphone on.
- Every answer, hang-up or decline in the SDK (`stopMediaPlayer`) sets `MODE_IN_COMMUNICATION`, and nothing resets it after the call.
  With the background connection the process keeps running, so the phone counts as "in a call" from the first call on.
  Android then replaces notification sounds with a short in-call beep and skips their vibration (`isInCall()` in `NotificationAttentionHelper`), for every app.
- A notification's sound is also dropped, while its vibration still plays, when another app holds exclusive audio focus, when the stream reads as muted, and with Android 15+ "notification cooldown" set to vibrate only while the phone is unlocked.
  A ringer the app owns depends on none of these.
- Which of these silenced the owner's phone is not proven without the phone; the vibration he felt fits these cases better than the in-call one, which also skips vibration.

So `AppAudioMode` gives back the app's audio mode and speakerphone requests right after an invite that will ring, when a call ends and when it is cleared; Telecom keeps its own for a call in progress.

The ringtone choice: Settings, "Ringtone", opens Android's ringtone picker (ringtones, with "Default" offered).
The choice is kept in the plain settings file (`data/RingtoneSetting.kt`); "Default" follows the phone's own default ringtone when that changes.
If the chosen sound can no longer be opened (deleted, or its app removed), the phone's default plays and Settings shows the default.

"Test ring" in Settings counts down five seconds, so the phone can be locked first, then rings for eight seconds exactly as a call does (the ringtone, the vibration and the incoming call on the one surface below), with "Test caller".
It never touches Telnyx or Telecom and places no call; Answer, Decline and Stop end it, and a real call takes over at once.

### Volume keys and the power button

Like the system phone app:

- While a call rings, volume up, volume down and the power button silence the ringtone and the vibration at once (`RingingController.silence`).
  The call keeps ringing silently: the caller notices nothing, Answer and Decline still work, and the server's ring timeout still hands it to the receptionist.
  Silencing changes no volume, and the next call rings as usual.
- Once a call is answered (and for outgoing calls), the volume keys change the call volume (the voice call stream, `CallKeys.volumeStream`), and the power button only turns the screen off; the call goes on.

What the app can see, and where:

| While it rings | Volume key | Power button |
|---|---|---|
| The call screen, app open | Silences | Silences |
| The call screen over the lock screen | Silences | Silences |
| The banner over another app | Not seen by the app: the ring goes on | Silences |

- Android keeps both keys from the app while Telecom has a call ringing: `PhoneWindowManager` logs "VOLUME key-down while ringing: Silence ringer!" and asks Telecom to silence it.
  Telecom only passes that on to a `ConnectionService` call ("silence() request on a call without a connection service" for this app's calls), and Core-Telecom 1.1.0 has no silence callback, so for an app that rings by itself it silenced nothing.
- On the call screen the key release still reaches the app, so `CallActivity` silences on the press (the test ring, which Telecom does not know) and on the release.
- Over another app the release goes to that app, and no other signal reaches Comms Hub (the volume does not change), so there a volume key cannot silence the ring; Answer, Decline or the power button can.
- The power key never reaches an app; the screen going off does (`AndroidRingEnvironment.watchScreenOff`, about half a second after the press).
  The call screen keeps the screen on while it rings, so there the screen goes off only for the power button or a cover; over another app a screen timeout during the ring would also silence it.
- The power button never ends a ringing call: Android only silences it.
  With "power button ends call" switched on (on a Samsung "Press Side key to end calls", under "Answering and ending calls" in the Phone app's settings or in Accessibility), Android itself ends a connected call when the power button is pressed with the screen on; Telecom tells the app (`onDisconnect`) and the app cannot refuse it.
  On the emulator, with that setting, the power button still only silenced a ringing call.

Why: on the owner's Samsung (version 0.1.11), a volume key during a ringing call changed nothing and the call then ended.
Checked on an Android 16 emulator with the debug seam below: neither volume keys nor the power button ended the call or silenced the ring, in all three places; the call kept ringing, and no volume changed.
The server record for that call (the app rang, nobody answered, the receptionist took it after about 20 seconds) fits the ring timeout ending it, not a key.

### One Answer on screen: where a ringing call shows

A ringing call shows on exactly one surface, like the system phone app (`call/IncomingSurface.kt`, `IncomingSurfaces.choose`):

| The phone when the call arrives | What shows |
|---|---|
| Comms Hub on screen, unlocked | The call screen only; the notification is posted quietly (no banner over the call screen). |
| Unlocked, in another app or on the home screen | The heads-up banner only, with Answer and Decline; no screen takeover. |
| Locked or screen off | The full-screen call screen, through the notification's full-screen intent. |

- Leaving the call screen while it still rings (Home, Back, another app) brings the banner back once, so Answer is always one tap away; the call stays in the shade and the status bar as well.
- The power button on the call screen does not bring anything back: the call screen is still on top and shows again when the screen comes on.
- Without the full-screen permission ("Full screen notifications" off), a locked phone gets a lasting banner instead, also on the lock screen.
- When nothing can show the call (the "Incoming calls" category is switched off, or before Android 13 the app's notifications are off) and the app is not on screen, the call is turned away at once, so it reaches the receptionist instead of ringing with no Answer.
  This applies to pushed calls and socket invites alike.
- On Android 13+ the call notification needs no notification permission, because the app manages its own calls through Telecom; on an Android 16 emulator it showed with the permission revoked.
- Outgoing calls and a second call that is turned away while one is up never get a surface.
- `IncomingSurfaceTracker` keeps the choice current while the call rings, `CallService` posts the notification in the chosen form (quiet with `setSilent`, or alerting with the full-screen intent), and `CallActivity` reports when it shows or hides.
- The app opens its call screen itself only when one of its screens is visible (counted from activity starts and stops in `AndroidSurfaceConditions`).

Why: on the owner's Samsung (version 0.1.10) a call arriving while he used another app showed the banner and the full call screen at the same time.
The cause, checked in the code and on an emulator: every socket invite started the call screen directly, besides the notification, with a comment saying it was for "the app is on screen", which nothing checked.
On stock Android 16 the emulator blocks that start from the background ("Background activity launch blocked"), so only the banner showed there; with the app on screen it showed the call screen with the banner over it.
On the Samsung the start went through, so both showed.

Sources:

- [Full-screen intent (`Notification.Builder.setFullScreenIntent`)](https://developer.android.com/reference/android/app/Notification.Builder#setFullScreenIntent(android.app.PendingIntent,%20boolean)): from Android 13 "the system UI will display a heads up notification, instead of launching this intent, while the user is using the device", and without `USE_FULL_SCREEN_INTENT` it is a banner even when locked.
- [Heads-up notifications](https://developer.android.com/develop/ui/compose/notifications): a high-importance channel triggers them, and they appear only while the device is unlocked.
- [`NotificationCompat.Builder.setSilent`](https://developer.android.com/reference/androidx/core/app/NotificationCompat.Builder#setSilent(boolean)): silences that post and "prevents the notification from peeking on screen", whatever the channel's importance.
- [Background activity starts](https://developer.android.com/guide/components/activities/background-starts): a foreground service is not an exemption; a visible window and a notification tap are.
- [Notification permission, Exemptions](https://developer.android.com/develop/ui/views/notifications/notification-permission): a self-managed calling app needs no `POST_NOTIFICATIONS` for `CallStyle` notifications.

Checking it on an emulator without the live server: debug builds have `DebugIncomingCallReceiver` (`app/src/debug`), which rings a made-up call as if its invite had come over the socket.
`adb shell am broadcast -n dev.n8builds.commshub/.call.DebugIncomingCallReceiver --es name Caller --es number +15555550123`
Only adb can send it (it is guarded by `android.permission.DUMP`); Decline ends the made-up call, and Answer cannot connect because no Telnyx call exists.
`--es action answer` instead answers the ringing made-up call as if Telnyx had connected it (Telecom shows it active, no audio flows), to try the in-call keys.
For a locked phone or another app in front, set a PIN (`adb shell locksettings set-pin 1234`) and allow the app to start its call service from the background as a call push does (`adb shell cmd deviceidle tempwhitelist -d 120000 dev.n8builds.commshub`) before sending it.
Then `adb shell input keyevent KEYCODE_VOLUME_DOWN` or `KEYCODE_POWER`, and `adb shell dumpsys audio | grep RINGTONE` shows whether the ringtone still plays (`state:started`) and `adb shell dumpsys telecom | grep state=` that the call still rings.
"Test ring" follows the same table when it starts ringing, but leaving its call screen does not bring a banner back.

### The full-screen call screen on a locked phone

The chain, checked in the code:

1. `USE_FULL_SCREEN_INTENT` is declared; on Android 14+ an app installed outside Play gets it at install, and Settings shows a "Full-screen calls" row when it is off (`NotificationManager.canUseFullScreenIntent`).
2. The notification is on a high-importance channel, `CATEGORY_CALL`, `PRIORITY_MAX`, `CallStyle.forIncomingCall`, with `setFullScreenIntent(..., true)`; it is not marked silent (a silent `NotificationCompat` notification joins a non-alerting group, which would also stop the full-screen screen).
3. Both arrival paths post it: a push through `CallService`, a socket invite through `CallService` or, when Android refuses the service from the background, through the same notification posted directly.
4. `CallActivity` has `showWhenLocked` and `turnScreenOn` in the manifest and in code, and answering does not ask to unlock.

Android shows a banner instead of the full screen when the phone is in use (screen on and unlocked); that is by design.
Settings on the phone that also turn it into a banner: "Full screen notifications" (Apps, Comms Hub) switched off, the "Incoming calls" notification category set to silent or its pop-up switched off, and a Do Not Disturb schedule that hides full-screen notifications.

### The "Ready for calls" notification

Android requires a notification for as long as the background connection's foreground service runs, and an app cannot hide it by itself.
The owner can: Settings, "Hide the connected notification" opens that one notification category ("Background connection") in Android's settings, where it can be switched off.
The service keeps running and calls still ring; Android lists the app under its active apps instead.
The notification itself is as quiet as Android allows: a minimized channel, no sound, vibration, light or badge, collapsed, secret on the lock screen, not bridged to a watch, and shown only after Android's 10-second foreground delay.
Android raises a foreground service's minimized channel to low importance the first time it shows, which is why it is visible at all.

Sources:

- [Notification runtime permission, Exemptions](https://developer.android.com/develop/ui/views/notifications/notification-permission): "if the user denies the notification permission, they still see notices related to foreground services in the Task Manager but don't see them in the notification drawer".
- [Time-sensitive notifications](https://developer.android.com/develop/ui/views/notifications/time-sensitive): with a full-screen intent, "the system UI displays a heads-up notification instead while the user actively uses the device".
- [Full-screen intent limits](https://source.android.com/docs/core/permissions/fsi-limits): on Android 14 `USE_FULL_SCREEN_INTENT` is enabled by default for installed apps, and Google Play revokes it for apps without calling or alarm features.
- [AOSP `NotificationAttentionHelper`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/notification/NotificationAttentionHelper.java): `isInCall()` is true in `MODE_IN_COMMUNICATION`, and then notification sounds become the in-call beep and vibration is skipped.
- AOSP `NotificationManagerService`, change "Bump the importance of foreground service notis" and its follow-up: a minimized foreground-service channel is raised to low the first time, unless the user set its importance.

## Outgoing calls

The dial pad, Call back and (later) the contacts list all start a call through one function, `rememberStartCall` in `ui/dialer/StartCall.kt`.
Inside the app's screens it is `LocalStartCall.current`; from outside them (a notification, a widget) it is `StartCall.intent(context, number)`, wrapped in an immutable PendingIntent (see "Which parts other apps can reach").
Each path gets the same checks, in this order:

1. `call/DialPolicy.kt` checks the number: US and Canadian numbers (toll-free included) are placed; emergency numbers (911, 112, 988 and others) open the phone's own dialer with the number filled in and are never placed through the business line; international, Caribbean, premium, star and service codes are refused with one plain sentence.
   The Worker applies the same rules again before anything reaches the phone network (`worker/src/outbound.ts`).
2. The microphone permission, asked for if needed.
3. The Telnyx login, waited for if the app was idle; "No internet connection" and "Couldn't connect to Telnyx" are told apart.
4. The call screen opens: "Calling…", "Ringing…", then the timer, with "From your business number" under the status, and Mute, Keypad, Speaker and Hang up as on an incoming call.

The person called sees the business number: the Worker places the call with it, and the Telnyx connection overrides the caller id of every outbound call (worker README, "Outgoing calls").
When a call does not go through, the screen says why for a few seconds ("Busy", "No answer", "Number not in service", "Out of funds", "Call not allowed"), with one sentence on what to do.
The first guess comes from the SIP answer at once (`call/CallFailure.kt`), and the exact reason from the Worker (`GET /api/calling/outgoing`) a moment later.
Calls the owner places are not recorded.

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

The app has two flavors (see "In-app updates"):

- `direct`: the build the owner installs from an APK file, with the in-app updater.
  This is the one to build for the phone.
- `store`: for Google Play later, without the updater and without the install permission.

Both have the same application id (`dev.n8builds.commshub`).
Debug builds of both are signed with this PC's debug key; release builds with the release key (see "Release build and signing").
The phone's build is `directRelease`; the debug builds are for development.

From this folder:

```sh
./gradlew assembleDirectDebug        # app/build/outputs/apk/direct/debug/app-direct-debug.apk
./gradlew assembleStoreDebug         # app/build/outputs/apk/store/debug/app-store-debug.apk
./gradlew lintDirectDebug lintStoreDebug                  # reports in app/build/reports/lint-results-directDebug.html and -storeDebug.html
./gradlew testDirectDebugUnitTest testStoreDebugUnitTest  # JVM unit tests, no device needed
./gradlew --stop                     # stop the Gradle daemon when done
```

The full check, both flavors, as one command:

```sh
devguard slot -- ./gradlew testDirectDebugUnitTest testStoreDebugUnitTest lintDirectDebug lintStoreDebug assembleDirectDebug assembleStoreDebug
```

The updater's unit tests live in `app/src/testDirect`, so they run only with `testDirectDebugUnitTest`.
The unqualified `./gradlew assembleDebug` builds both flavors.
None of this needs the release key.

The Android Gradle Plugin makes unit-test tasks for the debug build type only.
To run the same tests against the release variants too (they compile the release `BuildConfig` and source sets, not the shrunk code), add `-Pandroid.onlyEnableUnitTestForTheTestedBuildType=false` and name `testDirectReleaseUnitTest testStoreReleaseUnitTest`.

Gradle is capped at a 2 GB heap and 4 workers in `gradle.properties`, because the build PC is shared.
On the owner's PC, run heavy builds through `devguard slot -- ./gradlew ...`.

The versions are pinned in `gradle/libs.versions.toml`: Android Gradle Plugin 9.4.1, Gradle 9.8.2 (wrapper with a checksum), Kotlin 2.4.21, Compose BOM 2026.09.00, Core-Telecom 1.1.0, Firebase BOM 35.1.0.
`compileSdk` is 37 because current Compose needs it; `targetSdk` stays at 36 until the app has been tried on an Android 17 phone; `minSdk` is 29 (Android 10).

## Release build and signing

The build for the phone is `directRelease`: shrunk by R8, with unused resources removed, and signed with the app's own release key.
Android installs an update only when it is signed with the same key as the installed app, so every build the phone gets from now on must be signed with this key.

| Release APK (`app-direct-release.apk`) | before | after |
| --- | --- | --- |
| Whole APK | 24.5 MB | 8.2 MB |
| Native, arm64-v8a | 11.6 MB (stored) | 5.9 MB (compressed) |
| Native, armeabi-v7a | 7.2 MB | not shipped |
| Code (dex), one file | 3.7 MB (stored) | 1.8 MB (compressed) |
| Resources (`resources.arsc` and `res/`) | 0.6 MB | 0.3 MB |

Measured on version 0.1.2 with `unzip -lv` (sizes as stored in the APK, in decimal megabytes).
At version 0.1.12 the release APK is 9.04 MB: the native library is the same 5.85 MB, and the code grew to 2.70 MB compressed (5.46 MB unpacked) with the features added since.
The calling engine's native library is most of the file; it is already stripped, so compression is the only thing left to take from it.
Each change, in the order measured:

| Change | Release APK after it |
| --- | --- |
| Starting point | 24.46 MB |
| arm64-v8a only (drops armeabi-v7a) | 16.86 MB |
| Compressed native libraries (`jniLibs.useLegacyPackaging = true`) | 10.52 MB |
| English resources only (`androidResources.localeFilters`) | 10.19 MB |
| Compressed code (`dex.useLegacyPackaging = true`) | 8.18 MB |

What each one means:

- **arm64-v8a only.**
  Every phone sold since about 2018 runs 64-bit code, including the owner's, so the 32-bit library is dead weight for him.
  A phone that is 32-bit only (an old one) cannot install the release APK, and Android says so at install time.
  Debug builds also keep armeabi-v7a, so they run on the same phones as before; x86 and x86_64 were never included.
- **Compressed native libraries.**
  Uncompressed libraries let Android map them straight out of the APK without a second copy, which makes the installed app smaller but the download twice as large.
  Compressed, Android unpacks them at install, so the installed app takes about 12 MB more storage (the unpacked engine) and installing takes slightly longer.
  Startup is not slower, because the unpacked file is loaded like any other.
  Because the app is downloaded every update, the download is what matters here.
- **English resources only.**
  The libraries ship about 90 translations of their own strings; the app itself is English only.
  Add a language to `localeFilters` if the app ever gets a translation.
- **Compressed code.**
  Android 9 and later can run code stored uncompressed; compressing it saves about 2 MB of download and costs a little install time (the installer unpacks it once before compiling it).
- **Not done:** weakening the R8 rules (they are untouched, so the shrunk code is the same as before); removing `kotlin_builtins`, license files and the OkHttp public-suffix list (about 0.07 MB together, not worth any risk); density filtering (the app has only vector and adaptive icons, and densities in `res/` are tiny).

Debug builds got smaller as a side effect (the code is compressed there too).
This has been measured on file sizes only; the smaller build has not been installed on a phone.

### The release key

- File: `~/.local/share/comms-hub-android/release.keystore` (PKCS12, alias `commshub`, RSA 4096, valid 30 years), readable by this user only.
- Password: the pass entry `comms-hub/ANDROID_RELEASE_STORE_PASSWORD` (listed in `.env.pass`); a PKCS12 keystore has one password for the store and the key.
- Certificate: `CN=Comms Hub, O=n8builds`.
  SHA-1 `61:4E:FC:B3:3C:67:19:30:CF:CB:8C:1F:53:A8:D3:75:FA:54:0B:F1`,
  SHA-256 `A3:80:DB:F5:53:13:CF:D0:8F:55:82:23:38:4A:CE:7B:A0:CC:97:D9:B9:2E:D3:EA:3C:E5:78:45:E5:D4:39:CE`.
  Fingerprints are public (anyone can read them from the APK); the SHA-1 is what the Google sign-in Android client needs.

It was made once with `pass-env run -- node scripts/android-release-key.mjs`, which refuses to run when the file exists.
Never replace the file or its password: a build signed with any other key cannot update the installed app, and the only way back is uninstalling.
Losing both the file and every backup of it means the same.
Keep a backup of the file and the password in two separate places.

### Building it

From this folder, as one command:

```sh
ANDROID_RELEASE_STORE_FILE="$HOME/.local/share/comms-hub-android/release.keystore" ANDROID_RELEASE_KEY_ALIAS=commshub pass-env run -e ANDROID_RELEASE_STORE_PASSWORD=comms-hub/ANDROID_RELEASE_STORE_PASSWORD -- devguard slot -- ./gradlew --no-daemon --no-configuration-cache assembleDirectRelease
```

- The APK: `app/build/outputs/apk/direct/release/app-direct-release.apk`.
- The R8 mapping file for that build: `app/build/outputs/mapping/directRelease/mapping.txt`.
- The server address and Google client id are read as for any build ("Server and Google sign-in").

The build reads the key's path, alias and password from those environment variables only (`app/build.gradle.kts`, "Release signing"); nothing about the key is in the repository and nothing is printed.
`pass-env run -e` hands Gradle only this one secret.
`--no-daemon` lets the Gradle process holding the password exit with the build, and `--no-configuration-cache` keeps the password out of Gradle's configuration cache on disk.
`ANDROID_RELEASE_KEY_PASSWORD` is optional and defaults to the store password.
Without the variables, every debug build, lint and unit test still works, and only packaging a release stops, with:
"Comms Hub: a release build needs the release key. Set ANDROID_RELEASE_STORE_FILE and ANDROID_RELEASE_KEY_ALIAS, and run Gradle through pass-env for ANDROID_RELEASE_STORE_PASSWORD".

Check the signature (it shows `CN=Comms Hub, O=n8builds` and the SHA-1 above, in lower case without colons):

```sh
$ANDROID_HOME/build-tools/36.0.0/apksigner verify --print-certs app/build/outputs/apk/direct/release/app-direct-release.apk
```

Do not publish a release build while the phone still has a debug build installed (see "Switching the phone to the release build").
Once the phone runs the release build, publish only release builds: a debug-signed build would show as an update the phone cannot install.
Publish it like any build (raise `versionCode` first), from the repo root: `node scripts/publish-app-build.mjs android/app/build/outputs/apk/direct/release/app-direct-release.apk --notes "..."`.
Then keep that build's mapping file outside the repository, for example `cp android/app/build/outputs/mapping/directRelease/mapping.txt ~/.local/share/comms-hub-android/mappings/mapping-<versionCode>.txt`: the next build overwrites it, and without it a crash report from that version cannot be read.

### Shrinking, and reading a crash

R8 renames and removes code in a release build, which breaks anything a library finds by name at run time (reflection, JSON by field name, classes looked up from native code).
Most libraries ship their own rules, which R8 applies automatically: the Telnyx SDK keeps its own classes (it sends its messages with Gson), the Telnyx WebRTC library keeps its Java bindings and `org.jni_zero` (its native code looks them up by name), Firebase keeps its messaging service and component registrars, and Credential Manager keeps its Google Play services provider.
`app/proguard-rules.pro` holds what the app adds, each rule with its reason.
The app's own classes that Gson reads by reflection (the stored session, the calling token and the saved call lists) use `@SerializedName` on every field, which Gson's shipped rules keep.
`StoredJsonShapeTest` fails when one of their fields lacks the annotation or a stored JSON name changes.
Everything else the app reads from the server or a push goes through `JsonObject` by string key, which R8 does not touch.

Stack traces keep line numbers.
To read a crash from a release build, save the trace to a file and run, with the mapping file of that version:

```sh
$ANDROID_HOME/cmdline-tools/latest/bin/retrace ~/.local/share/comms-hub-android/mappings/mapping-<versionCode>.txt crash.txt
```

A release build is unproven until "First release build on the phone" below has passed: shrinking can break calling, push or sign-in in ways no unit test sees.

### Switching the phone to the release build (one time)

The installed app is signed with this PC's debug key, so the release build cannot update it in place.
Android refuses an update signed with another key, and the in-app updater would show "Version X did not install" with "Android refused it: this update was built on a different PC than the app on this phone."
That card would come back on every check, so the first release build goes onto the phone by hand, not through the Hub.
Switching costs one uninstall.

What is lost (it lives only on the phone): the sign-in, the "Stay connected in the background" choice, the ringtone choice, the saved copy of the call lists, every Android permission, the battery exemption, "Install unknown apps" for Comms Hub, and any change made to the app's notification channels in Android's settings.
What is kept (it lives on the server): calls, voicemails, recordings, messages, texts, contacts, blocked numbers, meetings, ring hours and schedules, and every Hub setting.

1. In Google Cloud (https://console.cloud.google.com), project "Comms Hub", "APIs and services", "Clients", open "Comms Hub Android".
   Replace its SHA-1 certificate fingerprint with the release SHA-1 above, and save.
   An Android client holds one fingerprint, and the Worker accepts one Android client id (`GOOGLE_ANDROID_CLIENT_ID`), so keeping this client and changing its fingerprint needs no Worker change.
   The debug app already on the phone stays signed in, because its session is the Hub's own token; only a new sign-in from a debug build stops working.
   Google may take a few minutes to apply it.
2. Do not publish the release build to the Hub yet.
   Build it (above) and copy `app-direct-release.apk` where the phone can reach it, as in "Getting the APK onto the phone".
3. On the phone: long-press Comms Hub, "App info", "Uninstall", "OK".
4. Install `app-direct-release.apk` (open it from Drive, or `adb install app/build/outputs/apk/direct/release/app-direct-release.apk`).
5. Open Comms Hub and sign in with Google.
6. Open Settings in the app and allow every row again, including "Remove restriction" under Battery (and "Unrestricted" and out of "Sleeping apps" on Samsung).
7. Set the ringtone and "Stay connected in the background" again if they were changed before.
8. In the Hub, Settings, Devices: remove the old phone entry from before the uninstall.
9. Run "First release build on the phone" below.
10. From now on, publish only release builds, each with a higher `versionCode`.
    The Hub may still hold the last debug build at the same `versionCode` as the release build now on the phone; the phone does not offer it, because it is not newer.

### First release build on the phone

In this order, stopping at the first failure (a failure here is most likely a shrinking rule; send the crash with the build's version):

1. Sign in with Google: the status line appears, with no "sign-in failed" message.
2. The status line reads "Ready for calls on (xxx) xxx-xxxx", and with the background connection on, "Connected in the background. Push is the backup."
   (This checks the Telnyx login: its messages are the Gson-serialized classes shrinking would break first.)
3. Turn the background connection off in Settings, swipe the app away from Recents, wait a minute, and call the professional number from another phone: it rings by push, full screen; answer it and talk both ways.
   Then turn the background connection back on.
4. Place a call from the dial pad: the other phone rings and shows the professional number; talk both ways, then hang up.
5. Open a voicemail or recorded call and play it: a media player is another place shrinking can break.
6. Turn on airplane mode, swipe the app away and open it again: the call list still shows (the saved copy is the one thing the app reads back with Gson by reflection).
   Turn airplane mode off.
7. Leave a voicemail from another phone, and, if a meeting hold is pending, confirm it from its notification: the notification arrives, and the confirm finishes after the tap (the background worker).
8. Search for a caller, open the person, and open Settings and each of its pages once.
9. Publish a later build (a higher `versionCode`, release-signed) and open the app: the update card appears, and Update installs it.

## Firebase configuration

Incoming calls reach a closed app through Firebase Cloud Messaging, so a real build needs the Firebase file `google-services.json`.
This repository is public, so the real file is never committed: `app/google-services.json` is gitignored.

- With `app/google-services.json` present, the build uses it and push works.
- Without it, the build uses `app/google-services.example.json`, which holds clearly fake values.
  That build compiles, passes the tests and runs, but Telnyx cannot wake the phone: calls ring only while the app is open, and the Settings screen says so.

The build reads the file in `app/build.gradle.kts` and turns the five values Firebase needs into string resources, which is what the google-services Gradle plugin would generate.
The build fails with a clear message if the real file has no Android app with the package name `dev.n8builds.commshub`.
The one file at `app/google-services.json` serves both flavors: they share the package name, so no per-flavor copy is needed.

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
That screen exists only in debug builds (`app/src/debug`), and only adb can open it (see the next section).

## Which parts other apps can reach

The app is the owner's business phone, so no other app on the phone, and no web page, may make it call, text, block, save a contact or change anything.
`MainActivity` is the only component of ours that any app can start, because it is the launcher.
It never acts on its intent's extras or data: any app could put a number and "call it now" there.
Requests from the app's own notifications (Call back fills the keypad, a message, a meeting and its decline question, a person's texts) go to `ui/launch/RequestTrampolineActivity`, which is not exported.
Only the app's own explicit, immutable PendingIntents reach it; it hands the request to `MainActivity` inside the process (`InAppRequests`, taken once and dropped after 10 seconds) and opens it with a plain intent.
The trampoline runs in a task of its own that stays out of Recents and ignores a relaunch from history, so a request is never repeated.
`StartCall.intent` (call a number at once) goes through the same trampoline.
Every other activity, service and receiver of ours is not exported; boot and package-replaced broadcasts and Firebase messages reach theirs because the system delivers them.
The debug-only `SignInPreviewActivity` and `DebugIncomingCallReceiver` are exported but need `android.permission.DUMP`, which adb's shell holds and no app can, so `adb shell am start` and `adb shell am broadcast` still work.
Debug builds give Compose tooling's `PreviewActivity` the same DUMP guard, because it runs any composable named in its extras.
Library parts that the system reaches keep their own permissions (Firebase, Telecom, WorkManager, profile installer).
Two library parts stay open to every app and do nothing with what they are sent: core-telecom's `MuteStateReceiver` (reads the mute state from the system) and, in debug builds only, the empty `ComponentActivity` from Compose's test manifest.
`RequestTrampolineTest` checks all of this against the merged manifest and fails if anything else becomes reachable without a permission.

## How the app is put together

One Gradle module, `app`, package `dev.n8builds.commshub`:

| Package | What it holds |
| --- | --- |
| `AppGraph`, `CommsHubApp` | The objects for the whole process and the connection policy (below). No DI framework: the graph is small and explicit. |
| `telnyx` | `TelnyxSession` wraps the one `TelnyxClient`: connect, status for the status line, call events, and decline-from-push. `RegistrationStatus` and `TelnyxErrors` turn SDK errors into plain sentences. The home status line is `HomeStatusResolver` (ui/home): "ready" means the phone will ring (by push, or over the background connection while it is logged in), not that the socket is up. |
| `connection` | `StayConnectedService` (the quiet foreground service that keeps the app running so the socket stays up while the app is closed), `StartAtBootReceiver` (starts it after a restart or an update), and `ConnectionPolicy.kt` (when the service runs and the socket is wanted, the retry backoff, the token refresh timing). |
| `call` | `CallController` (the one place that decides what happens to a call), `CallState.kt` (the call as data plus `CallReducer`), `IncomingPushRouting` (the duplicate-call guard), `CallService` (phone-call foreground service), `CallNotifications` (ringing, ongoing, missed-call and background-connection notifications), `CallActionReceiver` (Decline and Hang up from the notification), `IncomingSurface.kt`, `IncomingSurfaceTracker` and `AndroidSurfaceConditions` (where a ringing call shows), `RingingController` and `RingPolicy` (the app's ringer), `AndroidRinger.kt` (the ringtone, vibration, ringer settings and audio mode on the phone), `TestRing` (Settings, "Test ring"). |
| `push` | `CommsHubMessagingService` (FCM), `PushMessageParser`, `FirebasePushTokens`. |
| `auth` | `GoogleSignIn` (Credential Manager) and `SignInProblem` (what the sign-in screen explains). |
| `hub` | `HubApi` and `HttpHubApi` (the Worker's sign-in, calling token, session and sign-out routes) and `CallingTokens` (Telnyx login tokens, cached until shortly before expiry). |
| `data` | `SessionStore` with `KeystoreSecretCipher` (AES-256-GCM, key in the Android Keystore): the app session, the current login token, a pending sign-out. `AppSettings`: the Settings switches, in a separate plain file. |
| `phone` | `PhoneNumbers`: E.164 conversion and US display form. |
| `system` | `DeviceReadiness` (permissions, full-screen intent, battery) and `NetworkMonitor`. |
| `ui` | Compose screens: sign-in (one "Sign in with Google" button), the tabs (Calls, Messages, Meetings, Keypad), Settings (a searchable list of categories, each on its own screen), and the call screen. Material 3, light and dark, edge to edge, wallpaper colors on Android 12+. |
| `update` | The in-app updater, `direct` flavor only (`src/direct`): `UpdatePolicy` (every decision, pure and unit tested), `UpdateServer` (the two server routes), `UpdateInstaller` and `UpdateInstallReceiver` (Android's PackageInstaller), `AppUpdates` (wires them together) and `UpdateRow` (the home screen card). `src/store` has a no-op `AppUpdates` and an empty `UpdateRow` with the same names. |

Connection policy (`ConnectionPolicy`):

- There is one socket, owned by `TelnyxSession`; nothing else logs in, except the short-lived decline client for declining a pushed call.
- Signed in with "Stay connected in the background" on (the default): `StayConnectedService` keeps the app running, so the socket stays up while the app is closed.
- Switched off: the socket is up only while the app is on screen or in a call, and Telnyx delivers calls to the closed app as a push, as before.
- A call in progress keeps the connection, whatever the app's state.
- When the network comes back, or the user taps Retry, the app connects again.
- While the socket is wanted and the login failed, the app tries again by itself (see "Staying connected in the background").

## Staying connected in the background

The owner asked for the app to be connected all the time, and to stay light while it is.
Settings has the switch "Stay connected in the background", on by default.

What happens while it is on:

1. `StayConnectedService` runs as a foreground service with a quiet notification, "Ready for calls", on its own channel ("Background connection").
   The channel is minimized (`IMPORTANCE_MIN`): no sound, no vibration, no badge, hidden on the lock screen; tapping it opens the app.
   The owner can switch the channel off and stay connected (see "Ringing", "The Ready for calls notification").
2. The service holds no socket of its own.
   It only tells `AppGraph` that the socket may stay up while the app is closed; `TelnyxSession` keeps its one login, as when the app is on screen.
3. Push stays registered (the FCM token goes with every login), so when Android stops the service, or the socket is down, the next call still comes as a push.
4. The service starts when the app opens, after sign-in, when the switch is turned on, after a phone restart (`BOOT_COMPLETED`) and after an app update (`MY_PACKAGE_REPLACED`).
   It stops on sign-out, when the Hub removes the phone, and when the switch is turned off.
   If Android kills it, it asks to be restarted (`START_STICKY`); if Android then refuses the restart, calls ring through push until the app is next opened.

Foreground service type: `specialUse`, with `FOREGROUND_SERVICE_SPECIAL_USE` and a `PROPERTY_SPECIAL_USE_FGS_SUBTYPE` that says what it is for.
Checked against the Android documentation on 2026-12-09:

- [Foreground service types](https://developer.android.com/develop/background-work/services/fgs/service-types): `phoneCall` is "Continue an ongoing call using the ConnectionService APIs", so it fits a call, not an idle connection between calls (`CallService` keeps using it for calls).
  `dataSync` is for data transfer, and `remoteMessaging` for text messages.
  `specialUse` "covers any valid foreground service use cases that aren't covered by the other foreground service types"; its stated reason is reviewed only in the Play Console, and this app is installed outside Play.
- [Android 15 behavior changes](https://developer.android.com/about/versions/15/behavior-changes-15): `dataSync` may run 6 hours in 24, and `BOOT_COMPLETED` receivers may not start `dataSync`, `camera`, `mediaPlayback`, `phoneCall`, `mediaProjection` or `microphone` services.
  `specialUse` has no time limit and is not on that list, so it can start at boot.
- [Starting from the background](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start): `BOOT_COMPLETED`, `MY_PACKAGE_REPLACED` and high-priority FCM messages allow a foreground service to start from the background, and so does turning battery optimization off for the app.

One call, one ring:

- A call can reach the app twice: as an invite on the live socket and as a push.
  Telnyx does not document whether it pushes to a phone whose socket is up, so the app handles both.
- Whichever comes first creates the call; `IncomingPushRouting.match` makes a later push join it (`CallEvent.PushJoined`) instead of ringing again or being declined as a second call.
  It matches on the call id and, because Telnyx does not promise that the push `call_id` equals the invite's id, on the caller's number for a socket call that has no push yet.
- A push that comes first while the socket is up does not log in again: the invite comes on the open socket.
  If it has not come within 4 seconds (the socket was half dead, which may be why Telnyx pushed), the app logs in again with the push metadata, so Telnyx re-sends it.
- An invite on the socket while the app is closed starts `CallService` as before.
  If Android refuses that from the background, the app rings with the same full-screen notification without the service (the background connection keeps the app running), and starts the service once the call is answered.

Reconnecting and the login token:

- The Telnyx SDK retries a dropped socket by itself for about a minute, and follows network changes.
- What it gives up on, the app retries: after 10 seconds, then doubling up to 10 minutes between tries, with a little random spread (`ReconnectBackoff`).
  It does not try while there is no network; the `ConnectivityManager` callback (`NetworkMonitor`) reconnects at once when a network comes back, and starts the waits again from 10 seconds.
- The waits are coroutine delays, with no wakelock and no alarm, so in Doze they may run late.
- The login token is refreshed 10 minutes before it expires, through the same `POST /api/calling/token` path and the same encrypted cache, never during a call (`TokenRefresh`, `TelnyxSession`).
  A token that expires while the socket is up does not drop it; the next login fetches a new one.

Memory:

- The service keeps no Activity, Compose state, call history or cache.
  While the app is closed, the process holds the app graph (the session store, the server client, the one `TelnyxClient`, Core-Telecom's `CallsManager` and the call controller) and nothing from the screens, which Android frees with the Activity.
- The Telnyx SDK keeps, while connected: one OkHttp WebSocket client (a new `OkHttpClient`, with its own thread pool, is built for every socket), its network callback, the last socket message and the last WebSocket frame (its flows replay one item, and two deprecated LiveData copies hold the same), short ping timing lists (30 entries), and a debug data collector.
  Media (the WebRTC peer connection and audio) exists only during a call.
- The service runs in the app's one process on purpose: the socket, the call controller and Telecom must live together, and a separate process would mean two owners of the login.
  The cost is that code already loaded for the screens stays mapped until Android ends the process; it is not heap Android can reclaim from the app.

### What was taken from the Telnyx sample, and what changed

Kept: Android Telecom through Jetpack Core-Telecom `CallsManager.addCall` (on Android 14+ the platform's call API, on older versions a self-managed ConnectionService), a CallStyle notification with a full-screen intent, a call service, notification actions through a broadcast receiver, and "remember the answer until the push call's invite arrives".

Changed:

- One `CallController` and a pure reducer replace the sample's separate repository and manager, so every transition is unit tested.
- The service calls `startForeground` at once with a phone-call type, as Android requires after `startForegroundService`; the sample did not.
- The app plays the ringtone and the vibration itself (see "Ringing"); the SDK plays no ringtone of its own, and the audio mode it sets for an invite is given back.
- "Missed call!" and "Answered Elsewhere" pushes are handled; the sample ignored the first and did not know the second.
- Declining a push call uses the SDK's dedicated decline client (`createDeclinePushClient` and `connectWithDeclinePush`), also when the process was restarted.
- Audio routing (earpiece, speaker, Bluetooth, wired headset) goes through Core-Telecom endpoints only, so Android moves the call when a headset connects or disconnects.
- The app logs in with a Telnyx login token from the Worker (`TokenConfig`), never with a SIP password; the session and the token are encrypted with a Keystore key, and the SDK log level is `NONE`, because SDK logs print the login message.
- Removed: Hilt, data binding, the XML screens, the websocket message viewer, credential (SIP password) login, sample credentials and placeholder numbers (`"00000"`), sample custom headers, timber, and the sample branding.

## In-app updates

The owner installs the app from an APK file, not from a store, and asked for updates inside the app.
Google Play forbids an app updating itself, so the updater exists only in the `direct` flavor:

- `direct` (`src/direct`): the updater code, the `REQUEST_INSTALL_PACKAGES` permission and the installer's result receiver (`src/direct/AndroidManifest.xml`).
- `store` (`src/store`): a no-op `AppUpdates` and an empty `UpdateRow` with the same names, so the shared code compiles unchanged; neither the permission nor any updater class is in the merged manifest or the APK.
  Check it after a build: `aapt2 dump permissions app/build/outputs/apk/store/debug/app-store-debug.apk | grep -c REQUEST_INSTALL_PACKAGES` prints 0.

Server routes (both with the app's session, `Authorization: Bearer <device token>`, like `POST /api/calling/token`):

1. `GET /api/app/latest`: `{"versionCode", "versionName", "sizeBytes", "sha256", "notes", "publishedAt"}`, or 404 `{"error":"no_build"}` when nothing is published.
2. `GET /api/app/download/<versionCode>`: the APK bytes, with `Content-Length`.

How it behaves:

1. **When it checks.** When the app opens (not again within 5 minutes), and at most once a day while the background connection runs.
   Never during a call, signed out or offline.
   The daily check is a coroutine delay in the process the background connection already keeps alive: no new service, alarm or worker.
2. **What it offers.** Only a versionCode higher than the installed one; never a downgrade or the same version.
   An answer with a bad versionCode, versionName, size or SHA-256 is ignored.
3. **How it shows it.** A quiet card under the status line: "Version X is ready", the size in MB and the notes, with an Update button.
   No dialog at launch.
   If the background check finds it while the app is closed, one silent notification ("App updates" channel, low importance), once per version.
4. **Downloading.** Only when the owner taps Update, on Wi-Fi or mobile data alike (the card shows the size first).
   Only from the build's server address over https; redirects are never followed, so the file cannot come from another host.
   The file goes to app-private storage (`files/updates/commshub-<versionCode>.apk.part`).
   A partial file resumes with a `Range` request; a server that ignores it sends the whole file and the app starts over cleanly.
   The card shows progress; Cancel keeps the partial file, and a call that starts stops the download.
5. **Verifying.** The finished file must have exactly the announced size and SHA-256; otherwise it is deleted and the card says the download was damaged.
   A file kept from an earlier run is checked again before it is installed.
6. **Installing.** Through a `PackageInstaller` session (see below).
   If Android does not yet allow Comms Hub to install apps, the card says so in one line and opens the "Install unknown apps" screen for Comms Hub; when the owner comes back with it allowed, the install continues by itself.
   Android then shows its own install screen.
7. **Cleaning up.** On every app start, any APK that is not newer than the installed version is deleted, so the file of a finished update goes on the first start after it.
   When the offer changes to a newer version, files for other versions are deleted.

Why a `PackageInstaller` session and not an `ACTION_VIEW` intent with a `FileProvider`:

- The APK never leaves app-private storage: there is no content provider and no file another app can read.
- Android reports the result back (installed, cancelled, signed with another key, no space), so the card can say what happened.
- `ACTION_INSTALL_PACKAGE`, the intent route's action, is deprecated since Android 10.

All decisions (is there an update, should it check now, how to read a download answer, does the file match, which files to delete, what an installer status means) are pure functions in `UpdatePolicy`, tested in `app/src/testDirect` together with `UpdateServer` against a fake server on a local socket.

## How push works end to end

These facts are from the SDK source at 3.8.3 and Telnyx's docs (`docs-markdown/push-notification/` in the SDK repository, mirrored at developers.telnyx.com):

1. At login the app passes its FCM token in `TokenConfig(fcmToken = ...)`.
   The SDK sends it as `push_device_token`, and Telnyx stores it for this SIP user (up to five devices).
2. A call to the SIP user while the app has no socket (the background connection is off or down) makes Telnyx send a high-priority FCM data message with `message` and `metadata` (a JSON string with `call_id`, `caller_name`, `caller_number`, `voice_sdk_id` and routing fields).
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
4. Create the Android client, with the release key's SHA-1 fingerprint.
   1. Copy the release SHA-1 from "Release build and signing", "The release key" (twenty pairs of letters and digits with colons between them).
      Making the key itself is a one-time step described there.
   2. Back in Google Cloud, "Clients", "Create client", set "Application type" to **Android**, name it "Comms Hub Android".
   3. Package name: `dev.n8builds.commshub`.
      SHA-1 certificate fingerprint: paste what you copied.
      Tap "Create".
   4. Copy the **Client ID** it shows; this is the **Android client id**.
   5. Only a build signed with that key can sign in.
      The Worker accepts one Android client id, so a build signed with another key (such as a debug build) cannot sign in unless this client's fingerprint is changed to that key's SHA-1.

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
   Then build the app: in `~/projects/apps/comms-hub/android` run the command in "Release build and signing", "Building it" (set up the build tools first as described under "Build environment").
   The app is `app/build/outputs/apk/direct/release/app-direct-release.apk`.

### Getting the app onto the phone (steps 9 to 11)

9. Copy the app to a place the phone can reach: `cp ~/projects/apps/comms-hub/android/app/build/outputs/apk/direct/release/app-direct-release.apk /mnt/c/Users/natha/Downloads/`, then upload it to Google Drive from Windows (drive.google.com, "New", "File upload").
10. On the phone open the Google Drive app, tap `app-direct-release.apk`, and tap "Open" or "Download" and then open the downloaded file.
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
4. `adb install -r app/build/outputs/apk/direct/release/app-direct-release.apk`.
5. If WSL cannot reach the phone (some VPN or firewall setups), run the same commands with the Windows platform-tools from PowerShell, using the APK path under `\\wsl$\`.

**Copy the APK:**

1. Copy `app/build/outputs/apk/direct/release/app-direct-release.apk` to `/mnt/c/Users/natha/Downloads/`.
2. Move it to the phone (Google Drive, Quick Share, or a USB cable).
3. Open it on the phone and allow "Install unknown apps" for the app that opens it.

A release build installs over a release build on any PC that has the release key.
A debug build is signed with that PC's debug key: it cannot update a release build (or a debug build from another PC) without uninstalling first, and it cannot sign in (see step 4.5).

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
- [ ] Ringer on: the ringtone plays and the phone vibrates (if "vibrate while ringing" is on), and both stop at once on Answer, Decline and when the caller hangs up.
- [ ] Silent mode and vibrate mode: no ringtone, vibration only in vibrate mode; Do Not Disturb stays quiet unless it lets calls from anyone through.
- [ ] Settings, Ringtone: pick another ringtone, then Test ring: the new one plays; pick "Default": the phone's ringtone plays.
- [ ] Settings, Test ring, lock the phone during the countdown: the call screen fills the locked screen with "Test caller", rings and vibrates, and stops after a few seconds or on Decline.
- [ ] One Answer on screen, Comms Hub open: call the business number; the call screen opens with no banner over it, and it rings.
- [ ] One Answer on screen, phone unlocked in another app (or on the home screen): call; only the banner shows (no call screen takes over), and it rings; Answer on the banner answers.
- [ ] One Answer on screen, phone locked: call; the call screen fills the locked screen with no banner, and it rings.
- [ ] While it rings on the call screen, press Home: the banner comes back with Answer; tap the banner: the call screen returns without a banner.
- [ ] While it rings on the call screen, press the power button: the ringtone and vibration stop at once and the screen stays off until pressed again; then the call screen is back, still ringing silently, and Answer works.
- [ ] Comms Hub open, call: press volume down: the ring and vibration stop, the call screen stays with Answer and Decline, and the ring volume is unchanged; press volume up: nothing more happens.
- [ ] Phone locked, call: press volume up on the full-screen call screen: the ring stops and the call keeps ringing; Decline sends the caller to the receptionist right away.
- [ ] Phone locked, call: press the power button: the ring stops, the call is not declined; let it ring out: the receptionist takes it and a missed call shows.
- [ ] Unlocked in another app, call: press the power button: the ring stops; wake the phone: the call still shows in the shade with Answer. (A volume key there does not silence it: Android keeps that key from the app.)
- [ ] After a silenced call, call again: it rings with sound and vibration.
- [ ] In a call, press volume up and down: the call volume changes (the in-call volume slider shows); press the power button: the screen goes off and the call goes on, unless "Press Side key to end calls" is on, which ends it (Android's own setting).
- [ ] Settings, Test ring, stay in Settings: the call screen opens with no banner; again, then go to the home screen during the countdown: only the banner.
- [ ] After a call has ended, another app's notification plays its normal sound (the phone is not left "in a call").
- [ ] Settings, Hide the connected notification: switch off "Background connection": the notice is gone, the status line still says connected in the background, and a call still rings at once.
- [ ] Decline from the notification while locked: ringing stops at once and the caller reaches the receptionist right away.
- [ ] Decline from the full-screen call screen: same.
- [ ] Caller hangs up while ringing: ringing stops and a "Missed call" notification appears, with Call back.
- [ ] Let it ring out: the receptionist answers the caller, the phone stops ringing, and a missed call is shown.
- [ ] In a call: timer runs, Mute (the caller cannot hear you), Keypad tones reach an IVR, Speaker on and off, Hang up.
- [ ] Bluetooth: connect a headset during a call (audio moves to it), disconnect it (audio returns to the earpiece), and answer with the headset button.
- [ ] Wi-Fi to cellular handover mid-call (walk out of Wi-Fi range or turn Wi-Fi off): the screen shows "Reconnecting…" and the call continues.
- [ ] Outgoing call from the dial pad: the other phone shows the professional number; "Calling…", "Ringing…", then the timer.
- [ ] Outgoing calls that do not go through: call a phone that is on another call ("Busy"), a number not in service ("Number not in service"), and let one ring out ("No answer" after a minute); each stays on screen for a few seconds.
- [ ] Type 911 and tap Call (do not press Call in the phone's dialer): the phone's own dialer opens with 911 filled in, and the app places nothing.
- [ ] Type a +44 number, a 900 number and an 876 number: each is refused with its own sentence and nothing is dialed.
- [ ] Call back from Recent calls: the call starts at once, and afterwards it shows in Recent calls as "You called" with the number called.
- [ ] A cellular call arrives during a Comms Hub call, and the reverse: neither call breaks silently.
- [ ] Airplane mode on and off with the app open: the status line goes Offline with the reason, then back to Ready.
- [ ] Background connection: after sign-in, a "Ready for calls" notice sits at the bottom of the shade with no status bar icon and no sound; the status line says "Connected in the background. Push is the backup."
- [ ] Background connection: swipe the app away, wait ten minutes, call: it rings at once, and only once.
- [ ] Background connection: restart the phone, unlock it, do not open the app, call: it rings.
- [ ] Background connection: turn the switch off in Settings: the notice goes away, the line under Ready says calls ring even when the app is closed, and a call to the closed app still rings by push.
- [ ] Background connection: a full day closed and unplugged: note the battery use for Comms Hub in Android's battery screen, and that it still rings.
- [ ] Update, first time: publish a build with a higher versionCode, open the app: a card under the status line says "Version X is ready" with the size and the notes, and no dialog opens.
- [ ] Update: tap Update: the card shows progress in MB; when it finishes, Android asks to allow installs from Comms Hub (the card says so and opens the screen), then shows its own install screen; after Install the app restarts on the new version and still rings.
- [ ] Update: turn on airplane mode halfway, then off, tap Resume: it continues from where it stopped (the server log shows a `Range` request) or starts over cleanly.
- [ ] Update: start a download, then take a call: the download stops, the card says to finish the call, and Try again after the call resumes.
- [ ] Update: tap Cancel on Android's install screen: the card offers Install again.
- [ ] Update: leave the app closed with the background connection on for a day after publishing: one quiet "Comms Hub X is ready" notification, no sound, and never a second one for the same version.
- [ ] Update: after an update, `adb shell run-as dev.n8builds.commshub ls files/updates` is empty.
- [ ] Notifications (after worker/README.md, "Switching it on"): open the app once, then `/health/deep` shows `push_config` true and the phone's row has a push id.
- [ ] Call the business number, let the receptionist answer, say a sentence and hang up: within a minute a "Message from …" notification with the summary line, on the Messages channel; the Messages badge goes up by one.
- [ ] Tap it: the message opens; the notification is gone and the badge goes down.
- [ ] Open a message in the app while its notification is in the shade: the notification goes away.
- [ ] Leave a voicemail: a "Voicemail from …" notification with the start of the words.
- [ ] Hang up on the receptionist without a word: no notification.
- [ ] Ask the receptionist for a meeting: a "Meeting request" notification pops up with who and when, Confirm and Decline; the Meetings badge shows one.
- [ ] Tap Confirm with the app closed: "Confirming…", then "Confirmed"; the invitation arrives and the badge clears.
- [ ] Open Meetings, tap Reschedule on a confirmed meeting: the pickers open on its day and time, the summary shows old and new, Move meeting changes the card, and the notice offers Call back.
- [ ] Reschedule onto the time of another meeting: the card says another meeting is already there and the old time stays.
- [ ] Tap Cancel meeting, keep it, then cancel it: it leaves the list, the calendar event is gone, and the notice offers Call back.
- [ ] Another hold, tap Decline: the app opens on Meetings with "Decline?" for that hold; cancel keeps it, Decline releases it and the notification goes away.
- [ ] Confirm from the notification in airplane mode: it says no connection and the buttons come back.
- [ ] Turn the app's notifications off in Android settings, then leave a voicemail: no notification, but the badge still counts it when the app opens.
- [ ] Sign out: every message and meeting notification and both badges are gone.
- [ ] Person history, with the live Worker before the texting release: no "History" on the call screen, no history icon on a contact, and a Messages avatar opens nothing of its own (the row opens the message).
- [ ] Person history, after the texting Worker is deployed (texting still off): tap the name on a call screen: the thread shows that number's calls in order with day headings; a call opens the call screen and Back returns to the thread; scroll up on a number with many calls: older ones load and the place is kept.
- [ ] Texting off: no Texts chip, no texts in search, no "Texts" channel in Android's notification settings for the app, and the Worker log shows no `/api/texts` request.
- [ ] Texting on (switch it on in the Worker, then bring the app to the front): the Texts chip appears; text the business number from another phone: a "New text from …" notification on the Texts channel, the Messages badge goes up, a tap opens the person and the badge goes down.
- [ ] Send a text: "Sending…", then "Delivered" within a minute without touching anything; the other phone shows the business number.
- [ ] Airplane mode, send a text: "Not sent. Tap to retry." with "No internet connection."; airplane mode off, tap it: it goes out once (the other phone gets it once).
- [ ] Type or paste a very long text: typing stops at the limit and the counter shows "0 left"; with an emoji the limit is 268.
- [ ] From the other phone text STOP: the compose box says "This number texted STOP…"; text START: the box comes back.
- [ ] Block the number from the person screen: the box says it is on the block list.
- [ ] Switch texting off in the Worker while the app is open on a person: the box and the texts go away at the next refresh, with no error; the Texts channel is removed.

## Not settled yet

- Whether the push call's `call_id` equals the socket invite's call id: the app does not rely on it (it binds the first invite after a push, and joins a push to a socket call by id or caller number), and cleanup pushes are matched on the push `call_id`.
- Whether Telnyx pushes at all while this phone's socket is up, and in which order the push and the invite arrive: the app handles either order, but only a device test shows what happens.
- What the background connection costs in battery and memory, and how it behaves in Doze and under Samsung's battery manager ("Sleeping apps"): only a week on the owner's phone shows it.
- Whether Telnyx sends "Missed call!" to a phone that declined: the app ignores it then, because the call is no longer ringing.
- How quickly a push arrives on the owner's phone under Doze with the battery exemption: only a device test shows it.
- The Worker change in "Then: make the Worker ring the app first" is described, not built: it belongs to the `worker/` lane.
- Push and decline-push with a login token instead of a SIP password: SDK 3.8.3 accepts `TokenConfig` for both (`connect` and `connectWithDeclinePush`) and sends the FCM token the same way, but only a device test with the real credential shows that Telnyx stores the push token for a token login.
- Google's ID token for this app is expected to carry the server client id in `aud` and the Android client id in `azp`; the first real sign-in confirms it (the Worker logs `wrong_client` otherwise).
- The release build has not run on a phone yet: until "First release build on the phone" passes, a shrinking rule may be missing for something only a device shows.
- The release key has no backup until the owner makes one (see "The release key").
- Whether the server answers a `Range` request for `GET /api/app/download/<versionCode>`: the app resumes when it does and starts over when it does not; the first real download shows which.
- Person history and texting are built against `docs/texting-api.md` and unit tested, but no screen has met the real server yet: the routes are not deployed.
- A text push carries only the text's id, and a text carries no contact name, so the notification's name is read from that person's conversation (`GET /api/texts/conversations/<number>?limit=1`), a second request.
- Whether Android 12+ ever skips its install confirm screen for this app: `setRequireUserAction(USER_ACTION_NOT_REQUIRED)` only works when Comms Hub itself installed the current version, so the first in-app update always asks, and later ones may not.

## Save as contact and Blocked numbers

A call from a number that is in none of the owner's contacts shows a "Save" pill (person-add icon, described as "Save as contact") beside Call back and Block.
It opens a small sheet with the number, a name (filled in from what the caller told the receptionist, when known) and an optional company.
Save sends `POST /api/contacts`; the Worker creates the contact in Google Contacts and in its own contacts cache.
The sheet closes, and the call shows the new name, only after the server said yes.
A refusal stays on the sheet in plain words, including "needs contacts write permission" when Google has not allowed the Worker to change contacts (the owner steps are in `worker/README.md`).
A number that already belongs to a contact is not saved again: the app says so and changes nothing.

Settings has a "Blocked numbers" category, whose line shows how many numbers are blocked.
It opens the block list from `GET /api/blocked`, newest first, with the date it was blocked, how many calls it made and when it last called.
Unblock asks first, and a number leaves the list only after the server accepted `DELETE /api/blocked/<number>`.
Nothing from either screen is kept on the phone.

## Settings

The gear opens Settings: a "Search settings" field, then six categories in two cards, each a row with a small icon and one live line of its state (`ui/settings`).
Every screen uses the same compact rows (`SettingsRows.kt`): cards whose rows are divided by thin lines, a small caption above each card, and the current value under a row's title in the accent color (amber when something needs attention, green when it is done).

| Category | What it holds | Its line |
| --- | --- | --- |
| Hours | The receptionist switch and the schedules (`ui/hours`) | "Ringing you now. Weekdays, 9 AM to 5 PM", or "Ringing you now. 2 schedules on" |
| Ringing | Ringtone and Test ring; Stay connected in the background and Hide the connected notification | The ringtone's name |
| Phone setup | Notifications, Microphone, Full-screen calls, Bluetooth headsets, Battery, and the no-push warning | "All set for calls", or "2 things need attention" in amber |
| Blocked numbers | The block list (opens straight to it) | "3 numbers blocked" |
| Account | Google account, caller ID, Sign out | The email |
| About | The version, and the update card in direct builds | "Version 0.1.9", or "Version X is ready to install" |

Each category is its own screen with a back arrow; the system back gesture also returns to the list, and back on the list clears a search first.
The Calls tab's "Fix" card opens Phone setup and its hours line opens Hours.
Search matches the start of any word of a setting's title, the line under it, its category or a few keywords per setting ("quiet", "sign out", "battery"), and tapping a match opens its category with that row scrolled into view and briefly lit.
The searchable list is data (`SettingsIndex`); `SettingsCoverageTest` draws every category screen and fails when a row has no index entry, an index entry has no row, or something tappable sits outside a `Setting` wrapper.

## Screenshot tests

`ScreenshotTest` (Robolectric with Roborazzi) draws the main screens with obviously fake data to PNG files in `app/build/screenshots`, in dark and light, at 360 dp wide and at font scale 1.3.
`HoursScreenshotTest` does the same for the Hours screen and the schedule editor (`hours-*.png`: three schedules in dark, light and font scale 1.3, nothing saved, no schedules, outside the hours, the switch on, a switch saving, a failed switch, a failed load, loading, and the editor for a schedule past midnight, a new one, one with problems, and at font scale 1.3), on a 360 x 780 dp phone so what falls below the fold shows.
It runs with the other unit tests (`./gradlew testDirectDebugUnitTest`); nothing is compared, it only fails when a screen cannot be drawn.
`TabBadgesScreenshotTest` draws the tab bar with the unread badges the same way (`tabbar-*.png`): dark, light, font scale 1.3, a badge on the selected tab, "99+", none, and the whole Messages screen with its badges.
`SettingsScreenshotTest` draws Settings (`settings-*.png`): the list all good, with attention items, in light and at font scale 1.3, search with matches and with none, and each category screen, all on a 360 x 780 dp phone.
`SaveBlockedScreenshotTest` draws the Save as contact sheet and the Blocked numbers list (`savecontact-*.png`, `blocked-*.png`): dark, light, font scale 1.3, an empty list, a failed load and a failed save.
`PersonTextsScreenshotTest` draws the person history and the texting screens (`person-*.png`, `texts-*.png`): calls only (texting off), calls and texts mixed in dark, light and at font scale 1.3, loading, every send state, the message box near its limit, STOP and blocked, the conversations list (also at font scale 1.3), the mixed Messages list, and the call screen's "History" link.
