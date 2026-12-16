package app.vivara.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.serializer
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

/** An error answered by the server, e.g. code = "activation_code_wrong". */
class ApiException(val status: Int, val code: String, override val message: String) : Exception(message)

/** Talks to the Vivara server's app API (/api/v1). */
class VivaraApi(private val store: SessionStore) {

    val json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
    }

    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    private val jsonType = "application/json".toMediaType()

    /** Sends one request and returns the raw response body ("" for 204). */
    private suspend fun send(method: String, path: String, body: JsonElement? = null): String =
        withContext(Dispatchers.IO) {
            val builder = Request.Builder().url(store.serverUrl + "/api/v1" + path)
            store.token?.let { builder.header("Authorization", "Bearer $it") }
            val requestBody = when {
                body != null -> body.toString().toRequestBody(jsonType)
                method == "POST" || method == "PATCH" -> "{}".toRequestBody(jsonType)
                else -> null
            }
            builder.method(method, requestBody)
            try {
                http.newCall(builder.build()).execute().use { response ->
                    val text = response.body?.string() ?: ""
                    if (!response.isSuccessful) {
                        val detail = runCatching { json.decodeFromString(ApiErrorBody.serializer(), text).error }.getOrNull()
                        if (response.code == 401) store.clearSession()
                        throw ApiException(
                            response.code,
                            detail?.code ?: "http_${response.code}",
                            detail?.message?.ifBlank { null } ?: "Something went wrong (${response.code})",
                        )
                    }
                    text
                }
            } catch (e: IOException) {
                throw ApiException(0, "network", "Can't reach Vivara. Check your connection and try again.")
            }
        }

    private suspend fun <T> call(
        method: String,
        path: String,
        strategy: DeserializationStrategy<T>,
        body: JsonElement? = null,
    ): T = json.decodeFromString(strategy, send(method, path, body))

    // ---- Sign-in and account ----

    /** Mock identity: any well-formed CID. The real identity source will change only this call. */
    suspend fun signIn(cid: String, displayName: String): SignInResponse {
        val body = buildJsonObject {
            put("credentials", buildJsonObject {
                put("cid", cid)
                if (displayName.isNotBlank()) put("displayName", displayName)
            })
            put("deviceName", android.os.Build.MODEL ?: "Android")
        }
        val result = call("POST", "/auth/session", serializer<SignInResponse>(), body)
        store.token = result.token
        store.cid = result.account.cid
        store.displayName = result.account.displayName
        return result
    }

    suspend fun signOut() {
        runCatching { send("DELETE", "/auth/session") }
        store.clearSession()
    }

    suspend fun me(): Me = call("GET", "/me", serializer<Me>())

    suspend fun updateDisplayName(name: String) {
        send("PATCH", "/me", buildJsonObject { put("displayName", name) })
        store.displayName = name
    }

    suspend fun myQr(): QrPayload = call("GET", "/me/qr", serializer<QrPayload>())

    suspend fun deleteAccount() {
        send("DELETE", "/me")
        store.clearSession()
    }

    // ---- Gifts ----

    suspend fun checkGift(code: String): GiftCheck =
        call("GET", "/gifts/${Codes.normalize(code)}/check", serializer<GiftCheck>())

    suspend fun resolveGift(code: String): GiftResolve =
        call("GET", "/gifts/${Codes.normalize(code)}", serializer<GiftResolve>())

    suspend fun activate(code: String, activationCode: String): ActivateResponse =
        call(
            "POST",
            "/gifts/${Codes.normalize(code)}/activate",
            serializer<ActivateResponse>(),
            buildJsonObject { put("activationCode", Codes.normalize(activationCode)) },
        )

    suspend fun myGifts(): GiftsResponse = call("GET", "/gifts", serializer<GiftsResponse>())

    suspend fun sharedWithMe(): SharedWithMeResponse = call("GET", "/shared-with-me", serializer<SharedWithMeResponse>())

    // ---- Memories ----

    suspend fun memory(id: Long): Memory = call("GET", "/memories/$id", serializer<Memory>())

    suspend fun setTitle(id: Long, title: String): Memory =
        call("PATCH", "/memories/$id", serializer<Memory>(), buildJsonObject { put("title", title) })

    /** revealAt is an ISO date-time such as 2027-04-05T00:00:00Z, or null to clear it. */
    suspend fun setRevealAt(id: Long, revealAt: String?): Memory =
        call(
            "PATCH",
            "/memories/$id",
            serializer<Memory>(),
            JsonObject(mapOf("revealAt" to (revealAt?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull))),
        )

    suspend fun reveal(id: Long): Memory = call("POST", "/memories/$id/reveal", serializer<Memory>())

    /** unlockOn is a date such as 2027-03-01, or null for an item that is not time-locked. */
    suspend fun addTextItem(memoryId: Long, text: String, unlockOn: String?) {
        send("POST", "/memories/$memoryId/items", buildJsonObject {
            put("type", "text")
            put("text", text)
            if (unlockOn != null) put("unlockOn", unlockOn)
        })
    }

    suspend fun updateTextItem(itemId: Long, text: String, unlockOn: String?) {
        send(
            "PATCH",
            "/items/$itemId",
            JsonObject(
                mapOf(
                    "text" to kotlinx.serialization.json.JsonPrimitive(text),
                    "unlockOn" to (unlockOn?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull),
                ),
            ),
        )
    }

    suspend fun deleteItem(itemId: Long) {
        send("DELETE", "/items/$itemId")
    }

    // ---- Sharing ----

    suspend fun shares(memoryId: Long): SharesResponse = call("GET", "/memories/$memoryId/shares", serializer<SharesResponse>())

    suspend fun share(memoryId: Long, cid: String) {
        send("POST", "/memories/$memoryId/shares", buildJsonObject { put("cid", cid) })
    }

    suspend fun unshare(memoryId: Long, cid: String) {
        send("DELETE", "/memories/$memoryId/shares/$cid")
    }

    // ---- Access requests ----

    suspend fun askForAccess(memoryId: Long) {
        send("POST", "/memories/$memoryId/access-requests")
    }

    suspend fun accessRequests(memoryId: Long): AccessRequestsResponse =
        call("GET", "/memories/$memoryId/access-requests", serializer<AccessRequestsResponse>())

    /** action: approve, decline or block */
    suspend fun decide(requestId: Long, action: String) {
        send("PATCH", "/access-requests/$requestId", buildJsonObject { put("action", action) })
    }
}

/** A short message to show the person for any failure. */
fun Throwable.userMessage(): String =
    (this as? ApiException)?.message ?: "Something went wrong. Please try again."
