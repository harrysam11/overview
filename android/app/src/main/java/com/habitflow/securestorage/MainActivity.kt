package com.habitflow.securestorage
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.documentfile.provider.DocumentFile
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val preferences by lazy { getSharedPreferences("secure-folder", MODE_PRIVATE) }
    private var selectedTreeUri by mutableStateOf<Uri?>(null)
    private val folderPicker = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            try {
                contentResolver.takePersistableUriPermission(uri, flags)
                selectedTreeUri = uri
                preferences.edit().putString("tree_uri", uri.toString()).apply()
            } catch (_: SecurityException) {
                selectedTreeUri = null
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        selectedTreeUri = preferences.getString("tree_uri", null)?.let(Uri::parse)
        setContent {
            MaterialTheme {
                val scope = rememberCoroutineScope()
                var passphrase by remember { mutableStateOf("") }
                var busy by remember { mutableStateOf(false) }
                var status by remember { mutableStateOf("Choose a folder you control. Original files are never deleted.") }
                val folder = selectedTreeUri?.let { DocumentFile.fromTreeUri(this, it) }
                val folderName = folder?.name ?: "No folder selected"
                Surface(modifier = Modifier.fillMaxSize()) {
                    Column(
                        modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Text("HabitFlow Secure Storage", style = MaterialTheme.typography.headlineSmall)
                        Text("Offline folder encryption companion", style = MaterialTheme.typography.titleMedium)
                        Text("Files are encrypted on this device before encrypted copies are written to your chosen folder. Original files are kept.")
                        Text("Folder: " + folderName, style = MaterialTheme.typography.bodyMedium)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = { folderPicker.launch(selectedTreeUri) }, enabled = !busy) { Text("Choose folder") }
                            OutlinedButton(onClick = {
                                selectedTreeUri?.let { uri ->
                                    try {
                                        contentResolver.releasePersistableUriPermission(
                                            uri,
                                            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                                        )
                                    } catch (_: SecurityException) { }
                                }
                                selectedTreeUri = null
                                preferences.edit().remove("tree_uri").apply()
                                status = "Folder permission released. Existing files were not changed."
                            }, enabled = selectedTreeUri != null && !busy) { Text("Disconnect") }
                        }
                        OutlinedTextField(
                            value = passphrase,
                            onValueChange = { passphrase = it },
                            label = { Text("Encryption passphrase (12+ characters)") },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                            enabled = !busy,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Text("Use the same passphrase and owner scope in HabitFlow. Owner scope: " + SecureFolderCrypto.OWNER_SCOPE)
                        Button(
                            onClick = {
                                val uri = selectedTreeUri
                                if (uri == null) status = "Choose a folder first."
                                else if (passphrase.length < 12) status = "Use a passphrase of at least 12 characters."
                                else {
                                    busy = true
                                    val secret = passphrase.toCharArray()
                                    scope.launch {
                                        try {
                                            val result = SecureFolderRepository.encryptFolder(this@MainActivity, uri, secret)
                                            status = "Encrypted copies created: " + result.completed + ". Skipped: " + result.skipped + ". Failed: " + result.failed + ". Originals were kept."
                                        } catch (_: Exception) {
                                            status = "Encryption failed. Original files were not deleted."
                                        } finally {
                                            secret.fill('\u0000')
                                            passphrase = ""
                                            busy = false
                                        }
                                    }
                                }
                            },
                            enabled = !busy && selectedTreeUri != null,
                            modifier = Modifier.fillMaxWidth(),
                        ) { Text(if (busy) "Working…" else "Encrypt folder files") }
                        OutlinedButton(
                            onClick = {
                                val uri = selectedTreeUri
                                if (uri == null) status = "Choose a folder first."
                                else if (passphrase.length < 12) status = "Use a passphrase of at least 12 characters."
                                else {
                                    busy = true
                                    val secret = passphrase.toCharArray()
                                    scope.launch {
                                        try {
                                            val result = SecureFolderRepository.restoreFolder(this@MainActivity, uri, secret)
                                            status = "Files restored: " + result.completed + ". Failed: " + result.failed + ". Existing files were not overwritten."
                                        } catch (_: Exception) {
                                            status = "Restore failed. Existing files were not overwritten."
                                        } finally {
                                            secret.fill('\u0000')
                                            passphrase = ""
                                            busy = false
                                        }
                                    }
                                }
                            },
                            enabled = !busy && selectedTreeUri != null,
                            modifier = Modifier.fillMaxWidth(),
                        ) { Text("Restore encrypted files") }
                        Text(status, style = MaterialTheme.typography.bodyMedium)
                        Text(
                            "Security: Android's folder picker grants access only to the folder you select. HabitFlow does not request broad storage permission. The passphrase is held in app memory only; it is not saved. Screenshots are blocked while this app is open.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
        }
    }
}
