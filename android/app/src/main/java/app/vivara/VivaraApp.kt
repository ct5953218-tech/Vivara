package app.vivara

import android.app.Application
import app.vivara.data.SessionStore
import app.vivara.data.VivaraApi
import app.vivara.data.VivaraEvent
import app.vivara.media.UploadQueue
import kotlinx.coroutines.flow.MutableSharedFlow

/** Holds the app-wide objects. */
class VivaraApp : Application() {
    lateinit var store: SessionStore
        private set
    lateinit var api: VivaraApi
        private set
    lateinit var uploads: UploadQueue
        private set

    /** Events from the push service, so open screens can refresh (e.g. a video finished processing). */
    val events = MutableSharedFlow<VivaraEvent>(extraBufferCapacity = 32)

    override fun onCreate() {
        super.onCreate()
        store = SessionStore(this)
        api = VivaraApi(store)
        uploads = UploadQueue(this, api)
    }
}
