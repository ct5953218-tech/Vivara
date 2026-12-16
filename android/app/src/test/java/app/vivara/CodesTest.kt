package app.vivara

import app.vivara.data.Codes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CodesTest {
    @Test
    fun normalizesTypedCodes() {
        assertEquals("A7K3M9Q2XVT4HP8R", Codes.normalize(" a7k3-m9q2 xvt4-hp8r "))
        assertEquals("A7K3-M9Q2-XVT4-HP8R", Codes.formatGiftCode("a7k3m9q2xvt4hp8r"))
    }

    @Test
    fun recognisesGiftAndActivationCodeShapes() {
        assertTrue(Codes.looksLikeGiftCode("A7K3-M9Q2-XVT4-HP8R"))
        assertFalse(Codes.looksLikeGiftCode("A7K3-M9Q2-XVT4-HP8"))
        assertFalse(Codes.looksLikeGiftCode("A7K3-M9Q2-XVT4-HP80")) // 0 is not in the alphabet
        assertTrue(Codes.looksLikeActivationCode("h4pr-9wdk"))
    }

    @Test
    fun readsCidFromMyQr() {
        assertEquals("482109375562", Codes.cidFromQr("VIVARA-CID:482109375562"))
        assertNull(Codes.cidFromQr("A7K3M9Q2XVT4HP8R"))
        assertEquals("4821 0937 5562", Codes.groupCid("482109375562"))
    }
}
