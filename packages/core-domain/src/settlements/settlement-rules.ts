import type { MoneyLanding, SettlementKind, SettlementRow, SettlementRowWrite } from '@saha-textile/contracts';

import { receiptLanding, type LedgerRef, type MoneyRow } from '../ledger/money-postings';

/**
 * Settlements (accounts brief Q10, D27). Pure: a payout file's rows grouped into its payouts, and a payout's posting:
 * Bank for what reached it, the gateway's, courier's or bank's charges and the input GST on them, against what the
 * gateway (Gateway clearing), the courier (COD receivable) or the card machine (UPI and card clearing) was holding.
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
			netPaise: 0,
		};
		payout.rows.push(row);
		if (row.date > payout.date) payout.date = row.date;
		payout.grossPaise += row.grossPaise;
		payout.chargesPaise += row.chargesPaise;
		payout.gstPaise += row.gstPaise;
		payout.keptBackPaise += row.keptBackPaise;
		payout.netPaise = payout.grossPaise - payout.chargesPaise - payout.gstPaise - payout.keptBackPaise;
		byReference.set(row.payoutReference, payout);
	}
	return [...byReference.values()].sort(
		(a, b) => a.date.localeCompare(b.date) || a.payoutReference.localeCompare(b.payoutReference),
	);
}

/**
 * Brief 26 revision 8 (R8-D2, E4): a payout against what its payments should have brought. A row whose payment said
 * what it would cost is expected to reach the bank less that; any other row, as it did. Null when no row said.
 */
export function payoutExpectation(
	rows: readonly Pick<
		SettlementRow,
		'grossPaise' | 'chargesPaise' | 'gstPaise' | 'keptBackPaise' | 'expectedChargesPaise'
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
		reached += row.grossPaise - charged - row.keptBackPaise;
		expected += row.grossPaise - expectedCharges - row.keptBackPaise;
		if (expectedCharges !== charged) differing += 1;
	}
	return { expectedPaise: expected, differencePaise: reached - expected, differingRows: differing };
}

/** Why a payout can't be posted: nothing in it, or more taken off (charges, GST, kept back) than it held. */
export function payoutProblem(payout: Pick<Payout, 'grossPaise' | 'netPaise'>): string | null {
	if (payout.grossPaise <= 0) return 'settlement_empty';
	return payout.netPaise < 0 ? 'settlement_net_negative' : null;
}

/** Revision 6, C2: the card sales a card machine's batch pays: its own day, else the day before the payout. */
export function cardSalesDay(row: Pick<SettlementRowWrite, 'date' | 'salesDate'>): string {
	return row.salesDate ?? new Date(Date.parse(`${row.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/**
 * Q10's posting: Bank Dr (net) · charges Dr · input GST on charges Dr (IGST: gateways and couriers bill from another
 * State) · Gateway clearing or COD receivable Cr (gross), each where "Where money lands" put it. Revision 6, C2: a card
 * machine's payout clears the counter's card takings out of UPI and card clearing; the bank charges its fee within the
 * State, so the GST on it is CGST (the odd paisa) and SGST. Revision 7, D2: what a gateway kept back reaches neither the
 * bank nor the clearing again, because the dispute that made the gap already took it out of the clearing.
 */
export function settlementRows(
	kind: SettlementKind,
	payout: Pick<Payout, 'grossPaise' | 'chargesPaise' | 'gstPaise' | 'keptBackPaise' | 'netPaise'>,
	bank: LedgerRef,
	landing: MoneyLanding,
	/**
	 * Brief 26 revision 8: a gateway payout clears, row by row, the clearing each payment waited in (a gateway's own, or
	 * the shared one for payments taken before), what was not kept back from each. Without it, all from one landing.
	 */
	clearing: readonly { ledger: LedgerRef; paise: number }[] = [],
): MoneyRow[] {
	const sgst = Math.floor(payout.gstPaise / 2);
	const rows: MoneyRow[] =
		kind === 'card_machine'
			? [
					{ ledger: bank, debitPaise: payout.netPaise },
					{ ledger: { role: 'bank_charges' }, debitPaise: payout.chargesPaise },
					{ ledger: { role: 'input_cgst' }, debitPaise: payout.gstPaise - sgst },
					{ ledger: { role: 'input_sgst' }, debitPaise: sgst },
					// Brief 26 revision 9 (F5): each machine's own clearing; else the shared UPI and card clearing.
					...(clearing.length
						? clearing.map((c) => ({ ledger: c.ledger, creditPaise: c.paise }))
						: [{ ledger: { role: 'upi_card_clearing' }, creditPaise: payout.grossPaise }]),
				]
			: [
					{ ledger: bank, debitPaise: payout.netPaise },
					{
						ledger: { role: kind === 'gateway' ? 'gateway_charges' : 'courier_charges' },
						debitPaise: payout.chargesPaise,
					},
					{ ledger: { role: 'input_igst' }, debitPaise: payout.gstPaise },
					...(clearing.length
						? clearing.map((c) => ({ ledger: c.ledger, creditPaise: c.paise }))
						: [
								{
									ledger: receiptLanding(
										kind === 'gateway' ? 'gateway' : 'cashOnDelivery',
										landing,
									) as LedgerRef,
									creditPaise: payout.grossPaise - payout.keptBackPaise,
								},
							]),
				];
	return rows.filter((row) => (row.debitPaise ?? 0) + (row.creditPaise ?? 0) > 0);
}
