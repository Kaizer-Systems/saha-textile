import { DocumentFormatModel } from '../models/index';

/**
 * Migration 0017 (brief 26 revision 6, C4, approved 2026-11-29): every payment voucher format gains the Bill amount
 * and TDS deducted fields at the top of its payment block, above the amount paid, and keeps everything else it has.
 * They print only when TDS was deducted, so a payment without TDS prints as before. A format that already has them
 * is left alone.
 */
export async function addPaymentVoucherTdsFields(): Promise<string> {
	const result = await DocumentFormatModel.updateMany(
		{ doc: 'paymentVoucher', blocks: { $elemMatch: { type: 'payment', fields: { $ne: 'billAmount' } } } },
		{ $push: { 'blocks.$[pay].fields': { $each: ['billAmount', 'tdsDeducted'], $position: 0 } } },
		{ arrayFilters: [{ 'pay.type': 'payment', 'pay.fields': { $ne: 'billAmount' } }] },
	).exec();
	const n = result.modifiedCount;
	return `added the TDS rows to ${n} payment voucher format${n === 1 ? '' : 's'}`;
}
