import { afterEach, describe, expect, it, vi } from "vitest";
import {
  beginExternalProviderOAuth,
  completeExternalProviderOAuth,
  getExternalProviderAccessToken,
  getExternalProviderClientId,
  getExternalProviderClientIdConfigured,
  setExternalProviderClientId,
} from "./externalStorageOAuth";

const origin = "https://overview-silk.vercel.app";
const storage = new Map<string, string>();
const setupBrowser = () => {
  const assign = vi.fn();
  const replaceState = vi.fn();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal("window", {
    isSecureContext: true,
    location: {
      origin,
      pathname: "/data",
      href: `${origin}/data`,
      assign,
    },
    history: { replaceState },
  });
  vi.stubGlobal("document", { title: "HabitFlow" });
  return { assign, replaceState };
};
afterEach(() => {
  storage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("external provider OAuth", () => {
  it("uses PKCE and random state, then keeps only the access token in memory", async () => {
    vi.stubEnv("VITE_DROPBOX_APP_KEY", "synthetic-public-app-key");
    const browser = setupBrowser();
    await beginExternalProviderOAuth("dropbox");
    expect(browser.assign).toHaveBeenCalledOnce();
    const authorizationUrl = new URL(browser.assign.mock.calls[0][0]);
    expect(authorizationUrl.origin).toBe("https://www.dropbox.com");
    expect(authorizationUrl.searchParams.get("response_type")).toBe("code");
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizationUrl.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const pending = JSON.parse(storage.get("habitflow:external-storage:oauth-pending:v1") || "{}");
    expect(pending.state).toBe(authorizationUrl.searchParams.get("state"));
    expect(pending.verifier).toBeTruthy();
    expect(authorizationUrl.searchParams.has("client_secret")).toBe(false);

    (window.location as Location).href =
      `${origin}/data?code=synthetic-one-time-code&state=${encodeURIComponent(pending.state)}`;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      access_token: "synthetic-access-token-value-123456",
      expires_in: 3600,
      token_type: "bearer",
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(Promise.all([completeExternalProviderOAuth(), completeExternalProviderOAuth()]))
      .resolves.toEqual(["dropbox", "dropbox"]);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(storage.has("habitflow:external-storage:oauth-pending:v1")).toBe(false);
    await expect(getExternalProviderAccessToken("dropbox")).resolves.toBe("synthetic-access-token-value-123456");
  });

  it("rejects a mismatched state without exchanging the code", async () => {
    vi.stubEnv("VITE_DROPBOX_APP_KEY", "synthetic-public-app-key");
    const browser = setupBrowser();
    await beginExternalProviderOAuth("dropbox");
    (window.location as Location).href = `${origin}/data?code=synthetic-code&state=attacker-state`;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(completeExternalProviderOAuth()).rejects.toThrow("Cloud sign-in state verification failed.");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(browser.replaceState).toHaveBeenCalledOnce();
  });

  it("fails closed when a public client ID is not configured", async () => {
    vi.stubEnv("VITE_DROPBOX_APP_KEY", "");
    setupBrowser();
    await expect(beginExternalProviderOAuth("dropbox")).rejects.toThrow("Enter and save your public dropbox app ID");
    expect(storage.size).toBe(0);
  });
});

describe("owner-managed public OAuth app IDs", () => {
  it("stores OneDrive and Dropbox public identifiers locally without treating them as secrets", () => {
    const local = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => local.set(key, value),
      removeItem: (key: string) => local.delete(key),
    });
    vi.stubEnv("VITE_DROPBOX_APP_KEY", "build-fallback");
    setExternalProviderClientId("dropbox", "owner-dropbox-app-id");
    expect(getExternalProviderClientId("dropbox")).toBe("owner-dropbox-app-id");
    setExternalProviderClientId("dropbox", "");
    expect(getExternalProviderClientId("dropbox")).toBe("build-fallback");
    expect(() => setExternalProviderClientId("google-drive", "browser-secret")).toThrow("configured together in the server environment");
  });
  it("keeps every provider disabled when its optional app ID is missing", () => {
    vi.stubEnv("VITE_GOOGLE_DRIVE_CLIENT_ID", "");
    vi.stubEnv("VITE_ONEDRIVE_CLIENT_ID", "");
    vi.stubEnv("VITE_DROPBOX_APP_KEY", "");
    const local = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => local.set(key, value),
      removeItem: (key: string) => local.delete(key),
    });
    expect(getExternalProviderClientIdConfigured("google-drive")).toBe(false);
    expect(getExternalProviderClientIdConfigured("onedrive")).toBe(false);
    expect(getExternalProviderClientIdConfigured("dropbox")).toBe(false);
    setExternalProviderClientId("onedrive", "public-ms-app-id");
    setExternalProviderClientId("dropbox", "public-dropbox-app-key");
    expect(getExternalProviderClientIdConfigured("onedrive")).toBe(true);
    expect(getExternalProviderClientIdConfigured("dropbox")).toBe(true);
  });

});
