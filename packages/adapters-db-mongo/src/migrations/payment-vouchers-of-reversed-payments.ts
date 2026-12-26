import { PaymentVoucher } from '@saha-textile/contracts';

import { JournalVoucherModel } from '../models/ledger.model';
import { type AggregateDoc, SupplierPaymentModel } from '../models/purchasing.model';
import { PaymentVoucherModel } from '../models/self-invoices.model';
import { MongoPaymentVoucherRepository } from '../repositories/self-invoices.repository';

/** The entry a voucher's payment posted, by its key in the books. */
const entryOf = (key: string) =>
	JournalVoucherModel.findOne({ idempotencyKey: key }).setOptions({ strictQuery: false }).lean<AggregateDoc>().exec();

/** Turned round, and not merely replaced by a newer version of itself. */
const turnedRound = (entry: AggregateDoc | null): boolean => !!entry?.reversedById && !entry.supersededById;

/**
 * Migration 0114 (review R5-07). A supplier's payment reversed on the purchase entry's page left the voucher issued with
 * it (SP, or PV before the SP series) saying "Paid": it stayed on the voucher list and in the TDS total paid so far, and
 * its own Cancel was refused because the payment was reversed already.
 *
 * Each such voucher is cancelled as the payment's reversal cancels it: the day, the person and the reason of the reversal,
 * and the reversing entry. The payment, the bill, its TDS and the books were put right by the reversal and are not touched.
 *
 * A voucher whose entry was reversed on Accounts › Vouchers by itself, with its bill still showing the payment, is only
 * named: cancelling it changes the bill, so a person does it on the voucher's page, where nothing more is booked.
 *
 * Safe to run twice: only a voucher that still says "Paid" is written.
 */
export async function cancelVouchersOfReversedPayments(): Promise<string> {
	const vouchers = new MongoPaymentVoucherRepository();
	const cancelled: string[] = [];
	const toCancel: string[] = [];
	const paid = await PaymentVoucherModel.find({ status: { $ne: 'cancelled' } })
		.setOptions({ strictQuery: false })
		.sort({ date: 1, number: 1 })
		.lean<AggregateDoc[]>()
		.exec();
	for (const { _id, ...rest } of paid) {
		const voucher = PaymentVoucher.parse({ ...rest, id: _id });
		const payment = voucher.supplierPaymentId
			? await SupplierPaymentModel.findById(voucher.supplierPaymentId).lean<AggregateDoc>().exec()
			: null;
		const entry = await entryOf(
			voucher.supplierPaymentId ? `supplierPayment:${voucher.supplierPaymentId}` : `paymentVoucher:${voucher.id}`,
		);
		if (payment?.reversedAt) {
			await vouchers.cancel({
				...voucher,
				status: 'cancelled',
				cancelledAt: payment.reversedAt as string,
				cancelledBy: (payment.reversedBy as string | null) ?? null,
				cancelReason: (payment.reverseReason as string | null) ?? null,
				reversalVoucherId: (entry?.reversedById as string | null | undefined) ?? null,
			});
			cancelled.push(`${voucher.number} (${voucher.against.number})`);
		} else if (turnedRound(entry)) toCancel.push(`${voucher.number} (${voucher.against.number})`);
	}
	return (
		[
			cancelled.length ? `cancelled with the payment they were issued for: ${cancelled.join(', ')}` : '',
			toCancel.length
				? `FOR A PERSON: the entry of these was reversed on Accounts › Vouchers while the voucher still says "Paid": ${toCancel.join(', ')}. Cancel each on its own page: nothing more is booked, and what it paid is owed again`
				: '',
		]
			.filter(Boolean)
			.join('. ') || 'every payment voucher that says "Paid" stands for a payment that stands'
	);
}
