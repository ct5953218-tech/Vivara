@file:OptIn(ExperimentalMaterial3Api::class)

package app.vivara.ui.screens

import android.Manifest
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Environment
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import app.vivara.BuildConfig
import app.vivara.data.AppVersion
import app.vivara.data.StoreItem
import app.vivara.data.VivaraApi
import app.vivara.data.userMessage
import app.vivara.media.MediaPrep
import app.vivara.media.PreparedMedia
import app.vivara.media.UploadQueue
import app.vivara.media.VoiceRecorder
import app.vivara.ui.ErrorText
import app.vivara.ui.FutureDatePickerDialog
import app.vivara.ui.ScreenScaffold
import app.vivara.ui.SectionTitle
import app.vivara.ui.safely
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File

/** What the owner chose to add, before the optional caption and lock date. */
private data class PendingMedia(val media: PreparedMedia)

/**
 * Buttons to add a photo, video or voice note. The file is shrunk on the phone, then the
 * owner can add a caption and a lock date before it joins the upload queue.
 */
@Composable
fun AddMediaRow(memoryId: Long, revealed: Boolean, uploads: UploadQueue) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var pending by remember { mutableStateOf<PendingMedia?>(null) }
    var recording by remember { mutableStateOf(false) }
    var captureUri by remember { mutableStateOf<Uri?>(null) }

    fun prepare(kind: String, uri: Uri) {
        error = null
        busy = if (kind == "video") "Compressing video…" else "Preparing photo…"
        scope.launch {
            val media = safely({ error = it.userMessage() }) {
                if (kind == "video") MediaPrep.video(context, uri) else MediaPrep.photo(context, uri)
            }
            busy = null
            if (media != null) pending = PendingMedia(media)
        }
    }

    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> uri?.let { prepare("photo", it) } }
    val pickVideo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> uri?.let { prepare("video", it) } }
    val takePhoto = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok -> if (ok) captureUri?.let { prepare("photo", it) } }
    val recordVideo = rememberLauncherForActivityResult(ActivityResultContracts.CaptureVideo()) { ok -> if (ok) captureUri?.let { prepare("video", it) } }
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) recording = true else error = "Vivara needs the microphone to record a voice note."
    }

    fun newCaptureUri(ext: String): Uri {
        val dir = File(context.cacheDir, "camera").apply { mkdirs() }
        val file = File(dir, "capture-${System.currentTimeMillis()}.$ext")
        return FileProvider.getUriForFile(context, "${BuildConfig.APPLICATION_ID}.files", file).also { captureUri = it }
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(enabled = busy == null, onClick = {
                pickPhoto.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            }) { Text("Photo") }
            OutlinedButton(enabled = busy == null, onClick = {
                pickVideo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly))
            }) { Text("Video") }
            OutlinedButton(enabled = busy == null, onClick = {
                if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    recording = true
                } else {
                    askMic.launch(Manifest.permission.RECORD_AUDIO)
                }
            }) { Text("Voice") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(enabled = busy == null, onClick = { takePhoto.launch(newCaptureUri("jpg")) }) { Text("Take a photo") }
            TextButton(enabled = busy == null, onClick = { recordVideo.launch(newCaptureUri("mp4")) }) { Text("Record a video") }
        }
        busy?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        ErrorText(error)
    }

    if (recording) {
        VoiceRecordDialog(
            onDismiss = { recording = false },
            onRecorded = { file ->
                recording = false
                pending = PendingMedia(MediaPrep.voice(file))
            },
        )
    }

    pending?.let { p ->
        MediaDetailsDialog(
            media = p.media,
            revealed = revealed,
            onDismiss = {
                p.media.file.delete()
                pending = null
            },
            onSend = { caption, unlockOn ->
                uploads.add(memoryId, p.media, unlockOn, caption)
                pending = null
            },
        )
    }
}

@Composable
private fun MediaDetailsDialog(media: PreparedMedia, revealed: Boolean, onDismiss: () -> Unit, onSend: (String?, String?) -> Unit) {
    var caption by remember { mutableStateOf("") }
    var unlockOn by remember { mutableStateOf<String?>(null) }
    var picking by remember { mutableStateOf(false) }
    val label = when (media.type) { "photo" -> "photo"; "video" -> "video"; else -> "voice note" }
    val sizeMb = "%.1f".format(media.file.length() / 1024.0 / 1024.0)

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Add this $label") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Ready to upload ($sizeMb MB).", style = MaterialTheme.typography.bodySmall)
                OutlinedTextField(value = caption, onValueChange = { caption = it.take(2000) }, label = { Text("Caption (optional)") }, modifier = Modifier.fillMaxWidth())
                val date = unlockOn
                if (date == null) {
                    TextButton(onClick = { picking = true }) { Text("Lock until a date…") }
                } else {
                    Text("Locked until $date")
                    TextButton(onClick = { unlockOn = null }) { Text("Remove lock") }
                    if (revealed) Text("The memory is revealed, so this will be sealed once uploaded.", style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = { TextButton(onClick = { onSend(caption.trim().ifBlank { null }, unlockOn) }) { Text("Upload") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
    if (picking) FutureDatePickerDialog(onDismiss = { picking = false }, onPicked = { unlockOn = it })
}

@Composable
private fun VoiceRecordDialog(onDismiss: () -> Unit, onRecorded: (File) -> Unit) {
    val context = LocalContext.current
    val recorder = remember { VoiceRecorder(context) }
    var seconds by remember { mutableIntStateOf(0) }
    var running by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun finish() {
        running = false
        val file = recorder.stop()
        if (file != null) onRecorded(file) else error = "The recording was too short."
    }

    DisposableEffect(Unit) { onDispose { if (recorder.isRecording) recorder.cancel() } }
    LaunchedEffect(running) {
        while (running) {
            seconds = recorder.elapsedSeconds()
            delay(250)
        }
    }

    AlertDialog(
        onDismissRequest = {},
        title = { Text("Voice note") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("%d:%02d / 5:00".format(seconds / 60, seconds % 60), style = MaterialTheme.typography.headlineMedium)
                Text(if (running) "Recording…" else "Tap Record to start.", style = MaterialTheme.typography.bodySmall)
                ErrorText(error)
            }
        },
        confirmButton = {
            if (running) {
                TextButton(onClick = { finish() }) { Text("Stop") }
            } else {
                TextButton(onClick = {
                    error = null
                    runCatching { recorder.start(onLimitReached = { finish() }) }
                        .onSuccess { running = true }
                        .onFailure { error = "The microphone can't be used right now." }
                }) { Text("Record") }
            }
        },
        dismissButton = {
            TextButton(onClick = {
                recorder.cancel()
                onDismiss()
            }) { Text("Cancel") }
        },
    )
}

/** Uploads in progress for one memory, with retry for failed ones. */
@Composable
fun UploadsPanel(memoryId: Long, uploads: UploadQueue) {
    val tasks by uploads.tasks.collectAsState()
    val mine = tasks.filter { it.memoryId == memoryId }
    if (mine.isEmpty()) return
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            SectionTitle("Uploads")
            mine.forEach { t ->
                val name = when (t.type) { "photo" -> "Photo"; "video" -> "Video"; else -> "Voice note" }
                val status = when (t.state) {
                    "waiting" -> "Waiting"
                    "uploading" -> "Uploading ${(t.progress * 100).toInt()}%"
                    "retrying" -> t.error ?: "Retrying"
                    "done" -> "Uploaded. Processing on the server…"
                    else -> t.error ?: "Failed"
                }
                Text("$name · $status", style = MaterialTheme.typography.bodyMedium)
                if (t.state == "uploading" || t.state == "retrying") LinearProgressIndicator(progress = { t.progress }, modifier = Modifier.fillMaxWidth())
                if (t.state == "failed") {
                    Row {
                        TextButton(onClick = { uploads.retry(t.localId) }) { Text("Try again") }
                        TextButton(onClick = { uploads.dismiss(t.localId) }) { Text("Remove") }
                    }
                }
            }
        }
    }
}

/** Builds a ZIP of everything unlocked and downloads it to the phone's Downloads folder. */
@Composable
fun ExportButton(api: VivaraApi, memoryId: Long, title: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf<String?>(null) }
    var running by remember { mutableStateOf(false) }

    OutlinedButton(enabled = !running, modifier = Modifier.fillMaxWidth(), onClick = {
        running = true
        status = "Preparing your copy…"
        scope.launch {
            safely({ status = it.userMessage() }) {
                val start = api.startExport(memoryId)
                repeat(200) {
                    val s = api.exportStatus(start.id)
                    val link = s.download
                    when {
                        s.status == "ready" && link != null -> {
                            download(context, api.absolute(link), title)
                            status = "Downloading to your Downloads folder."
                            return@safely
                        }
                        s.status == "failed" -> {
                            status = "The copy couldn't be made. Please try again later."
                            return@safely
                        }
                    }
                    delay(3000)
                }
                status = "This is taking longer than usual. You'll get a notification when it's ready."
            }
            running = false
        }
    }) { Text("Save a copy to this phone (ZIP)") }
    status?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
}

private fun download(context: Context, url: String, title: String) {
    val safe = title.ifBlank { "Vivara memory" }.replace(Regex("[^A-Za-z0-9 _-]"), "").trim().ifBlank { "Vivara memory" }
    val request = DownloadManager.Request(Uri.parse(url))
        .setTitle("$safe.zip")
        .setDescription("Vivara memory")
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "$safe.zip")
    context.getSystemService(DownloadManager::class.java).enqueue(request)
}

/** Report a memory or one item to the moderators. */
@Composable
fun ReportDialog(api: VivaraApi, memoryId: Long, itemId: Long?, onDone: (String) -> Unit, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    var reason by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (itemId == null) "Report this memory" else "Report this item") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Tell us what is wrong. Vivara's moderators will look at it.", style = MaterialTheme.typography.bodySmall)
                OutlinedTextField(value = reason, onValueChange = { reason = it.take(1000) }, minLines = 3, modifier = Modifier.fillMaxWidth())
                ErrorText(error)
            }
        },
        confirmButton = {
            TextButton(enabled = reason.trim().length >= 3, onClick = {
                scope.launch {
                    val ok = safely({ error = it.userMessage() }) { api.report(memoryId, itemId, reason.trim()) }
                    if (ok != null) onDone("Thank you. Your report was sent.")
                }
            }) { Text("Send report") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

/** Premium themes, fonts, effects and music. Payment is a mock until the network's payment system is connected. */
@Composable
fun StoreScreen(api: VivaraApi, onBack: () -> Unit) {
    var items by remember { mutableStateOf<List<StoreItem>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var info by remember { mutableStateOf<String?>(null) }
    var buying by remember { mutableStateOf<StoreItem?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(reload) { safely({ error = it.userMessage() }) { items = api.storeItems().items } }

    ScreenScaffold(title = "Store", onBack = onBack) { padding ->
        LazyColumn(Modifier.padding(padding).fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item { ErrorText(error) }
            info?.let { item { Text(it) } }
            val list = items
            if (list != null && list.isEmpty()) item { Text("Nothing in the store yet.") }
            list?.groupBy { it.type }?.forEach { (type, group) ->
                item { SectionTitle(type.replaceFirstChar { it.uppercase() } + "s") }
                items(group, key = { it.id }) { item ->
                    Card(Modifier.fillMaxWidth()) {
                        Row(Modifier.padding(16.dp).fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Column(Modifier.weight(1f)) {
                                Text(item.name, style = MaterialTheme.typography.titleSmall)
                                if (item.description.isNotBlank()) Text(item.description, style = MaterialTheme.typography.bodySmall)
                            }
                            when {
                                item.owned -> Text("Owned", color = MaterialTheme.colorScheme.primary)
                                else -> Button(onClick = { buying = item }) { Text(price(item.price)) }
                            }
                        }
                    }
                }
            }
        }
    }

    buying?.let { item ->
        AlertDialog(
            onDismissRequest = { buying = null },
            title = { Text("Buy ${item.name}?") },
            text = { Text("${price(item.price)} will be charged to your account.") },
            confirmButton = {
                TextButton(onClick = {
                    buying = null
                    scope.launch {
                        val ok = safely({ error = it.userMessage() }) { api.buy(item.id) }
                        if (ok != null) info = "${item.name} is yours."
                        reload++
                    }
                }) { Text("Buy") }
            },
            dismissButton = { TextButton(onClick = { buying = null }) { Text("Cancel") } },
        )
    }
}

/** Prices are in the smallest currency unit; the currency is not decided yet. */
private fun price(amount: Int): String = if (amount == 0) "Free" else "%,d".format(amount)

/** Shows the update prompt when the server says a newer version exists (blocking when required). */
@Composable
fun UpdatePrompt(api: VivaraApi) {
    val context = LocalContext.current
    var version by remember { mutableStateOf<AppVersion?>(null) }
    var dismissed by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { runCatching { version = api.appVersion(BuildConfig.VERSION_NAME) } }
    val v = version ?: return
    val required = v.updateRequired == true
    if (dismissed || !(required || v.updateAvailable == true)) return

    AlertDialog(
        onDismissRequest = { if (!required) dismissed = true },
        title = { Text(if (required) "Update needed" else "Update available") },
        text = {
            Text(
                (v.message.ifBlank { "A new version of Vivara is available." }) +
                    "\n\nYour version: ${BuildConfig.VERSION_NAME}. Latest: ${v.latest}." +
                    if (required) "\nThis version can no longer be used." else "",
            )
        },
        confirmButton = {
            TextButton(onClick = {
                runCatching {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(BuildConfig.APP_STORE_URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            }) { Text("Open app store") }
        },
        dismissButton = { if (!required) TextButton(onClick = { dismissed = true }) { Text("Later") } },
    )
}
