import { strict as assert } from "node:assert";
import { test } from "node:test";
import worker from "../worker.js";

const ENV = {
  BOT_TOKEN: "viewer-token",
  WEBHOOK_SECRET_TOKEN: "viewer-secret",
  FILE_STORE_CHANNEL_ID: "-1002000000000",
  FORCE_SUB_CHANNEL_ID: "-1002000000001",
  FORCE_SUB_CHANNEL_URL: "https://t.me/example",
  BOT_USERNAME: "lynx_movie_store_bot",
  AUTO_DELETE_SECONDS: "28",
  MOVIE_CATEGORY_CHANNEL_ID: "-1001000000001",
  SERIES_CATEGORY_CHANNEL_ID: "-1001000000002",
  ONGOING_CATEGORY_CHANNEL_ID: "-1001000000003",
  BOLLYWOOD_CATEGORY_CHANNEL_ID: "-1001000000004",
  MOVIE_CATEGORY_INVITE_URL: "https://t.me/+movie-test",
  SERIES_CATEGORY_INVITE_URL: "https://t.me/+series-test",
  ONGOING_CATEGORY_INVITE_URL: "https://t.me/+ongoing-test",
  BOLLYWOOD_CATEGORY_INVITE_URL: "https://t.me/+bollywood-test"
};

function request(update, secret = ENV.WEBHOOK_SECRET_TOKEN) {
  return new Request("https://example.workers.dev/webhook/viewer", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": secret
    },
    body: JSON.stringify(update)
  });
}

test("viewer route preserves the main four-button reply keyboard", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ method: url.pathname.split("/").pop(), body });
    if (url.pathname.endsWith("/getChatMember")) {
      return new Response(JSON.stringify({ ok: true, result: { status: "member" } }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  };

  try {
    const response = await worker.fetch(request({
      update_id: 1,
      message: { chat: { id: 1001 }, from: { id: 1001 }, text: "/start" }
    }), ENV, { waitUntil() {} });

    assert.equal(response.status, 200);
    const welcome = calls.find(call => call.method === "sendMessage");
    assert.deepEqual(welcome.body.reply_markup.keyboard, [
      [{ text: "🍿 Movies" }, { text: "🎞️ Series" }],
      [{ text: "⚡ Ongoing" }, { text: "✨ Bollywood" }]
    ]);

    await worker.fetch(request({
      update_id: 2,
      message: { chat: { id: 1001 }, from: { id: 1001 }, text: "🍿 Movies" }
    }), ENV, { waitUntil() {} });
    const movieCard = calls.at(-1);
    assert.equal(movieCard.body.reply_markup.inline_keyboard[0][0].url, ENV.MOVIE_CATEGORY_INVITE_URL);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("viewer route rejects an invalid webhook secret", async () => {
  const response = await worker.fetch(request({ message: { chat: { id: 1001 }, from: { id: 1001 }, text: "/start" } }, "wrong"), ENV, { waitUntil() {} });
  assert.equal(response.status, 401);
});
