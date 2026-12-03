# FlipScore beta

The FlipScore prototype ([../flipscore](../flipscore)) with real connections. It scores limited vinyl drops from live Discogs and eBay evidence **before** you buy, watches the stores you choose for new drops (the drop monitor), judges the prices of your live Discogs listings and (only when you approve) reprices them or lists new copies, imports drops straight from store pages (including "limit 2 per customer" rules), and tracks bulk inventory (4×, 10×…) lot by lot until every copy sells.

It comes in three builds:

- **Live** (`npm run dev:live`) runs on your computer: a small server holds your API credentials, runs the drop monitor, stores your data in a SQLite file, and (optionally) publishes the drops it finds to a shared feed.
- **Web** (GitHub Pages, `npm run build:site`) runs entirely in the browser of whoever opens it: sign in, paste your own Discogs token, and use listings, inventory and the track record. Drops come from the shared feed. See [Web version](#web-version-github-pages-and-the-shared-drops-feed).
- **Demo** (`npm run dev`) is fabricated data with no network.

## Run it

```bash
npm install
npm run dev               # mock data, no network: http://127.0.0.1:5173
cp .env.example .env      # then add your Discogs token and contact email (see below)
npm run dev:live          # live data, API and drop monitor
npm test
```

| Script | What it does |
|---|---|
| `npm run dev` | **Default.** Fabricated demo data, no server, no network |
| `npm run dev:live` | App + API + drop monitor in one process (live data) |
| `npm run verify-sources [-- id ...]` | Pre-flight check of the stores in `drop_sources.json` (see below). Never enables anything |
| `npm run build && npm start` | Live production build served by `server/standalone.ts` on http://127.0.0.1:8787 |
| `npm run build:site` | The **web version** into `../../tools/flipscore-beta/` (served by GitHub Pages) |
| `npm run dev:pages` | The web version on a dev server, for working on it |
| `npm run build:demo` | Static demo build (mock data) into `dist-demo/` |
| `npm run feed:members -- add\|reset\|remove <email>` / `-- list` | Who can sign in to the web version and read your drops feed |
| `npm test` / `npm run test:wasm` | The test suite on Node's SQLite / on the web version's WebAssembly SQLite |

## Web version (GitHub Pages) and the shared drops feed

**https://carsonowen.github.io/tools/flipscore-beta/** is FlipScore for people you invite. It runs entirely in their browser:

- **Sign-in** is Supabase email + password. It's invite-only: you create each login with `npm run feed:members`.
- **Their Discogs token** goes in on the **Setup** page (a step-by-step guide) and stays in their browser (localStorage). It's sent only to Discogs.
- **Their data** (inventory, listings, judgments, track record) lives in their browser too, in SQLite compiled to WebAssembly and saved to the browser's private storage (OPFS). Same code, same triggers, same rules as the local server: the whole test suite runs on it (`npm run test:wasm`). Setup has backup download/restore.
- **Drops** come from your drop monitor, through the **shared feed**: your local server publishes each drop and its score history to a Supabase table; signed-in members' browsers pull it, and hear about changes within seconds while the page is open.

What the web version can't do, because browsers can't: poll stores (the monitor), eBay (blocks browsers and needs a secret), and import a drop from a store link. Discogs allows browser calls, so listings, judging, reprices and new listings all work. Browsers can't read Discogs' rate-limit headers, so the web version paces itself at a fixed ~50 requests/min; judging a few hundred listings takes a while.

### One-time setup (you)

1. In your Supabase project: **SQL Editor → New query →** paste all of [`supabase/schema.sql`](supabase/schema.sql) **→ Run**. It creates `feed_drops` (the feed) and `feed_members` (who can read it), with row-level security: members can read, nobody can write except your secret key.
2. **Authentication → Sign In / Providers → Email:** turn **off** "Allow new users to sign up". Logins are created only by `feed:members`.
3. In `.env`: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (both public), `SUPABASE_SECRET_KEY` (secret; never `VITE_`-prefixed), and `FEED_PUBLISH=true`. Restart `npm run dev:live`. **Connections → Shared drops feed** shows publishing status.
4. The feed only has drops if the monitor runs: set `FLIPSCORE_CONTACT_EMAIL` and enable sources (see [Drop monitor](#drop-monitor)). It publishes while your computer is on and `npm run dev:live` is running.

### Inviting someone

```bash
npm run feed:members -- add friend@example.com     # prints a temporary password
```

Send them the link, their email and the temporary password (it isn't emailed). They sign in, follow Setup, and can change the password there. `reset` gives them a new one; `remove` deletes their login and access; `list` shows who has access and when they last signed in.

### Updating the site

```bash
npm run build:site        # writes ../../tools/flipscore-beta/
git add -A ../../tools/flipscore-beta && git commit -m "FlipScore web: update" && git push
```

### What's shared, and what isn't

- **Published to the feed:** each drop (release, store, link, price, status, purchase limit) and its predictions (scores, comparables, outcomes). Nothing else: not your inventory, listings, tokens or settings. Only members can read it.
- **Public, by design:** the Supabase URL and publishable key (they're in the web build; RLS decides what they can read), and the app's code (this repo is public).
- **The member's Discogs token** is stored in their browser for carsonowen.github.io. Any script running on that site could read it; the site only runs your own pages, but keep it that way (no third-party scripts).
- **Secret:** `SUPABASE_SECRET_KEY` stays in your `.env`. A test builds every mode with sentinel secrets and greps the output.

## Connections

Everything goes in `.env` on the machine running the server. Credentials never reach the browser, and a test checks the status endpoint doesn't leak them. The **Connections** screen (header, top right) shows what's active.

| Source | Needs | Gives |
|---|---|---|
| **Discogs** | `DISCOGS_TOKEN` (**required**). Generate one at discogs.com → Settings → Developers. For price suggestions, also fill in your seller settings on Discogs. | Comparables: other vinyl pressings of the same album (the Discogs "master"). For each one: NM price suggestion (derived from Discogs sales history), lowest listing, number for sale, have/want. Also search and market depth for the exact pressing. |
| **eBay** | `EBAY_CLIENT_ID` + `EBAY_CLIENT_SECRET`, a Production keyset from developer.ebay.com | Active listings matching the album, used as discounted asking-price evidence. **Sold** items need the Marketplace Insights API, which eBay grants on application. Set `EBAY_INSIGHTS_ENABLED=true` only once approved. |
| **Discogs listings** | `DISCOGS_TOKEN` + `DISCOGS_USERNAME`, plus seller settings filled in on Discogs. `DISCOGS_USER_AGENT` recommended. | Your inventory and orders, price judgments, and (behind Review) repricing and new listings. See [Listing assistance](#listing-assistance-discogs). |
| **Store pages** | Nothing | Paste a product URL to pull in title, artist/variant, price, availability, pressing size and **purchase limit**. Shopify stores (most indie shops) are read from their product JSON; anything else from the page's schema.org data. |

**Discogs needs a token.** As of late 2026 the API answers `401 You must authenticate` to unauthenticated requests on `/releases`, `/masters` and `/marketplace/stats`. I checked this live. Without a token you can still link a drop by pasting its Discogs URL, and it scores as soon as you add one.

**Not yet exercised against the live APIs:** the authenticated Discogs path (scoring and listings), the eBay path, and the drop monitor against a real store (no store has been polled; they're all disabled). I had no credentials, so both were built from the APIs' documented response shapes and tested against fakes (`server/service.test.ts`). The first real run with your token is the real test. If something breaks, the error message from the API comes through in the UI.

## Drop monitor

The monitor watches the stores in [`drop_sources.json`](drop_sources.json) and turns what changes into drops on the Drops screen, tagged with where they came from (`◉ monitor` or `✎ lead`). The **Sources** page shows each store's status (disabled / waiting / ok / backing off / blocked / robots: no / paused), its last and next poll, the events it found, and what the vinyl filter threw away.

**It monitors and alerts. That's all.** The only URLs it requests are `<store>/robots.txt` and `<store>/products.json`. There is no cart, checkout, account login, queue or CAPTCHA code anywhere, not even stubs, and a test checks every URL the monitor requests.

### Turning a store on

Every source ships with `"enabled": false`, and nothing in the app changes that.

1. Put `FLIPSCORE_CONTACT_EMAIL` in `.env`. Without it the monitor (and the verify script) refuse to run, because every request says who it is: `FlipScoreBeta/0.2 (drop monitor; alerts only, never purchases; contact: you@…)`.
2. `npm run verify-sources`. For each `shopify_json` store it reads robots.txt, then, **only if robots.txt allows it**, makes one `/products.json?limit=1` request. It prints reachable / HTTP status / is-Shopify / robots verdict, and saves the result for the Sources page.
3. Read the store's terms of service. A public feed isn't permission.
4. Set `"enabled": true` for that store in `drop_sources.json`. It's picked up without a restart. The first poll saves a **baseline**; events start from the second.

`announcement_only` (Target, Urban Outfitters, Walmart) and `manual` sources are **never fetched**. They appear under "Lead sources" with an **Add lead** form. Store-page import also refuses any URL on an announcement-only host, so pasting a target.com link fetches nothing.

### What counts as an event

The poll is diffed against the last snapshot, for vinyl variants only:

| Event | Drop |
|---|---|
| new product / new variant | creates a drop (unscored until you link it to Discogs) |
| back in stock | creates a drop, or marks the existing one live |
| price change | updates the existing drop's retail price |
| sold out | marks the existing drop sold out |

Drops get the pressing size ("Limited to 3,000", "edition of 500", "hand-numbered /750"; "numbered" with no count stays unknown) and purchase limit from the product text. Monitor-found drops are **not** scored automatically, so the monitor never triggers a burst of Discogs/eBay calls.

### Politeness (`server/politeness.ts`)

- `poll_minutes` is a floor (minimum 5). Jitter of 0–20% is only ever *added*. "Poll now" is refused inside the floor.
- One request at a time per host, with a 3 s+ gap between pages, raised to the store's `Crawl-delay` if it sets one.
- robots.txt is checked before the feed and re-read daily. If it disallows the feed, polling stops. A 401/403/429 on robots.txt counts as a block.
- 429/403 → exponential backoff (floor × 2ⁿ, at least `Retry-After`, at most 24 h). **Three in a row auto-disables the source**; the Sources page shows it as BLOCKED with a "Clear block" button. Errors (5xx, bot-challenge pages) back off the same way but don't count toward the auto-disable.
- No retries inside a poll, and pagination stops at 20 pages (5,000 products).

### Tuning the vinyl filter

`server/vinylFilter.ts` is a few term lists: record terms (`vinyl`, `LP`, `2xLP`, `7"`, `picture disc`…), other formats (CD, cassette, digital), and merch words that override "vinyl" ("Vinyl Tote", "LP + Hoodie Bundle"). Products with clothing sizes are out. When a product has a format picker (Vinyl / CD / Cassette), only the vinyl variants are kept. Every product it drops is listed with its reason on the Sources page (expand a store) and summarised in the server log. `vinylFilter.test.ts` pins the current behaviour.

The test fixtures (`server/fixtures/shopify/`) are **hand-written** in the storefront feed's shape for a fictional store, not recorded from a real one, since recording would mean polling a store before you'd reviewed its terms. Once you've enabled a store, a real capture would make a better fixture.

## Listing assistance (Discogs)

The **Listings** screen imports your live Discogs listings, judges each For Sale, Draft and Expired price against the market, and lets you queue reprices; **Review** is where they're approved. Inventory lots link to their listings and can create new ones. Nothing is ever written to Discogs automatically.

Filter by **format** (Vinyl, CD, Cassette, Other, read from the listing's format text: `2xLP`, `HDCD`, `Cass`...) and by the **year** a listing was posted. Those two scope the whole screen: the stats, the For sale / Drafts / Sold tabs, Needs cost and the table.

### Setting it up

1. **Token:** discogs.com → Settings → Developers → *Generate new token*. Put it in `.env` as `DISCOGS_TOKEN`. It's your personal token: FlipScore reads and writes **your** account only. It stays on the server (a test builds the app with a sentinel token and greps the bundle).
2. **Username:** `DISCOGS_USERNAME=` your Discogs username.
3. **User-Agent:** `DISCOGS_USER_AGENT=FlipScore/0.1 +mailto:you@example.com`, with your own contact. It's sent on every request.
4. **Seller settings:** discogs.com → Settings → Seller Settings. Discogs only gives price suggestions once these are filled in; until then each listing says so and is judged "can't judge" unless you have past sales of it.
5. `npm run dev:live`, then **Listings → Import from Discogs**. Without a token, `FLIPSCORE_MARKETPLACE=mock` runs the same flow on the test fixtures.

Import reads every page of your inventory (all statuses) and your orders, then judges in the background (~3 requests per release, cached 24 h). All Discogs calls, scoring included, share one queue at ~50/min that slows down when Discogs' rate-limit headers say the window is nearly used.

### Import and reconcile

- Each listing is matched to an inventory lot by **Discogs release id**, then by **external_id** (FlipScore sets it to the lot id when it creates a listing). A lot never covers more listings than it has copies.
- Unmatched listings land in **Needs cost**: enter what you paid and the inbound shipping (several copies of one release become one lot). Until then they get market judgments but no net profit. FlipScore never invents a cost.
- Re-import is idempotent and shows what changed: new, price changed, now sold, now expired, no longer listed.
- Paid orders (Payment Received, In Progress, Shipped) become your own sales, read-only. Where they match a lot they're recorded as lot sales, which also resolves that drop's flip-score prediction. Your past sale prices then feed the judgments.

### What each verdict means

Every judgment gives a recommended **range** with a confidence, plus the one price an approved reprice would set (always inside the range), net profit at your price and at that price, and the reasons, each naming its signal.

| Verdict | Meaning |
|---|---|
| ▲ **Underpriced** | Below the range. "Left on table" = what the recommended price would add after fees. |
| ● **In line** | Inside the range. Keep. |
| ▼ **Overpriced** | Above the range; it may sit. |
| ⧗ **Stale** | For Sale longer than `LISTING_STALE_DAYS` (default 60) with no price change seen. Drafts and Expired listings are judged as if relisted today, so they're never stale. Suggests a ~10% cut, never below the range, and no cut if it's already at the bottom. |
| ? **Can't judge** | Not enough data, with the reason: no suggestion for your grade and no sales of your own, too few owners/wants, blocked from sale, a currency mismatch, or an estimate the live market contradicts (3+ copies listed for under 75% of the range's floor; with your own sales it's judged at low confidence instead). |

How it's built (`src/lib/judge.ts`): the centre is Discogs' suggestion **for your grade**, blended with your own sale prices where you have them; confidence is high when the two agree, low when the community is small or it rests on your sales alone. Heavy competition (15+ for sale) leans the recommendation low; scarcity leans it high.

Honesty rules: the suggestion is labelled Discogs' estimate, not a sale price, everywhere. The lowest listing is shown but never sets the range, because Discogs doesn't say what condition that copy is in. Fees come from `feeSchedules.ts`; the drawer also asks Discogs' fee endpoint and flags any disagreement (it covers the selling fee only).

Judgments are logged immutably (database triggers, like flip-score predictions), only when something changed. When a listing sells, is repriced (here or on Discogs) or expires, the outcome is appended once. **Track record → Listing advice** shows whether sales landed inside the range and what happened after you followed the advice.

### Writes: propose → review → approve

- **Suggest reprice** (listing drawer) queues a change in **Review** with a before/after diff of price, net profit and verdict. Approve one, or tick several and approve the batch.
- **Create Discogs listing** (inventory lot) prefills release, condition, price from a preview judgment, comments and offers. It's created as a **Draft** unless you tick *Publish as For Sale*.
- Conditions are validated before anything is sent (M, NM or M-, VG+, VG, G+, G, F, P; sleeves also Generic, Not Graded, No Cover). Only For Sale, Draft or Expired listings can be edited; a Sold one needs a new listing, and the UI says so.
- A live edit re-reads the listing first and refuses if it changed on Discogs since you proposed it. The edit sends the full listing with your change applied, so comments, location and other fields aren't wiped.
- Every approval, dry runs included, goes in an append-only **audit log**: previous values, new values, the request (token redacted), Discogs' response, and when. **Revert** proposes the old values back through the same queue.

**Turning writes on:** set `MARKETPLACE_WRITES_ENABLED=true` in `.env` and restart. While it's false (the default), approving runs a dry run that shows the exact request it would send. A banner on every screen shows the mode: DRY RUN, LIVE, or demo.

**Hard limits:** there is no delete (end listings by hand on Discogs), no repricing on a schedule (nothing runs on a timer; proposals only come from your clicks), and nothing that touches orders or messages. These are enforced by an allowlist of method + path in `server/marketplace/discogs/api.ts`: anything else is refused before a request is made.

### Where eBay and StockX plug in

Everything Discogs-specific lives in `server/marketplace/discogs/`. The listings service, the judgment logic and the screens only see marketplace-agnostic types (`MarketListing`, `MarketSignals`, `ListingJudgment`, `ListingProposal`). A new marketplace is one class implementing `MarketplaceAdapter` (`server/marketplace/adapter.ts`): `importListings`, `getMarketSignals`, `feeFor`, `createListing`, `updateListing`, `importOrders`, `itemIdFor`. It also needs a fee schedule in `feeSchedules.ts`; StockX also needs a `Platform` entry. Authentication is a seam too: `DiscogsAuth` has a personal-token implementation today, and OAuth 1.0a (for other users) would implement the same interface.

The Discogs fixtures in `server/fixtures/discogs/` are **hand-written** in the documented response shapes for a fictional seller, not recorded from the real API (I had no token). In particular, the exact wording of the "seller settings" error is a guess; FlipScore matches it loosely.

## What's new vs. the prototype

### Purchase limits
- Parsed from the store page ("Limit 2 per customer", "max 1 per household", "2/customer", Shopify quantity rules). False positives like "limited to 500 copies" are rejected, and there are tests for both. The sentence it matched is saved and shown, so you can check it.
- Shown on the Drops table and drop detail. **"limit ?"** means none was found, which is not the same as no limit.
- You can edit the limit on any drop. Manual entries are marked as such.

### Planning how many to buy (drop detail → "How many?")
- The stepper is capped at the store's limit, or at 10 with a warning when the limit is unknown.
- It shows outlay, cost per copy (inbound shipping is split across copies), break-even, and total profit range for N copies.
- It warns when N is a visible share of the pressing, when Discogs already has many copies listed, or when you'd be multiplying a low-confidence call. The profit range doesn't model saturation. It says so instead of pretending.
- **Bought it** logs a lot straight into inventory, linked to the drop.

### Bulk inventory (lots)
- One row per purchase: quantity, cost per copy, copies left. Sales are recorded in batches ("sold 3 at $55 on Discogs") and can't exceed what's left. The server, the mock and the UI all enforce this.
- Realized profit on copies sold sits beside the unrealized range on copies left. Each copy is assumed to ship as its own order.
- The held-over-60-days flag counts copies left, not lots.
- With your token set, live values come from the Discogs NM price suggestion for the lot's exact release. A lot without a linked release falls back to its original flip score, or shows "no estimate". It never shows a made-up $0 range.

### Track record, live
- Every score is logged as an immutable prediction. **SQLite triggers** refuse edits, deletes and second outcomes, so even buggy code can't rewrite history.
- Re-scoring writes a new prediction. Stats count each drop once (its latest score), and older ones stay in the audit trail.
- The first sale from a lot bought at a drop records that drop's outcome automatically (`own-sale`).
- **Resolve due outcomes** records the Discogs price suggestion for drops 30+ days old that you didn't sell. These are labelled "suggestion, not a realised sale" because that's what they are.

## How scoring works now (`src/lib/model.ts`)

Pure function: comparables in, flip score out.

- **Evidence weights:** sold 1.0, Discogs price suggestion 0.7, asking price 0.35. Asking prices are also discounted 15% (`ASKING_PRICE_DISCOUNT`, a placeholder) because sellers ask high.
- **Similarity:** same album is the baseline. Colour/limited pressings compare better with colour/limited ones, recent pressings better than old ones (`versionSimilarity` in `server/discogs.ts`).
- **Confidence:** high needs ≥4 sales-based comps, a known pressing size, comps that agree, **and** completed-sale data. Asking-price-only evidence is always low. In practice, without eBay sold data, the best you'll see is medium. That's honest: Discogs suggestions aren't sales.
- **Range:** an 80% interval, widened when comps disagree. `STATED_SIGMA` is **uncalibrated**. Once the track record has ~50 resolved outcomes, use its coverage and calibration figures to tune it.

## Still placeholders, so verify before trusting money to them

- **Fee rates** in `src/lib/feeSchedules.ts`. Same as the prototype, every one is flagged unverified with its source URL, and the banner stays until they're checked.
- **Seller costs** in `src/lib/assumptions.ts`: postage, supplies, and inbound shipping (now per order, split across copies).
- **`ASKING_PRICE_DISCOUNT`** and **`STATED_SIGMA`** in `src/lib/model.ts`.
- **eBay category** `176985` (Records) in `server/ebay.ts`, US marketplace.

## Layout

```
drop_sources.json       The source registry. Enable stores here, by hand
server/                 Node side. Runs inside `vite` in dev, or standalone
  api.ts                JSON routes over FlipService
  service.ts            Scoring, lots, valuations, outcomes
  monitor.ts            Drop monitor: schedule, poll, diff, events → drops
  politeness.ts         Floors, jitter, backoff, per-host queue, User-Agent
  robots.ts             robots.txt (RFC 9309)
  shopifyFeed.ts / shopifyDiff.ts / vinylFilter.ts   Pure feed parsing, diffing, filtering
  verifySources.ts      `npm run verify-sources`
  listings.ts           Listing assistance: import, reconcile, judge, propose, approve
  marketplace/          MarketplaceAdapter, the rate-limit queue, Discogs + mock adapters
  store.ts              The store: SQLite schema, audit-trail triggers, queries (shared with the web version)
  db.ts                 The store on Node's SQLite (node:sqlite)
  router.ts             The API's routes, independent of HTTP (Node server and web worker)
  feed/                 Shared drops feed: publisher (Node), ingest (browser), members CLI
  browser/              The web version's engine: Web Worker + SQLite/WebAssembly (OPFS)
  discogs.ts / ebay.ts  Catalogue adapters for scoring (rate-limited, cached in SQLite)
  stores.ts             Store-page import, with a private-address guard
  storeParse.ts         Pure parsers: purchase limits, pressing size, titles
  validate.ts           Request validation
src/
  lib/model.ts          The flip-score model (pure)
  lib/judge.ts          Listing price judgments (pure, marketplace-agnostic)
  lib/grades.ts         Record grades, edit rules, write validation
  lib/economics.ts      Fees → net → break-even (unchanged, production-bound)
  lib/lots.ts           Lot bookkeeping shared by server and browser
  data/                 Repository interface, LiveRepository, MockRepository
  web/                  Web version only: sign-in, Setup guide, feed sync, worker client
  screens/, components/ UI (reads only through the Repository)
```

## Safety notes

- The server binds to `127.0.0.1` and has **no login**. Don't expose it to the internet as-is. (The web version is the shareable one.)
- The web version's sign-in protects the drops feed (enforced by Supabase row-level security). Each person's own data never leaves their browser except to Discogs.
- The drop monitor only runs while the live server runs, and only for sources you've enabled. It reads public product feeds; it never buys, reserves or queues.
- Store import fetches only the URL you paste, one page per import, and refuses private and loopback addresses (no DNS-rebinding defence yet). It never touches a cart. Automated purchasing stays out of scope.
- API calls are rate-limited (all Discogs calls share one queue at ~50/min) and cached, so rescoring doesn't re-hit the APIs.
- Marketplace writes only happen when you approve a proposal **and** `MARKETPLACE_WRITES_ENABLED=true`. No deletes, no schedule, no orders or messages.
