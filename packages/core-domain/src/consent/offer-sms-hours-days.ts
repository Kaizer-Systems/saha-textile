import type { OfferSmsHoursDraft, PromotionalSmsHoursRule } from '@saha-textile/contracts';

import type { DateNeighbours } from '../date-rules/check';

/**
 * The rows a change of a country's hours meets: the one it was opened from, that one when it has not started yet (the
 * new row takes its place), and the country's others.
 */
export function smsHoursRows(
	typed: Pick<OfferSmsHoursDraft, 'country' | 'changes'>,
	rules: readonly PromotionalSmsHoursRule[],
	today: string,
) {
	const opened = rules.find((rule) => rule.key === typed.changes && rule.country === typed.country) ?? null;
	const replaced = opened && opened.from > today ? opened : null;
	const own = rules.filter((rule) => rule.country === typed.country && rule !== replaced);
	return { opened, replaced, own };
}

/**
 * The first day new hours may start on, beside the date rule of the field (`smsHours.from`): a country with hours of its
 * own changes them from today on, so what was in force stays as it was; the first hours of a country may be older than
 * the shop. The calendar of the pop-up and the API's check both read it here.
 */
export function smsHoursStart(
	typed: Pick<OfferSmsHoursDraft, 'country' | 'changes'>,
	rules: readonly PromotionalSmsHoursRule[],
	today: string,
): DateNeighbours {
	return smsHoursRows(typed, rules, today).own.length ? { first: [{ on: today, why: 'before_now' }] } : {};
}
