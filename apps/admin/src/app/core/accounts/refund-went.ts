import type { CreditNoteRefund } from '@saha-textile/contracts';

/**
 * How a credit note's paid refund went out, as its page and its undo say it: in PayPal on that day when its wallet money
 * was refunded there afterwards, else the way, day, reference and entry it was paid by.
 */
export function refundWent(refund: CreditNoteRefund | null | undefined): {
	way: string;
	day: string | null;
	reference: string;
	voucherId: string | null;
} {
	const inPaypal = refund?.paidInPaypal;
	if (inPaypal)
		return {
			way: 'paypal',
			day: inPaypal.on,
			reference: inPaypal.transactionId,
			voucherId: inPaypal.voucherId,
		};
	return {
		way: refund?.method ?? 'bank_transfer',
		day: refund?.paidAt ?? null,
		reference: refund?.reference ?? '—',
		voucherId: refund?.voucherId ?? null,
	};
}
