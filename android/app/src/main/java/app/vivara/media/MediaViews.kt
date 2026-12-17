package app.vivara.media

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import app.vivara.data.MemoryItem
import app.vivara.data.VivaraApi
import app.vivara.data.userMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Request

/** Downloads an image into memory only (memories are never stored on the phone) and decodes it near the target size. */
private suspend fun loadBitmap(api: VivaraApi, url: String, maxPx: Int): Bitmap = withContext(Dispatchers.IO) {
    api.http.newCall(Request.Builder().url(url).build()).execute().use { res ->
        if (!res.isSuccessful) throw IllegalStateException("Image unavailable (${res.code})")
        val bytes = res.body!!.bytes()
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxPx) sample *= 2
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: throw IllegalStateException("Image can't be shown")
    }
}

@Composable
private fun Placeholder(text: String?, modifier: Modifier) {
    Box(modifier.background(MaterialTheme.colorScheme.surfaceVariant), contentAlignment = Alignment.Center) {
        if (text == null) CircularProgressIndicator() else Text(text, style = MaterialTheme.typography.bodySmall)
    }
}

/** A photo item; tap to see it full size. */
@Composable
fun PhotoView(api: VivaraApi, item: MemoryItem, onOpen: () -> Unit) {
    var bitmap by remember(item.id) { mutableStateOf<Bitmap?>(null) }
    var error by remember(item.id) { mutableStateOf<String?>(null) }
    LaunchedEffect(item.id) {
        try {
            val links = api.mediaLinks(item.id)
            bitmap = loadBitmap(api, api.absolute(links.main), 1600)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.userMessage()
        }
    }
    val b = bitmap
    if (b == null) {
        Placeholder(error, Modifier.fillMaxWidth().height(220.dp))
    } else {
        Image(
            bitmap = b.asImageBitmap(),
            contentDescription = "Photo",
            contentScale = ContentScale.Fit,
            modifier = Modifier.fillMaxWidth().aspectRatio(b.width.toFloat() / b.height).clickable { onOpen() },
        )
    }
}

/** Full-screen photo at full resolution. */
@Composable
fun FullPhoto(api: VivaraApi, itemId: Long, onClose: () -> Unit) {
    var bitmap by remember(itemId) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(itemId) {
        runCatching { bitmap = loadBitmap(api, api.absolute(api.mediaLinks(itemId).main), 2500) }
    }
    Box(Modifier.background(Color.Black).clickable { onClose() }, contentAlignment = Alignment.Center) {
        val b = bitmap
        if (b == null) CircularProgressIndicator() else Image(b.asImageBitmap(), "Photo", Modifier.fillMaxWidth(), contentScale = ContentScale.Fit)
    }
}

/**
 * Video or voice note: shows the thumbnail (video) until tapped, then streams with
 * ExoPlayer. The link is fetched on tap because links expire after 15 minutes.
 */
@Composable
fun PlayableView(api: VivaraApi, item: MemoryItem) {
    val context = LocalContext.current
    var thumb by remember(item.id) { mutableStateOf<Bitmap?>(null) }
    var url by remember(item.id) { mutableStateOf<String?>(null) }
    var error by remember(item.id) { mutableStateOf<String?>(null) }
    var wantPlay by remember(item.id) { mutableStateOf(false) }
    val isVideo = item.type == "video"

    LaunchedEffect(item.id) {
        if (isVideo && item.hasThumb) {
            runCatching { api.mediaLinks(item.id).thumb?.let { thumb = loadBitmap(api, api.absolute(it), 800) } }
        }
    }
    LaunchedEffect(wantPlay) {
        if (wantPlay && url == null) {
            try {
                url = api.absolute(api.mediaLinks(item.id).main)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.userMessage()
                wantPlay = false
            }
        }
    }

    val playUrl = url
    if (playUrl == null) {
        val length = item.durationSeconds?.let { s -> "%d:%02d".format(s.toInt() / 60, s.toInt() % 60) } ?: ""
        val label = error ?: if (isVideo) "▶  Play video  $length" else "▶  Play voice note  $length"
        Box(
            Modifier.fillMaxWidth().height(if (isVideo) 200.dp else 56.dp)
                .background(MaterialTheme.colorScheme.surfaceVariant)
                .clickable { wantPlay = true },
            contentAlignment = Alignment.Center,
        ) {
            thumb?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxWidth(), contentScale = ContentScale.Crop) }
            Text(if (wantPlay) "Loading…" else label, color = if (thumb != null) Color.White else Color.Unspecified)
        }
        return
    }

    val player = remember(playUrl) {
        ExoPlayer.Builder(context).build().apply {
            setMediaItem(MediaItem.fromUri(playUrl))
            prepare()
            playWhenReady = true
        }
    }
    DisposableEffect(player) { onDispose { player.release() } }
    AndroidView(
        factory = { ctx -> PlayerView(ctx).apply { this.player = player } },
        modifier = Modifier.fillMaxWidth().height(if (isVideo) 240.dp else 80.dp),
    )
}
