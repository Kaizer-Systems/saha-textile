import { lostCodeOf } from '@saha-textile/http-transport';

import { dateWords } from '@core/i18n/date-language';
import { apiProblem, rupees, signedRupees } from '@core/purchasing/purchasing-format';

import type { TranslocoService } from '@jsverse/transloco';
import type { BillParcelsView } from '@saha-textile/contracts';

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

/** What rows add up to against the bill's value before GST, in a sentence; `added` when it is that very value. */
export function addsUp(
	bill: BillParcelsView['bill'],
	{ rowsINR, differenceINR }: Pick<BillParcelsView['totals'], 'rowsINR' | 'differenceINR'>,
	t: (key: string, params: Record<string, string>) => string,
): { sum: string; added: boolean } {
	const taxable = rupees(bill.taxableINR);
	if (differenceINR === 0) {
		const tax = bill.igstINR > 0 && bill.igstINR === bill.gstINR ? 'IGST' : 'GST';
		const whole = { taxable, tax, gst: rupees(bill.gstINR), total: rupees(bill.totalINR) };
		return { sum: t('bp_add_up_ok', whole), added: true };
	}
	const key = differenceINR > 0 ? 'bp_add_up_more' : 'bp_add_up_less';
	const diff = rupees(Math.abs(differenceINR));
	return { sum: t(key, { rows: signedRupees(rowsINR), diff, taxable }), added: false };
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
