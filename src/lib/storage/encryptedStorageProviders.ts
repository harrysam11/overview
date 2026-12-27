import {
  parseEncryptedExternalFile,
  validateEncryptedExternalFile,
  type EncryptedExternalFile,
} from "./encryptedExternalFile";

export interface RemoteEncryptedObject {
  id: string;
  name: string;
  size?: number;
  createdAt?: string;
}
export interface EncryptedStorageProvider {
  readonly provider: "google-drive" | "onedrive" | "dropbox";
  list(): Promise<RemoteEncryptedObject[]>;
  upload(objectName: string, envelope: EncryptedExternalFile): Promise<RemoteEncryptedObject>;
  download(object: RemoteEncryptedObject): Promise<EncryptedExternalFile>;
  /** Explicit remote deletion only. Never call during disconnect or local deletion. */
  delete(object: RemoteEncryptedObject): Promise<void>;
}
export type AccessTokenSource = () => Promise<string>;

const OBJECT_NAME_PATTERN = /^hf-[A-Za-z0-9_-]{20,40}\.hfe$/;
const safeObjectName = (name: string) => {
  if (!OBJECT_NAME_PATTERN.test(name)) throw new Error("Invalid encrypted backup object name.");
  return name;
};
const isOurObjectName = (name: unknown): name is string =>
  typeof name === "string" && OBJECT_NAME_PATTERN.test(name);
const token = async (source: AccessTokenSource) => {
  const value = await source();
  if (!value || value.length > 16_384) throw new Error("Cloud provider is not connected. Reconnect and try again.");
  return value;
};
const responseOrThrow = async (response: Response, operation: string) => {
  if (!response.ok) throw new Error(`${operation} failed (HTTP ${response.status}). Reconnect the provider or try again.`);
  return response;
};
const parseEnvelope = async (response: Response): Promise<EncryptedExternalFile> =>
  parseEncryptedExternalFile(await response.json());

const parseGoogleFile = (value: any): RemoteEncryptedObject => ({
  id: String(value.id), name: safeObjectName(String(value.name)),
  size: Number.isFinite(Number(value.size)) ? Number(value.size) : undefined,
  createdAt: typeof value.createdTime === "string" ? value.createdTime : undefined,
});

export const createGoogleDriveProvider = (getAccessToken: AccessTokenSource): EncryptedStorageProvider => {
  let folderId: string | null = null;
  let folderPromise: Promise<string> | null = null;
  const ensureBackupFolder = async (accessToken: string): Promise<string> => {
    if (folderId) return folderId;
    if (!folderPromise) {
      folderPromise = (async () => {
        const params = new URLSearchParams({
          spaces: "drive",
          q: "appProperties has { key='habitflow' and value='secure-backup-folder' } and trashed=false",
          pageSize: "1",
          fields: "files(id,name)",
        });
        const lookup = await responseOrThrow(await fetch(
          `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        ), "Google Drive folder lookup");
        const found = await lookup.json();
        if (Array.isArray(found.files) && found.files[0]?.id) return String(found.files[0].id);

        const created = await responseOrThrow(await fetch(
          "https://www.googleapis.com/drive/v3/files?fields=id%2Cname",
          {
            method: "POST",
            headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              name: "HabitFlow Backups",
              mimeType: "application/vnd.google-apps.folder",
              appProperties: { habitflow: "secure-backup-folder" },
            }),
          },
        ), "Google Drive folder creation");
        const folder = await created.json();
        if (typeof folder.id !== "string" || !folder.id) throw new Error("Google Drive did not return a backup folder ID.");
        return folder.id;
      })();
    }
    try {
      folderId = await folderPromise;
      return folderId;
    } catch (error) {
      folderPromise = null;
      throw error;
    }
  };

  return {
    provider: "google-drive",
    async list() {
      const accessToken = await token(getAccessToken);
      const parentId = await ensureBackupFolder(accessToken);
      const files: RemoteEncryptedObject[] = [];
      let pageToken: string | undefined;
      const seenPageTokens = new Set<string>();
      for (let page = 0; page < 100; page += 1) {
        const params = new URLSearchParams({
          spaces: "drive",
          q: `'${parentId}' in parents and trashed=false`,
          pageSize: "100",
          fields: "nextPageToken,files(id,name,size,createdTime)",
        });
        if (pageToken) params.set("pageToken", pageToken);
        const response = await responseOrThrow(await fetch(
          `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        ), "Google Drive list");
        const data = await response.json();
        if (Array.isArray(data.files)) {
          files.push(...data.files.filter((f: any) => isOurObjectName(f.name)).map(parseGoogleFile));
        }
        const next = typeof data.nextPageToken === "string" ? data.nextPageToken : "";
        if (!next) return files;
        if (seenPageTokens.has(next)) throw new Error("Google Drive returned a repeated page token.");
        seenPageTokens.add(next);
        pageToken = next;
      }
      throw new Error("Google Drive backup listing exceeded the 100-page safety limit.");
    },
    async upload(objectName, envelope) {
      const name = safeObjectName(objectName);
      const encrypted = validateEncryptedExternalFile(envelope);
      const accessToken = await token(getAccessToken);
      const parentId = await ensureBackupFolder(accessToken);
      const boundary = `habitflow_${crypto.randomUUID().replace(/-/g, "")}`;
      const metadata = JSON.stringify({ name, mimeType: "application/json", parents: [parentId] });
      const payload = JSON.stringify(encrypted);
      const body = [
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
        `--${boundary}\r\nContent-Type: application/json\r\n\r\n${payload}\r\n`,
        `--${boundary}--`,
      ].join("");
      const response = await responseOrThrow(await fetch(
        "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id%2Cname%2Csize%2CcreatedTime",
        { method: "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": `multipart/related; boundary=${boundary}` }, body },
      ), "Google Drive upload");
      return parseGoogleFile(await response.json());
    },
    async download(object) {
      const accessToken = await token(getAccessToken);
      const response = await responseOrThrow(await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(object.id)}?alt=media`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      ), "Google Drive download");
      return parseEnvelope(response);
    },
    async delete(object) {
      const accessToken = await token(getAccessToken);
      await responseOrThrow(await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(object.id)}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` } },
      ), "Google Drive delete");
    },
  };
};

const parseOneDriveItem = (value: any): RemoteEncryptedObject => ({
  id: String(value.id), name: safeObjectName(String(value.name)),
  size: Number.isFinite(Number(value.size)) ? Number(value.size) : undefined,
  createdAt: typeof value.createdDateTime === "string" ? value.createdDateTime : undefined,
});
export const createOneDriveProvider = (getAccessToken: AccessTokenSource): EncryptedStorageProvider => ({
  provider: "onedrive",
  async list() {
    const accessToken = await token(getAccessToken);
    const items: RemoteEncryptedObject[] = [];
    let nextUrl: string | null = "https://graph.microsoft.com/v1.0/me/drive/special/approot/children?$select=id,name,size,createdDateTime";
    const seenUrls = new Set<string>();
    for (let page = 0; page < 100 && nextUrl; page += 1) {
      const parsedUrl = new URL(nextUrl);
      if (parsedUrl.origin !== "https://graph.microsoft.com" || !parsedUrl.pathname.startsWith("/v1.0/")) {
        throw new Error("OneDrive returned an unsafe pagination URL.");
      }
      if (seenUrls.has(parsedUrl.toString())) throw new Error("OneDrive returned a repeated pagination URL.");
      seenUrls.add(parsedUrl.toString());
      const response = await responseOrThrow(await fetch(parsedUrl.toString(), {
        headers: { Authorization: `Bearer ${accessToken}` },
      }), "OneDrive list");
      const data = await response.json();
      if (Array.isArray(data.value)) {
        items.push(...data.value.filter((v: any) => isOurObjectName(v.name)).map(parseOneDriveItem));
      }
      nextUrl = typeof data["@odata.nextLink"] === "string" ? data["@odata.nextLink"] : null;
    }
    if (nextUrl) throw new Error("OneDrive backup listing exceeded the 100-page safety limit.");
    return items;
  },
  async upload(objectName, envelope) {
    const name = safeObjectName(objectName);
    const encrypted = validateEncryptedExternalFile(envelope);
    const accessToken = await token(getAccessToken);
    const response = await responseOrThrow(await fetch(
      `https://graph.microsoft.com/v1.0/me/drive/special/approot:/${encodeURIComponent(name)}:/content`,
      { method: "PUT", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, body: JSON.stringify(encrypted) },
    ), "OneDrive upload");
    return parseOneDriveItem(await response.json());
  },
  async download(object) {
    const accessToken = await token(getAccessToken);
    const response = await responseOrThrow(await fetch(
      `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(object.id)}/content`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    ), "OneDrive download");
    return parseEnvelope(response);
  },
  async delete(object) {
    const accessToken = await token(getAccessToken);
    await responseOrThrow(await fetch(
      `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(object.id)}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` } },
    ), "OneDrive delete");
  },
});

const parseDropboxItem = (value: any): RemoteEncryptedObject => ({
  id: String(value.id), name: safeObjectName(String(value.name)),
  size: Number.isFinite(Number(value.size)) ? Number(value.size) : undefined,
  createdAt: typeof value.server_modified === "string" ? value.server_modified : undefined,
});
export const createDropboxProvider = (getAccessToken: AccessTokenSource): EncryptedStorageProvider => ({
  provider: "dropbox",
  async list() {
    const accessToken = await token(getAccessToken);
    const items: RemoteEncryptedObject[] = [];
    let cursor: string | null = null;
    let hasMore = true;
    for (let page = 0; page < 100 && hasMore; page += 1) {
      const endpoint = cursor
        ? "https://api.dropboxapi.com/2/files/list_folder/continue"
        : "https://api.dropboxapi.com/2/files/list_folder";
      const body = cursor
        ? { cursor }
        : { path: "", recursive: false, include_deleted: false };
      const response = await responseOrThrow(await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }), "Dropbox list");
      const data = await response.json();
      if (Array.isArray(data.entries)) {
        items.push(...data.entries.filter((e: any) => e[".tag"] === "file" && isOurObjectName(e.name)).map(parseDropboxItem));
      }
      hasMore = data.has_more === true;
      if (hasMore) {
        if (typeof data.cursor !== "string" || !data.cursor || data.cursor === cursor) {
          throw new Error("Dropbox returned an invalid pagination cursor.");
        }
        cursor = data.cursor;
      }
    }
    if (hasMore) throw new Error("Dropbox backup listing exceeded the 100-page safety limit.");
    return items;
  },
  async upload(objectName, envelope) {
    const name = safeObjectName(objectName);
    const encrypted = validateEncryptedExternalFile(envelope);
    const accessToken = await token(getAccessToken);
    const response = await responseOrThrow(await fetch("https://content.dropboxapi.com/2/files/upload", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`, "Content-Type": "application/octet-stream",
        "Dropbox-API-Arg": JSON.stringify({ path: `/${name}`, mode: "add", autorename: false, mute: true }),
      },
      body: JSON.stringify(encrypted),
    }), "Dropbox upload");
    return parseDropboxItem(await response.json());
  },
  async download(object) {
    const accessToken = await token(getAccessToken);
    const response = await responseOrThrow(await fetch("https://content.dropboxapi.com/2/files/download", {
      headers: { Authorization: `Bearer ${accessToken}`, "Dropbox-API-Arg": JSON.stringify({ path: object.id }) },
    }), "Dropbox download");
    return parseEnvelope(response);
  },
  async delete(object) {
    const accessToken = await token(getAccessToken);
    await responseOrThrow(await fetch("https://api.dropboxapi.com/2/files/delete_v2", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ path: object.id }),
    }), "Dropbox delete");
  },
});
