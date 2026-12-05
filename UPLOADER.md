# TeleMovie Uploader Bot

For the complete production configuration audit, Cloudflare KV setup, Telegram
permissions, webhook commands, and manual end-to-end checklist, see
[`docs/UPLOADER_BOT_SETUP.md`](docs/UPLOADER_BOT_SETUP.md).

The uploader is a separate Telegram bot handled by the same Cloudflare Worker at:

```text
/webhook/uploader
```

The existing viewer bot remains available at `/` and `/webhook/viewer`.

## Required Cloudflare configuration

Create a KV namespace and bind it as `UPLOADER_SESSIONS`. The namespace stores one
short-lived session per uploader Telegram user ID. Sessions expire after 30 minutes and
are not held in Worker global memory.

Configure these runtime bindings:

- `UPLOADER_BOT_TOKEN` — Secret for the dedicated uploader bot.
- `UPLOADER_WEBHOOK_SECRET_TOKEN` — Secret used by Telegram's webhook header.
- `AUTHORIZED_UPLOADER_IDS` — comma-separated Telegram user IDs.
- `TMDB_API_KEY` — Secret for TMDB.
- `GEMINI_API_KEY` — Secret for Gemini.
- `GEMINI_MODEL` — for example `gemini-3.6-flash`.
- `MOVIE_CHANNEL_ID` — destination channel ID for published posts.
- `MOVIE_CATEGORY_CHANNEL_ID` — shared Movie category channel ID.
- `SERIES_CATEGORY_CHANNEL_ID` — shared Series category channel ID.
- `ONGOING_CATEGORY_CHANNEL_ID` — shared Ongoing category channel ID.
- `BOLLYWOOD_CATEGORY_CHANNEL_ID` — shared Bollywood category channel ID.
- `MOVIE_CATEGORY_INVITE_URL` — Viewer menu Movie invite link.
- `SERIES_CATEGORY_INVITE_URL` — Viewer menu Series invite link.
- `ONGOING_CATEGORY_INVITE_URL` — Viewer menu Ongoing invite link.
- `BOLLYWOOD_CATEGORY_INVITE_URL` — Viewer menu Bollywood invite link.

The viewer bot still requires its existing `BOT_TOKEN`, `WEBHOOK_SECRET_TOKEN`, channel
variables, and `AUTO_DELETE_SECONDS` bindings.

## Workflow

1. Authorized uploader sends `/start` and receives a persistent `Create Movie Post` reply keyboard.
2. The bot asks for the movie name and URL.
3. `Generating movie poster...` is shown before TMDB search.
4. TMDB search results are shown when multiple matches exist; selection shows the loading message again.
5. The selected movie's details are loaded.
6. Gemini writes a Myanmar synopsis; TMDB's overview is used as fallback.
7. The uploader selects a category and reviews the preview.
8. The final URL's last path segment is Base64 URL-safe encoded and placed in the
   fixed Viewer Bot deep link format `https://t.me/lynx_movie_store_bot?start=<encoded-slug>`.
9. Confirm publishes to `MOVIE_CHANNEL_ID` and the selected category channel; Cancel deletes the session.

Feedback buttons acknowledge 👍/👎 callback queries and log the movie ID. No database was
introduced solely for feedback; persistent counts are intentionally not claimed.

## Webhook registration

Register each bot separately. Replace placeholders locally and do not commit real values:

```bash
curl -X POST "https://api.telegram.org/bot<UPLOADER_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://<WORKER_SUBDOMAIN>.workers.dev/webhook/uploader","secret_token":"<UPLOADER_WEBHOOK_SECRET_TOKEN>","allowed_updates":["message","callback_query"]}'
```

The viewer bot should keep its current webhook URL or be moved explicitly to:

```text
https://<WORKER_SUBDOMAIN>.workers.dev/webhook/viewer
```

Do not change production webhooks without approval.

## Local testing

```powershell
Copy-Item .env.example .env
npm.cmd test
node --check worker.js
```

External APIs are mocked in tests. Production API credentials are not required to run the
test suite.
