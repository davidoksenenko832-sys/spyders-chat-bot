# Spyders Community Site

Static site for community rules and public runtime statistics.

## Pages

- `/` and `/rules` — community rules.
- `/stats` — live process and aggregate bot statistics.

The statistics page reads only the public aggregate endpoint at
`https://spyders-chat-bot.onrender.com/api/stats`. It does not collect or show
message text, user IDs, chat IDs, tickets, or moderation records.

## Deploy on Render

Create a **Static Site** connected to this repository. Use `public` as the
publish directory and leave the build command empty. The included `render.yaml`
can also be used to configure the service and its `/rules` and `/stats` rewrites.

The statistics page requires the bot API to allow cross-origin GET requests.
