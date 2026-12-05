import { sliceBalancedJson } from './engine/parse.js';

// Instamart product pages (instamart.in/p/<slug>-<ID>) are keyed by the *variant* ID (spinId).
// Seller exports and old swiggy.com links often carry the *product* ID instead.
// Opening https://www.swiggy.com/instamart/item/<productId> in a real browser session redirects
// to the product page, so we follow it with the user's cookies and read the variant ID from
// the final URL or the page state.

const VARIANT_IN_URL = /instamart\.in\/p\/(?:[^/?#"'\s]*-)?([A-Z0-9]{8,12})(?=[/?#"'\s]|$)/;

export function variantFromHtml(html, productId) {
  const at = html.indexOf('___INITIAL_STATE___');
  if (at >= 0) {
    const start = html.indexOf('{', at);
    try {
      const state = JSON.parse(sliceBalancedJson(html, start));
      const item = state?.productV2?.itemData;
      const variants = item?.variations || [];
      if (variants.length && (!item.productId || item.productId === productId)) {
        return (variants.find((v) => v.listingVariant) || variants[0]).spinId || null;
      }
    } catch {
      /* fall through to URL scan */
    }
  }
  const canonical = html.match(/<link[^>]*rel="canonical"[^>]*href="([^"]+)"/) || html.match(/<meta[^>]*og:url[^>]*content="([^"]+)"/);
  const m = canonical?.[1]?.match(VARIANT_IN_URL);
  return m ? m[1] : null;
}

export async function resolveInstamartVariant(productId) {
  const urls = [
    `https://www.swiggy.com/instamart/item/${productId}`,
    `https://www.swiggy.com/stores/instamart/item/${productId}`,
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { credentials: 'include', redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(15000) });
      const fromUrl = res.url.match(VARIANT_IN_URL);
      if (fromUrl && fromUrl[1] !== productId) return { variantId: fromUrl[1] };
      if (!res.ok) continue;
      const v = variantFromHtml(await res.text(), productId);
      if (v && v !== productId) return { variantId: v };
    } catch {
      /* try the next form */
    }
  }
  return { error: 'instamart_unresolved' };
}
