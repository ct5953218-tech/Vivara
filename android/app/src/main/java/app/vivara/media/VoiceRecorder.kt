package app.vivara.media

import android.content.Context
import android.media.MediaRecorder
import android.os.Build
import java.io.File

/** Records a voice note as AAC 64 kbps in an .m4a file, stopping at 5 minutes. */
class VoiceRecorder(private val context: Context) {
    private var recorder: MediaRecorder? = null
    var file: File? = null
        private set
    private var startedAt = 0L

    val isRecording: Boolean get() = recorder != null

    fun start(onLimitReached: () -> Unit) {
        val out = MediaPrep.newVoiceFile(context)
        val r = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else @Suppress("DEPRECATION") MediaRecorder()
        r.setAudioSource(MediaRecorder.AudioSource.MIC)
        r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
        r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
        r.setAudioEncodingBitRate(64_000)
        r.setAudioSamplingRate(44_100)
        r.setMaxDuration(MediaPrep.VOICE_MAX_SECONDS * 1000)
        r.setOnInfoListener { _, what, _ ->
            if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) onLimitReached()
        }
        r.setOutputFile(out.absolutePath)
        r.prepare()
        r.start()
        recorder = r
        file = out
        startedAt = System.currentTimeMillis()
    }

    fun elapsedSeconds(): Int = if (recorder == null) 0 else ((System.currentTimeMillis() - startedAt) / 1000).toInt()

    /** Returns the finished file, or null if the recording was too short to keep. */
    fun stop(): File? {
        val r = recorder ?: return null
        recorder = null
        val ok = runCatching { r.stop() }.isSuccess
        r.release()
        val out = file
        if (!ok || out == null || out.length() == 0L) {
            out?.delete()
            return null
        }
        return out
    }

    fun cancel() {
        stop()?.delete()
        file = null
    }
}
