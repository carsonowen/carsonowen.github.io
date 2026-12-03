import { describe, expect, it } from 'vitest';
import { parseRobots, robotsAllows } from './robots';

const FEED = '/products.json?limit=250&page=1';
const allows = (txt: string, path = FEED, token = 'FlipScoreBeta') => robotsAllows(parseRobots(txt), token, path);

describe('robots.txt', () => {
  it('allows the feed under a typical Shopify robots.txt (cart/checkout/admin blocked)', () => {
    const shopifyLike = [
      'User-agent: *',
      'Disallow: /a/downloads/-/*',
      'Disallow: /admin',
      'Disallow: /cart',
      'Disallow: /orders',
      'Disallow: /checkouts/',
      'Disallow: /checkout',
      'Disallow: /account',
      'Disallow: /collections/*sort_by*',
      'Disallow: /search',
      'Sitemap: https://shop.example/sitemap.xml',
    ].join('\n');
    expect(allows(shopifyLike)).toEqual({ allowed: true, rule: null, crawlDelaySec: null });
    expect(allows(shopifyLike, '/cart').allowed).toBe(false);
  });

  it('honours wildcard and prefix rules', () => {
    expect(allows('User-agent: *\nDisallow: /*.json')).toMatchObject({ allowed: false, rule: 'Disallow: /*.json' });
    expect(allows('User-agent: *\nDisallow: /products')).toMatchObject({ allowed: false, rule: 'Disallow: /products' });
  });

  it('lets the longest match win, and Allow win a tie', () => {
    expect(allows('User-agent: *\nDisallow: /products\nAllow: /products.json').allowed).toBe(true);
    expect(allows('User-agent: *\nDisallow: /products.json\nAllow: /products.json').allowed).toBe(true);
  });

  it('respects $ anchors (a query string means the path does not end there)', () => {
    expect(allows('User-agent: *\nDisallow: /*.json$').allowed).toBe(true);
    expect(allows('User-agent: *\nDisallow: /*.json$', '/products.json').allowed).toBe(false);
  });

  it('uses the group naming this tool over the * group', () => {
    const txt = 'User-agent: *\nAllow: /\n\nUser-agent: flipscorebeta\nDisallow: /';
    expect(allows(txt).allowed).toBe(false);
    expect(allows(txt, FEED, 'SomeOtherBot').allowed).toBe(true);
  });

  it('supports several user-agent lines sharing one group', () => {
    const txt = 'User-agent: GPTBot\nUser-agent: FlipScoreBeta\nDisallow: /\n\nUser-agent: *\nDisallow:';
    expect(allows(txt).allowed).toBe(false);
  });

  it('treats an empty Disallow as allow-all, and ignores comments', () => {
    expect(allows('User-agent: * # everyone\nDisallow:   # nothing').allowed).toBe(true);
  });

  it('reads Crawl-delay', () => {
    expect(allows('User-agent: *\nCrawl-delay: 10').crawlDelaySec).toBe(10);
  });
});
