import { safeLog } from "./security.service.js";

const GEMINI_TIMEOUT_MS = 15_000;

export async function generateMovieSynopsis({ apiKey, model, prompt }, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || GEMINI_TIMEOUT_MS;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const url = new URL(endpoint);
  url.searchParams.set("key", apiKey);

  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      signal: controller.signal
    });

    if (!response.ok) {
      safeLog("gemini_http_failure", { status: response.status });
      return null;
    }

    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts
      ?.map(part => typeof part?.text === "string" ? part.text : "")
      .join(" ")
      .trim();

    return text || null;
  } catch (error) {
    safeLog("gemini_request_failed", {
      errorType: controller.signal.aborted ? "TimeoutError" : (error?.name || "GeminiError")
    });
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}
