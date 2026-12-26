import type { GstCreditWaiting, VoucherSourceType } from '@saha-textile/contracts';

import { eachHead, HEADS, nilHeads } from './credit-moves';
import type { TaxHeads } from './gstr2b-rules';

/**
 * How the input tax a posting puts in the books reaches GSTR-3B (review R2-02, R4-14). The one list: every voucher source
 * is placed in it, so a new kind of posting fails the compile until someone says here how its credit is claimed, and an
 * old one that starts to book input tax is listed on the return as credit it does not claim.
 *
 * - `document`: by its own document, which the API's `InputTaxDocuments` reads. The 2B match, GSTR-3B, GSTR-9's table 6
 *   and the lost-credit list all start from those documents.
 * - `charge`: a provider's charge booked before its invoice comes (a gateway's, card machine's or courier's payout, a
 *   bank's charge, also on money from abroad, a dispute's or a refund's fee). It is claimed through the provider's
 *   monthly invoice, and listed on the return until that invoice is matched.
 * - `own`: it takes credit back or moves credit a return already counted (4(B)(1), 4(A)(4), the set-off, a write-off, the
 *   supplier's notes on 2B, the opening balances).
 * - `none`: it books no input tax.
 */
export type InputTaxWay = 'document' | 'charge' | 'own' | 'none';

export const INPUT_TAX_SOURCES: Readonly<Record<VoucherSourceType, InputTaxWay>> = {
	purchaseEntry: 'document',
	expenseBill: 'document',
	feeInvoice: 'document',
	pettyExpense: 'document',
	stockTransfer: 'document',
	settlement: 'charge',
	bankLine: 'charge',
	// Money from abroad: our bank's own charge on it.
	orderPayment: 'charge',
	paypalRefund: 'charge',
	paymentDispute: 'charge',
	purchaseReturn: 'own',
	expenseBillCreditNote: 'own',
	purchaseItcReversal: 'own',
	stockAdjustment: 'own',
	creditNoteInputTax: 'own',
	creditNoteInputTaxCancel: 'own',
	debitNoteInputTax: 'own',
	gstSetOff: 'own',
	gstLapsedCredit: 'own',
	isdDistribution: 'own',
	yearClose: 'own',
	import: 'own',
	convert: 'own',
	taxInvoice: 'none',
	creditNote: 'none',
	creditNoteCancel: 'none',
	debitNote: 'none',
	courierClaim: 'none',
	businessReceipt: 'none',
	refundVoucher: 'none',
	creditNoteRefund: 'none',
	chargebackRecovery: 'none',
	chargebackWriteOff: 'none',
	giftCard: 'none',
	giftCardLapse: 'none',
	supplierPayment: 'none',
	advanceSetOff: 'none',
	advanceUse: 'none',
	businessSetOff: 'none',
	partyOpening: 'none',
	prepaidUse: 'none',
	// Reverse charge: its credit is claimed in 4(A)(2) or 4(A)(3) from a ledger of its own.
	selfInvoice: 'none',
	paymentVoucher: 'none',
	payroll: 'none',
	payrollPay: 'none',
	payrollAdvance: 'none',
	payrollOverpayment: 'none',
	payrollOverpaymentSettle: 'none',
	bonus: 'none',
	statutoryPayment: 'none',
	bankAccount: 'none',
	bankTransfer: 'none',
	bankDeposit: 'none',
	bankWithdrawal: 'none',
	cashMove: 'none',
	cashSettlement: 'none',
	cashSuspenseRelease: 'none',
	pettyRefill: 'none',
	expenseClaim: 'none',
	expenseClaimPayment: 'none',
	commission: 'none',
	commissionRestore: 'none',
	commissionTakeBack: 'none',
	commissionSalesmanChange: 'none',
	depreciation: 'none',
	fixedAsset: 'none',
	govCorrection: 'none',
	gstChallan: 'none',
	compositionTax: 'none',
	tdsChallan: 'none',
	profitShare: 'none',
};

/** The sources whose input tax waits for a provider's monthly invoice. */
export const CHARGE_SOURCES = (Object.keys(INPUT_TAX_SOURCES) as VoucherSourceType[]).filter(
	(source) => INPUT_TAX_SOURCES[source] === 'charge',
);

/** A standing voucher that touches an input tax ledger. */
export interface InputTaxVoucher {
	number: string;
	date: string;
	kind: string;
	source?: { type: string; id: string } | null;
	lines: readonly { ledgerId: string; locationId: string; debitPaise: number; creditPaise: number }[];
}

/** The input tax a voucher puts in the books at a GSTIN's locations, by head (credits taken off). */
export function inputTaxOf(
	voucher: Pick<InputTaxVoucher, 'lines'>,
	inputLedgers: Readonly<Record<keyof TaxHeads, string>>,
	here: ReadonlySet<string>,
): TaxHeads {
	const tax = nilHeads();
	for (const line of voucher.lines)
		if (here.has(line.locationId))
			for (const head of HEADS)
				if (line.ledgerId === inputLedgers[head]) tax[head] += line.debitPaise - line.creditPaise;
	return tax;
}

/** What a gateway's dispute and refund entries took as its fee: Gateway charges and the GST on them, a fee given back off. */
export function feesTaken(
	vouchers: readonly Pick<InputTaxVoucher, 'lines'>[],
	chargesLedger: string,
	inputLedgers: Readonly<Record<keyof TaxHeads, string>>,
): { chargesPaise: number; gstPaise: number } {
	const taken = (ledgers: readonly string[]) =>
		vouchers
			.flatMap(({ lines }) => lines)
			.filter(({ ledgerId }) => ledgers.includes(ledgerId))
			.reduce((sum, line) => sum + line.debitPaise - line.creditPaise, 0);
	return { chargesPaise: taken([chargesLedger]), gstPaise: taken(Object.values(inputLedgers)) };
}

/** The month's vouchers that put input tax in the books and that no list here claims: each is named on the return. */
export function inputTaxNotListed(
	vouchers: readonly InputTaxVoucher[],
	inputLedgers: Readonly<Record<keyof TaxHeads, string>>,
	here: ReadonlySet<string>,
): GstCreditWaiting[] {
	return vouchers.flatMap((voucher) => {
		const way: InputTaxWay | undefined =
			voucher.kind === 'opening' ? 'own' : INPUT_TAX_SOURCES[voucher.source?.type as VoucherSourceType];
		if (way && way !== 'none') return [];
		const tax = inputTaxOf(voucher, inputLedgers, here);
		return HEADS.some((head) => tax[head] > 0)
			? [{ why: 'input_tax_not_listed' as const, supplierName: '', number: voucher.number, billId: null, tax }]
			: [];
	});
}

/** A provider's charge in the books: who charged it, its month (`YYYY-MM`) and its input tax. */
export interface ProviderCharge {
	provider: string;
	month: string;
	tax: TaxHeads;
}

/** The charges whose invoice has not come, a provider's month to a row, oldest first. */
export function chargesWithoutInvoice(charges: readonly ProviderCharge[]): GstCreditWaiting[] {
	const rows = new Map<string, ProviderCharge>();
	for (const one of charges) {
		const key = `${one.month}:${one.provider}`;
		const tax = rows.get(key)?.tax ?? nilHeads();
		rows.set(key, { ...one, tax: eachHead((head) => tax[head] + one.tax[head]) });
	}
	return [...rows.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.filter(([, { tax }]) => HEADS.some((head) => tax[head] > 0))
		.map(([, { provider, month, tax }]) => ({
			why: 'charge_without_invoice' as const,
			supplierName: provider,
			number: month,
			billId: null,
			tax,
		}));
}
