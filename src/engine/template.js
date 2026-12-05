// Replace {{name}} placeholders anywhere inside strings, arrays and objects.
// Unknown placeholders become empty strings.
export function fill(value, vars) {
  if (typeof value === 'string') {
    return value.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = fill(v, vars);
    return out;
  }
  return value;
}

// Names of {{placeholders}} used anywhere in a value.
export function placeholders(value, found = new Set()) {
  if (typeof value === 'string') {
    for (const m of value.matchAll(/\{\{(\w+)\}\}/g)) found.add(m[1]);
  } else if (Array.isArray(value)) {
    value.forEach((v) => placeholders(v, found));
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach((v) => placeholders(v, found));
  }
  return found;
}

// Fill in vars a platform can work out from others (e.g. Flipkart's page path from a pid)
// when the listing didn't supply them.
export function withDerived(platform, vars) {
  const out = { ...vars };
  for (const [k, tpl] of Object.entries(platform?.derive || {})) {
    if (out[k] == null || out[k] === '') out[k] = fill(tpl, out);
  }
  return out;
}
