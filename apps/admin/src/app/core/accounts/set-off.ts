import type { SetOffView } from '@saha-textile/contracts';

/** What one unpaid invoice takes of a set-off, and what it still owes after. */
export interface SetOffShare {
	invoiceNumber: string;
	amountINR: number;
	leftINR: number;
}

/** A refund set off against unpaid invoices: how much is set off, what is left over to pay back, and each invoice's share. */
export interface SetOffPlan {
	offINR: number;
	restINR: number;
	shares: SetOffShare[];
}

/** Turns a word key and its values into the reader's words (Transloco's translate). */
export type Say = (key: string, params?: Record<string, unknown>) => string;

/**
 * Wallet brief W24 (approved 30 Nov): `amountINR` set off against the unpaid invoices, the oldest invoice first, as the
 * server allocates it again at save. Worked in paise so a share never drifts by a rounding.
 */
export function planSetOff(view: SetOffView, amountINR: number): SetOffPlan {
	const total = Math.round(amountINR * 100);
	let left = total;
	const shares: SetOffShare[] = [];
	for (const row of view.rows) {
		if (left <= 0) break;
		const due = Math.round(row.dueINR * 100);
		const take = Math.min(due, left);
		left -= take;
		shares.push({ invoiceNumber: row.invoiceNumber, amountINR: take / 100, leftINR: (due - take) / 100 });
	}
	return { offINR: (total - left) / 100, restINR: left / 100, shares };
}

/** "A, B and C", with the reader's own "and". */
function listed(parts: readonly string[], say: Say): string {
	const last = parts.at(-1) ?? '';
	return parts.length > 1 ? `${parts.slice(0, -1).join(', ')}${say('so_and')}${last}` : last;
}

/**
 * Under "Set it off against what they owe": "Oldest first: INV/26-27/000041 is paid in full (₹4,200) and ₹1,800 goes to
 * INV/26-27/000057, which then has ₹1,200 left. Nothing is paid out." The last sentence names the rest when there is one.
 */
export function setOffSentence(plan: SetOffPlan, say: Say, money: (rupees: number) => string): string {
	const shares = plan.shares.map((share) =>
		share.leftINR > 0
			? say('so_share_part', {
					amount: money(share.amountINR),
					invoice: share.invoiceNumber,
					left: money(share.leftINR),
				})
			: say('so_share_full', { invoice: share.invoiceNumber, amount: money(share.amountINR) }),
	);
	const after = plan.restINR > 0 ? say('so_rest_back', { rest: money(plan.restINR) }) : say('so_nothing_paid_out');
	return `${say('so_oldest_first', { shares: listed(shares, say) })} ${after}`;
}

/** "What changes" › Invoices: "INV/26-27/000041 paid; INV/26-27/000057 has ₹1,200 left." */
export function invoicesAfter(plan: SetOffPlan, say: Say, money: (rupees: number) => string): string {
	const parts = plan.shares.map((share) =>
		share.leftINR > 0
			? say('so_invoice_left', { invoice: share.invoiceNumber, left: money(share.leftINR) })
			: say('so_invoice_paid', { invoice: share.invoiceNumber }),
	);
	return `${parts.join('; ')}.`;
}
