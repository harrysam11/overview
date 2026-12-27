import { afterEach, describe, expect, it, vi } from "vitest";
import { promptByokRemote } from "./byokRemoteClient";
afterEach(() => vi.unstubAllGlobals());
describe("remote AI BYOK client", () => {
  it("sends the key only in the authorization header", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: "Try a smaller habit." } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(promptByokRemote("help", "context", { endpoint: "https://api.example.test/v1", model: "m", apiKey: "secret-token" })).resolves.toBe("Try a smaller habit.");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.example.test/v1/chat/completions");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer secret-token");
    expect(String(init.body)).not.toContain("secret-token");
    expect(init.credentials).toBe("omit");
    expect(init.referrerPolicy).toBe("no-referrer");
  });
  it("rejects insecure remote endpoints and URL credentials", async () => {
    await expect(promptByokRemote("x", "", { endpoint: "http://api.example.test/v1", model: "m", apiKey: "secret-token" })).rejects.toThrow("must use HTTPS");
    await expect(promptByokRemote("x", "", { endpoint: "https://u:p@api.example.test/v1", model: "m", apiKey: "secret-token" })).rejects.toThrow("must not contain credentials");
  });
  it("allows localhost HTTP", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 })));
    await expect(promptByokRemote("x", "", { endpoint: "http://127.0.0.1:8080/v1", model: "m", apiKey: "local-key" })).resolves.toBe("ok");
  });
});
