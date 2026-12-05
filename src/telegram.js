// Telegram alerts: free, instant, and they reach your own phone even when Nazar runs on another device.
// Setup: create a bot with @BotFather, paste its token in Settings, send the bot any message,
// then "Find my chat" reads the chat ID from the bot's updates.
import { notificationText } from './alerts.js';
import { fill, withDerived } from './engine/template.js';

const API = 'https://api.telegram.org';
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ICON = { out_of_stock: '🔴', below_map: '🟠', price_change: '🔵', back_in_stock: '🟢' };
const ORDER = { below_map: 0, out_of_stock: 1, price_change: 2, back_in_stock: 3 };
const MAX_LINES = 12;

async function call(token, method, body) {
  const res = await fetch(`${API}/bot${encodeURIComponent(token)}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  if (!json.ok) throw new Error(json.description || `telegram_http_${res.status}`);
  return json.result;
}

function link(e, platforms, productsById) {
  const platform = platforms[e.platform];
  const listing = productsById?.[e.productId]?.listings?.[e.platform];
  return platform?.productUrl && listing ? fill(platform.productUrl, withDerived(platform, listing)) : null;
}

/** One message per run that found changes, most urgent first, each line linking to the product. */
export function formatChanges(events, platforms, productsById = {}) {
  const sorted = [...events].sort((a, b) => ORDER[a.type] - ORDER[b.type]);
  const lines = sorted.slice(0, MAX_LINES).map((e) => {
    const { title, message } = notificationText(e, platforms[e.platform]?.label || e.platform);
    const url = link(e, platforms, productsById);
    const head = url ? `<a href="${esc(url)}">${esc(title)}</a>` : `<b>${esc(title)}</b>`;
    return `${ICON[e.type] || '•'} ${head}\n${esc(message)}`;
  });
  const more = sorted.length > MAX_LINES ? `\n…and ${sorted.length - MAX_LINES} more in Nazar.` : '';
  const where = sorted[0]?.locationName ? ` · ${esc(sorted[0].locationName)}` : '';
  return `<b>nazar</b> · ${sorted.length} change${sorted.length > 1 ? 's' : ''}${where}\n\n${lines.join('\n\n')}${more}`;
}

export async function sendTelegram(settings, text) {
  if (!settings?.telegramToken || !settings?.telegramChatId) return { skipped: true };
  await call(settings.telegramToken, 'sendMessage', {
    chat_id: settings.telegramChatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  });
  return { ok: true };
}

export async function telegramChanges(settings, events, platforms, productsById) {
  if (!events.length) return { skipped: true };
  return sendTelegram(settings, formatChanges(events, platforms, productsById));
}

/** Read the most recent chat that messaged the bot (so the user doesn't have to look up a chat ID). */
export async function findChat(token) {
  const updates = await call(token, 'getUpdates', { limit: 20, timeout: 0 });
  const msg = [...updates].reverse().map((u) => u.message || u.channel_post || u.my_chat_member).find((m) => m?.chat?.id);
  if (!msg) return null;
  const c = msg.chat;
  return { id: String(c.id), name: c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || 'your chat' };
}
