import { resolve } from './path.js';
import { fill } from './template.js';

const asList = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const isBlank = (v) => v === undefined || v === null || v === '';

// The last two parts of a path ("…ppd.finalPrice"), enough to recognise it.
const shortPath = (p) => { const parts = String(p).split('.'); return (parts.length > 2 ? '…' : '') + parts.slice(-2).join('.'); };

// Readable page text around a match, the value itself in [brackets]: tags and extra spaces removed.
function pageText(text, at, len, value) {
  const clean = (x) => x.replace(/<[^>]*>/g, ' ').replace(/&[#\w]+;/g, ' ').replace(/\s+/g, ' ');
  const before = clean(text.slice(Math.max(0, at - 400), at).replace(/<[^>]*$/, '')).slice(-70);
  const after = clean(text.slice(at + len, at + len + 400).replace(/^[^<]*>/, '')).slice(0, 70);
  return `${before.trim()} [${String(value).trim().slice(0, 40)}] ${after.trim()}`.trim();
}

function firstDefined(node, paths, root) {
  for (const p of asList(paths)) {
    const v = resolve(node, p, root);
    if (!isBlank(v)) return v;
  }
  return undefined;
}

function condOk(node, cond, root) {
  const v = resolve(node, cond.path, root);
  const s = v == null ? v : String(v);
  if (cond.eq && !cond.eq.map(String).includes(s)) return false;
  if (cond.ne && cond.ne.map(String).includes(s)) return false;
  return true;
}
const allOk = (node, conds, root) => asList(conds).every((c) => condOk(node, c, root));

// Slice out the JSON object/array that starts at text[from], honouring strings and escapes.
export function sliceBalancedJson(text, from) {
  const open = text[from];
  if (open !== '{' && open !== '[') return null;
  let depth = 0;
  let inStr = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) return text.slice(from, i + 1);
    }
  }
  return null;
}

function extractJson(text, ex) {
  if (ex.start) {
    // `start` locates an assignment like `window.STATE =`; the JSON value right after it is parsed whole.
    const m = new RegExp(ex.start, ex.flags || '').exec(text);
    if (!m) return { error: 'extract_no_match' };
    const at = text.slice(m.index + m[0].length).search(/[{[]/);
    const raw = at < 0 ? null : sliceBalancedJson(text, m.index + m[0].length + at);
    if (!raw) return { error: 'extract_no_match' };
    try {
      return { data: JSON.parse(raw) };
    } catch {
      return { error: 'extract_bad_json' };
    }
  }
  const m = text.match(new RegExp(ex.regex, ex.flags || ''));
  if (!m) return { error: 'extract_no_match' };
  let raw = m[ex.group ?? 0];
  if (ex.unescape) raw = raw.replace(/\\"/g, '"');
  try {
    return { data: JSON.parse(raw) };
  } catch {
    return { error: 'extract_bad_json' };
  }
}

const ENTITIES = { amp: '&', quot: '"', apos: "'", '#39': "'", lt: '<', gt: '>', nbsp: ' ' };
const decodeEntities = (s) => s.replace(/&(#?\w+);/g, (m, e) => ENTITIES[e] ?? (e[0] === '#' ? String.fromCharCode(parseInt(e.slice(1), 10)) : m));

// Prices written as text: "₹1,299", "Rs. 450", "1299.00". A number inside a sentence
// ("5% off", "in 5 days", "4.2 rating") is not a price. Flipkart once showed ₹5 that way.
export function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.replace(/,/g, '').replace(/\u00a0/g, ' ').trim();
  const cur = s.match(/(?:₹|\bRs\.?|\bINR)\s*(-?\d+(?:\.\d+)?)/i);
  if (cur) return parseFloat(cur[1]);
  const bare = s.match(/^-?\d+(?:\.\d+)?$/);
  return bare ? parseFloat(bare[0]) : null;
}

// The first rule whose path resolves decides. If none resolve, use the default.
// Returns [inStock, reason] — the reason names the field that decided, for debugging.
function stockState(node, rules, fallback, root) {
  for (const r of asList(rules)) {
    const v = resolve(node, r.path, root);
    if (v === undefined || v === null) continue;
    const s = String(v);
    const why = `${String(r.path).split('.').slice(-1)[0]}=${s}`;
    if (r.outOfStockMatch) return [!new RegExp(r.outOfStockMatch, 'i').test(s), why];
    if (r.outOfStock) return [!r.outOfStock.map(String).includes(s), why];
    if (r.inStock) return [r.inStock.map(String).includes(s), why];
    if (r.gt !== undefined) return [Number(v) > r.gt, why];
    return [s !== 'false' && s !== '0' && s !== '', why];
  }
  return [fallback !== 'out', 'default'];
}

/**
 * Turn a raw response body into { ok, price, mrp, inStock, ...fields }.
 * `spec` is a platform's `parse` block; `vars` fills {{placeholders}} inside it.
 */
export function parseResponse(text, rawSpec, vars) {
  const spec = fill(rawSpec, vars);
  let data;

  if (spec.html) {
    // Plain HTML page: everything comes from textFields regexes.
    data = {};
  } else if (spec.extract) {
    const ex = extractJson(text, spec.extract);
    if (ex.error) return { ok: false, error: ex.error };
    data = ex.data;
  } else {
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, error: 'bad_json' };
    }
  }

  const root = data;

  for (const group of asList(spec.discontinued)) {
    if (allOk(root, group, root)) return { ok: true, discontinued: true, inStock: false, price: null, mrp: null };
  }

  let node = root;
  if (spec.root) {
    node = undefined;
    for (const p of asList(spec.root)) {
      const v = resolve(root, p, root);
      if (v != null && (!spec.match || allOk(v, spec.match, root))) {
        node = v;
        break;
      }
    }
    if (node === undefined) return { ok: false, error: 'root_not_found' };
  } else if (spec.match && !allOk(root, spec.match, root)) {
    return { ok: false, error: 'no_match' };
  }

  if (spec.list) {
    const items = asList(resolve(node, spec.list, root));
    if (!items.length) return { ok: false, error: 'empty_list' };
    const want = String(vars.variant || vars.pid);
    const keys = spec.listMatchFields || [];
    node = items.find((it) => keys.some((k) => String(resolve(it, k, root)) === want)) || items[0];
  }

  const out = {};
  // Where the price and MRP came from, so a wrong number can be traced from any device:
  // which rule matched, and the page text around it.
  const source = {};
  const TRACE = new Set(['price', 'mrp']);
  for (const [name, paths] of Object.entries(spec.fields || {})) {
    for (const [i, p] of asList(paths).entries()) {
      const v = resolve(node, p, root);
      if (isBlank(v)) continue;
      out[name] = v;
      if (TRACE.has(name)) source[name] = { rule: `field ${i + 1}: ${shortPath(p)}`, value: String(v).slice(0, 60) };
      break;
    }
  }

  // A textField is one regex or a list tried in order.
  for (const [name, tfs] of Object.entries(spec.textFields || {})) {
    for (const tf of asList(tfs)) {
      if (!isBlank(out[name])) break;
      const m = text.match(new RegExp(tf.regex, tf.flags || ''));
      if (!m) continue;
      const v = m[tf.group ?? 1];
      out[name] = tf.divisor ? toNumber(v) / tf.divisor : typeof v === 'string' ? decodeEntities(v.trim()) : v;
      if (TRACE.has(name)) source[name] = { rule: `text ${asList(tfs).indexOf(tf) + 1}`, value: String(v).slice(0, 60), around: pageText(text, m.index, m[0].length, v) };
    }
  }
  for (const n of TRACE) if (isBlank(out[n])) source[n] = { rule: 'not found on the page' };
  if (spec.blockedIf && !isBlank(out[spec.blockedIf])) return { ok: false, error: 'blocked_or_logged_out' };

  // Images come as a string, an array, or an object depending on the platform.
  if (out.image != null) {
    let img = Array.isArray(out.image) ? out.image[0] : out.image;
    if (img && typeof img === 'object') img = img.url || img.contentUrl || img.src;
    out.image = typeof img === 'string' && img ? img : undefined;
  }

  // `format` wraps a raw value (%s), e.g. an image ID into a full CDN URL.
  for (const [name, tpl] of Object.entries(spec.format || {})) {
    if (!isBlank(out[name]) && !/^https?:/i.test(String(out[name]))) out[name] = tpl.replace('%s', out[name]);
  }

  for (const n of asList(spec.numbers)) out[n] = toNumber(out[n]);
  // e.g. Shopify sends paise: 89900 -> 899
  for (const [n, f] of Object.entries(spec.scale || {})) if (out[n] != null) out[n] = Math.round(out[n] * f * 100) / 100;

  [out.inStock, out.stockBy] = stockState(spec.html ? out : node, spec.stock, spec.stockDefault, root);

  // A ₹0 price means "no price shown" (e.g. Instamart out of stock), never a real price.
  if (out.price === 0) out.price = null;
  if (out.mrp === 0) out.mrp = null;

  // Out-of-stock pages often hide the price; that's still a valid reading.
  out.source = source;
  if (out.price == null && !out.inStock) return { ok: true, ...out, price: null, mrp: out.mrp ?? null };
  if (out.price == null) return { ok: false, error: 'price_missing', ...out };
  if (out.mrp == null) {
    out.mrp = out.price;
    source.mrp = { rule: 'not found on the page, so shown as the price' };
  }
  return { ok: true, ...out };
}
