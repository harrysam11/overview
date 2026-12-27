package com.habitflow.securestorage
import android.content.Context
import android.net.Uri
import androidx.documentfile.provider.DocumentFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.charset.StandardCharsets

object SecureFolderRepository {
    data class OperationResult(val completed: Int, val skipped: Int, val failed: Int)

    suspend fun encryptFolder(context: Context, treeUri: Uri, passphrase: CharArray): OperationResult =
        withContext(Dispatchers.IO) {
            val root = DocumentFile.fromTreeUri(context, treeUri)
                ?: throw IllegalStateException("The selected folder is no longer available.")
            require(root.canRead() && root.canWrite()) { "HabitFlow needs read and write access to this folder." }
            var completed = 0
            var skipped = 0
            var failed = 0
            root.listFiles().forEach { document ->
                if (!document.isFile || document.name.isNullOrBlank() || document.name!!.endsWith(".hfe")) {
                    skipped++
                    return@forEach
                }
                var target: DocumentFile? = null
                try {
                    val input = context.contentResolver.openInputStream(document.uri)
                        ?: throw IllegalStateException("Could not read selected document.")
                    val bytes = input.use { readBounded(it) }
                    try {
                        val envelope = SecureFolderCrypto.encrypt(
                            document.name!!, document.type ?: "application/octet-stream", bytes, passphrase,
                        )
                        target = root.createFile("application/json", SecureFolderCrypto.opaqueName())
                            ?: throw IllegalStateException("Could not create encrypted backup file.")
                        context.contentResolver.openOutputStream(target.uri, "w")?.use {
                            it.write(envelope.toString().toByteArray(StandardCharsets.UTF_8))
                            it.flush()
                        } ?: throw IllegalStateException("Could not write encrypted backup file.")
                        completed++
                    } finally {
                        bytes.fill(0)
                    }
                } catch (_: Exception) {
                    target?.delete()
                    failed++
                }
            }
            OperationResult(completed, skipped, failed)
        }

    suspend fun restoreFolder(context: Context, treeUri: Uri, passphrase: CharArray): OperationResult =
        withContext(Dispatchers.IO) {
            val root = DocumentFile.fromTreeUri(context, treeUri)
                ?: throw IllegalStateException("The selected folder is no longer available.")
            require(root.canRead() && root.canWrite()) { "HabitFlow needs read and write access to this folder." }
            var completed = 0
            var failed = 0
            val encryptedFiles = root.listFiles().filter {
                it.isFile && it.name?.matches(Regex("^hf-[A-Za-z0-9_-]{20,40}\\.hfe$")) == true
            }
            encryptedFiles.forEach { document ->
                var target: DocumentFile? = null
                var restoredBytes: ByteArray? = null
                try {
                    val input = context.contentResolver.openInputStream(document.uri)
                        ?: throw IllegalStateException("Could not read encrypted backup.")
                    val json = input.use {
                        JSONObject(String(readBounded(it, 36 * 1024 * 1024), StandardCharsets.UTF_8))
                    }
                    val restored = SecureFolderCrypto.decrypt(json, passphrase)
                    restoredBytes = restored.bytes
                    val outputName = uniqueName(root, safeFileName(restored.name))
                    target = root.createFile(restored.type, outputName)
                        ?: throw IllegalStateException("Could not create restored file.")
                    context.contentResolver.openOutputStream(target.uri, "w")?.use {
                        it.write(restored.bytes)
                        it.flush()
                    } ?: throw IllegalStateException("Could not write restored file.")
                    completed++
                } catch (_: Exception) {
                    target?.delete()
                    failed++
                } finally {
                    restoredBytes?.fill(0)
                }
            }
            OperationResult(completed, 0, failed)
        }

    private fun readBounded(input: InputStream, maxBytes: Int = SecureFolderCrypto.MAX_FILE_BYTES): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        var total = 0
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            require(total <= maxBytes) { "Selected file exceeds the supported size limit." }
            output.write(buffer, 0, count)
        }
        return output.toByteArray()
    }

    private fun safeFileName(name: String): String {
        val cleaned = name.replace(Regex("[\\\\/\\u0000-\\u001F]"), "_").trim().take(200)
        require(cleaned.isNotBlank() && cleaned != "." && cleaned != "..") { "Restored filename is invalid." }
        return cleaned
    }

    private fun uniqueName(root: DocumentFile, original: String): String {
        if (root.findFile(original) == null) return original
        val dot = original.lastIndexOf('.')
        val base = if (dot > 0) original.substring(0, dot) else original
        val extension = if (dot > 0) original.substring(dot) else ""
        var index = 1
        while (index < 10_000) {
            val candidate = "$base (restored $index)$extension"
            if (root.findFile(candidate) == null) return candidate
            index++
        }
        throw IllegalStateException("Could not find a safe filename for restored file.")
    }
}
