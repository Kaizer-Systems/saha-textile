import { type DateAhead, GiftCardValidityMonths } from '@saha-textile/contracts';

/**
 * How far ahead one kind of day may lie, where that is a rule of its own beside the company's planning horizon. Rules of
 * this business, not of the law, and no settings (developer, 31 Dec 2026).
 *
 * - `giftCardSent`: a card that is bought goes within so many days of its order.
 * - `promotionalCard`: a card given away lasts at most as long as the longest a sold one can be set to last (Settings ›
 *   Gift cards), taken from there, so the two never differ.
 *
 * Kept apart from the fields, which the admin's calendar loads: it is given the limits and never works them out.
 */
export const OWN_LIMITS = {
	giftCardSent: { count: 90, unit: 'days' },
	promotionalCard: {
		count: Math.max(...GiftCardValidityMonths.options.map(({ value }) => value)),
		unit: 'months',
	},
} as const satisfies Record<string, DateAhead>;

export type OwnLimit = keyof typeof OWN_LIMITS;
