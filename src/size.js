// Size from the end of the SKU or name ("CLLB01 XL" -> "XL"), for apps that list every size
// under one ID (Myntra). Returns '' when there's no recognisable size.
const SIZE_ALIASES = { '2XL': 'XXL', XXXL: '3XL', FREESIZE: 'Onesize', FREE: 'Onesize', ONESIZE: 'Onesize' };
export function sizeFromProduct(product) {
  for (const text of [product?.sku, product?.name]) {
    const tok = String(text || '').trim().split(/[\s_/-]+/).pop()?.toUpperCase();
    if (!tok) continue;
    if (/^(XXS|XS|S|M|L|XL|XXL|2XL|3XL|XXXL|4XL|5XL|FREE|FREESIZE|ONESIZE|\d{2})$/.test(tok)) return SIZE_ALIASES[tok] || tok;
  }
  return '';
}


const WORDS = { SMALL: 'S', MEDIUM: 'M', LARGE: 'L', XLARGE: 'XL', XXLARGE: 'XXL', XXXLARGE: '3XL', EXTRASMALL: 'XS', EXTRALARGE: 'XL' };
const norm = (v) => {
  const t = String(v || '').trim().toUpperCase().replace(/[\s-]+/g, '');
  return WORDS[t] || SIZE_ALIASES[t] || t;
};

// True when an app reports a size that differs from the one in the SKU/name.
export function sizeMismatch(product, reportedSize) {
  const want = sizeFromProduct(product);
  return !!(want && reportedSize && norm(reportedSize) !== norm(want));
}
