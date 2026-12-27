package com.habitflow.securestorage

import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.util.Base64

class SecureFolderCryptoTest {
    private val password = "synthetic-habitflow-passphrase-2026".toCharArray()

    @Test fun encryptDecryptRoundTrip() {
        val original = "private note contents".toByteArray()
        val encrypted = SecureFolderCrypto.encrypt("private.txt", "text/plain", original, password)
        val restored = SecureFolderCrypto.decrypt(JSONObject(encrypted.toString()), password)
        assertEquals("private.txt", restored.name)
        assertEquals("text/plain", restored.type)
        assertArrayEquals(original, restored.bytes)
        assertNotEquals("private.txt", encrypted.toString())
    }

    @Test fun rejectsWrongPassphraseAndTampering() {
        val encrypted = SecureFolderCrypto.encrypt("private.txt", "text/plain", byteArrayOf(1, 2, 3), password)
        assertThrows(Exception::class.java) {
            SecureFolderCrypto.decrypt(encrypted, "another-wrong-passphrase".toCharArray())
        }
        val bytes = Base64.getDecoder().decode(encrypted.getString("ciphertext"))
        bytes[bytes.size / 2] = (bytes[bytes.size / 2].toInt() xor 1).toByte()
        encrypted.put("ciphertext", Base64.getEncoder().encodeToString(bytes))
        assertThrows(Exception::class.java) { SecureFolderCrypto.decrypt(encrypted, password) }
    }

    @Test fun pbkdf2MatchesRfc6070Sha256Vector() {
        val actual = SecureFolderCrypto.pbkdf2Sha256(
            "password".toByteArray(),
            "salt".toByteArray(),
            1,
            32,
        )
        assertEquals(
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b",
            actual.joinToString("") { "%02x".format(it) },
        )
    }
}
