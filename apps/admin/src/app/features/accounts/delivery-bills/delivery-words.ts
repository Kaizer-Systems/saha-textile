import { lostCodeOf } from '@saha-textile/http-transport';

import { dateWords } from '@core/i18n/date-language';
import { apiProblem } from '@core/purchasing/purchasing-format';

import type { TranslocoService } from '@jsverse/transloco';

/**
 * Split-charge brief DB1–DB2 and MS1: words shared by the bill's card, its popups and the month page.
 */

/** A refusal said in the words another page has for it. */
const DELIVERY_NAMED: Readonly<Record<string, string>> = {
	expense_bill_not_found: 'eb_problem_expense_bill_not_found',
};

/** A refusal of the parcels API as its word key (`bill_parcels_changed` → `bp_problem_bill_parcels_changed`). */
export function deliveryProblemKey(message: string): string | null {
	return DELIVERY_NAMED[message] ?? (message.startsWith('bill_parcels_') ? `bp_problem_${message}` : null);
}

/**
 * A failed parcels call in words: that no answer came, its own, else the API's sentence for a code this admin doesn't know,
 * else "that didn't work".
 */
export function deliveryProblem(error: unknown, transloco: Pick<TranslocoService, 'translate'>): string {
	const message = apiProblem(error, transloco.translate('ord_action_failed'));
	const key = lostCodeOf(error) ?? deliveryProblemKey(message);
	return key ? transloco.translate(key) : message;
}

/** A count's word key: `_one` for exactly one ("1 row"), the plain key for any other count. */
export function counted(key: string, count: number): string {
	return count === 1 ? `${key}_one` : key;
}

/** "30 Nov": the day a parcel was sent, as the card's and the month page's tables show it. */
export function dayMonth(date: string): string {
	return dateWords(
		new Date(`${date}T12:00:00+05:30`).toLocaleDateString('en-IN', {
			day: 'numeric',
			month: 'short',
			timeZone: 'Asia/Kolkata',
		}),
	);
}
