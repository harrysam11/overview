export interface ByokRemoteConfig { endpoint: string; model: string; apiKey: string; }

const resolveEndpoint = (value: string): string => {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("Enter a valid OpenAI-compatible HTTPS API endpoint."); }
  const localHost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localHost)) throw new Error("Remote AI endpoints must use HTTPS. HTTP is allowed only for localhost.");
  if (url.username || url.password || url.search || url.hash) throw new Error("The API endpoint must not contain credentials, query parameters, or fragments.");
  return url.toString().replace(/\/+$/, "");
};

/** Sends only the explicitly submitted prompt/context to the owner's chosen endpoint. The key is never persisted. */
export const promptByokRemote = async (prompt: string, context: string, config: ByokRemoteConfig): Promise<string> => {
  if (!config.apiKey || config.apiKey.length > 4096 || config.apiKey.trim() !== config.apiKey) throw new Error("Enter a valid API key (1–4,096 characters).");
  if (!config.model.trim() || config.model.length > 100) throw new Error("Enter a model name (up to 100 characters).");
  const endpoint = resolveEndpoint(config.endpoint);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(`${endpoint}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
      credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: controller.signal,
      body: JSON.stringify({ model: config.model.trim(), stream: false, messages: [
        { role: "system", content: context || "You are a concise personal habit coach." },
        { role: "user", content: prompt },
      ] }),
    });
    if (!response.ok) throw new Error(`AI provider request failed (HTTP ${response.status}). Check the endpoint, model, and API key.`);
    const data: unknown = await response.json();
    if (!data || typeof data !== "object") throw new Error("AI provider returned an invalid response.");
    const choices = (data as { choices?: unknown }).choices;
    if (!Array.isArray(choices) || !choices.length) throw new Error("AI provider returned no response.");
    const message = (choices[0] as { message?: { content?: unknown } })?.message;
    if (typeof message?.content !== "string" || !message.content.trim() || message.content.length > 100_000) throw new Error("AI provider returned an invalid or oversized response.");
    return message.content;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw new Error("AI provider request timed out.");
    if (error instanceof Error) throw error;
    throw new Error("Could not reach the configured AI provider.");
  } finally { clearTimeout(timer); }
};
