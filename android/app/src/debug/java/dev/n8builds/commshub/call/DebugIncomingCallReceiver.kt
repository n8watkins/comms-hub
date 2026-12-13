package dev.n8builds.commshub.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import dev.n8builds.commshub.CommsHubApp

/**
 * Debug builds only: rings with a made-up incoming call, as if its invite had come over the socket,
 * so the incoming-call screens can be checked on an emulator without the live server.
 *
 * `adb shell am broadcast -n dev.n8builds.commshub/.call.DebugIncomingCallReceiver --es name "Test caller" --es number +15555550123`
 *
 * Only adb can send it: the manifest guards it with `android.permission.DUMP`, which apps cannot hold.
 * Decline ends the made-up call; Answer cannot connect, because no Telnyx call exists.
 */
class DebugIncomingCallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val graph = (context.applicationContext as CommsHubApp).graph
        graph.callController.simulateSocketInvite(
            callerName = intent.getStringExtra(EXTRA_NAME),
            callerNumber = intent.getStringExtra(EXTRA_NUMBER),
        )
    }

    private companion object {
        const val EXTRA_NAME = "name"
        const val EXTRA_NUMBER = "number"
    }
}
