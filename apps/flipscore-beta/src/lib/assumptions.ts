/**
 * Per-order cost assumptions that are NOT platform fees (those live in
 * feeSchedules.ts). These are the seller's own costs and will eventually be a
 * user setting. Until then they are placeholders.
 */

// TODO(verify): typical USPS Media Mail label for a single LP in a mailer.
export const PLACEHOLDER_LP_POSTAGE = 5.5;
// TODO(verify): per-order mailer + stiffeners + tape for one LP.
export const PLACEHOLDER_LP_SUPPLIES = 1.75;
// TODO(verify): what a store charges to ship one order to you. Usually flat
// per order, so buying several copies spreads it. Sales tax is not modelled.
export const PLACEHOLDER_INBOUND_SHIPPING_PER_ORDER = 4.0;

export interface CostAssumptions {
  /** Postage the seller pays to ship one record out. */
  readonly outboundPostage: number;
  /** Supplies per outbound order. */
  readonly supplies: number;
  /** Store shipping per inbound order, split across copies bought. */
  readonly inboundShippingPerOrder: number;
}

export const DEFAULT_COST_ASSUMPTIONS: CostAssumptions = {
  outboundPostage: PLACEHOLDER_LP_POSTAGE,
  supplies: PLACEHOLDER_LP_SUPPLIES,
  inboundShippingPerOrder: PLACEHOLDER_INBOUND_SHIPPING_PER_ORDER,
};

/** All-in cost PER COPY of buying `quantity` copies of a drop in one order. */
export function costBasisForRetail(
  retailPrice: number,
  quantity = 1,
  a: CostAssumptions = DEFAULT_COST_ASSUMPTIONS,
): number {
  if (!Number.isInteger(quantity) || quantity < 1) throw new RangeError(`quantity must be a positive integer (got ${quantity})`);
  return Math.round((retailPrice + a.inboundShippingPerOrder / quantity) * 100) / 100;
}
