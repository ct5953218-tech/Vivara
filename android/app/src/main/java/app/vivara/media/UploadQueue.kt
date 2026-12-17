package app.vivara.media

import android.content.Context
import app.vivara.data.ApiException
import app.vivara.data.VivaraApi
import app.vivara.data.userMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.RandomAccessFile
import java.util.UUID

/** One file waiting for, or going through, upload. */
data class UploadTask(
    val localId: String,
    val memoryId: Long,
    val type: String,
    val media: PreparedMedia,
    val unlockOn: String?,
    val text: String?,
    /** waiting, uploading, retrying, done, failed */
    val state: String = "waiting",
    val progress: Float = 0f,
    val error: String? = null,
    val serverId: String? = null,
)

/**
 * Uploads files one at a time in the background while the app is open, resuming
 * interrupted uploads chunk by chunk (the server remembers which chunks arrived).
 * Nothing is kept after upload: the cached file is deleted.
 */
class UploadQueue(private val context: Context, private val api: VivaraApi) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val pending = Channel<String>(Channel.UNLIMITED)
    private val _tasks = MutableStateFlow<List<UploadTask>>(emptyList())
    val tasks: StateFlow<List<UploadTask>> = _tasks

    /** Emits a memory id each time one of its uploads is handed to the server. */
    private val _finished = MutableSharedFlow<Long>(extraBufferCapacity = 16)
    val finished: SharedFlow<Long> = _finished

    private var worker: Job? = null

    init {
        MediaPrep.clearCache(context, emptySet())
        worker = scope.launch { for (id in pending) runTask(id) }
    }

    fun add(memoryId: Long, media: PreparedMedia, unlockOn: String?, text: String?) {
        val task = UploadTask(UUID.randomUUID().toString(), memoryId, media.type, media, unlockOn, text)
        _tasks.update { it + task }
        pending.trySend(task.localId)
    }

    fun retry(localId: String) {
        update(localId) { it.copy(state = "waiting", error = null) }
        pending.trySend(localId)
    }

    fun dismiss(localId: String) {
        val task = _tasks.value.find { it.localId == localId } ?: return
        if (task.state == "uploading") return
        task.serverId?.let { id -> scope.launch { api.cancelUpload(id) } }
        task.media.file.delete()
        _tasks.update { list -> list.filterNot { it.localId == localId } }
    }

    private fun update(localId: String, change: (UploadTask) -> UploadTask) {
        _tasks.update { list -> list.map { if (it.localId == localId) change(it) else it } }
    }

    private suspend fun runTask(localId: String) {
        var attempt = 0
        while (true) {
            val task = _tasks.value.find { it.localId == localId } ?: return
            if (task.state == "done") return
            update(localId) { it.copy(state = "uploading", error = null) }
            try {
                upload(task)
                update(localId) { it.copy(state = "done", progress = 1f) }
                task.media.file.delete()
                _finished.tryEmit(task.memoryId)
                delay(3000)
                _tasks.update { list -> list.filterNot { it.localId == localId } }
                return
            } catch (e: ApiException) {
                // Network trouble: wait and resume. Anything the server refused: stop and show why.
                if (e.code == "network" && attempt < 6) {
                    attempt++
                    update(localId) { it.copy(state = "retrying", error = "Connection lost. Retrying…") }
                    delay(2000L * (1 shl attempt))
                    continue
                }
                update(localId) { it.copy(state = "failed", error = e.userMessage()) }
                return
            } catch (e: Exception) {
                update(localId) { it.copy(state = "failed", error = e.userMessage()) }
                return
            }
        }
    }

    private suspend fun upload(task: UploadTask) {
        val file = task.media.file
        val size = file.length()
        var serverId = task.serverId
        var received: Set<Int> = emptySet()
        var chunkBytes = 0
        var chunkCount = 0

        if (serverId != null) {
            val status = runCatching { api.uploadStatus(serverId) }.getOrNull()
            if (status != null && status.status == "uploading") {
                received = status.received.toSet()
                chunkCount = status.chunkCount
                chunkBytes = CHUNK_BYTES // the server's fixed chunk size
            } else if (status?.status == "complete") {
                return
            } else {
                serverId = null
            }
        }
        if (serverId == null) {
            val start = api.startUpload(task.memoryId, task.type, task.media.mimeType, size, task.unlockOn, task.text)
            serverId = start.id
            chunkBytes = start.chunkBytes
            chunkCount = start.chunkCount
            update(task.localId) { it.copy(serverId = start.id) }
        }

        RandomAccessFile(file, "r").use { raf ->
            for (n in 0 until chunkCount) {
                if (n in received) continue
                val offset = n.toLong() * chunkBytes
                val length = minOf(chunkBytes.toLong(), size - offset).toInt()
                val buffer = ByteArray(length)
                raf.seek(offset)
                raf.readFully(buffer)
                api.putChunk(serverId, n, buffer)
                update(task.localId) { it.copy(progress = (n + 1f) / chunkCount) }
            }
        }
        api.completeUpload(serverId)
    }

    companion object {
        const val CHUNK_BYTES = 4 * 1024 * 1024
    }
}
