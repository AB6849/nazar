// Run: node --test test/
// Checks the config-driven parser against minimal responses shaped like each platform's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseResponse } from '../src/engine/parse.js';
import { resolve, tokenize } from '../src/engine/path.js';
import { fill, placeholders } from '../src/engine/template.js';

const { platforms } = JSON.parse(readFileSync(new URL('../src/platforms.json', import.meta.url)));
const parse = (key, body, vars) => parseResponse(typeof body === 'string' ? body : JSON.stringify(body), platforms[key].parse, vars);

test('path: filters with dotted values and @type keys', () => {
  const data = { cards: [{ card: { card: { '@type': 'x.Other' } } }, { card: { card: { '@type': 'type.googleapis.com/a.Grid', v: 7 } } }] };
  assert.equal(resolve(data, 'cards[card.card.@type=type.googleapis.com/a.Grid].card.card.v'), 7);
  assert.equal(resolve({ a: [{ b: 1 }] }, 'a.0.b'), 1);
  assert.equal(resolve({ s: '{"x":{"y":3}}' }, '@.s.#json.x.y'), 3);
  assert.equal(resolve({ a: { b: 2 } }, '$.a.b', { a: { b: 9 } }), 9);
  assert.deepEqual(tokenize('a[k=v&j.k=w].b'), [{ key: 'a' }, { filter: [{ path: 'k', value: 'v' }, { path: 'j.k', value: 'w' }] }, { key: 'b' }]);
});

test('template: fill + placeholders', () => {
  assert.equal(fill('a{{x}}b{{missing}}', { x: 1 }), 'a1b');
  assert.deepEqual([...placeholders(platforms.blinkit.request)].sort(), ['latitude', 'longitude', 'pid']);
});

test('blinkit', () => {
  const body = {
    response: {
      page_level_components: {
        sticky: {
          footer_snippets: [{
            data: {
              is_sold_out: false,
              atc_actions_v2: { default: [{ add_to_cart: { cart_item: { product_id: 12345, price: 189, mrp: 225, product_name: 'PB 1kg', inventory: 9 } } }] },
            },
          }],
        },
        widgets: [],
      },
    },
  };
  const r = parse('blinkit', body, { pid: '12345' });
  assert.equal(r.ok, true);
  assert.equal(r.price, 189);
  assert.equal(r.mrp, 225);
  assert.equal(r.inStock, true);
  assert.equal(r.title, 'PB 1kg');

  body.response.page_level_components.sticky.footer_snippets[0].data.is_sold_out = true;
  assert.equal(parse('blinkit', body, { pid: '12345' }).inStock, false);

  assert.equal(parse('blinkit', body, { pid: '999' }).error, 'root_not_found');
});

test('zepto (HTML + ld+json, mrp from flight data)', () => {
  const html = `<html><script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"PB","productID":"abc","image":["https://cdn.zeptonow.com/pb.jpg","https://cdn.zeptonow.com/pb2.jpg"],"offers":{"price":"179","availability":"https://schema.org/InStock"}}</script>
  <script>self.__next_f.push([1,"{\\"mrp\\":22500,\\"x\\":1}"])</script></html>`;
  const r = parse('zepto', html, { pid: 'abc' });
  assert.equal(r.ok, true);
  assert.equal(r.price, 179);
  assert.equal(r.mrp, 225);
  assert.equal(r.inStock, true);
  assert.equal(r.image, 'https://cdn.zeptonow.com/pb.jpg');
});

test('instamart (instamart.in page, ___INITIAL_STATE___)', () => {
  const variant = (spinId, offer, mrp, inStock) => ({
    spinId, quantityDescription: '1 Piece', displayName: `Mug ${spinId}`, podId: '1392421', imageIds: [`NI_CATALOG/IMAGES/${spinId}.jpg`],
    price: { mrp: { units: String(mrp) }, offerPrice: { units: String(offer) } },
    inventory: { inStock }, cartAllowedQuantity: { allowedQuantity: inStock ? 1 : 0 },
  });
  const state = {
    userLocation: { address: 'Doddakannelli, Bengaluru' },
    storeDetailsV2: { primaryStore: { orderabilityDetails: { serviceabilityStatus: 'SERVICEABILITY_STATUS_SERVICEABLE' } } },
    productV2: { inError: false, itemData: { variations: [variant('AAAA111111', 99, 120, false), variant('P1X4GRCLHL', 609, 695, true)] } },
  };
  // Real pages end the object mid-line ("};  var App = {...") and contain braces inside strings.
  const html = `<script> window.___INITIAL_STATE___ = ${JSON.stringify(state).replace('Bengaluru', 'Bengaluru {x}')};  var App = {\n env: "production"\n };</script>`;
  const r = parse('instamart', html, { pid: 'P1X4GRCLHL' });
  assert.equal(r.ok, true);
  assert.deepEqual([r.price, r.mrp, r.inStock, r.unit, r.storeId], [609, 695, true, '1 Piece', '1392421']);
  assert.equal(r.image, 'https://instamart-media-assets.swiggy.com/swiggy/image/upload/fl_lossy,f_auto,q_auto,w_200/NI_CATALOG/IMAGES/P1X4GRCLHL.jpg');
  assert.equal(parse('instamart', html, { pid: 'AAAA111111' }).inStock, false);
  const err = html.replace('"inError":false', '"inError":true');
  assert.equal(parse('instamart', err, { pid: 'P1X4GRCLHL' }).discontinued, true);
});

test('instamart real page fixture (optional: set IM_FIXTURE=/path/page.html)', { skip: !process.env.IM_FIXTURE }, () => {
  const r = parse('instamart', readFileSync(process.env.IM_FIXTURE, 'utf8'), { pid: process.env.IM_PID || 'P1X4GRCLHL' });
  console.log(r);
  assert.equal(r.ok, true);
  assert.ok(r.price > 0);
  assert.match(r.image, /^https:\/\/instamart-media-assets\.swiggy\.com\//);
});

test('flipkart minutes (rupee strings, slot filters)', () => {
  const body = {
    RESPONSE: {
      pageData: { pageContext: { fdpEventTracking: { events: { psi: { pls: { availabilityStatus: 'IN_STOCK' } } } } } },
      slots: [{ widget: { widgetName: 'ATLAS_PRODUCT_PRICING_SUMMARY', data: { dlsData: { price_description_0: { value: {
        label_1: { value: { text: '₹1,299' } }, label_2: { value: { text: '₹1,049' } },
      } } } } } }],
    },
  };
  const r = parse('flipkartMinutes', body, { pid: 'X' });
  assert.equal(r.price, 1049);
  assert.equal(r.mrp, 1299);
  assert.equal(r.inStock, true);
});

test('amazon now', () => {
  const body = { data: { miniDpPageResponse: [{ asin: 'B0TEST1234', buyingPrice: { amount: 99 }, listPrice: { amount: 120 }, availability: { type: 'IN_STOCK' } }] } };
  const r = parse('amazonNow', body, { pid: 'B0TEST1234' });
  assert.deepEqual([r.price, r.mrp, r.inStock], [99, 120, true]);
  body.data.miniDpPageResponse[0].availability.type = 'OUT_OF_STOCK';
  assert.equal(parse('amazonNow', body, { pid: 'B0TEST1234' }).inStock, false);
});

test('bigbasket (list match by id)', () => {
  const body = { data: { getProducts: { products: [
    { id: 1, pricing: { discount: { mrp: '50', prim_price: { sp: '45' } } }, availability: { avail_status: '001' } },
    { id: 40123, desc: 'PB', w: '1 kg', pricing: { discount: { mrp: '300', prim_price: { sp: '255.5' } } }, availability: { avail_status: '002' } },
  ] } } };
  const r = parse('bigbasket', body, { pid: '40123' });
  assert.deepEqual([r.price, r.mrp, r.inStock, r.unit], [255.5, 300, false, '1 kg']);
});

test('jiomart', () => {
  const body = { page: { item_total: 1 }, items: [{ name: 'PB', sellable: true, price: { effective: { min: 199 }, marked: { min: 250 } } }] };
  const r = parse('jiomart', body, { pid: '1' });
  assert.deepEqual([r.price, r.mrp, r.inStock], [199, 250, true]);
  assert.equal(parse('jiomart', { page: { item_total: '0' }, items: [] }, { pid: '1' }).discontinued, true);
});

test('dmart (escaped JSON inside HTML)', () => {
  const html = `..."products":[{\\"skuUniqueID\\":\\"555\\",\\"name\\":\\"PB\\",\\"priceSALE\\":\\"180.00\\",\\"priceMRP\\":\\"230.00\\",\\"invType\\":\\"A\\"}]...`;
  const r = parse('dmart', html, { pid: 'pb-1kg', selectedProd: '555' });
  assert.deepEqual([r.price, r.mrp, r.inStock], [180, 230, true]);
});

test('url patterns detect each platform', () => {
  const cases = {
    blinkit: ['https://blinkit.com/prn/peanut-butter/prid/585858', { pid: '585858' }],
    zepto: ['https://www.zepto.com/pn/pb/pvid/5e36e56b-2449-4262-b397-f8af3464f5e3', { pid: '5e36e56b-2449-4262-b397-f8af3464f5e3' }],
    instamart: ['https://instamart.in/p/chumbak-a-alphabet-ceramic-mug-300ml-off-white-and-brown-P1X4GRCLHL', { pid: 'P1X4GRCLHL' }],
    instamart_old: ['https://www.swiggy.com/stores/instamart/item/ABCD123456?share=true', { pid: 'ABCD123456' }],
    flipkartMinutes: ['https://www.flipkart.com/x/p/itm1?pid=NBTGXYZ123&marketplace=HYPERLOCAL', { pid: 'NBTGXYZ123' }],
    amazonNow: ['https://www.amazon.in/Peanut-Butter/dp/B0ABCDE123?ref=x', { pid: 'B0ABCDE123' }],
    amazonNow_short: ['https://www.amazon.in/dp/B0ABCDE123', { pid: 'B0ABCDE123' }],
    amazonNow_asin: ['https://www.amazon.in/tez/browse/minidp?asin=B0ABCDE123&brandId=x', { pid: 'B0ABCDE123' }],
    bigbasket: ['https://www.bigbasket.com/pd/40123456/pb-1kg/', { pid: '40123456' }],
    jiomart: ['https://www.jiomart.com/p/groceries/pb-1-kg/590001234', { pid: '590001234' }],
    dmart: ['https://www.dmart.in/product/pb-1kg?selectedProd=555', { pid: 'pb-1kg', selectedProd: '555' }],
    amazon: ['https://www.amazon.in/Chumbak-Wallet/dp/B0ABCDE456/ref=sr_1_1?keywords=x', { pid: 'B0ABCDE456' }],
    flipkart: ['https://www.flipkart.com/chumbak-wallet/p/itm456?pid=WLTGXYZ456&lid=LST', { pid: 'WLTGXYZ456' }],
    myntra: ['https://www.myntra.com/wallets/chumbak/chumbak-women-wallet/23569462/buy', { pid: '23569462' }],
    flipkart_itm: ['https://www.flipkart.com/chumbak-ceramic-alphabet-mug-swan-print-cup-microwave-safe-dinner-set/p/itm52fa0a6f94b52', { pageUri: '/chumbak-ceramic-alphabet-mug-swan-print-cup-microwave-safe-dinner-set/p/itm52fa0a6f94b52', pid: 'itm52fa0a6f94b52' }],
    amazon_th: ['https://www.amazon.in/Chumbak-Alphabet-Mug-Alpaca-Microwave/dp/B0D7QGTP5Z?th=1', { pid: 'B0D7QGTP5Z' }],
    myntra_buy: ['https://www.myntra.com/cups-and-mugs/chumbak/chumbak-pink-printed-b-cups--mugs-set-/39781058/buy', { pid: '39781058' }],
    shopify: ['https://www.chumbak.com/products/the-hyderabad-hand-bag-haveli-socials', { domain: 'www.chumbak.com', pid: 'the-hyderabad-hand-bag-haveli-socials' }],
    shopify_variant: ['https://pepeinner.com/collections/lounge/products/men-solid-cotton-lounge-pants-3?variant=48097376829681', { domain: 'pepeinner.com', pid: 'men-solid-cotton-lounge-pants-3', variant: '48097376829681' }],
    myntra_short: ['https://www.myntra.com/23569462', { pid: '23569462' }],
  };
  for (const [key, [url, want]] of Object.entries(cases)) {
    const m = platforms[key.replace(/_\w+$/, '')].urlPatterns.map((p) => url.match(new RegExp(p))).find(Boolean);
    assert.ok(m, `${key} did not match`);
    assert.deepEqual({ ...m.groups }, want, key);
  }
});

test('instamart resolver reads the variant ID from a product page', async () => {
  const { variantFromHtml } = await import('../src/resolvers.js');
  const state = { productV2: { itemData: { productId: 'B7O1296198', variations: [{ spinId: 'AAAA111111' }, { spinId: 'P1X4GRCLHL', listingVariant: true }] } } };
  const html = `<script>window.___INITIAL_STATE___ = ${JSON.stringify(state)};  var App = {};</script>`;
  assert.equal(variantFromHtml(html, 'B7O1296198'), 'P1X4GRCLHL');
  assert.equal(variantFromHtml(html, 'SOMETHINGELSE'), null);
  assert.equal(variantFromHtml('<link rel="canonical" href="https://instamart.in/p/mug-P1X4GRCLHL">', 'B7O1296198'), 'P1X4GRCLHL');
  assert.equal(variantFromHtml('<html></html>', 'X'), null);
  if (process.env.IM_FIXTURE) assert.equal(variantFromHtml(readFileSync(process.env.IM_FIXTURE, 'utf8'), 'B7O1296198'), 'P1X4GRCLHL');
});

test('amazon (HTML product page)', () => {
  const html = `<span id="productTitle" class="a-size-large"> Chumbak Teal Wallet &amp; Card Holder </span>
    <img id="landingImage" data-old-hires="https://m.media-amazon.com/images/I/abc.jpg" src="x">
    <div class="a-section"><span class="a-price priceToPay"><span class="a-offscreen"> </span></span></div>
    <input type="hidden" id="twister-plus-price-data-price" value="1299.0">
    <span class="basisPrice">M.R.P.: <span class="a-price a-text-price" data-a-strike="true"><span class="a-offscreen">₹1,995.00</span></span></span>
    <div id="availability" class="a-section"><span class="a-size-medium a-color-success"> In stock </span></div>
    <input id="add-to-cart-button">`;
  const r = parse('amazon', html, { pid: 'B0ABCDE456' });
  assert.deepEqual([r.ok, r.price, r.mrp, r.inStock], [true, 1299, 1995, true]);
  assert.equal(r.title, 'Chumbak Teal Wallet & Card Holder');
  assert.equal(r.image, 'https://m.media-amazon.com/images/I/abc.jpg');

  const oos = parse('amazon', '<span id="productTitle">X</span><div id="availability"><span class="a-color-price"> Currently unavailable. </span></div>', { pid: 'B0ABCDE456' });
  assert.deepEqual([oos.ok, oos.inStock, oos.price], [true, false, null], 'unavailable with no price is a valid out-of-stock reading');

  assert.equal(parse('amazon', '<form action="/errors/validateCaptcha">', {}).error, 'blocked_or_logged_out');
});

test('myntra (gateway product API, shape checked against the live site)', () => {
  const body = { style: { id: 39781058, name: 'Chumbak Pink Printed B Cups & Mugs Set', mrp: 499, brand: { name: 'Chumbak' },
    media: { albums: [{ images: [{ imageURL: 'http://assets.myntassets.com/assets/images/x.jpg' }] }] },
    flags: { outOfStock: false },
    sizes: [{ label: 'Onesize', available: true, sizeSellerData: [{ availableCount: 3, discountedPrice: 250, mrp: 499 }] }] } };
  const r = parse('myntra', body, { pid: '39781058' });
  assert.deepEqual([r.ok, r.price, r.mrp, r.inStock, r.inventory], [true, 250, 499, true, 3]);
  body.style.flags.outOfStock = true;
  body.style.sizes[0].available = false;
  assert.equal(parse('myntra', body, { pid: '1' }).inStock, false);
});

test('flipkart shares the Flipkart API without the hyperlocal marketplace', async () => {
  const { withDerived, fill } = await import('../src/engine/template.js');
  const body = (listing) => fill(platforms.flipkart.request.body, withDerived(platforms.flipkart, listing)).pageUri;
  assert.equal(body({ pid: 'WLTGXYZ456' }), '/a/p/b?pid=WLTGXYZ456');
  assert.equal(body({ pid: 'itm52fa0a6f94b52', pageUri: '/mug/p/itm52fa0a6f94b52' }), '/mug/p/itm52fa0a6f94b52');
  assert.match(platforms.flipkartMinutes.request.body.pageUri, /HYPERLOCAL/);
});

test('pasted links pick the right app when shapes overlap', async () => {
  const { detectListing } = await import('../ui/shared.js');
  const d = (u) => detectListing(u, platforms)?.platform;
  assert.equal(d('https://www.amazon.in/dp/B0ABCDE456'), 'amazon');
  assert.equal(d('https://www.amazon.in/dp/B0ABCDE456?almBrandId=ctnow'), 'amazonNow');
  assert.equal(d('https://www.flipkart.com/x/p/itm?pid=ABC123'), 'flipkart');
  assert.equal(d('https://www.flipkart.com/x/p/itm?pid=ABC123&marketplace=HYPERLOCAL'), 'flipkartMinutes');
  assert.equal(d('https://www.myntra.com/23569462'), 'myntra');
  assert.equal(d('https://blinkit.com/prn/x/prid/585858'), 'blinkit');
  assert.equal(d('https://www.chumbak.com/products/the-hyderabad-hand-bag-haveli-socials'), 'shopify');
  assert.equal(d('https://pepeinner.com/products/men-solid-cotton-lounge-pants-3'), 'shopify');
});

test('shopify (/products/<handle>.js, shapes from chumbak.com and pepeinner.com)', () => {
  // Pepe: product-level price is the cheapest variant; prices are in paise.
  const pepe = { title: 'Men Solid Cotton Lounge Pants', price: 89900, compare_at_price: 139900, available: true,
    featured_image: '//cdn.shopify.com/s/files/1/0645/2668/0305/files/Artboard_1.jpg',
    variants: [
      { id: 48097376796913, title: 'Navy / S', price: 89900, compare_at_price: 139900, available: true, featured_image: null },
      { id: 48097376829681, title: 'Navy / M', price: 94900, compare_at_price: 139900, available: false, featured_image: null },
    ] };
  const r = parse('shopify', pepe, { domain: 'pepeinner.com', pid: 'men-solid-cotton-lounge-pants-3' });
  assert.deepEqual([r.ok, r.price, r.mrp, r.inStock, r.title], [true, 899, 1399, true, 'Men Solid Cotton Lounge Pants']);
  assert.equal(r.image, 'https://cdn.shopify.com/s/files/1/0645/2668/0305/files/Artboard_1.jpg');

  // A ?variant= link tracks that exact size/colour.
  const m = parse('shopify', pepe, { domain: 'pepeinner.com', pid: 'x', variant: '48097376829681' });
  assert.deepEqual([m.price, m.inStock, m.variantTitle], [949, false, 'Navy / M']);

  // Chumbak: single "Default Title" variant, no discount.
  const bag = { title: 'The Hyderabad Hand Bag | Haveli Socials', price: 399900, compare_at_price: 399900, available: true,
    featured_image: '//cdn.shopify.com/s/files/1/0601/1093/0098/files/1.jpg',
    variants: [{ id: 67770175488178, title: 'Default Title', price: 399900, compare_at_price: 399900, available: true }] };
  const c = parse('shopify', bag, { domain: 'www.chumbak.com', pid: 'the-hyderabad-hand-bag-haveli-socials' });
  assert.deepEqual([c.price, c.mrp, c.inStock], [3999, 3999, true]);

  // No compare-at price -> MRP falls back to the price.
  const plain = parse('shopify', { ...bag, compare_at_price: null, variants: [] }, { domain: 'x.com', pid: 'y' });
  assert.equal(plain.mrp, 3999);
});

test('myntra per-size: one style ID, each size tracked on its own (shape from live Pepe styles)', async () => {
  const { sizeFromProduct } = await import('../src/runner.js').catch(() => ({}));
  const style = { style: { id: 11746854, name: 'Pepe Jeans Printed Pure Cotton Breatheable Boxer', mrp: 799, flags: { outOfStock: false },
    sizes: [
      { label: 'S', available: true, sizeSellerData: [{ availableCount: 72, discountedPrice: 519, mrp: 799 }] },
      { label: 'M', available: true, sizeSellerData: [{ availableCount: 148, discountedPrice: 519, mrp: 799 }] },
      { label: 'XXL', available: false, sizeSellerData: [] },
    ] } };
  const m = parse('myntra', style, { pid: '11746854', size: 'M' });
  assert.deepEqual([m.price, m.inStock, m.inventory, m.size], [519, true, 148, 'M']);
  const xxl = parse('myntra', style, { pid: '11746854', size: 'XXL' });
  assert.deepEqual([xxl.ok, xxl.inStock, xxl.price], [true, false, 519], 'sold-out size: out of stock, style price shown');
  const none = parse('myntra', style, { pid: '11746854' });
  assert.deepEqual([none.inStock, none.price], [true, 519], 'no size -> any size in stock');
  if (sizeFromProduct) {
    assert.equal(sizeFromProduct({ sku: 'CLLB01 XL', name: 'x' }), 'XL');
    assert.equal(sizeFromProduct({ sku: 'ATB02 XXL' }), 'XXL');
    assert.equal(sizeFromProduct({ sku: 'TEE-2XL' }), 'XXL');
    assert.equal(sizeFromProduct({ sku: '', name: 'Alpaca Mug - A' }), '');
    assert.equal(sizeFromProduct({ sku: 'MUG-A-300', name: 'Alphabet Mug A' }), '');
  }
});

test('amazon reports the size an ID really is, and low stock; mismatches with the SKU are flagged', async () => {
  const html = `<span id="productTitle">Pepe Jeans Track Pants</span>
    <input type="hidden" id="twister-plus-price-data-price" value="740.0">
    <div id="inline-twister-dim-title-size_name"><span class="a-size-base a-color-secondary">Size:</span><span class="a-size-base a-color-base inline-twister-dim-title-value a-text-bold"> L </span></div>
    <div id="availability"><span class="a-size-base a-color-price"> Only 2 left in stock (more on the way). </span></div>`;
  const r = parse('amazon', html, { pid: 'B0D6RMCGN2' });
  assert.deepEqual([r.price, r.size, r.inStock, r.inventory], [740, 'L', true, 2]);
  const { sizeMismatch, sizeFromProduct } = await import('../src/size.js');
  assert.equal(sizeMismatch({ sku: 'ATT04 XL' }, 'L'), true, 'row says XL, Amazon ID is L');
  assert.equal(sizeMismatch({ sku: 'ATT04 L' }, 'L'), false);
  assert.equal(sizeMismatch({ sku: 'TEE 2XL' }, 'XX-Large'), false);
  assert.equal(sizeMismatch({ sku: 'MUG-A' }, 'Onesize'), false, 'no size in SKU -> never a mismatch');
  assert.equal(sizeFromProduct({ sku: 'CLLB01 XL' }), 'XL');
});

test('cookie header is built from the live browser cookies (never stored)', async () => {
  const { cookieHeader } = await import('../src/dnr.js');
  assert.equal(cookieHeader([{ name: 'at', value: 'x' }, { name: '_d_id', value: 'y=z' }, { name: '', value: 'skip' }]), 'at=x; _d_id=y=z');
  assert.equal(cookieHeader([]), '');
  assert.equal(platforms.myntra.cookieDomain, 'myntra.com');
});

test('reads the expiry from a Myntra-style access cookie (base64-wrapped JWT)', async () => {
  const { tokenExpiry } = await import('../src/session.js');
  const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const jwt = `${b64url({ alg: 'RS256' })}.${b64url({ exp: 1796217395, iat: 1796213795 })}.sig`;
  assert.equal(tokenExpiry(Buffer.from(jwt).toString('base64')), 1796217395, 'wrapped like the real cookie');
  assert.equal(tokenExpiry(jwt), 1796217395, 'plain JWT');
  assert.equal(tokenExpiry(''), 0);
  assert.equal(tokenExpiry('garbage'), 0);
});

test('prices written as text: only things that look like prices', async () => {
  const { toNumber } = await import('../src/engine/parse.js');
  assert.equal(toNumber('₹1,299'), 1299);
  assert.equal(toNumber('Rs. 450'), 450);
  assert.equal(toNumber(' 849 '), 849);
  assert.equal(toNumber('₹ 299 onwards'), 299);
  assert.equal(toNumber(532), 532);
  assert.equal(toNumber('5% off'), null);
  assert.equal(toNumber('Get it in 5 days'), null);
  assert.equal(toNumber('Sold out'), null);
});

test('records where the price and MRP came from', async () => {
  const { parseResponse } = await import('../src/engine/parse.js');
  const spec = { html: true, textFields: { price: [{ regex: 'id="p1" value="([\\d.]+)"' }, { regex: 'id="p2">([\\d.]+)<' }], mrp: [{ regex: 'M\\.R\\.P\\.: ₹([\\d,]+)' }] }, numbers: ['price', 'mrp'], stockDefault: 'in' };
  const page = '<div>Deal of the day</div><span id="p2">297</span><b>Sold by Other Seller</b>';
  const r = parseResponse(page, spec, {});
  assert.equal(r.price, 297);
  assert.equal(r.source.price.rule, 'text 2');
  assert.equal(r.source.price.around, 'Deal of the day [297] Sold by Other Seller');
  assert.equal(r.source.mrp.rule, 'not found on the page, so shown as the price');
});

test("Amazon MRP: only the page's M.R.P. element counts, not the word basisPrice in page data", async () => {
  const { platforms } = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../src/platforms.json', import.meta.url), 'utf8'));
  const re = new RegExp(platforms.amazon.parse.textFields.mrp[0].regex);
  assert.equal('<span class="a-size-small aok-align-center basisPrice"><span>M.R.P.:</span><span class="a-offscreen">₹349</span>'.match(re)?.[1], '₹349');
  assert.equal('"basisPrice":{},"priceToPay":{} .stp-ppu-adaptive-container <span class="a-offscreen">₹297.00</span>'.match(re), null);
});
