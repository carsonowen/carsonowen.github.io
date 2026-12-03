# Shopify feed fixtures

Two consecutive polls of a **fictional** store's public `/products.json`,
hand-written in Shopify's storefront feed shape (same fields and types).
They were not recorded from a real store: recording one would mean polling a
store before you've reviewed its terms. Artists are the invented ones from
`src/mock/catalog.ts`.

`poll-1.json` → `poll-2.json` contains exactly five vinyl events:

| Product | Change | Event |
|---|---|---|
| 7001 Bone Orchard (Black Ice) | $36.98 → $39.98 | price_change |
| 7002 Static Bloom, Vinyl variant | sold out → available | back_in_stock |
| 7007 Night Ferry, Gold | new variant | new_variant |
| 7007 Night Ferry, Red | available → sold out | sold_out |
| 7015 Rust & Thunder (Oxblood) | new product | new_product |

and changes that must **not** produce events: a CD price change, a merch price
change, a removed CD, and a new hoodie.

Once you've enabled a store, you can replace these with a real capture. The
tests only depend on the products listed above.
