// Delivery by pincode for shops whose prices are the same everywhere (Myntra).
//
// Myntra's product data (price, MRP, stock) doesn't change with the pincode; whether it delivers
// there does. So each product is read once, as usual, and then one delivery check per pincode
// covers every product: the same check Myntra's own "Check" pincode box makes. A product Myntra
// won't ship to a pincode reads as out of stock there.
//
// The check needs a few details from the product's own page (its size's SKU, seller and
// warehouses). They're kept from each product-page read and reused when a brand page answered
// instead, so most checks need no extra product reads.

import { fetchListing } from './engine/fetcher.js';

const ITEMS_KEY = 'deliveryItems';
const ITEM_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const PER_REQUEST = 40;

const norm = (s) => String(s ?? '').trim().toLowerCase();

/** Myntra product JSON (`style`) -> the item its delivery check needs, for the tracked size. */
export function myntraItem(style, size) {
  const sizes = style?.sizes || [];
  const pick = (size && sizes.find((z) => norm(z.label) === norm(size))) || sizes.find((z) => z.available) || sizes[0];
  const seller = pick?.sizeSellerData?.[0];
  if (!pick?.skuId || !seller?.sellerPartnerId || !seller.warehouses?.length) return null;
  const value = seller.discountedPrice ?? seller.mrp ?? 0;
  return {
    itemReferenceId: String(seller.sellerPartnerId),
    skuId: String(pick.skuId),
    procurementTimeInDays: seller.procurementTimeInDays || 0,
    availableInWarehouses: seller.warehouses.map(String),
    itemValue: value,
    codValue: value,
    codEnabled: true,
    isHazmat: false,
    isLarge: false,
    isJewellery: false,
    isFragile: false,
    isExchangeable: true,
    isReturnable: false,
  };
}

/** The delivery-check answer -> Map skuId -> delivers (a home delivery offered at all). */
export function myntraDelivers(json) {
  const out = new Map();
  for (const e of json?.itemServiceabilityEntries || []) {
    const forward = (e.serviceabilityEntries || []).some((s) => s.serviceType === 'DELIVERY' || s.serviceType === 'FORWARD');
    out.set(String(e.skuId), !!e.serviceable && forward);
  }
  return out;
}

const itemKey = (pid, size) => `${pid}|${norm(size)}`;

export async function loadItems() {
  const { [ITEMS_KEY]: items = {} } = await chrome.storage.local.get(ITEMS_KEY);
  return items;
}

export async function saveItems(items, now = Date.now()) {
  const kept = Object.fromEntries(Object.entries(items).filter(([, v]) => now - (v.at || 0) < ITEM_TTL_MS));
  await chrome.storage.local.set({ [ITEMS_KEY]: kept });
}

/** Keep a product page's delivery details. `text` is the product API's answer. */
export function rememberItem(items, pid, size, text, now = Date.now()) {
  try {
    const item = myntraItem(JSON.parse(text)?.style, size);
    if (item) items[itemKey(pid, size)] = { item, at: now };
  } catch { /* not JSON: nothing to keep */ }
}

export const knownItem = (items, pid, size) => items[itemKey(pid, size)]?.item || null;

/**
 * Ask Myntra which of `items` it delivers to `pincode`. Returns Map skuId -> boolean, or
 * { error } if the check itself failed.
 */
export async function myntraCheck(platform, pincode, items, { pace } = {}) {
  const answer = new Map();
  for (let i = 0; i < items.length; i += PER_REQUEST) {
    if (i && pace) await pace();
    const body = {
      pincode: String(pincode),
      clientId: '2297',
      paymentMode: 'ALL',
      serviceTypes: ['FORWARD'],
      shippingMethod: 'ALL',
      clientReferenceId: `guest_${Date.now()}`,
      items: items.slice(i, i + PER_REQUEST),
    };
    const request = { url: platform.delivery.url, method: 'POST', headers: { ...platform.request.headers, 'content-type': 'application/json' }, body };
    const res = await fetchListing({ ...platform, request }, {}, { rawText: true });
    if (!res.ok) return { error: res.error || 'delivery_check_failed' };
    let json = null;
    try { json = JSON.parse(res.text); } catch { return { error: 'delivery_check_failed' }; }
    for (const [k, v] of myntraDelivers(json)) answer.set(k, v);
  }
  return answer;
}
