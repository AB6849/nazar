// Pincode -> a short area name ("HSR Layout") from the India Post directory, for naming spots.
//   node areas.mjs <raw pincode.csv> <out areas.json>
import fs from 'node:fs';
const [src, out] = process.argv.slice(2);
const lines = fs.readFileSync(src, 'utf8').split(/\r?\n/);
const head = lines.shift().split(',').map((s) => s.replace(/"/g, ''));
const col = (n) => head.indexOf(n);
const [cName, cPin, cType, cDel] = ['OfficeName', 'Pincode', 'OfficeType', 'Delivery'].map(col);
const rank = (t, d) => ({ HO: 0, PO: 1, BO: 2 }[t] ?? 3) * 2 + (d === 'Delivery' ? 0 : 1);
const best = {};
for (const l of lines) {
  if (!l) continue;
  const f = l.match(/("([^"]*)"|[^,]*)(,|$)/g).map((x) => x.replace(/,$/, '').replace(/^"|"$/g, ''));
  const pin = f[cPin];
  if (!/^\d{6}$/.test(pin)) continue;
  const r = rank(f[cType], f[cDel]);
  const name = f[cName].replace(/\s+(S\.?O|B\.?O|H\.?O|G\.?P\.?O|SO|BO|HO)\.?$/i, '').trim();
  if (!best[pin] || r < best[pin][0]) best[pin] = [r, name];
}
const areas = Object.fromEntries(Object.entries(best).map(([p, [, n]]) => [p, n]));
fs.writeFileSync(out, JSON.stringify(areas));
console.log(Object.keys(areas).length, 'pincodes;', areas['560102'], '|', areas['560034'], '|', areas['400050']);
