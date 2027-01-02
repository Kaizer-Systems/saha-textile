import type {
	MoneyLanding,
	PaymentChargeWay,
	SettlementKind,
	SettlementRow,
	SettlementRowWrite,
} from '@saha-textile/contracts';

import { dayBefore } from '../days/days';
import { receiptLanding, type LedgerRef, type MoneyRow } from '../ledger/money-postings';

/**
 * Settlements (accounts brief Q10, D27). Pure: a payout file's rows grouped into its payouts, and a payout's posting:
 * Bank for what reached it, the gateway's, courier's or bank's charges and the input GST on them, against what the
 * gateway (Gateway clearing), the courier (COD receivable) or the card machine (UPI and card clearing) was holding.
 * Brief "Refunds, fees and draft entries" F1 (approved 19 Dec 2026): a gateway's or card machine's payout may also
 * carry refunds it took out of the payout ("Refund taken").
 */

/** A gateway payment no payout has paid this many days after it came in is flagged. */
export const UNSETTLED_AFTER_DAYS = 7;
/** How far back that check looks. */
export const UNSETTLED_LOOKBACK_DAYS = 90;

export interface Payout {
	payoutReference: string;
	date: string;
	rows: SettlementRowWrite[];
	grossPaise: number;
	chargesPaise: number;
	gstPaise: number;
	/** Revision 7, D2: what the gateway kept back to make up its balance below zero. */
	keptBackPaise: number;
	/** F1: refunds the gateway or card machine took out of the payout. */
	refundPaise: number;
	netPaise: number;
}

/** The file's rows as payouts, one per payout reference, dated by its latest row, oldest first. */
export function payoutsOf(rows: readonly SettlementRowWrite[]): Payout[] {
	const byReference = new Map<string, Payout>();
	for (const row of rows) {
		const payout = byReference.get(row.payoutReference) ?? {
			payoutReference: row.payoutReference,
			date: row.date,
			rows: [],
			grossPaise: 0,
			chargesPaise: 0,
			gstPaise: 0,
			keptBackPaise: 0,
			refundPaise: 0,
			netPaise: 0,
		};
		payout.rows.push(row);
		if (row.date > payout.date) payout.date = row.date;
		payout.grossPaise += row.grossPaise;
		payout.chargesPaise += row.chargesPaise;
		payout.gstPaise += row.gstPaise;
		payout.keptBackPaise += row.keptBackPaise;
		payout.refundPaise += row.refundPaise ?? 0;
		payout.netPaise =
			payout.grossPaise - payout.refundPaise - payout.chargesPaise - payout.gstPaise - payout.keptBackPaise;
		byReference.set(row.payoutReference, payout);
	}
	return [...byReference.values()].sort(
		(a, b) => a.date.localeCompare(b.date) || a.payoutReference.localeCompare(b.payoutReference),
	);
}

/**
 * Brief 26 revision 8 (R8-D2, E4): a payout against what its payments should have brought. A row whose payment said
 * what it would cost is expected to reach the bank less that; any other row, as it did. Null when no row said. F1: a
 * refund taken out of the payout comes off both what was expected and what reached the bank.
 */
export function payoutExpectation(
	rows: readonly Pick<
		SettlementRow,
		'grossPaise' | 'chargesPaise' | 'gstPaise' | 'keptBackPaise' | 'expectedChargesPaise' | 'refundPaise'
	>[],
): { expectedPaise: number | null; differencePaise: number; differingRows: number } {
	if (rows.every((row) => row.expectedChargesPaise === null))
		return { expectedPaise: null, differencePaise: 0, differingRows: 0 };
	let expected = 0;
	let reached = 0;
	let differing = 0;
	for (const row of rows) {
		const charged = row.chargesPaise + row.gstPaise;
		const expectedCharges = row.expectedChargesPaise ?? charged;
		const held = row.grossPaise - row.keptBackPaise - (row.refundPaise ?? 0);
		reached += held - charged;
		expected += held - expectedCharges;
		if (expectedCharges !== charged) differing += 1;
	}
	return { expectedPaise: expected, differencePaise: reached - expected, differingRows: differing };
}

/** Why a payout can't be posted: nothing in it, or more taken off (refunds, charges, GST, kept back) than it held. */
export function payoutProblem(
	payout: Pick<Payout, 'grossPaise' | 'netPaise'>,
): 'settlement_empty' | 'settlement_net_negative' | null {
	if (payout.grossPaise <= 0) return 'settlement_empty';
	return payout.netPaise < 0 ? 'settlement_net_negative' : null;
}

/**
 * A-11: where a gateway's or courier's money waits while nobody knows which payment it is, made at first use under
 * Suspense. The year's check on suspense counts it.
 */
export const PAYOUTS_NOT_MATCHED = {
	role: 'payouts_not_matched',
	name: 'Payouts not matched',
	group: 'suspense_account',
} as const;

/**
 * A-11: what a row matched to no payment puts in Suspense: what it paid, less what the gateway kept back. Nothing for a
 * row that is matched, a refund row, or a card machine's batch, which names no payment and is held back whole instead.
 */
export function waitingPaise(
	kind: SettlementKind,
	row: Pick<SettlementRow, 'grossPaise' | 'keptBackPaise' | 'refundPaise' | 'paymentId'>,
): number {
	if (kind === 'card_machine' || row.paymentId || row.refundPaise) return 0;
	return Math.max(0, row.grossPaise - row.keptBackPaise);
}

/** What of a payout still waits in Suspense: its rows not cleared yet. */
export function stillWaitingPaise(rows: readonly Pick<SettlementRow, 'waiting'>[]): number {
	return rows.reduce((sum, { waiting }) => sum + (waiting && !waiting.cleared ? waiting.paise : 0), 0);
}

/** A-11: a waiting row's payment was found: out of Suspense, and off the clearing that payment waited in. */
export function waitingClearedPosting(paise: number, clearing: LedgerRef): MoneyRow[] {
	return [
		{ ledger: { role: PAYOUTS_NOT_MATCHED.role }, debitPaise: paise },
		{ ledger: clearing, creditPaise: paise },
	];
}

/** Revision 6, C2: the card sales a card machine's batch pays: its own day, else the day before the payout. */
export function cardSalesDay(row: Pick<SettlementRowWrite, 'date' | 'salesDate'>): string {
	return row.salesDate ?? dayBefore(row.date);
}

/**
 * Q10's posting: Bank Dr (net) · charges Dr · input GST on charges Dr (IGST: gateways and couriers bill from another
 * State) · Gateway clearing or COD receivable Cr (gross), each where "Where money lands" put it. Revision 6, C2: a card
 * machine's payout clears the counter's card takings out of UPI and card clearing; the bank charges its fee within the
 * State, so the GST on it is CGST (the odd paisa) and SGST. Revision 7, D2: what a gateway kept back reaches neither the
 * bank nor the clearing again, because the dispute that made the gap already took it out of the clearing. F1: a refund
 * the gateway or machine took out of the payout was already taken out of its clearing when the refund posted, so the
 * payout clears that much less: the bank gets gross less refunds taken, charges, GST and what was kept back.
 */
export function settlementRows(
	kind: SettlementKind,
	payout: Pick<Payout, 'grossPaise' | 'chargesPaise' | 'gstPaise' | 'keptBackPaise' | 'netPaise'> &
		Partial<Pick<Payout, 'refundPaise'>>,
	bank: LedgerRef,
	landing: MoneyLanding,
	/**
	 * Brief 26 revision 8: a gateway payout clears, row by row, the clearing each payment waited in (a gateway's own, or
	 * the shared one for payments taken before), what was not kept back from each. Without it, all from one landing.
	 * F1: a ledger a refund taken came out of is cleared that much less, and debited when that leaves it below nothing.
	 */
	clearing: readonly { ledger: LedgerRef; paise: number }[] = [],
	/**
	 * Brief 26 revision 10, H9 (R10-D6): the provider's own settings: the GST on its charges follows the State of the
	 * supplier who sends its monthly invoice (IGST from another State), and its charges go to the ledger set on its row.
	 * Without them, as before: a card machine's GST split CGST and SGST, a gateway's or courier's IGST.
	 */
	charges: { interState?: boolean; ledger?: LedgerRef | null } = {},
): MoneyRow[] {
	const sgst = Math.floor(payout.gstPaise / 2);
	const interState = charges.interState ?? kind !== 'card_machine';
	const gst: MoneyRow[] = interState
		? [{ ledger: { role: 'input_igst' }, debitPaise: payout.gstPaise }]
		: [
				{ ledger: { role: 'input_cgst' }, debitPaise: payout.gstPaise - sgst },
				{ ledger: { role: 'input_sgst' }, debitPaise: sgst },
			];
	const own = charges.ledger ?? null;
	const held = payout.grossPaise - (payout.refundPaise ?? 0);
	const cleared = clearing.map((c) =>
		c.paise < 0 ? { ledger: c.ledger, debitPaise: -c.paise } : { ledger: c.ledger, creditPaise: c.paise },
	);
	const rows: MoneyRow[] =
		kind === 'card_machine'
			? [
					{ ledger: bank, debitPaise: payout.netPaise },
					{ ledger: own ?? { role: 'bank_charges' }, debitPaise: payout.chargesPaise },
					...gst,
					// Brief 26 revision 9 (F5): each machine's own clearing; else the shared UPI and card clearing.
					...(clearing.length ? cleared : [{ ledger: { role: 'upi_card_clearing' }, creditPaise: held }]),
				]
			: [
					{ ledger: bank, debitPaise: payout.netPaise },
					{
						ledger: own ?? { role: kind === 'gateway' ? 'gateway_charges' : 'courier_charges' },
						debitPaise: payout.chargesPaise,
					},
					...gst,
					...(clearing.length
						? cleared
						: [
								{
									ledger: receiptLanding(
										kind === 'gateway' ? 'gateway' : 'cashOnDelivery',
										landing,
									) as LedgerRef,
									creditPaise: held - payout.keptBackPaise,
								},
							]),
				];
	return rows.filter((row) => (row.debitPaise ?? 0) + (row.creditPaise ?? 0) > 0);
}

/**
 * Brief 26 revision 10, R10-D7: the way of paying in Settings › Payment methods › Charges we expect that a card machine's
 * payout row is read as, from the card type or network the file names: UPI on the machine, a credit or international
 * card, anything else a debit card (R9-D7). Owner, 16 Dec 2026: a payment method is only a name with ledgers, so no way
 * carries a fee of its own here (RuPay debit is a debit card like any other); only the rate typed for the way counts.
 */
export function machineWayOf(
	cardType: string | null | undefined,
): Extract<PaymentChargeWay, 'upi' | 'debitCard' | 'creditCard' | 'internationalCard'> {
	const type = (cardType ?? '').toLowerCase().replace(/[^a-z]/g, '');
	if (type.includes('upi')) return 'upi';
	if (type.includes('international') || type.includes('foreign') || type.includes('intl')) return 'internationalCard';
	if (type.includes('credit')) return 'creditCard';
	return 'debitCard';
}

/**
 * R10-D7: a machine row's expected charges and GST (paise) at its way's agreed rate; null when no rate is typed for the
 * way (F2, 19 Dec 2026: nothing is expected then). The GST is the agreed rate's when set, else `feeGstRate` (the law's
 * rate for the fee's service on the row's day), else none.
 */
export function machineRowExpected(
	grossPaise: number,
	rate: { percent: number; flatINR: number; gstPercent: number | null } | null,
	feeGstRate: number | null,
): number | null {
	if (!rate) return null;
	const charges = Math.round((grossPaise * rate.percent) / 100) + Math.round(rate.flatINR * 100);
	return charges + Math.round((charges * (rate.gstPercent ?? feeGstRate ?? 0)) / 100);
}

/** Revision 10, H8: input tax on a provider's charges, IGST from another State, CGST and SGST from ours (R10-D6). */
function feeGst(gstPaise: number, interState: boolean): { ledger: LedgerRef; paise: number }[] {
	if (interState) return [{ ledger: { role: 'input_igst' }, paise: gstPaise }];
	const sgst = Math.trunc(gstPaise / 2);
	return [
		{ ledger: { role: 'input_cgst' }, paise: gstPaise - sgst },
		{ ledger: { role: 'input_sgst' }, paise: sgst },
	];
}

/**
 * H8 (R10-D4): a fee invoice's charges kept from payouts differ from what the payouts booked: the difference posts
 * against the provider's clearing, so the books and GSTR-3B agree with the invoice. Each side by its own sign (more on
 * the invoice: a debit; less: a credit); nothing when both agree.
 */
export function feeAdjustmentPosting(
	chargesDiffPaise: number,
	gstDiffPaise: number,
	interState: boolean,
	charges: LedgerRef,
	clearing: LedgerRef,
): MoneyRow[] {
	const parts = [{ ledger: charges, paise: chargesDiffPaise }, ...feeGst(gstDiffPaise, interState)];
	const rows: MoneyRow[] = parts
		.filter((p) => p.paise !== 0)
		.map((p) =>
			p.paise > 0 ? { ledger: p.ledger, debitPaise: p.paise } : { ledger: p.ledger, creditPaise: -p.paise },
		);
	const net = chargesDiffPaise + gstDiffPaise;
	if (net > 0) rows.push({ ledger: clearing, creditPaise: net });
	if (net < 0) rows.push({ ledger: clearing, debitPaise: -net });
	return rows;
}

/** What a bank took from an account in a month for its charges, as the statement's lines booked it. */
export interface BankChargesBooked {
	chargesPaise: number;
	tax: { igst: number; cgst: number; sgst: number };
	entries: number;
	/** Where they are booked; null while none is. */
	locationId: string | null;
}

/**
 * A bank's monthly invoice for its charges (CA round 2, D7.6): the account paid them already and the books hold them, so
 * its match moves no money. Only how they are split can differ (a charge booked without its GST, IGST where the books
 * took both halves): the difference posts between the charges and the input tax. Null when the invoice's total is not
 * what the account paid: a line of the statement is not in the books yet, or the invoice is another month's.
 */
export function bankInvoicePosting(
	booked: Pick<BankChargesBooked, 'chargesPaise' | 'tax'>,
	invoice: { chargesPaise: number; gstPaise: number; interState: boolean },
	charges: LedgerRef,
): MoneyRow[] | null {
	const { igst, cgst, sgst } = booked.tax;
	if (invoice.chargesPaise + invoice.gstPaise !== booked.chargesPaise + igst + cgst + sgst) return null;
	const halves = invoice.interState ? 0 : invoice.gstPaise;
	// Two halves that add up to the same tax are the same, whichever of them holds an odd paisa.
	const same = halves === cgst + sgst;
	const sgstDue = same ? sgst : Math.trunc(halves / 2);
	const cgstDue = same ? cgst : halves - sgstDue;
	return [
		{ ledger: charges, paise: invoice.chargesPaise - booked.chargesPaise },
		{ ledger: { role: 'input_igst' }, paise: invoice.gstPaise - halves - igst },
		{ ledger: { role: 'input_cgst' }, paise: cgstDue - cgst },
		{ ledger: { role: 'input_sgst' }, paise: sgstDue - sgst },
	]
		.filter(({ paise }) => paise !== 0)
		.map(({ ledger, paise }) => (paise > 0 ? { ledger, debitPaise: paise } : { ledger, creditPaise: -paise }));
}

/** H8: charges on a fee invoice debited from our bank: the charges and their input tax, the bank credited. */
export function feeBankPosting(
	taxablePaise: number,
	gstPaise: number,
	interState: boolean,
	charges: LedgerRef,
	bank: LedgerRef,
): MoneyRow[] {
	return [
		{ ledger: charges, debitPaise: taxablePaise },
		...feeGst(gstPaise, interState).map((g) => ({ ledger: g.ledger, debitPaise: g.paise })),
		{ ledger: bank, creditPaise: taxablePaise + gstPaise },
	].filter((row) => (row.debitPaise ?? 0) + (row.creditPaise ?? 0) > 0);
}
