import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  Browsers
} from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';
import pino from 'pino';
import { Boom } from '@hapi/boom';
import 'dotenv/config';
import fs from 'node:fs';

const AUTH_DIR = './auth_info';
const SENT_LOG = './sent_pdfs.json';
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_SENT_IDS = 10_000;
const GROUP_CACHE_TTL_MS = 15 * 60 * 1000;
const FAILED_GROUP_CACHE_TTL_MS = 30 * 1000;
const MAX_RECONNECT_DELAY_MS = 60_000;
const PAIRING_RETRY_BASE_MS = 60_000;
const MAX_PAIRING_RETRY_DELAY_MS = 15 * 60 * 1000;
const VERSION_FETCH_TIMEOUT_MS = 10_000;
const FALLBACK_WA_VERSION = [2, 3000, 1056491763];
const LOG_LEVELS = ['debug', 'info', 'warn', 'error'];

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value)
    throw new Error(
      `Missing ${name}. Copy .env.example to .env and configure it.`
    );
  return value;
}

function readConfig() {
  const telegramBotToken = requiredEnv('TELEGRAM_BOT_TOKEN');
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(telegramBotToken)) {
    throw new Error('TELEGRAM_BOT_TOKEN does not look like a BotFather token.');
  }

  const telegramChatId = requiredEnv('TELEGRAM_CHAT_ID');
  if (
    !/^-?\d+$/.test(telegramChatId) &&
    !/^@[A-Za-z0-9_]{5,}$/.test(telegramChatId)
  ) {
    throw new Error(
      'TELEGRAM_CHAT_ID must be a numeric chat ID or a public @username.'
    );
  }

  const delayText = process.env.SEND_DELAY_MS ?? '1500';
  const sendDelayMs = Number(delayText);
  if (!Number.isSafeInteger(sendDelayMs) || sendDelayMs < 0) {
    throw new Error('SEND_DELAY_MS must be a non-negative integer.');
  }

  const threadText = process.env.TELEGRAM_MESSAGE_THREAD_ID?.trim();
  let messageThreadId;
  if (threadText) {
    messageThreadId = Number(threadText);
    if (!Number.isSafeInteger(messageThreadId) || messageThreadId <= 0) {
      throw new Error('TELEGRAM_MESSAGE_THREAD_ID must be a positive integer.');
    }
  }

  const timezone = process.env.TIMEZONE?.trim() || undefined;
  if (timezone) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone });
    } catch {
      throw new Error(`TIMEZONE is not a valid IANA timezone: ${timezone}`);
    }
  }

  const logLevel = (process.env.LOG_LEVEL || 'info').toLowerCase();
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new Error(`LOG_LEVEL must be one of: ${LOG_LEVELS.join(', ')}.`);
  }

  return {
    telegramBotToken,
    telegramChatId,
    sendDelayMs,
    messageThreadId,
    timezone,
    logLevel
  };
}

let config;
try {
  config = readConfig();
} catch (error) {
  console.error(
    `[${new Date().toISOString()}] ERROR Configuration error: ${error.message}`
  );
  process.exit(1);
}
const logger = pino({ level: 'silent' });

const levelValues = Object.fromEntries(
  LOG_LEVELS.map((level, index) => [level, index])
);
const log = Object.fromEntries(
  LOG_LEVELS.map((level) => [
    level,
    (...args) => {
      if (levelValues[level] >= levelValues[config.logLevel]) {
        const output =
          level === 'error'
            ? console.error
            : level === 'warn'
              ? console.warn
              : console.log;
        output(`[${new Date().toISOString()}] ${level.toUpperCase()}`, ...args);
      }
    }
  ])
);

let sentIds = new Set();
if (fs.existsSync(SENT_LOG)) {
  try {
    const savedIds = JSON.parse(fs.readFileSync(SENT_LOG, 'utf8'));
    if (
      !Array.isArray(savedIds) ||
      savedIds.some((id) => typeof id !== 'string')
    ) {
      throw new Error('Expected an array of message keys.');
    }
    sentIds = new Set(savedIds.slice(-MAX_SENT_IDS));
  } catch (error) {
    log.warn(
      `Could not read ${SENT_LOG}; starting with an empty sent-file log: ${error.message}`
    );
  }
}

function saveSentIds() {
  const tempFile = `${SENT_LOG}.${process.pid}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify([...sentIds]), { mode: 0o600 });
  fs.renameSync(tempFile, SENT_LOG);
}

function markProcessed(key) {
  sentIds.delete(key);
  sentIds.add(key);
  while (sentIds.size > MAX_SENT_IDS) {
    sentIds.delete(sentIds.values().next().value);
  }
  saveSentIds();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncate(value, maxLength) {
  if (value.length <= maxLength) return value;
  let result = '';
  let usedLength = 0;
  for (const character of value) {
    if (usedLength + character.length > maxLength - 1) break;
    result += character;
    usedLength += character.length;
  }
  return `${result}…`;
}

async function sendToTelegram(buffer, filename, caption) {
  const url = `https://api.telegram.org/bot${config.telegramBotToken}/sendDocument`;
  let networkRetries = 0;

  while (true) {
    const form = new FormData();
    form.append('chat_id', config.telegramChatId);
    if (config.messageThreadId)
      form.append('message_thread_id', String(config.messageThreadId));
    form.append('caption', caption);
    form.append(
      'document',
      new Blob([buffer], { type: 'application/pdf' }),
      filename || 'document.pdf'
    );

    let response;
    let data;
    try {
      response = await fetch(url, { method: 'POST', body: form });
      data = await response.json();
    } catch (error) {
      if (networkRetries >= 3) {
        log.error(
          `Telegram network request failed after 3 retries for "${filename}": ${error.message}`
        );
        return false;
      }
      const delay = 1000 * 2 ** networkRetries;
      networkRetries += 1;
      log.warn(
        `Telegram network error for "${filename}"; retrying in ${delay} ms (${networkRetries}/3).`
      );
      await sleep(delay);
      continue;
    }

    if (response.status === 429) {
      const retryAfter = Number(data.parameters?.retry_after);
      const delay =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : 1000;
      log.warn(
        `Telegram rate limit reached; retrying "${filename}" in ${delay} ms.`
      );
      await sleep(delay);
      continue;
    }

    if (response.status >= 500 && networkRetries < 3) {
      const delay = 1000 * 2 ** networkRetries;
      networkRetries += 1;
      log.warn(
        `Telegram server error ${response.status}; retrying "${filename}" in ${delay} ms (${networkRetries}/3).`
      );
      await sleep(delay);
      continue;
    }

    if (!response.ok || !data.ok) {
      const description = data.description || `HTTP ${response.status}`;
      if (response.status === 401) {
        log.error(
          'Telegram rejected the bot token (401). Check TELEGRAM_BOT_TOKEN.'
        );
      } else if (response.status === 403) {
        log.error(
          'Telegram denied the upload (403). Add the bot to the group and grant permission to send documents.'
        );
      } else if (response.status === 400) {
        log.error(
          `Telegram rejected the request (400). Check TELEGRAM_CHAT_ID and any forum topic ID: ${description}`
        );
      } else {
        log.error(`Telegram upload failed for "${filename}": ${description}`);
      }
      return false;
    }

    log.info(`Forwarded "${filename}" to Telegram.`);
    return true;
  }
}

function isPdfDocument(document) {
  return (
    document?.mimetype?.toLowerCase() === 'application/pdf' ||
    document?.fileName?.toLowerCase().endsWith('.pdf') === true
  );
}

function extractPdfDocument(message) {
  const content = message.message;
  if (!content) return null;

  const inner =
    content.ephemeralMessage?.message ||
    content.viewOnceMessage?.message ||
    content.viewOnceMessageV2?.message ||
    content.viewOnceMessageV2Extension?.message ||
    content;
  const document =
    inner.documentMessage ||
    inner.documentWithCaptionMessage?.message?.documentMessage;
  return isPdfDocument(document) ? document : null;
}

const groupNameCache = new Map();

async function getGroupName(sock, jid) {
  const now = Date.now();
  const cached = groupNameCache.get(jid);
  if (cached && cached.expiresAt > now) return cached.name;

  try {
    const metadata = await sock.groupMetadata(jid);
    const name = metadata?.subject || jid;
    groupNameCache.set(jid, { name, expiresAt: now + GROUP_CACHE_TTL_MS });
    return name;
  } catch (error) {
    const statusCode = new Boom(error)?.output?.statusCode;
    if (statusCode === 429) {
      log.warn(
        `WhatsApp rate-limited group metadata for ${jid}; using the chat ID temporarily.`
      );
    } else {
      log.warn(
        `Could not load group metadata for ${jid}; using the chat ID: ${error.message}`
      );
    }
    groupNameCache.set(jid, {
      name: jid,
      expiresAt: now + FAILED_GROUP_CACHE_TTL_MS
    });
    return jid;
  }
}

function phoneFromJid(jid) {
  if (!jid || !jid.endsWith('@s.whatsapp.net')) return null;
  return `+${jid.split('@')[0].split(':')[0]}`;
}

function describeSender(message) {
  if (message.key.fromMe) return 'Me';
  const jid = message.key.participant || message.key.remoteJid;
  const phone =
    phoneFromJid(message.key.participantPn) ||
    phoneFromJid(message.key.senderPn) ||
    phoneFromJid(jid);
  const name = message.pushName;
  if (name && phone) return `${name} (${phone})`;
  return name || phone || jid || 'Unknown';
}

async function describeSource(sock, message) {
  const jid = message.key.remoteJid;
  if (jid?.endsWith('@g.us')) return await getGroupName(sock, jid);
  if (jid === 'status@broadcast') return 'Status update';
  if (jid?.endsWith('@broadcast')) return 'Broadcast list';
  return 'Private chat';
}

function formatDateTime(message) {
  const raw = message.messageTimestamp;
  const seconds =
    raw && typeof raw === 'object' && raw.toNumber
      ? raw.toNumber()
      : Number(raw);
  if (!seconds) return 'Unknown';
  return new Date(seconds * 1000).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZone: config.timezone
  });
}

async function buildCaption(sock, message, filename) {
  const values = {
    source: await describeSource(sock, message),
    sender: describeSender(message),
    date: formatDateTime(message),
    filename
  };
  const limits = { source: 300, sender: 300, date: 100, filename: 500 };
  for (const key of Object.keys(values))
    values[key] = truncate(String(values[key]), limits[key]);

  const makeLines = () => [
    `📍 From: ${values.source}`,
    `👤 Sent by: ${values.sender}`,
    `🕒 Date & time: ${values.date}`,
    `📄 File: ${values.filename}`
  ];
  let lines = makeLines();
  let excess = lines.join('\n').length - 1024;
  for (const key of ['filename', 'sender', 'source', 'date']) {
    if (excess <= 0) break;
    const currentLength = values[key].length;
    const reduction = Math.min(excess, Math.max(0, currentLength - 16));
    values[key] = truncate(values[key], currentLength - reduction);
    excess -= reduction;
  }
  lines = makeLines();
  return truncate(lines.join('\n'), 1024);
}

let queueTail = Promise.resolve();
let shuttingDown = false;

async function processMessage(sock, message) {
  const messageId = message.key?.id;
  const remoteJid = message.key?.remoteJid;
  if (!messageId || !remoteJid) return;
  const messageKey = `${remoteJid}:${messageId}`;
  if (sentIds.has(messageKey)) return;

  const document = extractPdfDocument(message);
  if (!document) return;
  const fileSize = Number(document.fileLength);
  if (Number.isFinite(fileSize) && fileSize > MAX_FILE_BYTES) {
    log.warn(
      `Skipping "${document.fileName || messageId}" (${fileSize} bytes): Telegram's document limit is 50 MB.`
    );
    markProcessed(messageKey);
    return;
  }

  try {
    const buffer = await downloadMediaMessage(
      message,
      'buffer',
      {},
      { logger, reuploadRequest: sock.updateMediaMessage }
    );
    const filename = document.fileName || `${messageId}.pdf`;
    if (buffer.byteLength > MAX_FILE_BYTES) {
      log.warn(
        `Skipping "${filename}" (${buffer.byteLength} bytes): Telegram's document limit is 50 MB.`
      );
      markProcessed(messageKey);
      return;
    }

    const caption = await buildCaption(sock, message, filename);
    if (await sendToTelegram(buffer, filename, caption)) {
      markProcessed(messageKey);
      await sleep(config.sendDelayMs);
    }
  } catch (error) {
    log.error(`Failed to process PDF ${messageKey}: ${error.message}`);
  }
}

function enqueueMessage(sock, message) {
  if (shuttingDown) return queueTail;
  queueTail = queueTail
    .then(() => processMessage(sock, message))
    .catch((error) => log.error(`PDF queue failed: ${error.message}`));
  return queueTail;
}

function enqueueMessages(sock, messages) {
  for (const message of messages) enqueueMessage(sock, message);
}

let activeSocket;
let finishConnection;
let cancelReconnectDelay;
let connectionLoop;
let lastGoodWaVersion;

function waitBeforeReconnect(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cancelReconnectDelay = undefined;
      resolve();
    }, ms);
    cancelReconnectDelay = () => {
      clearTimeout(timer);
      cancelReconnectDelay = undefined;
      resolve();
    };
  });
}

async function resolveWaVersion() {
  const sources = [
    ['WhatsApp', fetchLatestWaWebVersion],
    ['Baileys', fetchLatestBaileysVersion]
  ];
  for (const [name, fetchVersion] of sources) {
    try {
      const { version, isLatest, error } = await fetchVersion({
        timeout: VERSION_FETCH_TIMEOUT_MS
      });
      if (isLatest) {
        lastGoodWaVersion = version;
        return version;
      }
      log.warn(
        `Could not fetch the latest WhatsApp Web version from ${name}: ${error?.message || 'unknown error'}`
      );
    } catch (error) {
      log.warn(
        `Could not fetch the latest WhatsApp Web version from ${name}: ${error.message}`
      );
    }
  }
  if (lastGoodWaVersion) {
    log.warn(
      `Using last known good WhatsApp Web version ${lastGoodWaVersion.join('.')}.`
    );
    return lastGoodWaVersion;
  }
  log.warn(
    `Using fallback WhatsApp Web version ${FALLBACK_WA_VERSION.join('.')}; if the connection still fails, update FALLBACK_WA_VERSION.`
  );
  return FALLBACK_WA_VERSION;
}

async function runConnections() {
  let reconnectAttempt = 0;
  let version;

  while (!shuttingDown) {
    if (!version || reconnectAttempt === 0) {
      version = await resolveWaVersion();
      log.info(`Using WhatsApp Web version ${version.join('.')}.`);
      if (shuttingDown) break;
    }

    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const socket = makeWASocket({
      auth: state,
      logger,
      printQRInTerminal: false,
      // macOS Desktop + syncFullHistory advertises DARWIN, which WhatsApp
      // terminates with 428; Ubuntu Chrome advertises WEB_BROWSER.
      browser: Browsers.ubuntu('Chrome'),
      version,
      syncFullHistory: true
    });
    activeSocket = socket;

    let connectedAt;
    let pairingBlocked = false;
    let finished = false;
    const closed = new Promise((resolve) => {
      finishConnection = (loggedOut = false) => {
        if (finished) return;
        finished = true;
        resolve(loggedOut);
      };
    });
    const onCredsUpdate = () => saveCreds();
    const onConnectionUpdate = (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        log.info(
          'Scan this QR with WhatsApp > Linked Devices > Link a device:'
        );
        qrcode.generate(qr, { small: true });
      }
      if (connection === 'open') {
        connectedAt = Date.now();
        log.info('Connected to WhatsApp. Waiting for history sync...');
      } else if (connection === 'close') {
        const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        const reason = lastDisconnect?.error?.message;
        log.warn(
          loggedOut
            ? 'WhatsApp logged out. Delete auth_info/ and restart to link again.'
            : `WhatsApp connection closed${statusCode ? ` (status ${statusCode})` : ''}${reason ? `: ${reason}` : ''}.`
        );
        if (statusCode === 405) {
          log.warn(
            'WhatsApp rejected the client version (405). Restart the app so it can fetch the latest WhatsApp Web version.'
          );
        } else if (statusCode === 428 && !state.creds.registered) {
          pairingBlocked = true;
          log.warn(
            'WhatsApp closed the new-device pairing (428). Retrying with a longer delay; if this persists, delete auth_info/ and restart.'
          );
        }
        finishConnection(loggedOut);
      }
    };
    const onHistory = ({ messages, isLatest }) => {
      log.info(`History sync batch: ${messages.length} messages.`);
      enqueueMessages(socket, messages);
      if (isLatest)
        log.info('History sync complete. Watching for new messages.');
    };
    const onMessages = ({ messages, type }) => {
      if (type === 'notify') enqueueMessages(socket, messages);
    };

    socket.ev.on('creds.update', onCredsUpdate);
    socket.ev.on('connection.update', onConnectionUpdate);
    socket.ev.on('messaging-history.set', onHistory);
    socket.ev.on('messages.upsert', onMessages);

    const loggedOut = await closed;
    socket.ev.removeAllListeners();
    try {
      socket.end();
    } catch (error) {
      log.warn(`Error closing the previous WhatsApp socket: ${error.message}`);
    }
    if (activeSocket === socket) activeSocket = undefined;
    finishConnection = undefined;

    if (shuttingDown || loggedOut) break;
    if (connectedAt && Date.now() - connectedAt > 30_000) reconnectAttempt = 0;
    const baseDelay = pairingBlocked ? PAIRING_RETRY_BASE_MS : 1000;
    const maxDelay = pairingBlocked
      ? MAX_PAIRING_RETRY_DELAY_MS
      : MAX_RECONNECT_DELAY_MS;
    const delay = Math.min(baseDelay * 2 ** reconnectAttempt, maxDelay);
    reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
    log.info(`Reconnecting to WhatsApp in ${delay} ms.`);
    await waitBeforeReconnect(delay);
  }
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`${signal} received; finishing queued PDFs and shutting down.`);
  await queueTail;
  try {
    saveSentIds();
  } catch (error) {
    log.error(`Could not flush ${SENT_LOG}: ${error.message}`);
  }
  finishConnection?.(false);
  cancelReconnectDelay?.();
  await connectionLoop;
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

connectionLoop = runConnections().catch((error) => {
  log.error(`Fatal error: ${error.stack || error.message}`);
  process.exitCode = 1;
});
