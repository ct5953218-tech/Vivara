@file:OptIn(ExperimentalMaterial3Api::class)

package app.vivara.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.vivara.data.VivaraEvent
import app.vivara.media.FullPhoto
import app.vivara.media.PhotoView
import app.vivara.media.PlayableView
import app.vivara.media.UploadQueue
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import app.vivara.data.AccessRequest
import app.vivara.data.Codes
import app.vivara.data.Memory
import app.vivara.data.MemoryItem
import app.vivara.data.Viewer
import app.vivara.data.VivaraApi
import app.vivara.data.userMessage
import app.vivara.ui.ErrorText
import app.vivara.ui.FutureDatePickerDialog
import app.vivara.ui.QrScanner
import app.vivara.ui.ScreenScaffold
import app.vivara.ui.SectionTitle
import app.vivara.ui.safely
import kotlinx.coroutines.launch

/** The item being edited in the message dialog; id null means a new message. */
private data class ItemDraft(val id: Long?, val text: String, val unlockOn: String?)

@Composable
fun MemoryScreen(
    api: VivaraApi,
    memoryId: Long,
    onBack: () -> Unit,
    onShare: () -> Unit,
    onRequests: () -> Unit,
    uploads: UploadQueue,
    events: SharedFlow<VivaraEvent>,
) {
    var memory by remember { mutableStateOf<Memory?>(null) }
    var reporting by remember { mutableStateOf<Long?>(null) } // -1 = the whole memory
    var fullPhoto by remember { mutableStateOf<Long?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    var draft by remember { mutableStateOf<ItemDraft?>(null) }
    var editingTitle by remember { mutableStateOf<String?>(null) }
    var confirmReveal by remember { mutableStateOf(false) }
    var pickRevealDate by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(memoryId, reload) {
        safely({ error = it.userMessage() }) { memory = api.memory(memoryId) }
    }
    // Refresh when an upload reaches the server, and when the server says media is ready,
    // an item unlocked or the memory was revealed.
    LaunchedEffect(memoryId) {
        uploads.finished.collect { id -> if (id == memoryId) reload++ }
    }
    LaunchedEffect(memoryId) {
        events.collect { e ->
            if (e.payload["memoryId"]?.jsonPrimitive?.longOrNull == memoryId) reload++
        }
    }
    // While something is processing, check again every few seconds (in case push is offline).
    val processing = memory?.items?.any { it.processingState == "processing" } == true
    LaunchedEffect(processing, reload) {
        if (processing) {
            kotlinx.coroutines.delay(5000)
            reload++
        }
    }

    /** Runs a change, then reloads the memory. */
    fun act(block: suspend () -> Unit) {
        error = null
        scope.launch {
            safely({ error = it.userMessage() }) { block() }
            reload++
        }
    }

    val m = memory
    val isOwner = m?.role == "owner"

    ScreenScaffold(
        title = m?.title?.ifBlank { null } ?: "Memory",
        onBack = onBack,
        actions = {
            if (isOwner && m?.state != "deleting") {
                TextButton(onClick = onShare) { Text("Share") }
                TextButton(onClick = onRequests) { Text("Requests") }
            }
            if (m != null && !isOwner) {
                TextButton(onClick = { reporting = -1L }) { Text("Report") }
            }
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier.padding(padding).fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item { ErrorText(error) }
            notice?.let { item { Text(it, color = MaterialTheme.colorScheme.primary) } }
            if (m == null) {
                if (error == null) item { CircularProgressIndicator() }
                return@LazyColumn
            }

            if (m.state == "deleting") {
                item {
                    Text(
                        "This memory will be deleted on ${m.deleteAfter?.take(10) ?: "a date soon"}. Save anything you want to keep.",
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                item { ExportButton(api, memoryId, m.title) }
            }

            if (isOwner) {
                item {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = { editingTitle = m.title }) {
                            Text(if (m.title.isBlank()) "Add a title" else "Edit title")
                        }
                    }
                }
                if (m.state == "preparing") {
                    item {
                        Card(Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text("Being prepared", style = MaterialTheme.typography.titleSmall)
                                Text(
                                    "Friends you share with see \"being prepared\" until you reveal it.",
                                    style = MaterialTheme.typography.bodySmall,
                                )
                                val revealAt = m.revealAt
                                if (revealAt != null) Text("Reveals on ${revealAt.take(10)}")
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(onClick = { confirmReveal = true }) { Text("Reveal now") }
                                    if (revealAt == null) {
                                        OutlinedButton(onClick = { pickRevealDate = true }) { Text("Set reveal date") }
                                    } else {
                                        OutlinedButton(onClick = { act { api.setRevealAt(memoryId, null) } }) { Text("Clear date") }
                                    }
                                }
                            }
                        }
                    }
                } else if (m.state == "revealed") {
                    item { Text("Revealed. Friends you share with can see it.", style = MaterialTheme.typography.bodyMedium) }
                }
                if (m.state != "deleting") {
                    item {
                        Button(onClick = { draft = ItemDraft(null, "", null) }, modifier = Modifier.fillMaxWidth()) {
                            Text("Add a message")
                        }
                    }
                    item { AddMediaRow(memoryId = memoryId, revealed = m.state == "revealed", uploads = uploads) }
                    item { UploadsPanel(memoryId, uploads) }
                    item { ExportButton(api, memoryId, m.title) }
                }
            } else if (m.state == "preparing") {
                item { Text(m.message ?: "This memory is being prepared.", style = MaterialTheme.typography.titleMedium) }
            } else {
                item { Text("From ${m.ownerName}", style = MaterialTheme.typography.bodyMedium) }
            }

            if (m.items.isEmpty() && (isOwner || m.state != "preparing")) {
                item { Text("No messages yet.", style = MaterialTheme.typography.bodyMedium) }
            }
            items(m.items, key = { it.id }) { item ->
                ItemCard(
                    api = api,
                    item = item,
                    isOwner = isOwner && m.state != "deleting",
                    onEdit = { draft = ItemDraft(item.id, item.text.orEmpty(), item.unlockOn) },
                    onDelete = { act { api.deleteItem(item.id) } },
                    onReport = if (isOwner) null else ({ reporting = item.id }),
                    onOpenPhoto = { fullPhoto = item.id },
                )
            }
        }
    }

    draft?.let { current ->
        ItemDialog(
            initial = current,
            revealed = m?.state == "revealed",
            onDismiss = { draft = null },
            onSave = { text, unlockOn ->
                draft = null
                act {
                    if (current.id == null) api.addTextItem(memoryId, text, unlockOn)
                    else api.updateTextItem(current.id, text, unlockOn)
                }
            },
        )
    }

    editingTitle?.let { current ->
        var value by remember { mutableStateOf(current) }
        AlertDialog(
            onDismissRequest = { editingTitle = null },
            title = { Text("Title") },
            text = { OutlinedTextField(value = value, onValueChange = { value = it.take(120) }, singleLine = true) },
            confirmButton = {
                TextButton(onClick = {
                    editingTitle = null
                    act { api.setTitle(memoryId, value.trim()) }
                }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { editingTitle = null }) { Text("Cancel") } },
        )
    }

    if (confirmReveal) {
        AlertDialog(
            onDismissRequest = { confirmReveal = false },
            title = { Text("Reveal this memory?") },
            text = {
                Text(
                    "Friends you share with will see it. Messages locked until a date will be sealed: " +
                        "nobody, including you, can change them afterwards.",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmReveal = false
                    act { api.reveal(memoryId) }
                }) { Text("Reveal") }
            },
            dismissButton = { TextButton(onClick = { confirmReveal = false }) { Text("Cancel") } },
        )
    }

    reporting?.let { target ->
        ReportDialog(
            api = api,
            memoryId = memoryId,
            itemId = target.takeIf { it > 0 },
            onDone = { message ->
                reporting = null
                notice = message
            },
            onDismiss = { reporting = null },
        )
    }

    fullPhoto?.let { id ->
        Dialog(onDismissRequest = { fullPhoto = null }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            FullPhoto(api, id, onClose = { fullPhoto = null })
        }
    }

    if (pickRevealDate) {
        FutureDatePickerDialog(
            onDismiss = { pickRevealDate = false },
            onPicked = { date -> act { api.setRevealAt(memoryId, "${date}T00:00:00Z") } },
        )
    }
}

private fun kindLabel(type: String) = when (type) {
    "photo" -> "photo"
    "video" -> "video"
    "voice" -> "voice note"
    else -> "message"
}

@Composable
private fun ItemCard(
    api: VivaraApi,
    item: MemoryItem,
    isOwner: Boolean,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
    onReport: (() -> Unit)?,
    onOpenPhoto: () -> Unit,
) {
    // A viewer before the unlock date gets only type, sender and date; the owner sees everything.
    val lockedForViewer = item.locked && item.from != null
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (item.hidden) {
                Text("Hidden by Vivara's moderators. Your friends can't see this item.", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }
            if (lockedForViewer) {
                Text("Locked ${kindLabel(item.type)} from ${item.from.orEmpty()}", style = MaterialTheme.typography.titleSmall)
                Text("Opens on ${item.unlockOn.orEmpty()}", style = MaterialTheme.typography.bodySmall)
            } else {
                when {
                    item.type == "text" -> Unit
                    item.processingState == "processing" -> Text("Processing ${kindLabel(item.type)}…", style = MaterialTheme.typography.bodyMedium)
                    item.processingState == "failed" -> Text(
                        "This ${kindLabel(item.type)} couldn't be used: ${item.failureReason ?: "unknown problem"}",
                        color = MaterialTheme.colorScheme.error,
                    )
                    item.type == "photo" -> PhotoView(api, item, onOpenPhoto)
                    else -> PlayableView(api, item)
                }
                if (!item.text.isNullOrBlank()) Text(item.text, style = MaterialTheme.typography.bodyLarge)
                val unlockOn = item.unlockOn
                if (unlockOn != null) {
                    val label = when {
                        item.locked && item.sealed -> "Sealed until $unlockOn"
                        item.locked -> "Locked until $unlockOn"
                        else -> "Opened on $unlockOn"
                    }
                    Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
                }
            }
            if (isOwner && !item.sealed) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (item.type == "text") TextButton(onClick = onEdit) { Text("Edit") }
                    TextButton(onClick = onDelete) { Text("Delete", color = MaterialTheme.colorScheme.error) }
                }
            }
            if (onReport != null && !lockedForViewer) {
                TextButton(onClick = onReport) { Text("Report", style = MaterialTheme.typography.bodySmall) }
            }
        }
    }
}

@Composable
private fun ItemDialog(
    initial: ItemDraft,
    revealed: Boolean,
    onDismiss: () -> Unit,
    onSave: (String, String?) -> Unit,
) {
    var text by remember { mutableStateOf(initial.text) }
    var unlockOn by remember { mutableStateOf(initial.unlockOn) }
    var picking by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (initial.id == null) "New message" else "Edit message") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                val date = unlockOn
                if (date == null) {
                    TextButton(onClick = { picking = true }) { Text("Lock until a date…") }
                } else {
                    Text("Locked until $date")
                    Row {
                        TextButton(onClick = { picking = true }) { Text("Change date") }
                        TextButton(onClick = { unlockOn = null }) { Text("Remove lock") }
                    }
                }
                if (revealed && date != null) {
                    Text(
                        "This memory is revealed, so a locked message is sealed as soon as you save it.",
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(enabled = text.isNotBlank(), onClick = { onSave(text.trim(), unlockOn) }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )

    if (picking) {
        FutureDatePickerDialog(onDismiss = { picking = false }, onPicked = { unlockOn = it })
    }
}

@Composable
fun ShareScreen(
    api: VivaraApi,
    memoryId: Long,
    scannedCid: String,
    onScannedCidUsed: () -> Unit,
    onScanFriend: () -> Unit,
    onBack: () -> Unit,
) {
    var viewers by remember { mutableStateOf<List<Viewer>>(emptyList()) }
    var cid by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var info by remember { mutableStateOf<String?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(memoryId, reload) {
        safely({ error = it.userMessage() }) { viewers = api.shares(memoryId).viewers }
    }
    LaunchedEffect(scannedCid) {
        if (scannedCid.isNotEmpty()) {
            cid = scannedCid
            onScannedCidUsed()
        }
    }

    ScreenScaffold(title = "Share", onBack = onBack) { padding ->
        LazyColumn(
            modifier = Modifier.padding(padding).fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item { SectionTitle("Add a friend") }
            item {
                OutlinedTextField(
                    value = Codes.groupCid(cid),
                    onValueChange = { cid = Codes.normalizeCid(it) },
                    label = { Text("Friend's CID") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            item {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(enabled = cid.isNotEmpty(), onClick = {
                        error = null
                        info = null
                        scope.launch {
                            val done = safely({ error = it.userMessage() }) { api.share(memoryId, cid) }
                            if (done != null) {
                                info = "Shared."
                                cid = ""
                                reload++
                            }
                        }
                    }) { Text("Share") }
                    OutlinedButton(onClick = onScanFriend) { Text("Scan friend's QR") }
                }
            }
            item { ErrorText(error) }
            info?.let { message -> item { Text(message) } }
            item { SectionTitle("Shared with") }
            if (viewers.isEmpty()) item { Text("Nobody yet.", style = MaterialTheme.typography.bodyMedium) }
            items(viewers, key = { it.cid }) { viewer ->
                Card(Modifier.fillMaxWidth()) {
                    Row(Modifier.padding(16.dp).fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Column(Modifier.weight(1f)) {
                            Text(viewer.displayName.ifBlank { "Vivara user" }, style = MaterialTheme.typography.titleSmall)
                            Text(viewer.cidMasked, style = MaterialTheme.typography.bodySmall)
                        }
                        TextButton(onClick = {
                            scope.launch {
                                safely({ error = it.userMessage() }) { api.unshare(memoryId, viewer.cid) }
                                reload++
                            }
                        }) { Text("Remove", color = MaterialTheme.colorScheme.error) }
                    }
                }
            }
        }
    }
}

/** Scans a friend's "My QR" and hands back their CID. */
@Composable
fun ScanFriendScreen(onBack: () -> Unit, onCid: (String) -> Unit) {
    var hint by remember { mutableStateOf<String?>(null) }
    ScreenScaffold(title = "Scan friend's QR", onBack = onBack) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            QrScanner(Modifier.weight(1f).fillMaxWidth()) { text ->
                val cid = Codes.cidFromQr(text)
                if (cid != null) {
                    onCid(cid)
                    true
                } else {
                    hint = "That isn't a Vivara My QR. Ask your friend to open My QR in their app."
                    false
                }
            }
            Column(Modifier.padding(16.dp)) { ErrorText(hint) }
        }
    }
}

@Composable
fun RequestsScreen(api: VivaraApi, memoryId: Long, onBack: () -> Unit) {
    var requests by remember { mutableStateOf<List<AccessRequest>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var loaded by remember { mutableStateOf(false) }
    var reload by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(memoryId, reload) {
        safely({ error = it.userMessage() }) { requests = api.accessRequests(memoryId).requests }
        loaded = true
    }

    fun decide(id: Long, action: String) {
        scope.launch {
            safely({ error = it.userMessage() }) { api.decide(id, action) }
            reload++
        }
    }

    ScreenScaffold(title = "Access requests", onBack = onBack) { padding ->
        LazyColumn(
            modifier = Modifier.padding(padding).fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item { ErrorText(error) }
            if (loaded && requests.isEmpty()) item { Text("No one is waiting for access.") }
            items(requests, key = { it.id }) { request ->
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(request.displayName.ifBlank { "Vivara user" }, style = MaterialTheme.typography.titleSmall)
                        Text(request.cidMasked, style = MaterialTheme.typography.bodySmall)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = { decide(request.id, "approve") }) { Text("Approve") }
                            OutlinedButton(onClick = { decide(request.id, "decline") }) { Text("Decline") }
                            TextButton(onClick = { decide(request.id, "block") }) {
                                Text("Block", color = MaterialTheme.colorScheme.error)
                            }
                        }
                    }
                }
            }
        }
    }
}
