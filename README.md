# WhatsApp → Telegram PDF Forwarder

Links to your WhatsApp account from the terminal (QR code, like WhatsApp Web),
finds PDF documents in your chats, and forwards each one to a Telegram group
through a bot.

## Setup

```bash
npm install
cp .env.example .env
```

### 1. Create a Telegram bot
1. Message [@BotFather](https://t.me/BotFather) → `/newbot` → follow the prompts.
2. Copy the token it gives you into `.env` as `TELEGRAM_BOT_TOKEN`.
3. Add the bot to your target Telegram group, and make it an admin (or at
   least give it permission to send messages/files).

### 2. Find your Telegram chat ID
1. Send any message in the group.
2. Visit `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates` in a browser.
3. Look for `"chat":{"id":-100xxxxxxxxxx, ...}` — that number (it's negative
   for groups) goes in `.env` as `TELEGRAM_CHAT_ID`.

### 3. Run it
```bash
npm start
```
A QR code prints in the terminal. On your phone: **WhatsApp → Settings →
Linked Devices → Link a device**, then scan it. The session is saved in
`auth_info/`, so you won't need to re-scan on later runs unless you log out
or delete that folder.

## What it actually does

- On first connect, it asks WhatsApp for a history sync and scans whatever
  batch of past messages WhatsApp sends over, pulling out any PDF documents
  and uploading them to your Telegram group.
- After that, it stays running and forwards new PDFs as they arrive in real
  time.
- It keeps a local log (`sent_pdfs.json`) of message IDs already forwarded,
  so restarting the script won't re-send duplicates.

## Important limitation — please read

**This cannot guarantee "every PDF ever sent on the account."** WhatsApp's
multi-device protocol (which Baileys uses) controls how much chat history it
releases to a newly linked device — this script has no way to request more
than WhatsApp/your phone is willing to give. In practice that's typically
recent history (often the last several weeks to a few months, depending on
your phone and WhatsApp version), not a full account archive. Older PDFs
outside that window simply never show up in the sync event, so there's
nothing for the script to find.

What this *does* reliably cover:
- Whatever WhatsApp includes in the initial history sync.
- Every PDF sent/received from the moment it's running onward — this part is
  complete, not best-effort.

If you need older documents too, the only way is to open them manually on a
phone where they still exist and re-share them.

## Other things worth knowing

- **Unofficial API risk**: Baileys reverse-engineers WhatsApp's protocol.
  Accounts that automate heavily can get flagged or banned — same risk your
  existing Baileys bot already carries. Keep this on a number you're okay
  taking that risk with.
- **Running it long-term**: this is built for "leave a terminal open on your
  PC." If you later want it always-on (like your Render-hosted bot), the
  `auth_info/` folder needs to live on persistent storage — Render's free
  tier wipes ephemeral disk on restarts/spin-down.
- **Group vs. groups**: as written it forwards to a single Telegram chat ID.
  If you want per-WhatsApp-chat routing to different Telegram destinations,
  that's a small extension to `handleMessage()` in `index.js`.
