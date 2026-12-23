import type { RefundVoucher, RefundVoucherReason } from '@saha-textile/contracts';
import { rupeesInWords } from '@saha-textile/core-domain';

import { longDate } from '../purchasing/purchase-order-document';
import { WALLET_AT_REQUEST_WORDS } from './credit-note-print';
import type { DocumentData } from './document-data';
import { money } from './record-prints';

/** Why the money went back, as the voucher prints it. */
export const REFUND_REASON_WORDS: Record<RefundVoucherReason, string> = {
	order_cancelled: 'Order cancelled before dispatch',
	line_cancelled: 'One line cancelled',
	sold_out_before_payment: 'Sold out before payment',
	paid_after_cancel: 'Paid after the order was cancelled',
	gift_card_refunded: 'Gift card refunded to its buyer',
	pieces_left_out: 'Money for pieces that could not go',
};

/**
 * How the money went back, as the voucher prints it. A rupee payment put in the shop wallet because the buyer asked
 * prints the owner's words (7 Dec 2026); PayPal money goes to the wallet without asking.
 */
export function refundMethodWords(
	voucher: Pick<RefundVoucher, 'how' | 'buyerAsked'> & Partial<Pick<RefundVoucher, 'giftCardLots'>>,
): string {
	if (voucher.how === 'wallet') return voucher.buyerAsked ? WALLET_AT_REQUEST_WORDS : 'To your shop wallet';
	if (voucher.how === 'set_off') return 'Set off against your unpaid invoices';
	if (voucher.how === 'gift_card') return giftCardWords(voucher);
	return REFUND_WAY_WORDS[voucher.how];
}

/**
 * B10-PROMO (owner, 22 Dec 2026): a gift card refund names promotional money apart: it went back to its card as
 * promotional balance, usable until the promotion's own date.
 */
function giftCardWords(voucher: Partial<Pick<RefundVoucher, 'giftCardLots'>>): string {
	return [
		'To your gift card balance',
		...(voucher.giftCardLots ?? [])
			.filter((lot) => lot.why.rule === 'promotional')
			.map(
				(lot) =>
					`${money(lot.backINR)} as promotional balance on the card ending ${lot.last4}, usable until ${longDate(lot.until)}`,
			),
	].join('; ');
}

/** Brief "Refunds, fees and draft entries" §1 (19 Dec 2026): each payment back its own way, or by hand. */
const REFUND_WAY_WORDS: Record<Exclude<RefundVoucher['how'], 'wallet' | 'set_off' | 'gift_card'>, string> = {
	gateway: 'Gateway refund',
	bank_transfer: 'Bank transfer',
	card_machine: 'Refunded on the card machine',
	upi: 'UPI',
	cash: 'Cash',
};

/** C2 print (Rule 51): the receipt it gives back, how and to whom; an advance for goods carries no GST. */
export function refundVoucherData(voucher: RefundVoucher, seller: { name: string; lines: string[] }): DocumentData {
	return {
		doc: 'refundVoucher',
		title: 'Refund voucher',
		number: voucher.number,
		date: longDate(voucher.date),
		seller,
		values: {
			voucherNo: voucher.number,
			date: longDate(voucher.date),
			receiptNo: voucher.receiptNumber ?? '—',
			amount: money(voucher.amountINR),
			taxReversed: 'None: an advance for goods carries no GST',
			method: refundMethodWords(voucher),
			reference: voucher.reference,
			reason: REFUND_REASON_WORDS[voucher.reason],
			amountInWords: rupeesInWords(voucher.amountINR),
		},
		parties: { payee: { heading: 'Paid to', lines: [voucher.payee] } },
	};
}
