# TeleMovie Uploader Bot — Production Configuration and Manual Setup

This guide is based on the current repository source. It prepares the project for
production; it does not create Cloudflare resources, register webhooks, deploy the
Worker, or change production credentials.

## 1. Architecture and routes

The Worker entry point is `worker.js`. It routes two independent Telegram bots:

| Bot | Worker path | Required token |
| --- | --- | --- |
| Existing Viewer Bot | `/` or `/webhook/viewer` | `BOT_TOKEN` |
| Uploader Bot | `/webhook/uploader` | `UPLOADER_BOT_TOKEN` |

The uploader handler stores one short-lived conversation session per Telegram user
in the KV binding `UPLOADER_SESSIONS`. It calls TMDB for search/details, Gemini for
the Myanmar synopsis, and Telegram for preview/publishing. The viewer handler and
its existing menu, force-subscription, file-copy, and auto-delete behavior remain
in `worker.js`.

Movie viewing buttons use the fixed Viewer Bot deep-link prefix
`https://t.me/lynx_movie_store_bot?start=` followed by the Base64 URL-safe encoded
final path segment from the submitted movie URL.

## 2. Exact configuration audit

### Cloudflare Secrets

Set these with `wrangler secret put` or the Worker dashboard Secrets interface:

| Name | Used by | Purpose |
| --- | --- | --- |
| `BOT_TOKEN` | Viewer | Existing Viewer Bot token |
| `WEBHOOK_SECRET_TOKEN` | Viewer | Telegram webhook header secret |
| `UPLOADER_BOT_TOKEN` | Uploader | Dedicated Uploader Bot token |
| `UPLOADER_WEBHOOK_SECRET_TOKEN` | Uploader | Uploader webhook header secret |
| `TMDB_API_KEY` | Uploader | TMDB API authentication |
| `GEMINI_API_KEY` | Uploader | Gemini API authentication |

Never put any of these values in Git, `.env.example`, `wrangler.toml`, or log
messages. The repository does not track `.env` files.

### Plain Worker variables

Configure these as non-secret Worker environment variables. They are still
operationally sensitive and should not be committed with real values:

| Name | Required | Purpose |
| --- | --- | --- |
| `FILE_STORE_CHANNEL_ID` | Viewer | Existing file-store channel |
| `FORCE_SUB_CHANNEL_ID` | Viewer | Required subscription channel |
| `FORCE_SUB_CHANNEL_URL` | Viewer | Subscription invite/link shown to users |
| `BOT_USERNAME` | Viewer | Existing bot username used by deep links |
| `AUTO_DELETE_SECONDS` | Viewer | Viewer copied-file deletion delay; validated as 1–3600 |
| `MOVIE_CATEGORY_CHANNEL_ID` | Viewer + Uploader | Shared Movie category channel |
| `SERIES_CATEGORY_CHANNEL_ID` | Viewer + Uploader | Shared Series category channel |
| `ONGOING_CATEGORY_CHANNEL_ID` | Viewer + Uploader | Shared Ongoing category channel |
| `BOLLYWOOD_CATEGORY_CHANNEL_ID` | Viewer + Uploader | Shared Bollywood category channel |
| `MOVIE_CATEGORY_INVITE_URL` | Viewer | Movie category menu invite link; optional until available |
| `SERIES_CATEGORY_INVITE_URL` | Viewer | Series category menu invite link; optional until available |
| `ONGOING_CATEGORY_INVITE_URL` | Viewer | Ongoing category menu invite link; optional until available |
| `BOLLYWOOD_CATEGORY_INVITE_URL` | Viewer | Bollywood category menu invite link; optional until available |
| `AUTHORIZED_UPLOADER_IDS` | Uploader | Comma-separated Telegram numeric user IDs |
| `GEMINI_MODEL` | Uploader | Gemini model name, for example `gemini-3.6-flash` |
| `MOVIE_CHANNEL_ID` | Uploader | Destination channel for confirmed movie posts |

The Uploader Bot keeps a persistent `Create Movie Post` reply keyboard, asks for a
publishing category after generating the preview, and publishes the confirmed post
to both `MOVIE_CHANNEL_ID` and the selected shared category channel. The Viewer Bot
loads the same four category IDs from the shared variables.

The current `wrangler.toml` intentionally does not contain production values.
`keep_vars = true` allows dashboard-managed variables to remain in place during a
deployment.

### KV namespace

The exact binding name required by the source is:

```text
UPLOADER_SESSIONS
```

The namespace must be bound in `wrangler.toml` using its real ID:

```toml
[[kv_namespaces]]
binding = "UPLOADER_SESSIONS"
id = "<REAL_KV_NAMESPACE_ID>"
```

Do not use a made-up ID. The Worker returns `503` when this binding is missing.
Sessions use keys such as `uploader-session:<telegram-user-id>` and expire after
30 minutes.

## 3. Create and bind KV

Run these commands only after confirming the target Cloudflare account and Worker
name. Namespace creation and deployment modify Cloudflare resources.

```powershell
npx wrangler kv namespace create UPLOADER_SESSIONS --config wrangler.toml
```

Copy the returned production namespace ID into `wrangler.toml` as shown above.
For a separate non-production preview namespace, create it separately and use the
returned preview ID in a deliberate preview configuration; do not point tests at
the production namespace.

Verify the binding before deployment by checking that the final configuration has
the exact `binding = "UPLOADER_SESSIONS"` line and a real namespace ID. After a
manual deployment, a valid uploader webhook request should no longer return the
configuration `503`; the automated test suite uses an in-memory KV replacement.

## 4. Telegram setup

### Create the Uploader Bot

1. Open `@BotFather` in Telegram and run `/newbot`.
2. Choose a display name and a unique username.
3. Save the returned token in a password manager or Cloudflare Secret. Do not put
   it in chat, Git, or `.env.example`.
4. Keep this bot separate from the existing Viewer Bot and use the uploader token
   only for `/webhook/uploader`.

### Find uploader user IDs

Use a trusted Telegram user-ID bot or an equivalent trusted method to obtain each
uploader's numeric Telegram user ID. Put the comma-separated IDs in
`AUTHORIZED_UPLOADER_IDS`, for example:

```text
123456789,987654321
```

Unauthorized users are rejected on every uploader message. Do not use usernames as
authorization values.

### Destination channel

Add the Uploader Bot to the destination movie channel and grant it administrator
permission to post messages/photos. The bot must be able to publish to the channel.
Obtain the channel's numeric ID (normally beginning with `-100`) using a trusted
administrative method and set `MOVIE_CHANNEL_ID` to that value. No new channel ID is
invented by this project.

## 5. Set Cloudflare values

The following commands are ready to run after replacing placeholders locally.
Each `secret put` changes the selected Worker and requires production approval.
Wrangler prompts for the secret value from standard input.

```powershell
$worker = "lynx-movie-store-bot"

"<VIEWER_BOT_TOKEN>" | npx wrangler secret put BOT_TOKEN --name $worker
"<VIEWER_WEBHOOK_SECRET>" | npx wrangler secret put WEBHOOK_SECRET_TOKEN --name $worker
"<UPLOADER_BOT_TOKEN>" | npx wrangler secret put UPLOADER_BOT_TOKEN --name $worker
"<UPLOADER_WEBHOOK_SECRET>" | npx wrangler secret put UPLOADER_WEBHOOK_SECRET_TOKEN --name $worker
"<TMDB_API_KEY>" | npx wrangler secret put TMDB_API_KEY --name $worker
"<GEMINI_API_KEY>" | npx wrangler secret put GEMINI_API_KEY --name $worker
```

Plain variables can be entered in the Cloudflare Worker dashboard under Settings →
Variables and Secrets. If using Wrangler's deployment-time variables, replace all
placeholders first and review the command before running it:

```powershell
npx wrangler deploy --name lynx-movie-store-bot `
  --var "AUTHORIZED_UPLOADER_IDS:<TELEGRAM_USER_ID_1>,<TELEGRAM_USER_ID_2>" `
  --var "GEMINI_MODEL:gemini-2.0-flash" `
  --var "MOVIE_CHANNEL_ID:<MOVIE_CHANNEL_ID>" `
  --var "MOVIE_CATEGORY_CHANNEL_ID:<MOVIE_CATEGORY_CHANNEL_ID>" `
  --var "SERIES_CATEGORY_CHANNEL_ID:<SERIES_CATEGORY_CHANNEL_ID>" `
  --var "ONGOING_CATEGORY_CHANNEL_ID:<ONGOING_CATEGORY_CHANNEL_ID>" `
  --var "BOLLYWOOD_CATEGORY_CHANNEL_ID:<BOLLYWOOD_CATEGORY_CHANNEL_ID>" `
  --var "FILE_STORE_CHANNEL_ID:<FILE_STORE_CHANNEL_ID>" `
  --var "FORCE_SUB_CHANNEL_ID:<FORCE_SUB_CHANNEL_ID>" `
  --var "FORCE_SUB_CHANNEL_URL:https://t.me/<FORCE_SUB_CHANNEL>" `
  --var "BOT_USERNAME:<VIEWER_BOT_USERNAME>" `
  --var "AUTO_DELETE_SECONDS:28"
```

The deployment command above is a production-changing command. Prefer dashboard
variables when those are already managed there, and do not run it until the KV block
has been reviewed.

## 6. Webhook registration

Do not run these commands automatically. Replace the Worker hostname and secret
placeholders locally. The secret is sent in the Telegram API request and must match
the Worker secret exactly.

Uploader webhook:

```powershell
$uploaderToken = "<UPLOADER_BOT_TOKEN>"
$uploaderSecret = "<UPLOADER_WEBHOOK_SECRET>"
$workerBase = "https://<WORKER_SUBDOMAIN>.workers.dev"

Invoke-RestMethod -Method Post `
  -Uri "https://api.telegram.org/bot$uploaderToken/setWebhook" `
  -ContentType "application/json" `
  -Body (@{
    url = "$workerBase/webhook/uploader"
    secret_token = $uploaderSecret
    allowed_updates = @("message", "callback_query")
  } | ConvertTo-Json -Compress)
```

Viewer webhook (only if intentionally moving or registering it):

```powershell
$viewerToken = "<VIEWER_BOT_TOKEN>"
$viewerSecret = "<VIEWER_WEBHOOK_SECRET>"

Invoke-RestMethod -Method Post `
  -Uri "https://api.telegram.org/bot$viewerToken/setWebhook" `
  -ContentType "application/json" `
  -Body (@{
    url = "$workerBase/webhook/viewer"
    secret_token = $viewerSecret
    allowed_updates = @("message", "callback_query")
  } | ConvertTo-Json -Compress)
```

The viewer route also accepts `/`, so keep the currently registered viewer URL if
it is already working. Changing it is a manual production action.

Verify webhook registration without changing it:

```powershell
Invoke-RestMethod "https://api.telegram.org/bot$uploaderToken/getWebhookInfo"
Invoke-RestMethod "https://api.telegram.org/bot$viewerToken/getWebhookInfo"
```

Inspect `url`, `pending_update_count`, `last_error_date`, and `last_error_message`.
Never paste tokens or full authenticated URLs into public logs or issue reports.

## 7. Pre-deployment checklist

- [ ] Cloudflare account and Worker name are confirmed.
- [ ] Production KV namespace was created only with approval.
- [ ] `UPLOADER_SESSIONS` is bound to the correct production namespace ID.
- [ ] All six secrets are set without exposing their values.
- [ ] All viewer and uploader plain variables are set.
- [ ] Uploader Bot token is valid through `getMe`.
- [ ] TMDB API key is valid.
- [ ] Gemini API key and selected model are valid.
- [ ] Destination channel ID is confirmed.
- [ ] Uploader Bot is an administrator in the destination channel.
- [ ] Authorized uploader IDs are correct.
- [ ] Worker routes respond to `GET` health checks.
- [ ] Viewer webhook remains unchanged unless an explicit change was approved.

## 8. Manual end-to-end test plan

Use a test channel and test uploader where possible. Do not publish test content to
the real production channel.

1. Send `/start` to the Uploader Bot as an unauthorized user. Expected: access is
   rejected and no session is created.
2. Send `/start` as an authorized uploader. Expected: uploader menu appears.
3. Choose **Create Movie Post**. Expected: the bot requests a movie name.
4. Enter an empty or invalid name. Expected: the bot requests a non-empty name.
5. Enter a valid movie name. Expected: the bot requests a URL.
6. Enter an invalid URL. Expected: the bot rejects it without calling TMDB.
7. Enter a valid HTTP/HTTPS URL with a final path segment. Expected: TMDB search
   runs and an ambiguous search shows selectable title/year buttons.
8. Select the correct TMDB result. Expected: details, genres, runtime, rating, and
   poster are loaded.
9. Verify the Myanmar synopsis. Expected: Gemini output is used; if Gemini fails,
   the original TMDB overview is used safely.
10. Inspect the preview. Expected: poster or text fallback, title/year, metadata,
    overview, feedback buttons, and an encoded viewing URL button are present.
11. Press **Cancel**. Expected: session is deleted and nothing is published.
12. Repeat and press **Confirm**. Expected: Telegram confirms publication before
    the uploader receives success.
13. Press 👍 and 👎 on a published post. Expected: callback is acknowledged and a
    safe feedback event is logged; persistent counts are not claimed.
14. Use the Viewer Bot's existing `/start`, menu, force-subscription, and movie
    flow. Expected: existing viewer behavior remains operational.

## 9. Troubleshooting

| Symptom | Likely cause | Check |
| --- | --- | --- |
| `503` from uploader route | Missing secret, variable, or KV binding | Names must match this guide exactly; inspect Worker bindings |
| `401 Unauthorized` | Telegram secret header does not match | Re-register with `secret_token` equal to `UPLOADER_WEBHOOK_SECRET_TOKEN` |
| No Telegram updates | Wrong URL or stale webhook | `getWebhookInfo`, then check Worker hostname/path |
| TMDB search fails | Invalid key, quota, or outbound API failure | Check TMDB key and Worker logs; no raw API details are returned to users |
| Gemini text is absent | Invalid key/model, timeout, or empty response | Workflow should use the TMDB overview fallback |
| Publish fails | Bot is not channel admin or channel ID is wrong | Confirm admin post permission and `MOVIE_CHANNEL_ID` |
| Sessions reset | KV missing, wrong namespace, or expired 30-minute session | Verify `UPLOADER_SESSIONS` binding and namespace ID |
| Viewer rejects valid traffic | Viewer webhook secret missing/mismatched | Check `WEBHOOK_SECRET_TOKEN` and the registered viewer webhook |

## 10. Local validation

No production credentials are needed for the automated tests:

```powershell
npm.cmd test
node --check worker.js
Get-ChildItem -Recurse -File -Include *.js | ForEach-Object { node --check $_.FullName }
git diff --check
```

The tests mock Telegram, TMDB, and Gemini. They do not prove production credentials,
Cloudflare KV, Telegram permissions, webhook registration, or real channel publishing.

## 11. Status and manual actions

Completed in the repository: uploader routing, authorization, KV session logic,
TMDB/Gemini integration, URL encoding, preview/publish flow, tests, and this setup
documentation. No database schema or migration was changed.

Manual action required: create/bind the KV namespace, set Cloudflare secrets and
plain variables, create/configure the Telegram uploader bot, grant channel admin
permissions, confirm the destination channel, and register both webhooks as needed.

Explicit approval required: namespace creation, secret updates, plain-variable
updates, deployment, webhook changes, and any test publication to a production
channel.

Production readiness cannot be claimed until those manual prerequisites are applied
and verified in the target Cloudflare and Telegram accounts.
