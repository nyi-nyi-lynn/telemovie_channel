import { safeLog } from "./security.service.js";

const TELEGRAM_API_TIMEOUT_MS = 10_000;

export function createTelegramClient(botToken, options = {}) {
  const baseUrl = `https://api.telegram.org/bot${botToken}`;
  const fetchImpl = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs || TELEGRAM_API_TIMEOUT_MS;

  return async function callApi(method, body) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(`${baseUrl}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      const result = await response.json();

      if (!result?.ok) {
        safeLog("telegram_api_failure", {
          method,
          errorCode: result?.error_code || "unknown"
        });
      }

      return result;
    } catch (error) {
      safeLog("telegram_api_request_failed", {
        method,
        errorType: controller.signal.aborted ? "TimeoutError" : (error?.name || "NetworkError")
      });

      return {
        ok: false,
        errorCode: controller.signal.aborted ? "TELEGRAM_TIMEOUT" : "TELEGRAM_NETWORK_ERROR"
      };
    } finally {
      clearTimeout(timeoutId);
    }
  };
}
