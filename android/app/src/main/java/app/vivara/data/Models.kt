package app.vivara.data

import kotlinx.serialization.Serializable

// JSON shapes returned by the Vivara server (/api/v1). Unknown fields are ignored.

@Serializable
data class AccountInfo(val cid: String, val displayName: String = "", val isNew: Boolean = false)

@Serializable
data class SignInResponse(val token: String, val expiresAt: String = "", val account: AccountInfo)

@Serializable
data class Me(val cid: String, val cidDisplay: String = "", val displayName: String = "")

@Serializable
data class QrPayload(val payload: String)

@Serializable
data class GiftCheck(
    val genuine: Boolean,
    val message: String? = null,
    val code: String? = null,
    val product: String? = null,
    val theme: String? = null,
    val activated: Boolean = false,
    val available: Boolean = false,
    val cancelled: Boolean = false,
)

/** What a scan means for the signed-in person. */
@Serializable
data class GiftResolve(
    val code: String,
    val product: String = "",
    val theme: String = "",
    /** not_activated, owner, viewer, no_access, cancelled, unavailable */
    val status: String,
    val memoryId: Long? = null,
    val memoryState: String? = null,
    val message: String? = null,
    /** pending, approved, declined, blocked, or null */
    val accessRequest: String? = null,
)

@Serializable
data class ActivateResponse(val status: String, val memoryId: Long)

@Serializable
data class OwnedGift(
    val code: String,
    val product: String = "",
    val theme: String = "",
    val activatedAt: String? = null,
    val memoryId: Long? = null,
    val memoryState: String? = null,
    val title: String? = null,
)

@Serializable
data class GiftsResponse(val gifts: List<OwnedGift> = emptyList())

@Serializable
data class SharedMemory(
    val id: Long,
    val title: String = "",
    val state: String = "",
    val ownerName: String = "",
    val sharedAt: String? = null,
)

@Serializable
data class SharedWithMeResponse(val memories: List<SharedMemory> = emptyList())

@Serializable
data class MemoryItem(
    val id: Long,
    val type: String,
    val text: String? = null,
    val unlockOn: String? = null,
    val locked: Boolean = false,
    val sealed: Boolean = false,
    val hidden: Boolean = false,
    val from: String? = null,
    /** processing, ready or failed (photo, video, voice) */
    val processingState: String = "ready",
    val mimeType: String? = null,
    val durationSeconds: Double? = null,
    val hasThumb: Boolean = false,
    val failureReason: String? = null,
    val createdAt: String? = null,
)

@Serializable
data class Memory(
    val id: Long,
    val giftCode: String = "",
    val title: String = "",
    /** preparing, revealed, deleting */
    val state: String,
    /** owner or viewer */
    val role: String,
    val ownerName: String = "",
    val message: String? = null,
    val revealAt: String? = null,
    val revealedAt: String? = null,
    val deleteAfter: String? = null,
    val items: List<MemoryItem> = emptyList(),
)

@Serializable
data class Viewer(val cid: String, val cidMasked: String, val displayName: String = "", val addedAt: String? = null)

@Serializable
data class SharesResponse(val viewers: List<Viewer> = emptyList())

@Serializable
data class AccessRequest(val id: Long, val displayName: String = "", val cidMasked: String = "", val createdAt: String? = null)

@Serializable
data class AccessRequestsResponse(val requests: List<AccessRequest> = emptyList())

@Serializable
data class ApiErrorBody(val error: ApiErrorDetail)

@Serializable
data class ApiErrorDetail(val code: String, val message: String = "")

// ---- Milestone 4: media, export, store, push, updates ----

@Serializable
data class UploadStart(val id: String, val chunkBytes: Int, val chunkCount: Int)

@Serializable
data class UploadStatus(val id: String, val status: String, val chunkCount: Int, val received: List<Int> = emptyList(), val itemId: Long? = null)

@Serializable
data class UploadComplete(val itemId: Long, val processingState: String, val sealed: Boolean = false)

@Serializable
data class MediaLink(val url: String, val expiresAt: String = "")

@Serializable
data class MediaLinks(val mimeType: String? = null, val durationSeconds: Double? = null, val main: MediaLink, val thumb: MediaLink? = null)

@Serializable
data class ExportStart(val id: String, val status: String)

@Serializable
data class ExportStatus(
    val id: String,
    /** building, ready, failed, expired */
    val status: String,
    val sizeBytes: Long? = null,
    val availableUntil: String? = null,
    val download: MediaLink? = null,
)

@Serializable
data class StoreItem(
    val id: Long,
    /** theme, font, effect, music, storage */
    val type: String,
    val name: String,
    val description: String = "",
    val price: Int = 0,
    val owned: Boolean = false,
    val hasAsset: Boolean = false,
)

@Serializable
data class StoreItemsResponse(val items: List<StoreItem> = emptyList())

@Serializable
data class AppVersion(
    val latest: String,
    val minimum: String,
    val message: String = "",
    val updateAvailable: Boolean? = null,
    val updateRequired: Boolean? = null,
)

@Serializable
data class VivaraEvent(val id: Long, val kind: String, val payload: kotlinx.serialization.json.JsonObject = kotlinx.serialization.json.JsonObject(emptyMap()), val createdAt: String? = null)

@Serializable
data class EventsResponse(val events: List<VivaraEvent> = emptyList())

/** A message from the push server: {"type":"events","events":[...]} or hello/pong. */
@Serializable
data class PushMessage(val type: String, val events: List<VivaraEvent> = emptyList())
