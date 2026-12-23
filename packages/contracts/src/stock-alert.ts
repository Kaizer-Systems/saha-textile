import { z } from 'zod';

import { Id, IsoDateTime } from './common';

/**
 * One customer waiting on one variant (owner, 23 Dec 2026: "a tap of notify on a stock out item creates an entry in a
 * list for that check and once that check is met and reminder is sent, the entry is removed from that list"). Only
 * waiting requests are kept: a repeat tap while one waits changes nothing, and once the email goes the request leaves
 * the list, so a later tap starts a new one with its own id.
 */
export const StockAlert = z.object({
	id: Id,
	customerId: Id,
	productId: Id,
	variantId: Id,
	createdAt: IsoDateTime,
	lastError: z.string().nullable().default(null),
});
export type StockAlert = z.infer<typeof StockAlert>;
