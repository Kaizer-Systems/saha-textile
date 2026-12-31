import type { DateAhead, GiftCardValidityMonths } from '@saha-textile/contracts';

/** The validities a sold card can be set to (Settings › Gift cards): the compiler refuses one too many and one missing. */
const SOLD_CARD_MONTHS: Record<GiftCardValidityMonths, true> = { 12: true, 24: true, 36: true };

/**
 * How far ahead one kind of day may lie, where that is a rule of its own beside the company's planning horizon. Rules of
 * this business, not of the law, and no settings (developer, 31 Dec 2026).
 *
 * - `giftCardSent`: a card that is bought goes within so many days of its order.
 * - `promotionalCard`: a card given away lasts at most as long as the longest a sold one can be set to last, taken from
 *   there, so the two never differ.
 *
 * Kept apart from the fields, which the admin's calendar loads: it is given the limits and never works them out.
 */
export const OWN_LIMITS = {
	giftCardSent: { count: 90, unit: 'days' },
	promotionalCard: { count: Math.max(...Object.keys(SOLD_CARD_MONTHS).map(Number)), unit: 'months' },
} as const satisfies Record<string, DateAhead>;

export type OwnLimit = keyof typeof OWN_LIMITS;
