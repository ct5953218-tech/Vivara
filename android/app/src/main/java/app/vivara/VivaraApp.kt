package app.vivara

import android.app.Application
import app.vivara.data.SessionStore
import app.vivara.data.VivaraApi

/** Holds the app-wide objects. */
class VivaraApp : Application() {
    lateinit var store: SessionStore
        private set
    lateinit var api: VivaraApi
        private set

    override fun onCreate() {
        super.onCreate()
        store = SessionStore(this)
        api = VivaraApi(store)
    }
}
