package app.vivara.push

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import app.vivara.MainActivity
import app.vivara.VivaraApp
import app.vivara.data.PushMessage
import app.vivara.data.VivaraEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit

/**
 * Keeps one WebSocket open to Vivara's own push server (no Google services, no internet)
 * and turns events into notifications. Runs as a foreground service with a quiet,
 * permanent notification, as agreed, so Android does not stop it.
 */
class PushService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var socket: WebSocket? = null
    private var loop: Job? = null
    @Volatile private var connected = false

    private val app get() = application as VivaraApp

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannels(this)
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, ONGOING_ID, ongoingNotification("Connecting…"), type)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!app.store.isSignedIn) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (loop?.isActive != true) loop = scope.launch { connectLoop() }
        return START_STICKY
    }

    override fun onDestroy() {
        socket?.close(1000, "stopped")
        scope.cancel()
        super.onDestroy()
    }

    /** Connects, and reconnects with growing pauses (5 s up to 5 min) whenever the link drops. */
    private suspend fun connectLoop() {
        val client = app.api.http.newBuilder().pingInterval(45, TimeUnit.SECONDS).readTimeout(0, TimeUnit.MILLISECONDS).build()
        var pause = 5_000L
        while (app.store.isSignedIn) {
            val token = app.store.token ?: break
            val closed = kotlinx.coroutines.CompletableDeferred<Unit>()
            val request = Request.Builder().url(app.store.pushUrl).header("Authorization", "Bearer $token").build()
            socket = client.newWebSocket(request, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    connected = true
                    pause = 5_000L
                    updateOngoing("Connected")
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val message = runCatching { app.api.json.decodeFromString(PushMessage.serializer(), text) }.getOrNull() ?: return
                    if (message.type == "events") message.events.forEach(::handle)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    closed.complete(Unit)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (response?.code == 401) app.store.clearSession()
                    closed.complete(Unit)
                }
            })
            closed.await()
            connected = false
            updateOngoing("Reconnecting…")
            delay(pause)
            pause = (pause * 2).coerceAtMost(300_000L)
        }
        stopSelf()
    }

    private fun handle(event: VivaraEvent) {
        if (event.id <= app.store.lastEventId) return
        app.store.lastEventId = event.id
        app.events.tryEmit(event)
        val memoryId = event.payload["memoryId"]?.jsonPrimitive?.longOrNull
        val text = when (event.kind) {
            "memory_shared" -> "Someone shared a memory with you."
            "memory_revealed" -> "A memory shared with you has been revealed."
            "item_unlocked" -> "A locked message has just opened."
            "access_requested" -> "Someone is asking to see your memory."
            "access_approved" -> "Your request was approved. You can open the memory now."
            "memory_deleting" -> "A memory shared with you will be deleted soon. Save a copy if you want to keep it."
            "media_failed" -> "An upload couldn't be used. Open the memory to see why."
            "export_ready" -> "Your copy of the memory is ready to download."
            else -> return // e.g. media_ready: the open screen refreshes quietly
        }
        notify(event.id.toInt(), text, memoryId)
    }

    private fun notify(id: Int, text: String, memoryId: Long?) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        val open = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (memoryId != null) putExtra(MainActivity.EXTRA_MEMORY_ID, memoryId)
        }
        val pending = PendingIntent.getActivity(this, id, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = NotificationCompat.Builder(this, CHANNEL_EVENTS)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Vivara")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(pending)
            .setAutoCancel(true)
            .build()
        NotificationManagerCompat.from(this).notify(id, notification)
    }

    private fun ongoingNotification(status: String): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, CHANNEL_SERVICE)
            .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
            .setContentTitle("Vivara is ready for new memories")
            .setContentText(status)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(open)
            .build()
    }

    private fun updateOngoing(status: String) {
        val manager = getSystemService(NotificationManager::class.java)
        manager.notify(ONGOING_ID, ongoingNotification(status))
    }

    companion object {
        private const val ONGOING_ID = 1
        private const val CHANNEL_SERVICE = "vivara_service"
        private const val CHANNEL_EVENTS = "vivara_events"

        fun createChannels(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_SERVICE, "Background connection", NotificationManager.IMPORTANCE_MIN).apply {
                    description = "Keeps Vivara connected so you hear about new memories right away."
                },
            )
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_EVENTS, "Memories and requests", NotificationManager.IMPORTANCE_DEFAULT),
            )
        }

        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, PushService::class.java))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, PushService::class.java))
        }
    }
}

/** Starts the push service again after the phone restarts or the app is updated. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            if ((context.applicationContext as VivaraApp).store.isSignedIn) PushService.start(context)
        }
    }
}
