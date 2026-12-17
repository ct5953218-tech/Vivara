package app.vivara.data

import android.content.Context
import app.vivara.BuildConfig

/**
 * Keeps the server address and the session on the phone. No memory content is
 * ever stored on the phone (memories always load from the server).
 */
class SessionStore(context: Context) {
    private val prefs = context.getSharedPreferences("vivara", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = prefs.getString("server_url", null) ?: BuildConfig.DEFAULT_SERVER_URL
        set(value) = prefs.edit().putString("server_url", value.trimEnd('/')).apply()

    var token: String?
        get() = prefs.getString("token", null)
        set(value) = prefs.edit().putString("token", value).apply()

    var cid: String?
        get() = prefs.getString("cid", null)
        set(value) = prefs.edit().putString("cid", value).apply()

    var displayName: String?
        get() = prefs.getString("display_name", null)
        set(value) = prefs.edit().putString("display_name", value).apply()

    /**
     * Push server address. Behind the production proxy (https) it is wss://<host>/push;
     * on a development server (http, no proxy) the push server's own port 3001.
     */
    var pushUrl: String
        get() = prefs.getString("push_url", null) ?: defaultPushUrl()
        set(value) = prefs.edit().putString("push_url", value.trimEnd('/')).apply()

    private fun defaultPushUrl(): String {
        val uri = android.net.Uri.parse(serverUrl)
        return if (uri.scheme == "https") {
            val port = if (uri.port > 0) ":${uri.port}" else ""
            "wss://${uri.host}$port/push"
        } else {
            "ws://${uri.host}:3001/push"
        }
    }

    /** The newest event the phone has shown, so nothing is shown twice. */
    var lastEventId: Long
        get() = prefs.getLong("last_event_id", 0L)
        set(value) = prefs.edit().putLong("last_event_id", value).apply()

    val isSignedIn: Boolean
        get() = token != null

    fun clearSession() {
        prefs.edit().remove("token").remove("cid").remove("display_name").remove("last_event_id").apply()
    }
}
