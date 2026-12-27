export type ExternalStorageProviderId = "google-drive" | "onedrive" | "dropbox";
interface ProviderOAuthConfig {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  scope: string;
  exchangeOnServer?: boolean;
  extraAuthorizationParams?: Record<string, string>;
}
interface PendingOAuth {
  provider: ExternalStorageProviderId;
  state: string;
  verifier: string;
  redirectUri: string;
  createdAt: number;
}
interface AccessTokenRecord { accessToken: string; expiresAt: number; }
const PENDING_KEY = "habitflow:external-storage:oauth-pending:v1";
const TOKEN_TTL_SKEW_MS = 60_000;
const MAX_PENDING_AGE_MS = 10 * 60_000;
const tokenCache = new Map<ExternalStorageProviderId, AccessTokenRecord>();

const CLIENT_ID_OVERRIDES_KEY = "habitflow:external-storage:public-client-ids:v1";
const readClientIdOverrides = (): Partial<Record<ExternalStorageProviderId, string>> => {
  try {
    const raw = localStorage.getItem(CLIENT_ID_OVERRIDES_KEY);
    if (!raw) return {};
    const value = JSON.parse(raw) as Record<string, unknown>;
    return {
      onedrive: typeof value.onedrive === "string" && value.onedrive.length <= 512 ? value.onedrive.trim() : undefined,
      dropbox: typeof value.dropbox === "string" && value.dropbox.length <= 512 ? value.dropbox.trim() : undefined,
    };
  } catch { return {}; }
};
export const getExternalProviderClientId = (provider: ExternalStorageProviderId): string => {
  if (provider === "google-drive") return env("VITE_GOOGLE_DRIVE_CLIENT_ID");
  const overrides = readClientIdOverrides();
  const configured = provider === "onedrive" ? overrides.onedrive : overrides.dropbox;
  return configured || (provider === "onedrive" ? env("VITE_ONEDRIVE_CLIENT_ID") : env("VITE_DROPBOX_APP_KEY"));
};
export const setExternalProviderClientId = (provider: ExternalStorageProviderId, value: string): void => {
  if (provider === "google-drive") throw new Error("Google OAuth client ID and confidential secret must be configured together in the server environment.");
  const normalized = value.trim();
  if (normalized.length > 512) throw new Error("OAuth client ID is too long.");
  const current = readClientIdOverrides();
  if (provider === "onedrive") current.onedrive = normalized || undefined;
  else current.dropbox = normalized || undefined;
  try {
    if (current.onedrive || current.dropbox) localStorage.setItem(CLIENT_ID_OVERRIDES_KEY, JSON.stringify(current));
    else localStorage.removeItem(CLIENT_ID_OVERRIDES_KEY);
  } catch { throw new Error("Could not save the public OAuth app ID in this browser."); }
};
const env = (key: string): string => {
  const value = import.meta.env[key] as string | undefined;
  return typeof value === "string" ? value.trim() : "";
};
const providerConfig = (provider: ExternalStorageProviderId): ProviderOAuthConfig => {
  if (provider === "google-drive") return {
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "/api/oauth/google/token",
    clientId: env("VITE_GOOGLE_DRIVE_CLIENT_ID"),
    scope: "https://www.googleapis.com/auth/drive.file",
    exchangeOnServer: true,
    extraAuthorizationParams: { access_type: "online", include_granted_scopes: "true" },
  };
  if (provider === "onedrive") return {
    authorizationEndpoint: "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
    tokenEndpoint: "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
    clientId: getExternalProviderClientId("onedrive"),
    scope: "Files.ReadWrite.AppFolder",
  };
  return {
    authorizationEndpoint: "https://www.dropbox.com/oauth2/authorize",
    tokenEndpoint: "https://api.dropboxapi.com/oauth2/token",
    clientId: getExternalProviderClientId("dropbox"),
    scope: "files.content.read files.content.write",
  };
};
const randomBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};
const randomString = (size = 32) => {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return randomBase64Url(bytes);
};
const sha256Challenge = async (verifier: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return randomBase64Url(new Uint8Array(digest));
};
const redirectUri = () => `${window.location.origin}/data`;
const assertSecureContext = () => {
  if (!window.isSecureContext || !crypto.subtle) {
    throw new Error("Cloud connections require HTTPS or localhost with Web Crypto enabled.");
  }
};
const savePending = (pending: PendingOAuth) => {
  try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending)); }
  catch { throw new Error("This browser cannot hold temporary sign-in state. Enable session storage and retry."); }
};
const readPending = (): PendingOAuth | null => {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PendingOAuth>;
    if (
      typeof value.provider !== "string" ||
      !["google-drive", "onedrive", "dropbox"].includes(value.provider) ||
      typeof value.state !== "string" || typeof value.verifier !== "string" ||
      typeof value.redirectUri !== "string" || typeof value.createdAt !== "number"
    ) return null;
    return value as PendingOAuth;
  } catch { return null; }
};
const clearPending = () => {
  try { sessionStorage.removeItem(PENDING_KEY); } catch { /* temporary state only */ }
};
const clearOAuthQuery = () => {
  const cleanUrl = new URL(window.location.href);
  for (const key of ["code", "state", "error", "error_description"]) cleanUrl.searchParams.delete(key);
  window.history.replaceState({}, document.title, cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
};

export const getExternalProviderClientIdConfigured = (provider: ExternalStorageProviderId): boolean =>
  Boolean(getExternalProviderClientId(provider));

export const beginExternalProviderOAuth = async (provider: ExternalStorageProviderId): Promise<void> => {
  assertSecureContext();
  const config = providerConfig(provider);
  if (!config.clientId) throw new Error(`Add the public ${provider} client ID to the Vercel environment and rebuild before connecting.`);
  const verifier = randomString(48);
  const state = randomString(32);
  const callback = redirectUri();
  savePending({ provider, state, verifier, redirectUri: callback, createdAt: Date.now() });
  const url = new URL(config.authorizationEndpoint);
  const params: Record<string, string> = {
    client_id: config.clientId,
    redirect_uri: callback,
    response_type: "code",
    scope: config.scope,
    state,
    code_challenge: await sha256Challenge(verifier),
    code_challenge_method: "S256",
    ...config.extraAuthorizationParams,
  };
  if (provider === "onedrive") params.response_mode = "query";
  if (provider === "dropbox") params.token_access_type = "online";
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  window.location.assign(url.toString());
};

const completeExternalProviderOAuthOnce = async (): Promise<ExternalStorageProviderId | null> => {
  const url = new URL(window.location.href);
  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");
  const oauthError = url.searchParams.get("error");
  if (!code && !oauthError) return null;
  clearOAuthQuery();
  const pending = readPending();
  clearPending();
  if (oauthError) throw new Error("The cloud provider sign-in was cancelled or denied.");
  if (!pending || Date.now() - pending.createdAt > MAX_PENDING_AGE_MS) {
    throw new Error("Cloud sign-in expired. Start the connection again.");
  }
  if (
    !returnedState || returnedState.length > 256 || returnedState !== pending.state ||
    window.location.origin + window.location.pathname !== pending.redirectUri
  ) throw new Error("Cloud sign-in state verification failed. No account was connected.");
  if (!code || code.length > 8192) throw new Error("The provider did not return a valid authorization code.");

  const config = providerConfig(pending.provider);
  let response: Response;
  if (config.exchangeOnServer) {
    response = await fetch(config.tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        codeVerifier: pending.verifier,
        redirectUri: pending.redirectUri,
      }),
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
    });
  } else {
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: config.clientId,
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
    });
    if (pending.provider === "onedrive") form.set("scope", config.scope);
    response = await fetch(config.tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  }
  if (!response.ok) throw new Error(`${pending.provider} sign-in could not be completed (HTTP ${response.status}). Check the app registration and redirect URI.`);
  const tokenData = await response.json() as { access_token?: unknown; expires_in?: unknown; token_type?: unknown };
  if (
    typeof tokenData.access_token !== "string" || tokenData.access_token.length < 20 ||
    tokenData.access_token.length > 16_384 ||
    (typeof tokenData.token_type === "string" && tokenData.token_type.toLowerCase() !== "bearer")
  ) throw new Error("The provider returned an invalid access token.");
  const expiresIn = typeof tokenData.expires_in === "number" && Number.isFinite(tokenData.expires_in)
    ? Math.max(60, Math.min(tokenData.expires_in, 86_400)) : 3600;
  tokenCache.set(pending.provider, { accessToken: tokenData.access_token, expiresAt: Date.now() + expiresIn * 1000 });
  return pending.provider;
};

let callbackCompletion: Promise<ExternalStorageProviderId | null> | null = null;
export const completeExternalProviderOAuth = (): Promise<ExternalStorageProviderId | null> => {
  // React StrictMode mounts effects twice in development. Share one callback
  // exchange so the one-time authorization code is never redeemed twice.
  if (!callbackCompletion) {
    const pending = completeExternalProviderOAuthOnce();
    callbackCompletion = pending;
    void pending.then(
      () => { if (callbackCompletion === pending) callbackCompletion = null; },
      () => { if (callbackCompletion === pending) callbackCompletion = null; },
    );
  }
  return callbackCompletion;
};

export const getExternalProviderAccessToken = async (provider: ExternalStorageProviderId): Promise<string> => {
  const token = tokenCache.get(provider);
  if (!token || token.expiresAt <= Date.now() + TOKEN_TTL_SKEW_MS) {
    tokenCache.delete(provider);
    throw new Error("Cloud connection expired or is not active. Reconnect this provider.");
  }
  return token.accessToken;
};
export const isExternalProviderConnected = (provider: ExternalStorageProviderId): boolean => {
  const token = tokenCache.get(provider);
  if (!token || token.expiresAt <= Date.now() + TOKEN_TTL_SKEW_MS) {
    tokenCache.delete(provider);
    return false;
  }
  return true;
};
export const disconnectExternalProvider = (provider: ExternalStorageProviderId): void => {
  tokenCache.delete(provider);
};
