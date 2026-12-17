@file:OptIn(ExperimentalMaterial3Api::class)

package app.vivara.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import app.vivara.data.Codes
import app.vivara.data.SessionStore
import app.vivara.data.VivaraApi
import app.vivara.data.userMessage
import app.vivara.ui.ErrorText
import app.vivara.ui.QrImage
import app.vivara.ui.ScreenScaffold
import app.vivara.ui.SectionTitle
import app.vivara.ui.safely
import kotlinx.coroutines.launch

/** Test sign-in with the mock identity module: any well-formed CID is accepted. */
@Composable
fun SignInScreen(api: VivaraApi, store: SessionStore, onSignedIn: () -> Unit) {
    var server by remember { mutableStateOf(store.serverUrl) }
    var push by remember { mutableStateOf(store.pushUrl) }
    var cid by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    ScreenScaffold(title = "Welcome to Vivara", onBack = null) { padding ->
        Column(
            Modifier.padding(padding).padding(24.dp).fillMaxSize().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text("Sign in with your CID", style = MaterialTheme.typography.titleLarge)
            Text(
                "Test sign-in: enter any CID with the allowed number of digits (12 for now).",
                style = MaterialTheme.typography.bodyMedium,
            )
            OutlinedTextField(
                value = cid,
                onValueChange = { cid = Codes.normalizeCid(it) },
                label = { Text("CID") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text("Your name (shown to friends)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = server,
                onValueChange = { server = it.trim() },
                label = { Text("Server address") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            ErrorText(error)
            Button(
                enabled = !busy && cid.isNotEmpty() && server.isNotEmpty(),
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    store.serverUrl = server
                    busy = true
                    error = null
                    scope.launch {
                        val ok = safely({ error = it.userMessage() }) { api.signIn(cid, name) }
                        busy = false
                        if (ok != null) onSignedIn()
                    }
                },
            ) { Text(if (busy) "Signing in…" else "Sign in") }
        }
    }
}

@Composable
fun MyQrScreen(api: VivaraApi, store: SessionStore, onBack: () -> Unit) {
    var payload by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        safely({ error = it.userMessage() }) { payload = api.myQr().payload }
    }
    ScreenScaffold(title = "My QR", onBack = onBack) { padding ->
        Column(
            Modifier.padding(padding).padding(24.dp).fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text("Friends scan this to share memories with you.", style = MaterialTheme.typography.bodyMedium)
            payload?.let { QrImage(it, contentDescription = "My QR code", modifier = Modifier.size(260.dp)) }
            Text(store.displayName.orEmpty(), style = MaterialTheme.typography.titleMedium)
            Text("CID " + Codes.groupCid(store.cid.orEmpty()), style = MaterialTheme.typography.bodyLarge)
            ErrorText(error)
        }
    }
}

@Composable
fun SettingsScreen(api: VivaraApi, store: SessionStore, onBack: () -> Unit, onSignedOut: () -> Unit) {
    var name by remember { mutableStateOf(store.displayName.orEmpty()) }
    var server by remember { mutableStateOf(store.serverUrl) }
    var message by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val context = androidx.compose.ui.platform.LocalContext.current

    ScreenScaffold(title = "Settings", onBack = onBack) { padding ->
        Column(
            Modifier.padding(padding).padding(24.dp).fillMaxSize().verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            SectionTitle("Your name")
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Button(enabled = name.isNotBlank(), onClick = {
                scope.launch {
                    error = null
                    safely({ error = it.userMessage() }) {
                        api.updateDisplayName(name.trim())
                        message = "Name saved"
                    }
                }
            }) { Text("Save name") }

            HorizontalDivider()
            SectionTitle("Server address")
            OutlinedTextField(
                value = server,
                onValueChange = { server = it.trim() },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedButton(enabled = server.isNotBlank(), onClick = {
                store.serverUrl = server
                message = "Server address saved"
            }) { Text("Save address") }

            SectionTitle("Notification server")
            OutlinedTextField(
                value = push,
                onValueChange = { push = it.trim() },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                supportingText = { Text("Usually the server address on port 3001, e.g. ws://10.0.0.5:3001/push") },
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedButton(enabled = push.startsWith("ws://") || push.startsWith("wss://"), onClick = {
                store.pushUrl = push
                message = "Notification server saved. Reconnecting…"
                app.vivara.push.PushService.stop(context)
                app.vivara.push.PushService.start(context)
            }) { Text("Save notification server") }

            message?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            ErrorText(error)

            HorizontalDivider()
            Text("CID " + Codes.groupCid(store.cid.orEmpty()), style = MaterialTheme.typography.bodyMedium)
            OutlinedButton(onClick = {
                scope.launch {
                    api.signOut()
                    onSignedOut()
                }
            }) { Text("Sign out") }
            Spacer(Modifier.height(8.dp))
            TextButton(onClick = { confirmDelete = true }) {
                Text("Delete my account", color = MaterialTheme.colorScheme.error)
            }
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("Delete your account?") },
            text = {
                Text(
                    "Your memories will be deleted after 30 days. Friends you shared them with " +
                        "will be told and can save a copy until then.",
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    scope.launch {
                        val done = safely({ error = it.userMessage() }) { api.deleteAccount() }
                        if (done != null) onSignedOut()
                    }
                }) { Text("Delete", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text("Cancel") } },
        )
    }
}
