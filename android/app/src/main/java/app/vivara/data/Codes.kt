package app.vivara.data

/**
 * Client-side helpers for codes. The server is the only judge of whether a gift
 * code is genuine (its signing key never leaves the server); these checks only
 * catch obvious typing mistakes and tell the two kinds of QR apart.
 */
object Codes {
    /** 31 characters with no look-alikes (no 0/O, 1/I, L). */
    const val ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
    const val GIFT_CODE_LENGTH = 16
    const val ACTIVATION_CODE_LENGTH = 8
    private const val CID_QR_PREFIX = "VIVARA-CID:"

    fun normalize(input: String): String =
        input.uppercase().filter { !it.isWhitespace() && it != '-' }

    fun looksLikeGiftCode(input: String): Boolean {
        val code = normalize(input)
        return code.length == GIFT_CODE_LENGTH && code.all { it in ALPHABET }
    }

    fun looksLikeActivationCode(input: String): Boolean {
        val code = normalize(input)
        return code.length == ACTIVATION_CODE_LENGTH && code.all { it in ALPHABET }
    }

    /** A7K3M9Q2XVT4HP8R -> A7K3-M9Q2-XVT4-HP8R */
    fun formatGiftCode(input: String): String = normalize(input).chunked(4).joinToString("-")

    /** Returns the CID inside a "My QR" payload, or null if the QR is something else. */
    fun cidFromQr(payload: String): String? {
        if (!payload.startsWith(CID_QR_PREFIX)) return null
        val cid = payload.removePrefix(CID_QR_PREFIX)
        return if (cid.isNotEmpty() && cid.all { it.isDigit() }) cid else null
    }

    fun normalizeCid(input: String): String = input.filter { it.isDigit() }

    /** 482109375562 -> 4821 0937 5562 */
    fun groupCid(cid: String): String = cid.chunked(4).joinToString(" ")
}
