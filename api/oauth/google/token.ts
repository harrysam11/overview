interface ApiRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}
interface ApiResponse {
  setHeader(name: string, value: string): void;
  status(code: number): ApiResponse;
  json(value: unknown): void;
}
const ALLOWED_ORIGINS = new Set([
  "https://overview-silk.vercel.app",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
]);
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

export default async function handler(req: ApiRequest, res: ApiResponse) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "POST") return res.status(405).json({ error: "method_not_allowed" });
  const originHeader = req.headers.origin;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return res.status(403).json({ error: "origin_not_allowed" });

  const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
  const code = body.code;
  const codeVerifier = body.codeVerifier;
  const redirectUri = body.redirectUri;
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_DRIVE_CLIENT_SECRET;
  const expectedRedirect = `${origin}/data`;

  if (
    !text(code, 8192) || !text(codeVerifier, 128) || codeVerifier.length < 43 ||
    !text(redirectUri, 512) || redirectUri !== expectedRedirect ||
    !clientId || !clientSecret
  ) return res.status(400).json({ error: "invalid_oauth_request_or_server_configuration" });

  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });

  try {
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!tokenResponse.ok) return res.status(502).json({ error: "google_token_exchange_failed" });
    const tokens = await tokenResponse.json() as {
      access_token?: unknown;
      expires_in?: unknown;
      token_type?: unknown;
    };
    if (
      typeof tokens.access_token !== "string" || tokens.access_token.length < 20 ||
      tokens.access_token.length > 16_384 ||
      (typeof tokens.token_type === "string" && tokens.token_type.toLowerCase() !== "bearer")
    ) return res.status(502).json({ error: "google_returned_invalid_token" });

    const expiresIn = typeof tokens.expires_in === "number" && Number.isFinite(tokens.expires_in)
      ? Math.max(60, Math.min(tokens.expires_in, 86_400)) : 3600;
    return res.status(200).json({
      access_token: tokens.access_token,
      expires_in: expiresIn,
      token_type: "Bearer",
    });
  } catch {
    return res.status(502).json({ error: "google_token_exchange_unavailable" });
  }
}
