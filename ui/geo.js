// Pincode <-> lat/long via OpenStreetMap Nominatim (free, no key; keep to ~1 request/second).
const NOMINATIM = 'https://nominatim.openstreetmap.org';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;

async function nominatim(path) {
  const wait = 1100 - (Date.now() - lastCall);
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  const res = await fetch(`${NOMINATIM}${path}`, { headers: { accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`Pincode lookup failed (HTTP ${res.status}). Try again in a minute, or use “Exact address” to paste coordinates.`);
  }
  return res.json();
}

function areaName(addr = {}, fallback = '') {
  const area = addr.suburb || addr.neighbourhood || addr.city_district || addr.village || addr.town;
  const city = addr.city || addr.state_district || addr.county;
  return [area, city].filter(Boolean).join(', ') || fallback;
}

export async function geocodePincode(pincode) {
  if (!/^\d{6}$/.test(pincode)) throw new Error(`"${pincode}" is not a 6-digit pincode`);
  const [hit] = await nominatim(`/search?postalcode=${pincode}&country=India&format=jsonv2&limit=1&addressdetails=1`);
  if (!hit) throw new Error(`Couldn't find pincode ${pincode}`);
  return {
    pincode,
    latitude: Number(hit.lat).toFixed(6),
    longitude: Number(hit.lon).toFixed(6),
    area: areaName(hit.address, pincode),
  };
}

export async function reverseGeocode(latitude, longitude) {
  const r = await nominatim(`/reverse?lat=${latitude}&lon=${longitude}&format=jsonv2&addressdetails=1&zoom=16`);
  return {
    pincode: r?.address?.postcode?.replace(/\s/g, '') || '',
    area: areaName(r?.address, 'Current location'),
  };
}

export function currentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Location is not available in this browser'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: p.coords.latitude.toFixed(6), longitude: p.coords.longitude.toFixed(6) }),
      (e) => reject(new Error(e.code === 1 ? 'Location permission was denied' : 'Could not get your location')),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  });
}
