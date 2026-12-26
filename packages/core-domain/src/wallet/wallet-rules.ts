import type {
	BuyerAsked,
	BuyerAskedWrite,
	ChartTemplateLedger,
	CreditNoteKind,
	Order,
	OrderBuyer,
	OrderPayment,
	ReturnReason,
	WalletDocumentType,
	WalletEntryKind,
} from '@saha-textile/contracts';

import { FAULT_RETURN_REASONS } from '../invoicing/credit-note-rules';
import { balanceTake } from '../orders/whole-rupees';

/**
 * Customer wallet rules (owner, 29 Nov 2026; "the customer account's wallet", developer, 30 Nov). Pure: the API asks
 * them what a refund or an order does to a customer's wallet, and posts what they say. A customer is a person or a
 * business account.
 */

const paise = (rupees: number): number => Math.round(rupees * 100);
const rupees = (p: number): number => p / 100;

/**
 * Whether a payment's refunds go to the customer's wallet: everything paid through PayPal (never refunded through PayPal),
 * and the wallet's own share of an order (CA A2.1–A2.2 (b): each part goes back where it came from). Rupee payments
 * by card, UPI, bank or cash go back the way they came, unless the buyer asks for the wallet (`walletRefundAllowed`).
 */
export function refundsToWallet(payment: Pick<OrderPayment, 'method' | 'gateway'>): boolean {
	return payment.method === 'wallet' || (payment.method === 'gateway' && payment.gateway?.id === 'paypal');
}

/**
 * Owner, 7 Dec 2026 (brief "Locations, refunds and money from abroad" §4, decision 6): a rupee share goes to the
 * customer's wallet only when the buyer asked for it, recorded with how they asked and their own words. The original
 * way stays the default; the wallet stays closed (no cash-out, no top-up); a credit note is issued either way.
 */
export function rupeeShareToWallet(buyerAsked: Pick<BuyerAskedWrite, 'words'> | null | undefined): boolean {
	return !!buyerAsked && buyerAsked.words.trim().length > 0;
}

/**
 * Whether one payment's refund may go to the wallet: PayPal money and the wallet's own share always do (owner, 29 Nov);
 * a rupee payment only on the buyer's recorded request. A refusal reads `refund_wallet_needs_buyer_request`.
 */
export function walletRefundAllowed(
	payment: Pick<OrderPayment, 'method' | 'gateway'>,
	buyerAsked: Pick<BuyerAskedWrite, 'words'> | null | undefined,
): boolean {
	return refundsToWallet(payment) || rupeeShareToWallet(buyerAsked);
}

/** The refusal when the wallet is asked for a rupee payment without the buyer's request. */
export const WALLET_NEEDS_BUYER_REQUEST = 'refund_wallet_needs_buyer_request';

/** The buyer's request as kept with the refund: what staff typed (trimmed), who recorded it and when. */
export function buyerAskedRecord(write: BuyerAskedWrite, recordedBy: string | null, at: string): BuyerAsked {
	return { how: write.how, words: write.words.trim(), recordedBy, recordedAt: at };
}

/**
 * Whose wallet an order's money goes to and comes from (developer, 30 Nov 2026: "wallet is tied to customer as a
 * whole", "be it b2c or b2b"): the business account for an order made for a business, else the person's customer
 * account. Null when the order has neither (a counter sale with no customer), so wallet money is refused for it.
 */
export function walletOwner(
	buyer: Pick<OrderBuyer, 'kind' | 'customerId' | 'businessId'> | null | undefined,
): string | null {
	if (!buyer) return null;
	return (buyer.kind === 'business' ? buyer.businessId : buyer.customerId) ?? null;
}

/**
 * What the wallet takes off an order: all that is left to pay when the balance covers it, else the balance's whole
 * rupees (the whole-rupee rule, owner 19 Dec 2026: a balance pays whole rupees, so what is left for the gateway is a
 * whole rupee too; the wallet's paise stay in the wallet). Never below nothing.
 */
export function walletTake(balanceINR: number, dueINR: number): number {
	return balanceTake(balanceINR, dueINR);
}

/**
 * The 6% (a super-admin setting) kept when a PayPal-paid order, or some of its pieces, is cancelled (owner, 28 Nov;
 * kept on 29 Nov). Problems with a shipment never use this: they refund in full.
 */
export function cancelCharge(amountINR: number, percent: number): { keptINR: number; backINR: number } {
	const total = paise(amountINR);
	const kept = Math.round((total * Math.max(0, percent)) / 100);
	return { keptINR: rupees(Math.min(kept, total)), backINR: rupees(total - Math.min(kept, total)) };
}

/** The expense a PayPal mark-up given back is booked to (CA A2.10 (a); the shared chart's version 11 places it). */
export const PAYPAL_MARKUP_LEDGER_NAME = 'PayPal mark-up refunded';

/**
 * Owner, 30 Nov (CA A2.10): the 6% PayPal mark-up in a PayPal order's price goes back with a credit note's refund only
 * when the customer didn't choose it: a return for damage on arrival, the wrong item or not as described, or a parcel
 * the courier lost or damaged (wallet brief version 4, Q19 A). So does a price adjustment made because the fault was
 * ours: a faulty or wrong piece delivered abroad stays with the buyer, who gets back all they paid for it (Q8). A return
 * for size or fit, a change of mind or another reason, a price agreed lower and a parcel refused at the door keep it.
 * `reason`: the return's own, or the fault the price adjustment names; null when there is none.
 */
export const MARKUP_BACK_RETURN_REASONS: readonly ReturnReason[] = FAULT_RETURN_REASONS;

export function markupBackOnCreditNote(kind: CreditNoteKind, reason: ReturnReason | null): boolean {
	if (kind === 'lost_in_transit') return true;
	if (kind !== 'goods_returned' && kind !== 'price_adjustment') return false;
	return reason !== null && MARKUP_BACK_RETURN_REASONS.includes(reason);
}

/** The PayPal mark-up on a rupee amount, in paise: the amount × the order's mark-up percent, to the paisa. */
export function markupPaise(amountPaise: number, percent: number): number {
	return Math.round((amountPaise * Math.max(0, percent)) / 100);
}

/** One entry per document and kind: the same refund voucher never credits twice. */
export function walletKey(type: WalletDocumentType, id: string, kind: WalletEntryKind): string {
	return `${type}:${id}:${kind}`;
}

/**
 * The wallet's ledger as CH-COMMON v6 and v7 added it: what customers hold in their wallets, a current liability per
 * customer, never mixed with an order's advance. Books set up earlier get it at first posting, and on the balance sheet
 * once the new report versions are installed. Published versions never change, so its first name stays here.
 */
export const WALLET_LEDGERS: ChartTemplateLedger[] = [
	{
		key: 'customer_wallet',
		name: 'Shop wallet balances',
		groupKey: 'current_liabilities',
		handPosting: false,
		roles: ['customer_wallet'],
		ruleSetCode: null,
		source: '',
	},
];

/**
 * The wallet ledger's name from CH-COMMON v8 on (developer, 30 Nov 2026: "just wallet or customer wallet"), and the name
 * a ledger made at first use gets. Books already set up keep the name they have until someone renames it on Accounts ›
 * Ledgers; reports find it by its role, so nothing depends on the name.
 */
export const CUSTOMER_WALLET_LEDGER_NAME = 'Customer wallet balances';

/** CH-COMMON v8: the same ledger under its new name. */
export const CUSTOMER_WALLET_LEDGERS: ChartTemplateLedger[] = WALLET_LEDGERS.map((ledger) => ({
	...ledger,
	name: CUSTOMER_WALLET_LEDGER_NAME,
}));

/**
 * The wallet's share of an order as a payment of its own (owner, 29 Nov): received at once, in the order's currency at
 * what it took off, with its receipt and the wallet's ledger it came from. A tender, never a
 * discount: the order and its invoice keep their full value.
 */
export function walletPayment(input: {
	id: string;
	order: Pick<Order, 'id' | 'currency'>;
	share: { takesINR: number; takes: number };
	receiptNumber: string;
	ledgerId: string;
	receivedOn: string;
	recordedBy: string | null;
	at: string;
}): OrderPayment {
	return {
		id: input.id,
		orderId: input.order.id,
		method: 'wallet',
		state: 'received',
		amountINR: input.share.takesINR,
		currency: input.order.currency,
		amount: input.share.takes,
		reference: null,
		gateway: null,
		paypal: null,
		collector: null,
		collectedBy: null,
		receivedOn: input.receivedOn,
		receiptNumber: input.receiptNumber,
		ledgerId: input.ledgerId,
		note: null,
		proofMediaId: null,
		recordedBy: input.recordedBy,
		recordedAt: input.at,
	};
}
