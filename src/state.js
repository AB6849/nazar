// Small state kept in chrome.storage.local:
//   products:  [{ id, name, sku, map, listings: { blinkit: { pid }, dmart: { pid, selectedProd }, ... } }]
//   locations: [{ id, name, latitude, longitude, pincode, storeIds: { instamart } }]
//   settings:  see DEFAULT_SETTINGS
//   latest:    { "<productId>|<platform>|<locationId>": observation }
//   runState:  { lastRunAt, lastRunMs, lastTotals, nextRunAt }
// Full history lives in IndexedDB (store.js).

export const DEFAULT_SETTINGS = {
  intervalMinutes: 10,
  requestDelayMs: 1500,
  jitterMs: 1000,
  maxConsecutiveFailures: 4,
  enabledPlatforms: null, // null = all
  sessionLocationId: null, // which location the browser's saved addresses match
  notify: true,
  chime: true,
  telegramToken: '',
  telegramChatId: '',
  priceAlertPct: 0, // alert on any change; raise to e.g. 5 to cut noise
  notifyStock: true,
  webhookUrl: '',
  configUrl: '',
  retentionDays: 90,
};

export async function getState() {
  const s = await chrome.storage.local.get(['products', 'locations', 'settings', 'latest', 'runState']);
  return {
    products: s.products || [],
    locations: s.locations || [],
    settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) },
    latest: s.latest || {},
    runState: s.runState || {},
  };
}

export const seriesKey = (productId, platform, locationId) => `${productId}|${platform}|${locationId}`;

export const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
