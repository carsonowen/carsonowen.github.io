/** Pure lot bookkeeping shared by the browser and the server. */

import type { InventoryLot, LotStatus } from '../types';

export const soldQuantity = (lot: Pick<InventoryLot, 'sales'>) => lot.sales.reduce((s, x) => s + x.quantity, 0);

export const remainingQuantity = (lot: Pick<InventoryLot, 'quantity' | 'sales'>) => lot.quantity - soldQuantity(lot);

export function lotStatus(lot: Pick<InventoryLot, 'quantity' | 'sales' | 'listedPrice'>): LotStatus {
  const left = remainingQuantity(lot);
  if (left <= 0) return 'sold';
  if (left < lot.quantity) return 'partial';
  return lot.listedPrice !== null ? 'listed' : 'unlisted';
}
