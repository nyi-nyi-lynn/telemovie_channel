import { strict as assert } from "node:assert";
import { test } from "node:test";
import { handleUploaderRequest, UPLOADER_STATES } from "../handlers/uploader.handler.js";

class MemoryKV {
  constructor() {
    this.values = new Map();
  }

  async get(key) {
    return this.values.get(key) || null;
  }

  async put(key, value) {
    this.values.set(key, value);
  }

  async delete(key) {
    this.values.delete(key);
  }
}

const BASE_ENV = {
  UPLOADER_BOT_TOKEN: "uploader-token",
  UPLOADER_WEBHOOK_SECRET_TOKEN: "uploader-secret",
  AUTHORIZED_UPLOADER_IDS: "1001,1002",
  TMDB_API_KEY: "tmdb-key",
  GEMINI_API_KEY: "gemini-key",
  GEMINI_MODEL: "gemini-test",
  MOVIE_CHANNEL_ID: "-1009999999999",
  UPLOADER_SESSIONS: new MemoryKV()
};

function request(update, secret = BASE_ENV.UPLOADER_WEBHOOK_SECRET_TOKEN) {
  return new Request("https://example.workers.dev/webhook/uploader", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": secret
    },
    body: JSON.stringify(update)
  });
}

function message(userId, text) {
  return { update_id: Date.now(), message: { chat: { id: userId }, from: { id: userId }, text } };
}

function callback(userId, data) {
  return {
    update_id: Date.now(),
    callback_query: {
      id: `callback-${Date.now()}-${userId}`,
      from: { id: userId },
      data,
      message: { chat: { id: userId } }
    }
  };
}

function jsonResponse(data, ok = true, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" }
  });
}

async function withMockApis(callbackFn) {
  const originalFetch = globalThis.fetch;
  const calls = [];

  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    const method = url.hostname === "api.telegram.org"
      ? url.pathname.split("/").pop()
      : url.hostname === "api.themoviedb.org"
        ? url.pathname.endsWith("/search/movie") ? "tmdb-search" : "tmdb-details"
        : "gemini";
    calls.push({ method, body: options.body ? JSON.parse(options.body) : null });

    if (method === "tmdb-search") {
      return jsonResponse({ results: [{ id: 11, title: "Crazy Rich Asians", release_date: "2018-08-15", poster_path: "/poster.jpg" }] });
    }
    if (method === "tmdb-details") {
      return jsonResponse({ id: 11, title: "Crazy Rich Asians", release_date: "2018-08-15", poster_path: "/poster.jpg", runtime: 121, vote_average: 7, overview: "A family story.", genres: [{ name: "Comedy" }, { name: "Romance" }] });
    }
    if (method === "gemini") {
      return jsonResponse({ candidates: [{ content: { parts: [{ text: "မြန်မာ synopsis စမ်းသပ်စာသား ဖြစ်ပါသည်။" }] } }] });
    }
    return jsonResponse({ ok: true, result: { message_id: 55 } });
  };

  try {
    return await callbackFn(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("rejects unauthorized uploaders", async () => {
  const response = await withMockApis(() => handleUploaderRequest(request(message(9999, "/start")), BASE_ENV));
  assert.equal(response.status, 200);
});

test("rejects invalid uploader webhook secrets", async () => {
  const response = await handleUploaderRequest(request(message(1001, "/start"), "wrong"), BASE_ENV);
  assert.equal(response.status, 401);
});

test("runs the complete authorized preview and publishing workflow", async () => {
  const env = { ...BASE_ENV, UPLOADER_SESSIONS: new MemoryKV() };

  await withMockApis(async calls => {
    assert.equal((await handleUploaderRequest(request(message(1001, "/start")), env)).status, 200);
    await handleUploaderRequest(request(callback(1001, "u:create")), env);
    await handleUploaderRequest(request(message(1001, "Crazy Rich Asians")), env);
    await handleUploaderRequest(request(message(1001, "https://example.com/watch/crazy-rich-asians-2018?ref=test")), env);

    const state = JSON.parse(await env.UPLOADER_SESSIONS.get("uploader-session:1001"));
    assert.equal(state.state, UPLOADER_STATES.PREVIEWING_POST);
    assert.equal(
      state.post.encodedUrl,
      "https://t.me/lynx_movie_store_bot?start=Y3JhenktcmljaC1hc2lhbnMtMjAxOA=="
    );

    await handleUploaderRequest(request(callback(1001, "u:confirm")), env);
    assert.equal(await env.UPLOADER_SESSIONS.get("uploader-session:1001"), null);
    const publishedPhoto = calls.find(call => call.method === "sendPhoto" && call.body.chat_id === env.MOVIE_CHANNEL_ID);
    assert.ok(publishedPhoto);
    assert.equal(publishedPhoto.body.reply_markup.inline_keyboard[0][0].text, "🎬 WATCH MOVIE");
    assert.equal(publishedPhoto.body.reply_markup.inline_keyboard[0][0].url, state.post.encodedUrl);
  });
});

test("isolates concurrent uploader sessions by user ID", async () => {
  const env = { ...BASE_ENV, UPLOADER_SESSIONS: new MemoryKV() };

  await withMockApis(async () => {
    await handleUploaderRequest(request(message(1001, "/start")), env);
    await handleUploaderRequest(request(message(1002, "/start")), env);
    await handleUploaderRequest(request(callback(1001, "u:create")), env);
    await handleUploaderRequest(request(callback(1002, "u:create")), env);
    await handleUploaderRequest(request(message(1001, "Movie One")), env);
    await handleUploaderRequest(request(message(1002, "Movie Two")), env);

    const first = JSON.parse(await env.UPLOADER_SESSIONS.get("uploader-session:1001"));
    const second = JSON.parse(await env.UPLOADER_SESSIONS.get("uploader-session:1002"));
    assert.equal(first.movieName, "Movie One");
    assert.equal(second.movieName, "Movie Two");
  });
});

test("handles cancellation and missing KV configuration", async () => {
  const env = { ...BASE_ENV, UPLOADER_SESSIONS: new MemoryKV() };
  await withMockApis(async () => {
    await handleUploaderRequest(request(message(1001, "/start")), env);
    await handleUploaderRequest(request(callback(1001, "u:create")), env);
    await handleUploaderRequest(request(callback(1001, "u:cancel")), env);
    assert.equal(await env.UPLOADER_SESSIONS.get("uploader-session:1001"), null);
  });

  const missingKv = { ...BASE_ENV };
  delete missingKv.UPLOADER_SESSIONS;
  const response = await handleUploaderRequest(request(message(1001, "/start")), missingKv);
  assert.equal(response.status, 503);
});

test("acknowledges valid feedback callbacks", async () => {
  const env = { ...BASE_ENV, UPLOADER_SESSIONS: new MemoryKV() };
  const result = await withMockApis(async calls => {
    const response = await handleUploaderRequest(request(callback(9999, "feedback:up:11")), env);
    return { response, calls };
  });

  assert.equal(result.response.status, 200);
  assert.equal(result.calls.some(call => call.method === "answerCallbackQuery"), true);
});
