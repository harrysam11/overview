package com.habitflow.securestorage
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.text.Normalizer
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

object SecureFolderCrypto {
    const val OWNER_SCOPE = "habitflow-personal-vault"
    const val MAX_FILE_BYTES = 25 * 1024 * 1024
    private const val APP_ID = "habitflow-lifeos"
    private const val FORMAT = "habitflow-encrypted-file"
    private const val ITERATIONS = 310_000
    private val random = SecureRandom()
    data class PlainFile(val name: String, val type: String, val bytes: ByteArray)

    fun encrypt(name: String, type: String, bytes: ByteArray, passphrase: CharArray): JSONObject {
        require(bytes.size <= MAX_FILE_BYTES) { "Files larger than 25 MB are not supported." }
        require(passphrase.size in 12..1024) { "Use a passphrase between 12 and 1,024 characters." }
        val metadata = JSONObject().put("name", name.take(255))
            .put("type", type.ifBlank { "application/octet-stream" }.take(255))
            .put("size", bytes.size).toString().toByteArray(StandardCharsets.UTF_8)
        val plaintext = ByteBuffer.allocate(4 + metadata.size + bytes.size).order(ByteOrder.BIG_ENDIAN)
            .putInt(metadata.size).put(metadata).put(bytes).array()
        val salt = ByteArray(16).also(random::nextBytes)
        val iv = ByteArray(12).also(random::nextBytes)
        val keyBytes = deriveKey(passphrase, salt)
        val ciphertext = try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(128, iv))
            cipher.updateAAD(aad())
            cipher.doFinal(plaintext)
        } finally {
            keyBytes.fill(0)
            plaintext.fill(0)
            metadata.fill(0)
        }
        return JSONObject().put("app", APP_ID).put("format", FORMAT).put("version", 1)
            .put("kdf", "PBKDF2-SHA256").put("iterations", ITERATIONS)
            .put("salt", Base64.getEncoder().encodeToString(salt))
            .put("iv", Base64.getEncoder().encodeToString(iv))
            .put("ciphertext", Base64.getEncoder().encodeToString(ciphertext))
    }

    fun decrypt(envelope: JSONObject, passphrase: CharArray): PlainFile {
        require(envelope.optString("app") == APP_ID && envelope.optString("format") == FORMAT &&
            envelope.optInt("version") == 1 && envelope.optString("kdf") == "PBKDF2-SHA256" &&
            envelope.optInt("iterations") == ITERATIONS) { "Unsupported encrypted file format." }
        require(passphrase.size in 12..1024) { "Use a passphrase between 12 and 1,024 characters." }
        val salt = Base64.getDecoder().decode(envelope.getString("salt"))
        val iv = Base64.getDecoder().decode(envelope.getString("iv"))
        val ciphertext = Base64.getDecoder().decode(envelope.getString("ciphertext"))
        require(salt.size == 16 && iv.size == 12 && ciphertext.size in 17..(MAX_FILE_BYTES * 2)) {
            "Encrypted file is invalid or too large."
        }
        val keyBytes = deriveKey(passphrase, salt)
        val plaintext = try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(128, iv))
            cipher.updateAAD(aad())
            cipher.doFinal(ciphertext)
        } finally {
            keyBytes.fill(0)
        }
        try {
            require(plaintext.size >= 4) { "Encrypted file payload is invalid." }
            val buffer = ByteBuffer.wrap(plaintext).order(ByteOrder.BIG_ENDIAN)
            val metadataSize = buffer.int
            require(metadataSize in 2..1024 && metadataSize <= buffer.remaining()) { "Encrypted file metadata is invalid." }
            val metadataBytes = ByteArray(metadataSize)
            try {
                buffer.get(metadataBytes)
                val metadata = JSONObject(String(metadataBytes, StandardCharsets.UTF_8))
                val content = ByteArray(buffer.remaining())
                buffer.get(content)
                require(metadata.optInt("size", -1) == content.size) { "Encrypted file integrity check failed." }
                val name = metadata.optString("name")
                val type = metadata.optString("type", "application/octet-stream")
                require(name.isNotBlank() && name.length <= 255 && type.length <= 255) { "Encrypted file metadata is invalid." }
                return PlainFile(name, type, content)
            } finally {
                metadataBytes.fill(0)
            }
        } finally {
            plaintext.fill(0)
        }
    }

    fun opaqueName(): String {
        val bytes = ByteArray(18).also(random::nextBytes)
        return "hf-" + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes) + ".hfe"
    }

    private fun deriveKey(passphrase: CharArray, salt: ByteArray): ByteArray {
        val normalized = Normalizer.normalize(String(passphrase), Normalizer.Form.NFKC)
        val passwordBytes = normalized.toByteArray(StandardCharsets.UTF_8)
        return try {
            pbkdf2Sha256(passwordBytes, salt, ITERATIONS, 32)
        } finally {
            passwordBytes.fill(0)
        }
    }

    internal fun pbkdf2Sha256(password: ByteArray, salt: ByteArray, iterations: Int, length: Int): ByteArray {
        require(iterations > 0 && length in 1..1024)
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(password, "HmacSHA256"))
        val blockCount = (length + 31) / 32
        val output = ByteArray(blockCount * 32)
        for (block in 1..blockCount) {
            val first = ByteArray(salt.size + 4)
            System.arraycopy(salt, 0, first, 0, salt.size)
            first[first.lastIndex - 3] = (block ushr 24).toByte()
            first[first.lastIndex - 2] = (block ushr 16).toByte()
            first[first.lastIndex - 1] = (block ushr 8).toByte()
            first[first.lastIndex] = block.toByte()
            var u = mac.doFinal(first)
            val t = u.copyOf()
            for (round in 2..iterations) {
                u = mac.doFinal(u)
                for (index in t.indices) t[index] = (t[index].toInt() xor u[index].toInt()).toByte()
            }
            System.arraycopy(t, 0, output, (block - 1) * 32, 32)
            u.fill(0)
            t.fill(0)
        }
        return output.copyOf(length)
    }

    private fun aad(): ByteArray =
        "$APP_ID:$FORMAT:v1:$OWNER_SCOPE".toByteArray(StandardCharsets.UTF_8)
}
