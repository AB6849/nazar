// Platform config = bundled src/platforms.json, optionally overridden per platform
// by a remote JSON you host (Settings > Remote config URL). That lets you patch a
// broken endpoint or parse path for every install without shipping a new build.

const REMOTE_TTL_MS = 6 * 60 * 60 * 1000;
let cache = null;

export async function getPlatformConfig({ refresh = false } = {}) {
  if (cache && !refresh) return cache;
  const bundled = await (await fetch(chrome.runtime.getURL('src/platforms.json'))).json();
  const { remoteConfig } = await chrome.storage.local.get('remoteConfig');
  const remote = remoteConfig?.data?.platforms;
  cache = remote ? { ...bundled, platforms: { ...bundled.platforms, ...remote } } : bundled;
  return cache;
}

// Team devices get app fixes from the team relay, without a new version of Nazar.
const TEAM_TTL_MS = 15 * 60 * 1000;

export async function refreshRemoteConfig({ force = false } = {}) {
  const { settings, remoteConfig, sync } = await chrome.storage.local.get(['settings', 'remoteConfig', 'sync']);
  const onTeam = sync && sync.mode !== 'off' && sync.url && sync.code;
  const url = settings?.configUrl || (onTeam ? `${String(sync.url).replace(/\/+$/, '')}/v1/platforms` : '');
  const ttl = settings?.configUrl ? REMOTE_TTL_MS : TEAM_TTL_MS;
  if (!url) {
    if (remoteConfig) await chrome.storage.local.remove('remoteConfig');
    return { skipped: 'no_url' };
  }
  if (!force && remoteConfig?.url === url && Date.now() - remoteConfig.fetchedAt < ttl) {
    return { skipped: 'fresh' };
  }
  try {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20000), ...(!settings?.configUrl && onTeam ? { headers: { Authorization: `Bearer ${sync.code}` } } : {}) });
    if (!res.ok) return { error: `http_${res.status}` };
    const data = await res.json();
    if (!data || typeof data.platforms !== 'object') return { error: 'missing_platforms_key' };
    await chrome.storage.local.set({ remoteConfig: { url, fetchedAt: Date.now(), data } });
    cache = null;
    return { ok: true, platforms: Object.keys(data.platforms) };
  } catch (e) {
    return { error: e.message };
  }
}
