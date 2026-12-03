import { describe, expect, it } from 'vitest';
import {
  htmlToText, parseHtmlProduct, parseProductTitle, parsePressingSize, parsePurchaseLimit,
  parseShopifyProductJs, parseShopifyProductJson, shopifyProductBase,
} from './storeParse';

describe('parsePurchaseLimit', () => {
  it.each([
    ['Limit 2 per customer.', 2, 'customer'],
    ['LIMIT ONE PER HOUSEHOLD', 1, 'household'],
    ['Please note: there is a limit of 4 per household on this item.', 4, 'household'],
    ['Max 3 per order', 3, 'order'],
    ['Maximum of 2 copies per person. Orders over the limit will be cancelled.', 2, 'customer'],
    ['2 per customer, orders exceeding this will be refunded', 2, 'customer'],
    ['Strictly 1/customer', 1, 'customer'],
    ['Limit: 2', 2, 'order'],
    ['Only 2 allowed per address', 2, 'household'],
    ['We are limiting this to five per account.', 5, 'account'],
  ])('%s → %i per %s', (text, max, scope) => {
    const r = parsePurchaseLimit(text);
    expect(r).not.toBeNull();
    expect(r!.max).toBe(max);
    expect(r!.scope).toBe(scope);
    expect(r!.source).toBe('parsed');
    expect(r!.evidence).toBeTruthy();
  });

  it.each([
    'Limited edition of 500 copies on sea glass vinyl.',
    'Limited to 300 copies worldwide.',
    'Only 750 pressed!',
    'Limited run. Ships in March.',
    '180g vinyl, gatefold jacket, includes download card.',
    'Side A runs 22 minutes per side.',
  ])('does not mistake "%s" for a purchase limit', (text) => {
    expect(parsePurchaseLimit(text)).toBeNull();
  });

  it('finds the limit inside a longer description', () => {
    const text = htmlToText(
      '<p>Pressed on cream &amp; oxblood galaxy vinyl.</p><p>Limited to 500 copies.</p><p><strong>Limit 2 per customer.</strong></p>',
    );
    expect(parsePurchaseLimit(text)).toMatchObject({ max: 2, scope: 'customer' });
  });
});

describe('parsePressingSize', () => {
  it.each([
    ['Limited to 500 copies', 500],
    ['Edition of 1,000', 1000],
    ['Only 300 made', 300],
    ['Hand-numbered /750 copies', 750],
    ['2,000 copies pressed', 2000],
    ['Limited to 3,000 copies globally.', 3000],
    ['Individually numbered edition of 500 on the vinyl.', 500],
    ['Hand-numbered /750.', 750],
    ['Numbered /1000\nShips in March', 1000],
  ])('%s → %i', (text, n) => expect(parsePressingSize(text)).toBe(n));

  it('ignores small numbers and prices', () => {
    expect(parsePressingSize('Limit 2 per customer. $29.99. 180g.')).toBeNull();
  });

  it('leaves "numbered" with no count as unknown, not a guess', () => {
    expect(parsePressingSize('Numbered.')).toBeNull();
    expect(parsePressingSize('Individually numbered, limited edition.')).toBeNull();
  });
});

describe('parseProductTitle', () => {
  it('splits artist - title (variant)', () => {
    expect(parseProductTitle('Saint Marrow - Bone Orchard (Black Ice Vinyl) LP', 'Saltmarsh Music')).toEqual({
      artist: 'Saint Marrow', title: 'Bone Orchard', variant: 'Black Ice', guessed: false,
    });
  });
  it('handles en dashes, brackets and format noise', () => {
    const r = parseProductTitle('Juniper Static – Signal Fade [Indie Exclusive Sea Glass 2LP]', null);
    expect(r.artist).toBe('Juniper Static');
    expect(r.title).toBe('Signal Fade');
    expect(r.variant).toMatch(/Indie Exclusive Sea Glass/);
  });
  it('keeps non-variant parentheticals in the title', () => {
    const r = parseProductTitle('Halcyon Wreck - Static Bloom (Deluxe) | Smoke Colored Vinyl', null);
    expect(r.title).toBe('Static Bloom (Deluxe)');
    expect(r.variant).toMatch(/Smoke Colored/);
  });
  it('falls back to vendor as artist and flags the guess', () => {
    expect(parseProductTitle('Winter Arcade', 'The Pale Orchards')).toMatchObject({ artist: 'The Pale Orchards', title: 'Winter Arcade', guessed: true });
  });
});

describe('Shopify products', () => {
  it('reads a product.js payload (cents, availability, quantity rule)', () => {
    const d = parseShopifyProductJs(
      {
        title: 'Glass Antlers - Northern Lull (Highlighter Yellow Vinyl)',
        vendor: 'Parlour Tapes',
        description: '<p>Limited to 500 copies.</p><p>Limit 2 per customer.</p>',
        tags: ['vinyl', 'exclusive'],
        published_at: '2026-11-28T15:00:00-05:00',
        variants: [{ price: 2498, available: true }],
      },
      'https://shop.example/products/northern-lull',
    );
    expect(d.retailPrice).toBe(24.98);
    expect(d.status).toBe('live');
    expect(d.release).toMatchObject({ artist: 'Glass Antlers', title: 'Northern Lull', label: 'Parlour Tapes', pressingSize: 500 });
    expect(d.purchaseLimit).toMatchObject({ max: 2, scope: 'customer' });
    expect(d.storeName).toBe('shop.example');
  });

  it('prefers an explicit Shopify quantity rule', () => {
    const d = parseShopifyProductJs(
      { title: 'A - B (Red Vinyl)', variants: [{ price: 3000, available: false, quantity_rule: { max: 3 } }] },
      'https://x.example/products/b',
    );
    expect(d.purchaseLimit).toMatchObject({ max: 3, scope: 'order' });
    expect(d.status).toBe('sold-out');
  });

  it('reads a product.json payload and warns about what it could not find', () => {
    const d = parseShopifyProductJson(
      { product: { title: 'Winter Arcade', vendor: 'The Pale Orchards', body_html: '<p>Gatefold.</p>', variants: [{ price: '36.98' }] } },
      'https://y.example/products/winter-arcade',
    );
    expect(d.retailPrice).toBe(36.98);
    expect(d.purchaseLimit).toBeNull();
    expect(d.warnings.join(' ')).toMatch(/purchase limit/i);
    expect(d.warnings.join(' ')).toMatch(/guessed/i);
  });

  it('normalises product URLs', () => {
    expect(shopifyProductBase('https://s.example/collections/new/products/foo-bar?variant=123')).toBe(
      'https://s.example/collections/new/products/foo-bar',
    );
    expect(shopifyProductBase('https://s.example/item/123')).toBeNull();
  });
});

describe('parseHtmlProduct', () => {
  it('reads JSON-LD offers and page text', () => {
    const html = `<html><head><title>x</title>
      <meta property="og:site_name" content="Crate District">
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Ilse Okafor - Tidewater (Opaque Baby Blue Vinyl)","brand":{"name":"Meridian Jazz Archive"},"offers":{"@type":"Offer","price":"44.98","availability":"https://schema.org/OutOfStock"}}</script>
      </head><body><p>Strictly 1 per household.</p></body></html>`;
    const d = parseHtmlProduct(html, 'https://cratedistrict.example/p/tidewater');
    expect(d.storeName).toBe('Crate District');
    expect(d.retailPrice).toBe(44.98);
    expect(d.status).toBe('sold-out');
    expect(d.release).toMatchObject({ artist: 'Ilse Okafor', title: 'Tidewater', variant: 'Opaque Baby Blue' });
    expect(d.purchaseLimit).toMatchObject({ max: 1, scope: 'household' });
  });
});
