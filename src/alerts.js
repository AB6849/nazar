import { fill, withDerived } from './engine/template.js';

// Compare each new observation with the previous one for the same series and
// emit events: price changes, stock flips, and dropping below the brand's MAP.

export function computeEvents(observations, latest, productsById, settings) {
  const events = [];
  for (const obs of observations) {
    if (!obs.ok || obs.discontinued) continue;
    const flipFlopping = obs.suppressed; // switching between stores: no price/stock alerts
    const prev = latest[obs.key];
    const product = productsById[obs.productId];
    const base = {
      productId: obs.productId,
      productName: obs.productName,
      platform: obs.platform,
      locationId: obs.locationId,
      locationName: obs.locationName,
      ts: obs.ts,
      price: obs.price,
      mrp: obs.mrp,
    };

    // An out-of-stock listing isn't selling at any price: no price or benchmark alerts for it.
    const selling = obs.inStock !== false;

    if (!flipFlopping && selling && prev?.ok && prev.price != null && obs.price != null && prev.price !== obs.price) {
      const pct = ((obs.price - prev.price) / prev.price) * 100;
      if (Math.abs(pct) >= (settings.priceAlertPct || 0)) {
        events.push({ ...base, type: 'price_change', from: prev.price, to: obs.price, pct: round1(pct) });
      }
    }

    if (!flipFlopping && settings.notifyStock && prev?.ok && prev.inStock !== obs.inStock) {
      events.push({ ...base, type: obs.inStock ? 'back_in_stock' : 'out_of_stock' });
    }

    const map = Number(product?.map);
    if (map > 0 && selling && obs.price != null && obs.price < map) {
      const wasBelow = flipFlopping || (prev?.ok && prev.inStock !== false && prev.price != null && prev.price < map);
      if (!wasBelow) events.push({ ...base, type: 'below_map', map });
    }
  }
  return events;
}

const round1 = (n) => Math.round(n * 10) / 10;

/** One alert's identity: the same change on the same listing at the same check. */
export const eventKey = (e) => [e.type, e.productId, e.platform, e.locationId, e.ts].join('|');

/** Drop repeated copies of the same alert, keeping the first. */
export function uniqueEvents(events) {
  const seen = new Set();
  return events.filter((e) => (seen.has(eventKey(e)) ? false : seen.add(eventKey(e))));
}

export function describeEvent(e, platformLabel = e.platform) {
  const where = `${e.productName} on ${platformLabel} (${e.locationName})`;
  switch (e.type) {
    case 'price_change':
      return `${where}: ₹${e.from} → ₹${e.to} (${e.pct > 0 ? '+' : ''}${e.pct}%)`;
    case 'out_of_stock':
      return `${where}: went out of stock`;
    case 'back_in_stock':
      return `${where}: back in stock at ₹${e.price}`;
    case 'below_map':
      return `${where}: ₹${e.price} is below your benchmark of ₹${e.map}`;
    default:
      return `${where}: ${e.type}`;
  }
}

const PRIORITY = { below_map: 0, out_of_stock: 1, price_change: 2, back_in_stock: 3 };
const CRITICAL = new Set(['below_map', 'out_of_stock']);
const rupee = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const MAX_SINGLE = 3; // more changes than this in one run become one summary notification

function productLink(e, platforms, productsById) {
  const platform = platforms[e.platform];
  const listing = productsById?.[e.productId]?.listings?.[e.platform];
  if (!platform?.productUrl || !listing) return null;
  return fill(platform.productUrl, withDerived(platform, listing));
}

// Short headline + detail for one change, e.g. "Zepto · Rice Face Wash" / "Went out of stock (₹256)".
export function notificationText(e, platformLabel = e.platform) {
  const title = `${platformLabel} · ${e.productName}`;
  switch (e.type) {
    case 'price_change':
      return { title, message: `${e.pct < 0 ? 'Price dropped' : 'Price went up'}: ${rupee(e.from)} → ${rupee(e.to)} (${e.pct > 0 ? '+' : ''}${e.pct}%)` };
    case 'out_of_stock':
      return { title, message: `Went out of stock${e.price != null ? ` (last price ${rupee(e.price)})` : ''}` };
    case 'back_in_stock':
      return { title, message: `Back in stock at ${rupee(e.price)}` };
    case 'below_map':
      return { title, message: `Selling at ${rupee(e.price)}, ${rupee(e.map - e.price)} below your benchmark of ${rupee(e.map)}` };
    default:
      return { title, message: e.type };
  }
}

/** Desktop notifications: one per change for small runs, one summary for big ones. Clicking opens the product. */
export async function notifyEvents(events, platforms, productsById = {}) {
  if (!events.length || !chrome.notifications) return; // not every (mobile) browser has notifications
  const sorted = [...events].sort((a, b) => PRIORITY[a.type] - PRIORITY[b.type]);
  const { notifLinks = {} } = await chrome.storage.session.get('notifLinks');
  const icon = chrome.runtime.getURL('icons/icon128.png');

  if (sorted.length <= MAX_SINGLE) {
    for (const e of sorted) {
      const id = `nazar-${e.type}-${e.productId}-${e.platform}-${Date.now()}`;
      const { title, message } = notificationText(e, platforms[e.platform]?.label);
      await chrome.notifications.create(id, {
        type: 'basic', iconUrl: icon, title, message,
        contextMessage: e.locationName || 'Nazar',
        priority: CRITICAL.has(e.type) ? 2 : 0,
        requireInteraction: CRITICAL.has(e.type),
      });
      notifLinks[id] = productLink(e, platforms, productsById) || 'nazar:popup';
    }
  } else {
    const id = `nazar-summary-${Date.now()}`;
    const lines = sorted.slice(0, 5).map((e) => {
      const t = notificationText(e, platforms[e.platform]?.label);
      return `${t.title}: ${t.message}`;
    });
    if (sorted.length > 5) lines.push(`+${sorted.length - 5} more`);
    await chrome.notifications.create(id, {
      type: 'basic', iconUrl: icon,
      title: `Nazar · ${sorted.length} changes`,
      message: lines.join('\n'),
      contextMessage: 'Click to see them all',
      priority: sorted.some((e) => CRITICAL.has(e.type)) ? 2 : 0,
    });
    notifLinks[id] = 'nazar:popup';
  }
  // Keep the link map small.
  const keys = Object.keys(notifLinks);
  for (const k of keys.slice(0, Math.max(0, keys.length - 50))) delete notifLinks[k];
  await chrome.storage.session.set({ notifLinks });
}

// Unread changes on the toolbar icon: count, red when something needs attention.
export async function addUnseen(events) {
  if (!events.length) return;
  const { unseen = { count: 0, critical: false } } = await chrome.storage.local.get('unseen');
  const next = { count: unseen.count + events.length, critical: unseen.critical || events.some((e) => CRITICAL.has(e.type)) };
  await chrome.storage.local.set({ unseen: next });
  await showBadge(next);
}

export async function showBadge(unseen) {
  if (!chrome.action?.setBadgeText) return;
  const count = unseen?.count || 0;
  await chrome.action.setBadgeText({ text: count ? (count > 99 ? '99+' : String(count)) : '' });
  if (count) {
    await chrome.action.setBadgeBackgroundColor({ color: unseen.critical ? '#c2412d' : '#1f3db8' });
    await chrome.action.setBadgeTextColor?.({ color: '#ffffff' });
    await chrome.action.setTitle({ title: `Nazar · ${count} new change${count > 1 ? 's' : ''}` });
  } else {
    await chrome.action.setTitle({ title: 'Nazar' });
  }
}

export async function clearUnseen() {
  await chrome.storage.local.set({ unseen: { count: 0, critical: false } });
  await showBadge(null);
}

export async function postWebhook(url, payload) {
  if (!url) return { skipped: true };
  const origin = new URL(url).origin + '/*';
  const allowed = chrome.permissions ? await chrome.permissions.contains({ origins: [origin] }) : true;
  if (!allowed) return { error: 'webhook_permission_missing' };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    return { status: res.status };
  } catch (e) {
    return { error: e.message };
  }
}
