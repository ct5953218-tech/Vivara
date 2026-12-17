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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import app.vivara.data.ApiException
import app.vivara.data.Codes
import app.vivara.data.GiftResolve
import app.vivara.data.OwnedGift
import app.vivara.data.SessionStore
import app.vivara.data.SharedMemory
import app.vivara.data.VivaraApi
import app.vivara.data.userMessage
import app.vivara.ui.ErrorText
import app.vivara.ui.InfoCard
import app.vivara.ui.QrScanner
import app.vivara.ui.ScreenScaffold
import app.vivara.ui.SectionTitle
import app.vivara.ui.memoryStateLabel
import app.vivara.ui.safely
import kotlinx.coroutines.launch

@Composable
fun HomeScreen(
    api: VivaraApi,
    store: SessionStore,
    onScan: () -> Unit,
    onOpenMemory: (Long) -> Unit,
    onMyQr: () -> Unit,
    onSettings: () -> Unit,
    onStore: () -> Unit,
    onSignedOut: () -> Unit,
) {
    var gifts by remember { mutableStateOf<List<OwnedGift>>(emptyList()) }
    var shared by remember { mutableStateOf<List<SharedMemory>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        safely({ failure ->
            if (store.isSignedIn) {
                error = failure.userMessage()
            } else {
                onSignedOut()
            }
            Unit
        }) {
            gifts = api.myGifts().gifts
            shared = api.sharedWithMe().memories
            error = null
        }
        loading = false
    }

    ScreenScaffold(
        title = "Vivara",
        onBack = null,
        actions = {
            TextButton(onClick = onStore) { Text("Store") }
            TextButton(onClick = onMyQr) { Text("My QR") }
            IconButton(onClick = onSettings) { Icon(Icons.Filled.Settings, contentDescription = "Settings") }
        },
    ) { padding ->
        LazyColumn(
            modifier = Modifier.padding(padding).fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                Button(onClick = onScan, modifier = Modifier.fillMaxWidth()) { Text("Scan a gift") }
            }
            if (loading) item { CircularProgressIndicator() }
            item { ErrorText(error) }

            item { SectionTitle("My gifts") }
            if (!loading && gifts.isEmpty()) {
                item { Text("No gifts yet. Scan a new gift to activate it.", style = MaterialTheme.typography.bodyMedium) }
            }
            items(gifts, key = { it.code }) { gift ->
                InfoCard(
                    title = gift.title?.ifBlank { null } ?: "${gift.product} · ${gift.theme}",
                    subtitle = memoryStateLabel(gift.memoryState),
                    onClick = gift.memoryId?.let { id -> { onOpenMemory(id) } },
                )
            }

            item { SectionTitle("Shared with me") }
            if (!loading && shared.isEmpty()) {
                item { Text("Nothing shared with you yet.", style = MaterialTheme.typography.bodyMedium) }
            }
            items(shared, key = { it.id }) { memory ->
                InfoCard(
                    title = memory.title.ifBlank { "A memory from ${memory.ownerName}" },
                    subtitle = "From ${memory.ownerName} · ${memoryStateLabel(memory.state)}",
                    onClick = { onOpenMemory(memory.id) },
                )
            }
        }
    }
}

/** Camera scan or typed backup code for a gift. */
@Composable
fun ScanGiftScreen(onBack: () -> Unit, onGiftCode: (String) -> Unit) {
    var typed by remember { mutableStateOf("") }
    var hint by remember { mutableStateOf<String?>(null) }

    ScreenScaffold(title = "Scan a gift", onBack = onBack) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            QrScanner(Modifier.weight(1f).fillMaxWidth()) { text ->
                when {
                    Codes.looksLikeGiftCode(text) -> {
                        onGiftCode(Codes.normalize(text))
                        true
                    }
                    Codes.cidFromQr(text) != null -> {
                        hint = "This is a person's My QR, not a gift code."
                        false
                    }
                    else -> {
                        hint = "This QR code is not a Vivara gift."
                        false
                    }
                }
            }
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                ErrorText(hint)
                Text("Code won't scan? Type the code printed next to it.", style = MaterialTheme.typography.bodyMedium)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = typed,
                        onValueChange = { typed = it.uppercase() },
                        placeholder = { Text("A7K3-M9Q2-XVT4-HP8R") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                        modifier = Modifier.weight(1f),
                    )
                    Button(onClick = {
                        if (Codes.looksLikeGiftCode(typed)) {
                            onGiftCode(Codes.normalize(typed))
                        } else {
                            hint = "Please check the code: it has 16 letters and digits."
                        }
                    }) { Text("Open") }
                }
            }
        }
    }
}

/** What happens after a gift is scanned: activate, ask for access, or open the memory. */
@Composable
fun GiftScreen(api: VivaraApi, code: String, onBack: () -> Unit, onOpenMemory: (Long) -> Unit) {
    var gift by remember { mutableStateOf<GiftResolve?>(null) }
    var notGenuine by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var activation by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(code) {
        safely({ failure ->
            if (failure is ApiException && failure.code == "not_genuine") {
                notGenuine = true
            } else {
                error = failure.userMessage()
            }
            Unit
        }) {
            val result = api.resolveGift(code)
            val memoryId = result.memoryId
            if ((result.status == "owner" || result.status == "viewer") && memoryId != null) {
                onOpenMemory(memoryId)
            } else {
                gift = result
            }
        }
    }

    ScreenScaffold(title = "Gift", onBack = onBack) { padding ->
        Column(
            Modifier.padding(padding).padding(24.dp).fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(Codes.formatGiftCode(code), style = MaterialTheme.typography.bodyMedium)
            if (notGenuine) {
                Text("Not a genuine Vivara gift", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.error)
                Text("This code was not made by Vivara. If you bought this gift in a shop, please tell the shop.")
            }
            val g = gift
            if (g == null && !notGenuine && error == null) CircularProgressIndicator()
            if (g != null) {
                Text("Genuine Vivara · ${g.product} · ${g.theme}", style = MaterialTheme.typography.titleMedium)
                when (g.status) {
                    "not_activated" -> {
                        Text("Enter the activation code from inside the package to make this gift yours.")
                        OutlinedTextField(
                            value = activation,
                            onValueChange = { activation = it.uppercase() },
                            label = { Text("Activation code") },
                            placeholder = { Text("H4PR-9WDK") },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Button(
                            enabled = !busy && Codes.looksLikeActivationCode(activation),
                            modifier = Modifier.fillMaxWidth(),
                            onClick = {
                                busy = true
                                error = null
                                scope.launch {
                                    val result = safely({ error = it.userMessage() }) { api.activate(code, activation) }
                                    busy = false
                                    if (result != null) onOpenMemory(result.memoryId)
                                }
                            },
                        ) { Text(if (busy) "Activating…" else "Activate") }
                    }
                    "no_access" -> {
                        Text("This memory is private.", style = MaterialTheme.typography.titleMedium)
                        when (g.accessRequest) {
                            "pending" -> Text("You asked for access. The owner will decide.")
                            "blocked" -> Text("The owner does not accept requests from you.")
                            else -> {
                                Text("You can ask the owner to share it with you.")
                                val memoryId = g.memoryId
                                Button(enabled = !busy && memoryId != null, onClick = {
                                    if (memoryId != null) {
                                        busy = true
                                        scope.launch {
                                            val sent = safely({ error = it.userMessage() }) { api.askForAccess(memoryId) }
                                            busy = false
                                            if (sent != null) gift = g.copy(accessRequest = "pending")
                                        }
                                    }
                                }) { Text("Ask for access") }
                            }
                        }
                    }
                    "cancelled" -> Text("This gift's code has been cancelled and cannot be used.")
                    "unavailable" -> Text(g.message ?: "This memory is no longer available.")
                    else -> Text(g.message ?: "")
                }
            }
            ErrorText(error)
        }
    }
}
