# WhatsApp → Telegram PDF Forwarder

This Node.js tool links to a WhatsApp account using a terminal QR code, watches
chats for PDF documents, and forwards them to one Telegram group or forum topic
using a Telegram bot.

> **Important disclaimer:** This is an unofficial project and is not affiliated
> with, endorsed by, or sponsored by WhatsApp, Meta, or Telegram. Baileys uses an
> unofficial WhatsApp protocol, and automation may result in account
> restrictions. Use it only with your own account and with the consent of chat
> participants. You are responsible for complying with local privacy laws and
> the platforms' terms of service.

## How it works

```mermaid
flowchart LR
    A[WhatsApp linked device] -->|History sync and new messages| B[PDF detection]
    B --> C[Sequential processing queue]
    C --> D[Caption with source, sender, date, and filename]
    D -->|Telegram Bot API sendDocument| E[Telegram group or forum topic]
    C --> F[sent_pdfs.json duplicate log]
```

The tool requests the history WhatsApp offers to a newly linked device, then
processes new messages while it is running. It recognizes PDFs by
`application/pdf` MIME type or a `.pdf` filename extension. A local
`sent_pdfs.json` file prevents successfully forwarded and too-large documents
from being processed again.

## Prerequisites

- Node.js 20 or later and npm.
- A phone/account you are authorized to link to WhatsApp.
- A Telegram bot and a destination group where the bot can send documents.
- A terminal that can display a QR code.

## Setup

1. **Open the project in your terminal.** Clone the repository and enter its
   directory:

   ```bash
   git clone https://github.com/nur12islam/TgPdfF.git
   cd TgPdfF
   ```

   If you downloaded a ZIP instead, extract it and use `cd` to enter the
   extracted project folder.

2. **Create a Telegram bot.** In Telegram, message
   [@BotFather](https://t.me/BotFather), send `/newbot`, and follow the prompts.
   Keep the token private.
3. **Add the bot to your Telegram group.** Give it permission to send messages
   and documents. For a forum topic, create the topic and note its topic ID.
4. **Find the group chat ID.** Send a message in the group after adding the
   bot. Open `https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates` and find
   the group's `chat.id` (usually a negative number beginning with `-100`).
   If updates are empty, send a command addressed to the bot in the group or
   review the bot's privacy-mode settings with BotFather. Do not share the URL:
   it contains your bot token.
5. **Install dependencies and configure the environment** from the project
   directory:

   ```bash
   npm ci
   cp .env.example .env
   ```

   Open `.env` in a text editor and set `TELEGRAM_BOT_TOKEN` and
   `TELEGRAM_CHAT_ID`. Configure optional values as needed; see the table
   below.

6. **Start the forwarder** in the terminal:

   ```bash
   npm start
   ```

7. **Link WhatsApp.** When the QR appears in the terminal, open WhatsApp on
   your phone and go
   to **Settings → Linked Devices → Link a device**, then scan it. The linked
   session is stored in `auth_info/`; keep that directory private and backed
   up only as securely as your account credentials.

Keep the terminal open while the forwarder is running. Stop it with Ctrl+C; it
finishes queued work, saves its sent-file log, and closes the WhatsApp
connection. `auth_info/`, `.env`, logs, and `sent_pdfs.json` are excluded from
Git.

## Environment variables

| Variable                     | Required | Default         | Description                                               |
| ---------------------------- | -------- | --------------- | --------------------------------------------------------- |
| `TELEGRAM_BOT_TOKEN`         | Yes      | —               | Bot token from BotFather. Treat it as a password.         |
| `TELEGRAM_CHAT_ID`           | Yes      | —               | Numeric group chat ID or public `@username`.              |
| `TELEGRAM_MESSAGE_THREAD_ID` | No       | —               | Positive forum topic ID for forum groups.                 |
| `TIMEZONE`                   | No       | System timezone | IANA timezone used in captions, for example `Asia/Dhaka`. |
| `SEND_DELAY_MS`              | No       | `1500`          | Non-negative delay between successful uploads.            |
| `LOG_LEVEL`                  | No       | `info`          | One of `debug`, `info`, `warn`, or `error`.               |

## Caption example

```text
📍 From: Example project group
👤 Sent by: Alex (+15551234567)
🕒 Date & time: 02 Dec 2026, 10:06:56 am
📄 File: meeting-notes.pdf
```

Telegram captions are limited to 1024 characters; long values are shortened to
fit.

## Troubleshooting

- **QR code is not showing:** Confirm the terminal supports text output, check
  that the process is still running, and set `LOG_LEVEL=debug` for additional
  diagnostics. If the account is already linked, QR output may not be needed.
- **The bot is not posting:** Verify `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`,
  confirm the bot is in the destination group, and grant permission to send
  documents. For 400/401/403 responses, the log includes the likely issue.
- **429 errors:** Telegram may throttle uploads. The tool waits for Telegram's
  `retry_after` value before retrying. Reduce upload volume or increase
  `SEND_DELAY_MS` if rate limits continue.
- **WhatsApp logged out:** Delete `auth_info/` only if you intend to unlink the
  saved session, then restart and scan a new QR code. Never publish or send
  `auth_info/` to anyone.
- **WhatsApp connection closes with 405 or 428:** The app fetches the current
  WhatsApp Web version at startup. It also uses the Ubuntu Chrome profile: the
  macOS Desktop profile combined with full history sync makes WhatsApp close
  new pairings with 428. If 428 persists on a new pairing, delete `auth_info/`
  and restart; if it still fails, update Baileys.
- **A PDF is missing:** Check whether the linked device received the message in
  history sync, whether the document is over Telegram's 50 MB limit, and the
  process logs. Telegram API failures are reported but are not automatically
  retried indefinitely except for rate limits.

## Limitations

WhatsApp controls how much chat history a newly linked device receives, so a
full account archive is **not guaranteed**. Older messages or files that are
not sent in history sync cannot be discovered by this tool. New PDFs delivered
to the linked device while the forwarder is running are handled independently
of the initial history sync, provided the WhatsApp connection and Telegram API
remain available. Documents over Telegram's 50 MB limit are skipped and
recorded locally.

This tool forwards documents only; it does not archive all message content,
route different WhatsApp chats to different Telegram destinations, or recover
media unavailable from WhatsApp. The local sent-file log is capped at 10,000
message keys, so very old entries may eventually be eligible for processing
again if they reappear.

## Development

```bash
npm ci
npm run lint
npm run check
npm run format
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines and
[SECURITY.md](SECURITY.md) for private vulnerability reporting.
