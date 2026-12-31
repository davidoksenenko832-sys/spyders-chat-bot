# Orion Telegram Support Bot

Standalone support bot for a residential community. In private chat it accepts support requests and answers questions using Gemini or a configured Hugging Face Space. In one configured group, it exposes a small moderation command panel.

Moderation requires the bot to be a Telegram administrator. Each operator must be on the configured allowlist and be an administrator in the group. The bot checks the specific live Telegram permission needed for each action. It cannot grant itself rights or bypass Telegram permission checks.

## Features

- Private-chat menu with support, AI, and optional Iris entry points.
- Localized menus, support replies, privacy notices, and command descriptions for Russian, English, Spanish, Chinese, Hindi, Arabic, Portuguese, French, German, Japanese, Indonesian, Bengali, Turkish, and Urdu. The bot uses the Telegram profile language and falls back to English; AI replies are prompted in that language.
- Administrator-authored custom command descriptions and responses remain unchanged and are not automatically translated.
- `:panel` and inline menus with configurable quick buttons and command shortcuts.
- The community rules page is served at `/rules` (and `/`) with a responsive table of contents; `:rules` and its menu button include the public page link when a webhook/public URL is configured.
- The public runtime statistics dashboard is served at `/stats` and can be linked in Telegram with `:stats`; `/api/stats` returns process uptime, memory, and aggregate update/message/button counts since restart, not message content, user IDs, tickets, or moderation data.
- A standalone copy of the community rules and statistics site is in [`community-site/`](../community-site/). It can be deployed as a separate Render Static Site from this repository by setting its Root Directory to `community-site` and Publish Directory to `public`.
- `:games` and `:roulette` for a no-stakes number wheel; the game runs in this bot and needs no other bot.
- `:dice`, `:darts`, `:football`, `:basketball`, and `:bowling` use Telegram's built-in animations. They work from the mini-games buttons or as commands, with no stakes, external GIF files, or extra dependencies.
- `:rps` starts a quick rock-paper-scissors round against the bot with inline choice buttons.
- `:mafia` starts a group Mafia lobby for 5–20 players, with private roles/actions, voting, and persistent session state. Every player must open the bot privately with `/start` before the host starts the game; `:mafia end` lets the host finish it.
- `:party` (or `:quiz`) opens a group party-quiz lobby. The host can set the player cap (2–20) and choose 3, 5, or 10 rounds; participants answer with group buttons, and the host can reveal a round early or move on. Only one active game is allowed per group at a time.
- In ordinary groups, use the slash commands shown in Telegram's command menu (for example, `/party` or `/commands`). Telegram privacy mode can hide colon-prefixed messages unless the bot is an administrator or privacy mode is disabled. Public game and info commands are available in any group; moderation commands and `:modpanel` are limited to the configured group, and moderation still requires the operator allowlist plus Telegram admin rights. `:dashboard` is available privately to allowlisted operators.
- Tickets sent to the configured Telegram admin IDs.
- Admin replies to the ticket message are delivered to the ticket requester.
- `:ban <user_id>`, `:unban <user_id>`, `:mute <user_id> <minutes>`, `:delete` (as a reply), and `:user <user_id>` in the configured group.
- `:modpanel` opens an inline moderation console; selected actions still require typed input and a separate confirmation.
- `:poll Вопрос | Вариант 1 | Вариант 2` creates a native Telegram poll with 2–10 options in the configured group.
- `:pin` pins a message when the moderator replies to it; `:unpin` removes the active pinned message. The bot and operator need Telegram administrator pinning rights.
- Ban, unban, mute, and delete ask the initiating moderator to confirm; permissions are rechecked when confirmed.
- `:warn`, `:warnings`, and `:unwarn` provide a warning system. `AUTO_MUTE_ENABLED=true` optionally mutes on the third warning for 10 minutes.
- `WELCOME_ENABLED=true` enables new-member greetings. `FLOOD_PROTECTION_ENABLED=true` enables deletion of messages exceeding five per 10 seconds.
- Optional flood auto-ban: when enabled, repeated flood incidents can trigger a temporary ban. It is disabled by default, applies only in the configured group, skips allowlisted operators and Telegram group admins, and requires the bot's live ban permission. It uses no AI decisions. Configure `AUTO_BAN_ENABLED=true`, `AUTO_BAN_STRIKES` (2–10 incidents; default 3), and `AUTO_BAN_DURATION_MINUTES` (1–10080; default 1440). Each user's incident count has a 10-minute cooldown and a 24-hour window; `:clear floods` clears tracked incidents.
- `DUPLICATE_DETECTION_ENABLED=true` optionally flags repeated text in the configured group and stores deduplication fingerprints for up to 30 days.
- `ANTI_FRAUD_ENABLED=true` enables local, no-external-API checks in the configured group: messages linking to a Telegram-lookalike domain or asking for passwords, verification codes, private keys, or recovery phrases are deleted; shortened/punycode/IP links and financial solicitations are reported in the group for moderator review. Reposting the same link message by the same sender within 60 seconds deletes the repeat. This is a conservative heuristic, not a proof of fraud; it never bans users automatically and sends no text or IDs to third-party fraud services.
- `:sources` lists the MIT-compatible open-source projects whose behavior and architecture inform this implementation. GPL projects are not copied directly.
- `CAPTCHA_ENABLED=true` optionally enables an arithmetic CAPTCHA for new configured-group members. It is disabled by default; set `CAPTCHA_TTL_SECONDS` from 30 to 3600 to change the deadline.
- `:dashboard` gives allowlisted operators an inline private-chat view of dedupe counts, warning records, flood strikes, and Gemini budget usage.
- `:tickets` lists saved support requests. Operators can assign a ticket to themselves or mark it resolved from inline buttons.
- `:status`, `:budget`, and `:clear` expose persistent dedupe, warning, game, flood-strike, and Gemini-budget state to allowlisted administrators.
- `:privacy` explains provider routing, support-ticket handling, and moderation logs to users.
- Per-process limit of five combined AI requests and support tickets per Telegram user per minute to reduce spam and accidental provider-cost spikes. The limit resets on restart and is not shared across multiple server instances.
- Optional authenticated integration API for submitting support requests from other services; it has no moderation or arbitrary-command endpoint.
- Public moderation action announcements in the group and structured server logs; no external profile scraping.
- Automated group actions are disabled by default. Enable only the needed features with `WELCOME_ENABLED`, `CAPTCHA_ENABLED`, `FLOOD_PROTECTION_ENABLED`, `DUPLICATE_DETECTION_ENABLED`, `AUTO_MUTE_ENABLED`, and `AUTO_BAN_ENABLED`; set each explicitly to `true`. AI message classification never performs bans or mutes.
- Publicly editable welcome text, menu labels, and up to 50 static custom commands in `settings.json`.
- Browser anti-fraud MVP for GitHub Pages: static `/antifraud` page, a 5-second activation delay, cold-start warm-up retries, browser telemetry, arithmetic or Cloudflare Turnstile CAPTCHA, salted cluster IDs, risk scoring, replay-safe verification, and a re-check screen for appeals.
- Gemini and optional Gradio-compatible Hugging Face Space providers.
- Webhook secret verification and a health endpoint for Cloud Run.

## Run locally

1. In Telegram, open the official `@BotFather` (verified account) and send:

   ```text
   /newbot
   ```

   When asked for a display name, enter `Домовой — помощник ЖК`. When asked for a username, try `DomovoyZhKBot` (or another available name ending in `bot`; usernames must be unique). BotFather then gives you the bot token. Keep it secret and put it only in your local `.env` as `BOT_TOKEN`.
2. Optional: use `/setdescription` and `/setabouttext` with BotFather to add a short public description and About text. Select your new bot when prompted.
3. Install Node.js 22 or later, Python 3, and `cloudflared`. Add `cloudflared` to `PATH` so the setup script can start a temporary HTTPS tunnel.
4. Run the one-file local setup:

   ```sh
   python setup_and_run.py
   ```

   It asks for the BotFather token, Gemini API key, your numeric Telegram user ID, and the negative ID of the moderation group. It generates a webhook secret, starts a temporary Cloudflare tunnel, writes `.env`, and launches the bot. Secrets are entered at the terminal and stay in the local `.env`; do not share or commit that file. Keep the setup window open during testing; `Ctrl+C` stops both the bot and the tunnel. If `.env` already exists, the script asks before replacing it.

5. Add the bot to your group and grant it administrator status with “Ban users”; grant “Delete messages” to enable `:delete`. Each operator must also be a group administrator with the corresponding right. Start a private chat with the bot using `/start` so it can message you.

For manual setup instead, copy `.env.example` to `.env`, fill in the required values, start your own public HTTPS tunnel to port 8080, then run:

   ```sh
   npm start
   ```

The bot itself runs on Node.js and has no npm dependencies to install. On startup it registers its webhook with Telegram. Telegram cannot send webhooks to `localhost`; the tunnel provides the public HTTPS address. The service listens on `PORT` (8080 by default); `GET /health` is the health check.

The moderation panel is a fixed list of bot commands, not a shell. It does not execute arbitrary terminal input, fetch dossiers from open APIs, or correlate users across external services. `:user` only shows Telegram profile fields and membership status returned by Telegram for that group.

The Mafia game engine is adapted from the MIT-licensed [Party Helper](https://github.com/KROWIEL/party-helper-bot); attribution and license text are in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md). Game roles and action prompts are sent only in private chats. Telegram bots cannot start a private conversation, so players need to open the bot and send `/start` before the host starts a game.

Edit `settings.json` to customize the welcome text, menu labels, and public response commands. A custom command has a lowercase `name`, a short `description`, and a plain-text `response`; set `buttonLabel` to bind it to a home-menu button (up to 8 buttons). Users can discover commands with `:commands`; Telegram's command menu uses slash syntax. These are static responses, not executable scripts. Restart the service after editing. Successful moderation actions are announced in the configured group with the moderator and affected Telegram ID so members can see what happened. Telegram shows moderation commands only in the configured group. `:privacy` describes what the service sends to AI providers, configured support admins, and operational logs.

## Integration API

Set `INTEGRATION_API_TOKEN` to a random URL-safe secret of at least 32 characters to enable the server-to-server endpoint. Generate one with `openssl rand -hex 32` and store it as a secret; leaving the variable empty disables the endpoint.

`POST /api/v1/support-requests` accepts JSON with a required `text` field (up to 2500 characters), and optional `source` and `reference` fields:

```json
{
  "text": "The building entry system is not working.",
  "source": "resident-portal",
  "reference": "case-4821"
}
```

Send the token in `Authorization: Bearer <token>` and use `Content-Type: application/json`. Valid requests are forwarded to the configured admin Telegram accounts and return `202` with a ticket ID. For retries, pass an `Idempotency-Key` header: repeating the same key and payload within 10 minutes returns the original ticket ID without sending a duplicate; using the key with a different payload returns `409`. The idempotency cache is in memory and is local to one server process.

This is a one-way support-request notification; it does not expose moderation actions, execute custom commands, or provide a reply callback. The API is limited to 30 new requests per minute per server process. The rate limit is not shared across multiple instances.

The public OpenAPI 3.1 specification is available at `GET /api/v1/openapi.json`, including while request submission is disabled.

## Configure providers

- **Gemini:** set `GEMINI_API_KEY`; optional `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite`. Requests use Google's Generative Language API.
- **Hugging Face Spaces:** set `HF_SPACE_API_URL` to the Space's Gradio API endpoint (including its API name, e.g. `/gradio_api/call/predict`). The Space must accept one string input and return a text output. Set `HF_TOKEN` only for private Spaces. `:ask` uses Gemini when configured, otherwise the Space; `:hf` explicitly selects the Space.
- **Iris Connect (optional):** connect this bot using Iris's supported flow, then set `IRIS_BOT_ID` and `IRIS_API_TOKEN` as secrets. `:irischeck <user_id>` calls only the documented `user_info/spam` endpoint and shows the `spam`, `scam`, and `ignore` flags. A spam/scam result only opens a human-confirmed ban prompt; it is a signal, not proof, and never auto-bans. The actual ban uses this bot's Telegram admin rights. The public [Iris API specification](https://github.com/lukinism/iris-api-spec) documents no moderation-ban endpoint; the [Iris command list](https://teletype.in/@iris_cm/commands) describes commands an administrator can use directly in chat. The bot does not impersonate an administrator or send commands as a user. Set `IRIS_BOT_URL` separately if you want an “Open Iris” link.

## Deploy to Render Free

Create a Render Web Service from this repository using the Node Dockerfile. Set `BOT_TOKEN`, `ADMIN_IDS`, `MODERATION_CHAT_ID`, and either `GEMINI_API_KEY` or `HF_SPACE_API_URL`. Add the bot as an administrator in the channel's linked discussion group with **Delete messages** and **Restrict members** rights. Set `ANTI_FRAUD_ENABLED=true`, `DUPLICATE_DETECTION_ENABLED=true`, and `CAPTCHA_ENABLED=true` in Render to enable link screening, duplicate checks, and new-member challenges. Set `RENDER_EXTERNAL_URL` to the service HTTPS URL (for example `https://your-service.onrender.com`) and Render will derive `https://your-service.onrender.com/telegram/webhook`.
Keep `FREE_MODE=true` and `GEMINI_DAILY_CAP` bounded to avoid unexpected paid usage. Telegram Bot API and the free AI/provider tiers remain sufficient for a small community bot; optional integrations stay off unless credentials are configured.

Without an external or webhook URL, the bot starts a Telegram polling loop instead of a webhook. The free plan can sleep when idle, so moderation may be delayed while Telegram wakes the service or retries a webhook. Link-repeat tracking and CAPTCHA challenges are in memory and reset on restarts; state in `state.json` is ephemeral on ephemeral Render disks. This free-tier setup is best-effort, not a 24/7 real-time guarantee. Use a persistent disk or external database and an always-on plan for production-critical moderation history.

To host the website separately, create a Render Static Site from this repository with Root Directory `community-site`, no build command, and Publish Directory `public`. It serves the rules at `/` and `/rules`, and statistics at `/stats`; the statistics page reads the bot's public aggregate API.

## Deploy to Google Cloud Run

Build and deploy the container with Cloud Run, set the environment variables above, and use the resulting HTTPS service URL plus `/telegram/webhook` as `WEBHOOK_URL`. Supply secrets through Secret Manager rather than committing them to source control. The service must be reachable by Telegram over HTTPS.

Tickets are delivered directly to admin DMs; no ticket database is required. Admins must start the bot privately before it can message them. Keep `ADMIN_IDS` restricted to trusted operators and configure only the intended group in `MODERATION_CHAT_ID`.

Run the local unit tests with `npm test`.

GitHub Actions runs the unit tests and builds the Docker image on pushes and pull requests targeting `main`. It does not ping or keep a Render service awake.
