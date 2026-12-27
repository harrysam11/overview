import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDropboxProvider,
  createGoogleDriveProvider,
  createOneDriveProvider,
} from "./encryptedStorageProviders";
import { encryptExternalFile, createOpaqueExternalObjectName } from "./encryptedExternalFile";

const accessToken = async () => "synthetic-access-token";
const makeFile = () => {
  const blob = new Blob(["private bytes"], { type: "text/plain" }) as File;
  Object.defineProperty(blob, "name", { value: "secret-name.txt" });
  return blob;
};
const envelope = async () => encryptExternalFile(makeFile(), "synthetic-provider-test-passphrase", "test-owner");
afterEach(() => vi.unstubAllGlobals());

describe("external provider adapters", () => {
  it.each([
    { label: "Google Drive", factory: createGoogleDriveProvider },
    { label: "OneDrive", factory: createOneDriveProvider },
    { label: "Dropbox", factory: createDropboxProvider },
  ])("$label uploads only the encrypted envelope and opaque object name", async ({ label, factory }) => {
    const encrypted = await envelope();
    const objectName = createOpaqueExternalObjectName();
    const fetchMock = vi.fn(async (url: RequestInfo | URL, _init?: RequestInit) => {
      if (label === "Google Drive" && String(url).includes("files?spaces=drive")) {
        return new Response(JSON.stringify({ files: [{ id: "folder-id", name: "HabitFlow Backups" }] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        id: "remote-id", name: objectName, size: 300,
        createdTime: "2026-01-01T00:00:00Z",
        createdDateTime: "2026-01-01T00:00:00Z",
        server_modified: "2026-01-01T00:00:00Z",
      }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = factory(accessToken);
    const result = await provider.upload(objectName, encrypted);
    expect(result.name).toBe(objectName);
    const init = fetchMock.mock.calls[fetchMock.mock.calls.length - 1][1] as RequestInit;
    const body = String(init.body);
    expect(body).toContain(encrypted.ciphertext);
    expect(body).not.toContain("secret-name.txt");
    expect(body).not.toContain("private bytes");
    expect(JSON.stringify(init.headers)).not.toContain("synthetic-provider-test-passphrase");
  });
  it("rejects a forged envelope before making a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const provider = createDropboxProvider(accessToken);
    const forged = {
      app: "habitflow-lifeos", format: "habitflow-encrypted-file", version: 1,
      kdf: "PBKDF2-SHA256", iterations: 310000,
      salt: "A".repeat(24), iv: "A".repeat(16), ciphertext: btoa("plain text"),
    };
    await expect(provider.upload(createOpaqueExternalObjectName(), forged as any))
      .rejects.toThrow("Only a locally encrypted or authenticated HabitFlow file can be uploaded.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("rejects unsafe remote object names before making a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const provider = createDropboxProvider(accessToken);
    await expect(provider.upload("../secret-name.txt", await envelope())).rejects.toThrow("Invalid encrypted backup object name.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("does not expose provider response bodies in HTTP errors", async () => {
    const fetchMock = vi.fn(async () => new Response("private provider error detail", { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = createDropboxProvider(accessToken);
    await expect(provider.list()).rejects.toThrow("Dropbox list failed (HTTP 403). Reconnect the provider or try again.");
  });
});
