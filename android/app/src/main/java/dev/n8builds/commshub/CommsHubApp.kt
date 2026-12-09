package dev.n8builds.commshub

import android.app.Application
import com.google.firebase.messaging.FirebaseMessaging

class CommsHubApp : Application() {

    lateinit var graph: AppGraph
        private set

    override fun onCreate() {
        super.onCreate()
        graph = AppGraph(this)
        graph.start()
        // Firebase Messaging auto-init is off in the manifest, so a build with the
        // example config never contacts Firebase. Turn it on only with a real config.
        if (BuildConfig.PUSH_CONFIGURED) {
            FirebaseMessaging.getInstance().isAutoInitEnabled = true
        }
    }
}
