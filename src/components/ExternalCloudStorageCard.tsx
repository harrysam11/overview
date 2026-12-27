import { useEffect, useMemo, useRef, useState } from "react";
import { Cloud, CloudDownload, CloudUpload, Link2, LockKeyhole, RefreshCw, ShieldCheck, Unplug, KeyRound, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import {
  beginExternalProviderOAuth,
  completeExternalProviderOAuth,
  disconnectExternalProvider,
  getExternalProviderAccessToken,
  getExternalProviderClientIdConfigured,
  getExternalProviderClientId,
  setExternalProviderClientId,
  isExternalProviderConnected,
  type ExternalStorageProviderId,
} from "@/lib/storage/externalStorageOAuth";
import {
  createDropboxProvider,
  createGoogleDriveProvider,
  createOneDriveProvider,
  type EncryptedStorageProvider,
  type RemoteEncryptedObject,
} from "@/lib/storage/encryptedStorageProviders";
import { generateOwnerKey, isOwnerKey, validateEncryptionSecret, downloadOwnerKeyRecoveryFile } from "@/lib/storage/byok";
import {
  createOpaqueExternalObjectName,
  decryptExternalFile,
  encryptExternalFile,
} from "@/lib/storage/encryptedExternalFile";
import { parseEncryptedExternalFile } from "@/lib/storage/encryptedExternalFile";
import { exportLocalData, mergeLocalData, parseBackup } from "@/lib/local/backup";

const OWNER_SCOPE = "habitflow-personal-vault";
const FULL_VAULT_BACKUP_NAME = "habitflow-full-vault-backup.json";
const PROVIDERS: { id: ExternalStorageProviderId; label: string; note: string }[] = [
  { id: "google-drive", label: "Google Drive", note: "drive.file access to HabitFlow's backup folder" },
  { id: "onedrive", label: "OneDrive", note: "App Folder access for personal Microsoft accounts" },
  { id: "dropbox", label: "Dropbox", note: "App Folder access only" },
];
const createProvider = (id: ExternalStorageProviderId): EncryptedStorageProvider => {
  const tokenSource = () => getExternalProviderAccessToken(id);
  if (id === "google-drive") return createGoogleDriveProvider(tokenSource);
  if (id === "onedrive") return createOneDriveProvider(tokenSource);
  return createDropboxProvider(tokenSource);
};
interface LocalDirectoryHandle {
  name: string;
  getFileHandle(name: string, options: { create: boolean }): Promise<{
    createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
  }>;
}
const safeDownloadName = (value: string) =>
  value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+$/, "file").slice(0, 180) || "restored-file";

export const ExternalCloudStorageCard = () => {
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const localRestoreRef = useRef<HTMLInputElement>(null);
  const [localDirectory, setLocalDirectory] = useState<LocalDirectoryHandle | null>(null);
  const [connectedProvider, setConnectedProvider] = useState<ExternalStorageProviderId | null>(null);
  const [providerClientIds, setProviderClientIds] = useState<Record<ExternalStorageProviderId, string>>({
    "google-drive": getExternalProviderClientId("google-drive"),
    onedrive: getExternalProviderClientId("onedrive"),
    dropbox: getExternalProviderClientId("dropbox"),
  });
  const [objects, setObjects] = useState<RemoteEncryptedObject[]>([]);
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Offline vault and local encrypted backups work without cloud credentials. Cloud providers are optional and remain disconnected until configured.");
  const configured = useMemo(
    () => Object.fromEntries(PROVIDERS.map((p) => [p.id, getExternalProviderClientIdConfigured(p.id)])) as Record<ExternalStorageProviderId, boolean>,
    [providerClientIds],
  );

  const saveProviderClientId = (providerId: ExternalStorageProviderId) => {
    try {
      setExternalProviderClientId(providerId, providerClientIds[providerId]);
      setProviderClientIds((current) => ({ ...current, [providerId]: getExternalProviderClientId(providerId) }));
      toast({ title: "Public app ID saved", description: "This identifier is not a secret and is stored only in this browser." });
    } catch (error) {
      toast({ title: "Could not save app ID", description: error instanceof Error ? error.message : "Try again.", variant: "destructive" });
    }
  };

  const refreshObjects = async (providerId = connectedProvider) => {
    if (!providerId || !isExternalProviderConnected(providerId)) return;
    try {
      const remote = await createProvider(providerId).list();
      setObjects(remote);
      setConnectedProvider(providerId);
      setStatus(`Connected. ${remote.length} encrypted backup file(s) found.`);
    } catch {
      setStatus("Could not list encrypted backups. Reconnect the provider or check its app-folder permission.");
    }
  };

  useEffect(() => {
    let active = true;
    completeExternalProviderOAuth().then(async (providerId) => {
      if (!providerId || !active) return;
      setConnectedProvider(providerId);
      try {
        const remote = await createProvider(providerId).list();
        if (!active) return;
        setObjects(remote);
        setStatus(`Connected to ${PROVIDERS.find((p) => p.id === providerId)?.label}. ${remote.length} encrypted backup file(s) found.`);
        toast({ title: "Cloud provider connected", description: "Access token is held in memory only for this session." });
      } catch {
        if (active) setStatus("Provider connected, but its backup folder could not be listed. Check its app-folder permission.");
      }
    }).catch((error: unknown) => {
      if (active) {
        setStatus(error instanceof Error ? error.message : "Cloud sign-in failed.");
        toast({ title: "Cloud connection failed", description: error instanceof Error ? error.message : "Try connecting again.", variant: "destructive" });
      }
    });
    return () => { active = false; };
  }, [toast]);

  const connect = async (providerId: ExternalStorageProviderId) => {
    setBusy(true);
    setStatus("Redirecting to the provider's secure sign-in page…");
    try {
      await beginExternalProviderOAuth(providerId);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not start provider sign-in.");
      setBusy(false);
    }
  };

  const disconnect = () => {
    if (!connectedProvider) return;
    disconnectExternalProvider(connectedProvider);
    setObjects([]);
    setConnectedProvider(null);
    setStatus("Disconnected on this device. Remote encrypted backup files were not deleted.");
  };

  const uploadSelectedFile = async (file?: File) => {
    if (!file || !connectedProvider) return;
    if (file.size > 25 * 1024 * 1024) {
      toast({ title: "File too large", description: "This version supports files up to 25 MB.", variant: "destructive" });
      return;
    }
    if (!validateEncryptionSecret(passphrase)) {
      toast({ title: "Encryption passphrase required", description: "Use at least 12 characters. It is not saved.", variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const encrypted = await encryptExternalFile(file, passphrase, OWNER_SCOPE);
      const result = await createProvider(connectedProvider).upload(createOpaqueExternalObjectName(), encrypted);
      setObjects((current) => [result, ...current]);
      setStatus("Encrypted backup uploaded. The provider received ciphertext and an opaque filename.");
      toast({ title: "Encrypted backup uploaded", description: "The original local file was not changed." });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Encrypted upload failed.");
      toast({ title: "Upload failed", description: "Your original file was not changed.", variant: "destructive" });
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };


  const chooseLocalFolder = async () => {
    const browserWindow = window as unknown as { showDirectoryPicker?: (options: { mode: "readwrite" }) => Promise<LocalDirectoryHandle> };
    if (!browserWindow.showDirectoryPicker) {
      toast({ title: "Folder access unavailable", description: "This browser does not support secure folder access. Use the Android SAF companion or a supported desktop browser.", variant: "destructive" });
      return;
    }
    try {
      const handle = await browserWindow.showDirectoryPicker({ mode: "readwrite" });
      setLocalDirectory(handle);
      setStatus("Local folder selected for this browser session. No folder contents are read until you choose a backup or restore action.");
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      toast({ title: "Could not connect folder", description: error instanceof Error ? error.message : "Choose the folder again.", variant: "destructive" });
    }
  };

  const backupFullVaultToLocalFolder = async () => {
    if (!localDirectory || !validateEncryptionSecret(passphrase)) return;
    setBusy(true);
    try {
      const backup = await exportLocalData();
      const file = new File([JSON.stringify(backup)], FULL_VAULT_BACKUP_NAME, { type: "application/json" });
      if (file.size > 15 * 1024 * 1024) throw new Error("Full vault backup exceeds the 15 MB backup-import limit.");
      const encrypted = await encryptExternalFile(file, passphrase, OWNER_SCOPE);
      const target = await localDirectory.getFileHandle(createOpaqueExternalObjectName(), { create: true });
      const writable = await target.createWritable();
      await writable.write(JSON.stringify(encrypted));
      await writable.close();
      setStatus("Encrypted full-vault backup saved to the selected folder. No plaintext backup was written.");
      toast({ title: "Local encrypted backup saved", description: "The folder contains only the encrypted backup file." });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Local folder backup failed.");
      toast({ title: "Local backup failed", description: error instanceof Error ? error.message : "Your vault was not changed.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const restoreLocalEncryptedFile = async (file?: File) => {
    if (!file || !validateEncryptionSecret(passphrase)) return;
    if (file.size > 36 * 1024 * 1024) {
      toast({ title: "Backup file too large", description: "The encrypted backup exceeds the supported size.", variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const envelope = parseEncryptedExternalFile(JSON.parse(await file.text()) as unknown);
      const restored = await decryptExternalFile(envelope, passphrase, OWNER_SCOPE);
      if (restored.name === FULL_VAULT_BACKUP_NAME) {
        const parsed = parseBackup(await restored.blob.text());
        if (!parsed.ok) throw new Error("Full vault backup validation failed: " + parsed.error);
        await mergeLocalData(parsed.backup);
        setStatus("Local full-vault backup validated and merged. Existing records were preserved.");
        toast({ title: "Local vault restored", description: "Records were merged without replacing your current vault." });
      } else {
        const url = URL.createObjectURL(restored.blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = safeDownloadName(restored.name);
        anchor.rel = "noopener";
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
        setStatus("Encrypted local file decrypted. Check your browser downloads.");
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Local restore failed.");
      toast({ title: "Local restore failed", description: "Wrong key, invalid file, or damaged backup. No records were overwritten.", variant: "destructive" });
    } finally {
      setBusy(false);
      if (localRestoreRef.current) localRestoreRef.current.value = "";
    }
  };

  const uploadFullVaultBackup = async () => {
    if (!connectedProvider) return;
    if (!validateEncryptionSecret(passphrase)) {
      toast({ title: "Encryption key required", description: "Enter your owner key or a 12+ character passphrase.", variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const backup = await exportLocalData();
      const file = new File([JSON.stringify(backup)], FULL_VAULT_BACKUP_NAME, { type: "application/json" });
      if (file.size > 15 * 1024 * 1024) {
        throw new Error("Your full vault backup exceeds 15 MB. Export a local backup and reduce large attachments before using this provider.");
      }
      const encrypted = await encryptExternalFile(file, passphrase, OWNER_SCOPE);
      const uploaded = await createProvider(connectedProvider).upload(createOpaqueExternalObjectName(), encrypted);
      setObjects((current) => [uploaded, ...current]);
      setStatus("Full vault encrypted and uploaded. Existing remote backups and local records were not changed.");
      toast({ title: "Full vault backup uploaded", description: "All HabitFlow records were encrypted on this device before upload." });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Full vault backup failed.");
      toast({ title: "Backup failed", description: error instanceof Error ? error.message : "Your local vault was not changed.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const restoreObject = async (object: RemoteEncryptedObject) => {
    if (!connectedProvider) return;
    if (passphrase.length < 12) {
      toast({ title: "Encryption passphrase required", description: "Use the passphrase that encrypted this file.", variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const envelope = await createProvider(connectedProvider).download(object);
      const restored = await decryptExternalFile(envelope, passphrase, OWNER_SCOPE);
      if (restored.name === FULL_VAULT_BACKUP_NAME) {
        const parsed = parseBackup(await restored.blob.text());
        if (!parsed.ok) throw new Error("Full vault backup validation failed: " + parsed.error);
        await mergeLocalData(parsed.backup);
        setStatus("Full vault restored and safely merged. Existing records were preserved; no remote backup was deleted.");
        toast({ title: "Full vault restored", description: "Records were merged with your current vault. Nothing was replaced or deleted." });
        return;
      }
      const url = URL.createObjectURL(restored.blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = safeDownloadName(restored.name);
      anchor.rel = "noopener";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setStatus(`Decrypted ${safeDownloadName(restored.name)}. Check your browser downloads.`);
      toast({ title: "File decrypted", description: "The restored file was downloaded to your device." });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Restore failed.");
      toast({ title: "Restore failed", description: "Wrong passphrase or damaged backup. No remote file was changed.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Cloud className="h-5 w-5 text-primary" />Encrypted External Cloud Storage</CardTitle>
        <CardDescription>
          Connect a cloud drive and manually upload or restore encrypted files. Encryption happens on this device before the provider receives data.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-2 sm:grid-cols-3">
          {PROVIDERS.map((provider) => (
            <div key={provider.id} className="rounded-lg border p-3 space-y-2">
              <div className="font-medium text-sm">{provider.label}</div>
              <p className="text-xs text-muted-foreground min-h-8">{provider.note}</p>
              {provider.id === "google-drive" ? (
                <p className="text-[11px] text-muted-foreground">Optional setup: a Google OAuth web client ID in the browser build and its matching confidential secret in Vercel server settings. Never put the secret in the browser.</p>
              ) : (
                <div className="space-y-1">
                  <Label htmlFor={provider.id + "-client-id"} className="text-[11px]">Your public app ID</Label>
                  <Input id={provider.id + "-client-id"} value={providerClientIds[provider.id]} onChange={(event) => setProviderClientIds((current) => ({ ...current, [provider.id]: event.target.value }))} placeholder="Paste app client ID / key" className="h-8 text-xs" />
                  <Button type="button" size="sm" variant="outline" className="w-full" onClick={() => saveProviderClientId(provider.id)}>Save app ID</Button>
                </div>
              )}
              <Button
                className="w-full"
                size="sm"
                variant={connectedProvider === provider.id ? "secondary" : "outline"}
                disabled={busy || !configured[provider.id] || connectedProvider === provider.id}
                onClick={() => { void connect(provider.id); }}
              >
                <Link2 className="h-4 w-4 mr-1" />{configured[provider.id] ? "Connect" : "Client ID needed"}
              </Button>
            </div>
          ))}
        </div>
        {connectedProvider && (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/50 p-3">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <span className="text-sm flex-1">Connected: {PROVIDERS.find((p) => p.id === connectedProvider)?.label}</span>
            <Button size="sm" variant="outline" onClick={() => void refreshObjects()} disabled={busy}>
              <RefreshCw className="h-4 w-4 mr-1" />Refresh
            </Button>
            <Button size="sm" variant="ghost" onClick={disconnect} disabled={busy}>
              <Unplug className="h-4 w-4 mr-1" />Disconnect
            </Button>
          </div>
        )}
        <div className="space-y-2">
          <Label htmlFor="external-storage-passphrase">Your encryption key / passphrase (BYOK)</Label>
          <Input
            id="external-storage-passphrase"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={1024}
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            placeholder="Paste your hfkey1: key or enter a 12+ character passphrase"
            disabled={busy}
          />
          <p className="text-xs text-muted-foreground">Use the exact same key on web and Android to restore. Your secret is held in this screen only. If lost, encrypted files cannot be recovered.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { const key = generateOwnerKey(); setPassphrase(key); toast({ title: "New owner key generated", description: "Download the recovery file and store it offline before encrypting anything." }); }}>
              <KeyRound className="h-4 w-4 mr-1" />Generate 256-bit owner key
            </Button>
            {isOwnerKey(passphrase) && <Button type="button" size="sm" variant="outline" onClick={() => downloadOwnerKeyRecoveryFile(passphrase)}>
              <Download className="h-4 w-4 mr-1" />Download recovery key
            </Button>}
          </div>
          {isOwnerKey(passphrase) && <p className="text-xs text-amber-700">Recovery file contains the key in plaintext. Keep it offline; never upload it beside encrypted backups.</p>}
        </div>

        <div className="space-y-2 rounded-md border p-3">
          <div className="font-medium text-sm">Local encrypted folder</div>
          <p className="text-xs text-muted-foreground">Choose a folder you control. HabitFlow writes only encrypted .hfe files there. Folder access is granted by your browser and held for this session.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => void chooseLocalFolder()} disabled={busy}>
              <Link2 className="h-4 w-4 mr-1" />{localDirectory ? "Change folder" : "Choose local folder"}
            </Button>
            {localDirectory && <Button type="button" size="sm" onClick={() => void backupFullVaultToLocalFolder()} disabled={busy || !validateEncryptionSecret(passphrase)}>
              <ShieldCheck className="h-4 w-4 mr-1" />Backup full vault to folder
            </Button>}
            <input ref={localRestoreRef} type="file" accept=".hfe,.json,application/json" className="hidden" onChange={(event) => void restoreLocalEncryptedFile(event.target.files?.[0])} />
            <Button type="button" size="sm" variant="secondary" onClick={() => localRestoreRef.current?.click()} disabled={busy || !validateEncryptionSecret(passphrase)}>
              <CloudDownload className="h-4 w-4 mr-1" />Restore encrypted local file
            </Button>
          </div>
          {localDirectory && <p className="text-xs text-muted-foreground">Selected folder: {localDirectory.name}</p>}
          <p className="text-xs text-muted-foreground">On Android, use the SAF companion for persistent folder permissions. Browser folder access is not silently persisted.</p>
        </div>

        {connectedProvider && (
          <>
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              onChange={(event) => void uploadSelectedFile(event.target.files?.[0])}
            />
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => fileRef.current?.click()} disabled={busy || !validateEncryptionSecret(passphrase)}>
                <CloudUpload className="h-4 w-4 mr-2" />Encrypt &amp; Upload File
              </Button>
              <Button onClick={() => void uploadFullVaultBackup()} disabled={busy || !validateEncryptionSecret(passphrase)} variant="secondary">
                <ShieldCheck className="h-4 w-4 mr-2" />Backup Full Vault
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Full-vault backups include your HabitFlow records and attachments. Restore validates the backup and merges records; it never replaces the current vault.</p>
            <div className="space-y-2">
              <div className="font-medium text-sm">Encrypted backups ({objects.length})</div>
              {objects.length === 0 ? (
                <p className="text-xs text-muted-foreground">No encrypted backups found in this provider's HabitFlow folder.</p>
              ) : objects.map((object) => (
                <div key={object.id} className="flex items-center gap-2 rounded-md border p-2">
                  <LockKeyhole className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate">{object.name}</div>
                    <div className="text-xs text-muted-foreground">{object.size ? `${(object.size / 1024).toFixed(1)} KB` : "Encrypted file"}</div>
                  </div>
                  <Button size="sm" variant="outline" disabled={busy || !validateEncryptionSecret(passphrase)} onClick={() => void restoreObject(object)}>
                    <CloudDownload className="h-4 w-4 mr-1" />Restore
                  </Button>
                </div>
              ))}
            </div>
          </>
        )}
        <p role="status" aria-live="polite" className="text-xs text-muted-foreground">{status}</p>
        <p className="text-xs text-muted-foreground border-t pt-3">
          Security note: providers can still see your account identity, access times, IP address and encrypted file sizes. Disconnecting only removes this session's token; it never deletes remote backups. Tokens are memory-only and expire when the page is closed or their short lifetime ends.
        </p>
      </CardContent>
    </Card>
  );
};
