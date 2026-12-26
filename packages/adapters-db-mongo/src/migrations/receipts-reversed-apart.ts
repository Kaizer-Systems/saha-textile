import { JournalVoucherModel } from '../models/ledger.model';
import { LedgerEntryModel, PaymentModel } from '../models/orders-build.model';
import type { AggregateDoc } from '../models/purchasing.model';

/**
 * Migration 0060 (audit A-31). Until "Cheque bounced" and "Receipt entered wrongly" existed, the only way to take a
 * receipt back was Reverse on the voucher's own page. That put the bank and Debtors back in the books and left the
 * order showing paid and the customer's account clear. This step lists every receipt and order payment whose entry
 * was reversed that way while its document still counts the money:
 *  - an order payment's entry reversed, with the payment still received on its order;
 *  - a business receipt's entry reversed, with no row on the customer's account taking the receipt back.
 * An entry replaced by a newer version of itself (Edit) is not a reversal of the receipt and is left out.
 *
 * It changes nothing: no voucher, payment, order, account row or month, filed or not. A person looks at each one and
 * records what happened on the document itself; the entry is already turned round, so the action books nothing more.
 *
 * Safe to run twice: it only reads.
 */
export async function listReceiptsReversedApartFromTheirOrders(): Promise<string> {
	const reversed = await JournalVoucherModel.find({
		'source.type': { $in: ['orderPayment', 'businessReceipt'] },
		reversedById: { $type: 'string' },
		// Edit turns the old version round under the same number and marks it replaced: that is not this case.
		supersededById: { $in: [null, undefined] },
		reversalOfId: { $in: [null, undefined] },
	})
		.setOptions({ strictQuery: false })
		.sort({ date: 1 })
		.lean<AggregateDoc[]>()
		.exec();
	const found: string[] = [];
	for (const voucher of reversed) {
		const source = voucher.source as { type: string; id: string; number?: string | null };
		const named = `${String(voucher.number)} of ${String(voucher.date)} (${source.number ?? source.id})`;
		if (source.type === 'orderPayment') {
			const payment = await PaymentModel.findById(source.id).lean<AggregateDoc>().exec();
			if (payment && ['received', 'partRefunded', 'refunded'].includes(String(payment.state)))
				found.push(`order payment ${named}: still counted on its order`);
			continue;
		}
		const takenBack = await LedgerEntryModel.countDocuments({
			documentId: source.id,
			kind: { $in: ['receiptBounced', 'receiptReversed'] },
		})
			.setOptions({ strictQuery: false })
			.exec();
		if (!takenBack) found.push(`business receipt ${named}: still clear on the customer's account`);
	}
	if (!found.length)
		return 'no receipt or order payment has its entry reversed while its order or account still counts the money';
	return `FOR THE ACCOUNTANT: these entries were reversed on Accounts › Vouchers while their order or customer account still counts the money: ${found.join('; ')}. Open each order or business and use "Cheque bounced" or "Receipt entered wrongly": the entry is already turned round, so nothing more is booked, and the order and the account then agree with the books. Nothing was changed here.`;
}
