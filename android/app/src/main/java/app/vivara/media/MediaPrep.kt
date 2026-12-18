package app.vivara.media

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import androidx.media3.common.MediaItem
import androidx.annotation.OptIn
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** A problem the person can fix (too long, too large); the message is shown as is. */
class MediaTooLarge(message: String) : Exception(message)

/** A file ready to upload. It lives in the app's cache and is deleted after upload. */
data class PreparedMedia(val file: File, val mimeType: String, val type: String)

/**
 * Shrinks media on the phone before upload, as agreed: photos to at most 2,500 px,
 * videos to 720p H.264/AAC (at most 3 minutes), voice already recorded as AAC.
 * The server checks and processes everything again; this only saves upload time and data.
 */
@OptIn(markerClass = [UnstableApi::class]) // Media3 Transformer and Presentation are marked unstable
object MediaPrep {
    const val PHOTO_MAX_PX = 2500
    const val PHOTO_MAX_BYTES = 5L * 1024 * 1024
    const val VIDEO_MAX_SECONDS = 180
    const val VIDEO_MAX_BYTES = 80L * 1024 * 1024
    const val VOICE_MAX_SECONDS = 300

    private fun cacheFile(context: Context, ext: String): File {
        val dir = File(context.cacheDir, "uploads").apply { mkdirs() }
        return File(dir, "${UUID.randomUUID()}.$ext")
    }

    suspend fun photo(context: Context, uri: Uri): PreparedMedia = withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0) throw MediaTooLarge("This photo can't be opened.")

        // Decode at a power-of-two size just above the limit, then scale exactly.
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= PHOTO_MAX_PX) sample *= 2
        val decoded = resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
        } ?: throw MediaTooLarge("This photo can't be opened.")

        val rotation = resolver.openInputStream(uri)?.use { stream ->
            when (ExifInterface(stream).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
        } ?: 0f

        val longSide = maxOf(decoded.width, decoded.height)
        val scale = if (longSide > PHOTO_MAX_PX) PHOTO_MAX_PX.toFloat() / longSide else 1f
        val matrix = Matrix().apply {
            postScale(scale, scale)
            postRotate(rotation)
        }
        val bitmap = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
        if (bitmap !== decoded) decoded.recycle()

        // Re-encoding drops all metadata, including location.
        val out = cacheFile(context, "jpg")
        var quality = 88
        while (true) {
            FileOutputStream(out).use { bitmap.compress(Bitmap.CompressFormat.JPEG, quality, it) }
            if (out.length() <= PHOTO_MAX_BYTES || quality <= 50) break
            quality -= 10
        }
        bitmap.recycle()
        if (out.length() > PHOTO_MAX_BYTES) {
            out.delete()
            throw MediaTooLarge("This photo is too large even after shrinking.")
        }
        PreparedMedia(out, "image/jpeg", "photo")
    }

    /** Duration in seconds, or null if the file can't be read. */
    fun durationSeconds(context: Context, uri: Uri): Double? = runCatching {
        MediaMetadataRetriever().run {
            setDataSource(context, uri)
            val ms = extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
            release()
            ms?.div(1000.0)
        }
    }.getOrNull()

    suspend fun video(context: Context, uri: Uri, onProgress: (String) -> Unit = {}): PreparedMedia {
        val seconds = durationSeconds(context, uri) ?: throw MediaTooLarge("This video can't be opened.")
        if (seconds > VIDEO_MAX_SECONDS + 1) {
            throw MediaTooLarge("Videos can be at most ${VIDEO_MAX_SECONDS / 60} minutes. Trim it first.")
        }
        onProgress("Compressing video…")
        val out = cacheFile(context, "mp4")
        // Transformer must be driven from a thread with a Looper: the main thread.
        withContext(Dispatchers.Main) {
            suspendCancellableCoroutine { cont ->
                val transformer = Transformer.Builder(context)
                    .setVideoMimeType(MimeTypes.VIDEO_H264)
                    .setAudioMimeType(MimeTypes.AUDIO_AAC)
                    .addListener(object : Transformer.Listener {
                        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                            cont.resume(Unit)
                        }

                        override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                            cont.resumeWithException(MediaTooLarge("This video couldn't be compressed."))
                        }
                    })
                    .build()
                val item = EditedMediaItem.Builder(MediaItem.fromUri(uri))
                    .setEffects(Effects(listOf(), listOf(presentationFor720(context, uri))))
                    .build()
                transformer.start(item, out.absolutePath)
                cont.invokeOnCancellation { transformer.cancel() }
            }
        }
        if (out.length() > VIDEO_MAX_BYTES) {
            out.delete()
            throw MediaTooLarge("This video is still larger than ${VIDEO_MAX_BYTES / 1024 / 1024} MB after compressing. Try a shorter clip.")
        }
        return PreparedMedia(out, "video/mp4", "video")
    }

    /** 720 on the short side, keeping the shape: 1280x720 for landscape, 720x1280 for portrait. */
    private fun presentationFor720(context: Context, uri: Uri): Presentation {
        var width = 0
        var height = 0
        runCatching {
            MediaMetadataRetriever().run {
                setDataSource(context, uri)
                width = extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
                height = extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
                val rotation = extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
                if (rotation == 90 || rotation == 270) width = height.also { height = width }
                release()
            }
        }
        if (width <= 0 || height <= 0 || width >= height) return Presentation.createForHeight(minOf(720, height.takeIf { it > 0 } ?: 720))
        val targetWidth = minOf(720, width)
        val targetHeight = ((targetWidth.toLong() * height / width) / 2 * 2).toInt()
        return Presentation.createForWidthAndHeight(targetWidth, targetHeight, Presentation.LAYOUT_SCALE_TO_FIT)
    }

    /** Voice notes are recorded straight to AAC in an .m4a file (see VoiceRecorder). */
    fun voice(file: File): PreparedMedia = PreparedMedia(file, "audio/mp4", "voice")

    fun newVoiceFile(context: Context): File = cacheFile(context, "m4a")

    /** Leftovers from uploads that never finished (the app was closed). */
    fun clearCache(context: Context, keep: Set<String>) {
        File(context.cacheDir, "uploads").listFiles()?.forEach { if (it.absolutePath !in keep) it.delete() }
    }
}
