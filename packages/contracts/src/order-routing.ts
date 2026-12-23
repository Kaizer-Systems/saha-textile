import { z } from 'zod';

import { Id, IsoDateTime } from './common';

/**
 * Settings › Order routing (accounts brief M2; D14 approved 2026-11-23; redrawn in the Order to Invoice brief, approved
 * 2026-12-22): who picks the place a courier order goes from, for website orders and Create order (never a counter
 * sale, which sells from the shop it is made in).
 * - `auto` (default), "Decide automatically": one place has every piece → it goes from there; two places are needed →
 *   two parcels, one from each; three or more → it waits for a manager.
 * - `auto_no_split`, "Decide automatically, but never split without a manager": one place → it goes from there;
 *   otherwise it waits.
 * - `manual`, "A manager decides every order".
 * The old `suggest` behaved like `manual` (its suggestion was never shown), so a saved `suggest` reads as `manual`.
 * The old split choices, cost limit and "Nearest by" list were read by nothing and went with the approval; a saved copy
 * that still has them loses them on the next read.
 */
export const OrderRoutingMode = z.enum(['auto', 'auto_no_split', 'manual']);
export type OrderRoutingMode = z.infer<typeof OrderRoutingMode>;

export const OrderRoutingSettings = z.object({
	mode: z.preprocess((mode) => (mode === 'suggest' ? 'manual' : mode), OrderRoutingMode).default('auto'),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: Id.nullable().default(null),
});
export type OrderRoutingSettings = z.infer<typeof OrderRoutingSettings>;

export const OrderRoutingSettingsWrite = z.object({
	mode: OrderRoutingMode,
	expectedUpdatedAt: IsoDateTime.nullable().default(null),
});
export type OrderRoutingSettingsWrite = z.infer<typeof OrderRoutingSettingsWrite>;

/** One location's answer for an order: how many of its pieces it can send now. */
export const RoutingCandidate = z.object({
	locationId: Id,
	/** Pieces of the order this location holds free (on hand − held − kept for other orders). */
	has: z.number().int().nonnegative(),
	of: z.number().int().nonnegative(),
});
export type RoutingCandidate = z.infer<typeof RoutingCandidate>;

/** A worked-out plan: the place each stocked line goes from, and the places in parcel order (main place first). */
export const RoutingPlan = z.object({
	places: z.array(Id).min(1),
	lines: z.record(z.string(), Id),
});
export type RoutingPlan = z.infer<typeof RoutingPlan>;

/**
 * M1, redrawn in the Order to Invoice brief (approved 2026-12-22): where an order goes from, each piece's free stock at
 * each shipping place, the plan a manager is offered while it waits, and the "after a transfer" choice. Changing it
 * needs Order › Edit, among the places the person works at (round 3).
 */
export const ShipsFromView = z.object({
	orderId: Id,
	revision: z.number().int().nonnegative(),
	/** The main place (the first parcel's); null: Not assigned. */
	current: Id.nullable(),
	/** It goes from more than one place: each line says where (`lines[].goesFrom`). */
	split: z.boolean(),
	/** Someone split it in Assign location (not routing by itself), so the card doesn't say "split by itself". */
	splitByHand: z.boolean(),
	/** Shipped, delivered or cancelled orders keep their location. */
	open: z.boolean(),
	locations: z.array(z.object({ id: Id, name: z.string(), shortCode: z.string() })),
	lines: z.array(
		z.object({
			lineId: z.string(),
			sku: z.string(),
			title: z.string(),
			/** The line's picture as the order keeps it, for the card's small-screen cards; absent reads as none. */
			imageUrl: z.string().nullable().optional(),
			quantity: z.number().int(),
			/** Free pieces (on hand − held − kept for other orders) per location id. */
			free: z.record(z.string(), z.number().int()),
			/** The place this line goes from now; null while the order is Not assigned. */
			goesFrom: Id.nullable(),
		}),
	),
	candidates: z.array(RoutingCandidate),
	/** What routing would choose with no limit on splitting: one place, two, or more; null when no plan has every piece. */
	suggestion: RoutingPlan.nullable(),
	/**
	 * "Ship from one location after a transfer of the missing piece": the place with the most pieces, and what the other
	 * places would send it. Null when one place already has everything, or a missing piece is nowhere free.
	 */
	afterTransfer: z
		.object({
			locationId: Id,
			asks: z.array(z.object({ lineId: z.string(), fromLocationId: Id, quantity: z.number().int().positive() })),
		})
		.nullable(),
});
export type ShipsFromView = z.infer<typeof ShipsFromView>;

export const ShipsFromWrite = z
	.object({
		/** One place for the whole order; null hands it back to Not assigned. Ignored with `lines`. */
		locationId: Id.nullable(),
		/** "Split into two parcels from two locations": each stocked line's place (at least two places). */
		lines: z.record(z.string(), Id).optional(),
		/** With `locationId`: ask the other places to send the pieces it lacks, by transfer requests. */
		afterTransfer: z.boolean().default(false),
		revision: z.number().int().nonnegative(),
		reason: z.string().trim().max(300).default(''),
	})
	.refine((w) => !w.afterTransfer || (!!w.locationId && !w.lines), { message: 'after_transfer_needs_one_place' });
export type ShipsFromWrite = z.infer<typeof ShipsFromWrite>;
