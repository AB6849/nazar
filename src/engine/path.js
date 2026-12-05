// Tiny path language for digging values out of API responses.
//
//   a.b.c                 plain keys
//   a[0].b  /  a.0.b      array index
//   a[k.x=V&k.y=W].b      first array element where every sub-path equals the value (string compare)
//   $.a.b                 start from the response root instead of the current node
//   @                     the current node (no-op, for readability)
//   #json                 JSON.parse the current string value and keep going

export function tokenize(path) {
  const tokens = [];
  let key = '';
  const flush = () => {
    if (!key) return;
    tokens.push(/^\d+$/.test(key) ? { index: Number(key) } : { key });
    key = '';
  };

  for (let i = 0; i < path.length; ) {
    const ch = path[i];
    if (ch === '.') {
      flush();
      i++;
      continue;
    }
    if (ch === '[') {
      flush();
      let depth = 1;
      let j = i + 1;
      while (j < path.length && depth > 0) {
        if (path[j] === '[') depth++;
        else if (path[j] === ']') depth--;
        j++;
      }
      const inner = path.slice(i + 1, j - 1);
      if (/^\d+$/.test(inner)) {
        tokens.push({ index: Number(inner) });
      } else {
        tokens.push({
          filter: inner.split('&').map((cond) => {
            const eq = cond.indexOf('=');
            return { path: cond.slice(0, eq), value: cond.slice(eq + 1) };
          }),
        });
      }
      i = j;
      continue;
    }
    key += ch;
    i++;
  }
  flush();
  return tokens;
}

const tokenCache = new Map();
function tokensFor(path) {
  let t = tokenCache.get(path);
  if (!t) {
    t = tokenize(path);
    tokenCache.set(path, t);
  }
  return t;
}

export function resolve(node, path, root = node) {
  if (path == null || path === '') return node;
  const tokens = tokensFor(String(path));
  let cur = node;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.key === '$' && i === 0) {
      cur = root;
      continue;
    }
    if (tok.key === '@') continue;
    if (cur == null) return undefined;
    if (tok.key === '#json') {
      if (typeof cur === 'string') {
        try {
          cur = JSON.parse(cur);
        } catch {
          return undefined;
        }
      }
      continue;
    }
    if (tok.index !== undefined) {
      cur = cur[tok.index];
      continue;
    }
    if (tok.filter) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur.find((el) => tok.filter.every((c) => String(resolve(el, c.path, root)) === c.value));
      continue;
    }
    cur = cur[tok.key];
  }
  return cur;
}
