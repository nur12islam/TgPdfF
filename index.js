import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  Browsers
} from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';
import { Boom } from '@hapi/boom';
import 'dotenv/config';
import fs from 'fs';

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const AUTH_DIR = './auth_info';
const SENT_LOG = './sent_pdfs.json';

if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
  console.error('Missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID. Copy .env.example to .env and fill both in.');
  process.exit(1);
}

const logger = pino({ level: 'silent' });

// Keep track of message IDs already forwarded, so a restart doesn't re-send everything.
let sentIds = new Set();
if (fs.existsSync(SENT_LOG)) {
  try {
    sentIds = new Set(JSON.parse(fs.readFileSync(SENT_LOG, 'utf-8')));
  } catch {
    sentIds = new Set();
  }
}
function saveSentIds() {
  fs.writeFileSync(SENT_LOG, JSON.stringify([...sentIds]));
}

async function sendToTelegram(buffer, filename, caption) {
  const form = new FormData();
  form.append('chat_id', TELEGRAM_CHAT_ID);
  form.append('caption', caption.slice(0, 1024));
  form.append('document', new Blob([buffer], { type: 'application/pdf' }), filename || 'document.pdf');

  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendDocument`, {
    method: 'POST',
    body: form
  });
  const data = await res.json();
  if (!data.ok) {
    console.error(`Telegram upload failed for ${filename}:`, data.description);
    return false;
  }
  console.log(`Forwarded: ${filename}`);
  return true;
}

// Pulls a documentMessage with mimetype application/pdf out of a WhatsApp message,
// unwrapping ephemeral/view-once/caption wrappers along the way.
function extractPdfDocument(msg) {
  const m = msg.message;
  if (!m) return null;

  const inner =
    m.ephemeralMessage?.message ||
    m.viewOnceMessage?.message ||
    m.viewOnceMessageV2?.message ||
    m.viewOnceMessageV2Extension?.message ||
    m;

  if (inner.documentMessage?.mimetype === 'application/pdf') {
    return inner.documentMessage;
  }
  if (inner.documentWithCaptionMessage?.message?.documentMessage?.mimetype === 'application/pdf') {
    return inner.documentWithCaptionMessage.message.documentMessage;
  }
  return null;
}

// ---- Caption helpers -------------------------------------------------------

const groupNameCache = new Map();

async function getGroupName(sock, jid) {
  if (groupNameCache.has(jid)) return groupNameCache.get(jid);
  let name = jid;
  try {
    const meta = await sock.groupMetadata(jid);
    if (meta?.subject) name = meta.subject;
  } catch {
    // Metadata can fail (left the group, rate limit, etc.) — fall back to the JID.
  }
  groupNameCache.set(jid, name);
  return name;
}

function phoneFromJid(jid) {
  if (!jid || !jid.endsWith('@s.whatsapp.net')) return null;
  return '+' + jid.split('@')[0].split(':')[0];
}

function describeSender(msg) {
  if (msg.key.fromMe) return 'Me';
  const jid = msg.key.participant || msg.key.remoteJid;
  const phone =
    phoneFromJid(msg.key.participantPn) ||
    phoneFromJid(msg.key.senderPn) ||
    phoneFromJid(jid);
  const name = msg.pushName;
  if (name && phone) return `${name} (${phone})`;
  return name || phone || jid;
}

async function describeSource(sock, msg) {
  const jid = msg.key.remoteJid;
  if (jid?.endsWith('@g.us')) return `Group: ${await getGroupName(sock, jid)}`;
  if (jid === 'status@broadcast') return 'Status update';
  if (jid?.endsWith('@broadcast')) return 'Broadcast list';
  if (msg.key.fromMe) return `Private chat with ${phoneFromJid(jid) || jid}`;
  return 'Private chat';
}

function formatDateTime(msg) {
  const raw = msg.messageTimestamp;
  const seconds = raw && typeof raw === 'object' && raw.toNumber ? raw.toNumber() : Number(raw);
  if (!seconds) return 'Unknown';
  return new Date(seconds * 1000).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZone: process.env.TIMEZONE || undefined // e.g. Asia/Dhaka; defaults to this PC's timezone
  });
}

async function buildCaption(sock, msg, fileName) {
  const source = await describeSource(sock, msg);
  const sender = describeSender(msg);
  const when = formatDateTime(msg);
  return [
    `📍 From: ${source}`,
    `👤 Sent by: ${sender}`,
    `🕒 Date & time: ${when}`,
    `📄 File: ${fileName}`
  ].join('\n');
}

// ---------------------------------------------------------------------------

async function handleMessage(sock, msg) {
  const id = msg.key?.id;
  if (!id || sentIds.has(id)) return;

  const doc = extractPdfDocument(msg);
  if (!doc) return;

  try {
    const buffer = await downloadMediaMessage(
      msg,
      'buffer',
      {},
      { logger, reuploadRequest: sock.updateMediaMessage }
    );

    const fileName = doc.fileName || `${id}.pdf`;
    const caption = await buildCaption(sock, msg, fileName);

    const ok = await sendToTelegram(buffer, fileName, caption);
    if (ok) {
      sentIds.add(id);
      saveSentIds();
    }
  } catch (err) {
    console.error(`Failed to process PDF (${id}):`, err.message);
  }
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  const sock = makeWASocket({
    auth: state,
    logger,
    printQRInTerminal: false,
    browser: Browsers.macOS('Desktop'),
    // Ask WhatsApp to push as much chat history as it's willing to release to a
    // newly linked device. This is controlled by WhatsApp/your phone, not by this
    // script — see the README for what that means in practice.
    syncFullHistory: true
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('\nScan this with WhatsApp → Linked Devices → Link a device:\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      console.log('Connection closed.', shouldReconnect ? 'Reconnecting...' : 'Logged out — delete auth_info/ and restart to re-link.');
      if (shouldReconnect) start();
    } else if (connection === 'open') {
      console.log('Connected to WhatsApp. Waiting for history sync...');
    }
  });

  // Fired once per boot with batches of historical messages WhatsApp agrees to send.
  sock.ev.on('messaging-history.set', async ({ messages, isLatest }) => {
    console.log(`History sync batch: ${messages.length} messages`);
    for (const msg of messages) {
      await handleMessage(sock, msg);
    }
    if (isLatest) console.log('History sync complete. Now watching for new messages...');
  });

  // Forward new PDFs as they arrive from this point on.
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      await handleMessage(sock, msg);
    }
  });
}

start().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
