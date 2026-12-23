import { statementAmount, statementDate } from '@saha-textile/core-domain/bank-statement';

import type { SettlementRowWrite, StatementDateFormat } from '@saha-textile/contracts';

/**
 * Reading a payout file (accounts brief Q10): which column holds the payout's reference, its day, the payment it pays,
 * and the money; guessed from the gateway's or courier's own headings, changeable before reading. A card machine's file
 * may also name each batch's sales day (revision 6, C2); a gateway's, what it kept back to make up its balance below zero
 * (revision 7, D2). Brief "Refunds, fees and draft entries" F1 (19 Dec 2026): a gateway's or card machine's file may
 * hold refunds it took out of the payout, in a "Refund taken" column, as rows its type column calls a refund, or as
 * amounts below nothing.
 */

export const PAYOUT_FIELDS = [
	'payoutReference',
	'date',
	'reference',
	'gross',
	'charges',
	'gst',
	'salesDate',
	'keptBack',
	'terminalId',
	'cardType',
	'refund',
	'rowType',
] as const;
export type PayoutField = (typeof PAYOUT_FIELDS)[number];
export type PayoutColumns = Record<PayoutField, number | null>;

const GUESSES: ReadonlyArray<[PayoutField, RegExp]> = [
	// Brief 26 revision 9 (F5): a card machine provider's file names each batch's terminal; guessed before the reference.
	['terminalId', /terminal|\btid\b/i],
	// Brief 26 revision 10 (R10-D7): the card type or network names the way of paying its expected rate is read at.
	['cardType', /card\s*type|network|scheme|card\s*brand/i],
	// F1: whether a row is a payment or a refund ("Txn type", "Transaction type").
	['rowType', /(txn|transaction|entry|row|record)\s*type/i],
	// PayPal names a payout a withdrawal (revision 7, D2).
	['payoutReference', /utr|settlement\s*(id|ref)|payout\s*(id|ref)|remittance\s*(id|ref)|withdrawal\s*(id|ref)/i],
	// Revision 6, C2: a card machine's batch names the day of its card sales; guessed before the payout's own date.
	['salesDate', /txn\s*date|transaction\s*date|sales?\s*date|batch\s*date/i],
	['date', /settle\w*\s*date|payout\s*date|remit\w*\s*date|date/i],
	[
		'reference',
		/tracking|order\s*(no|number|id)|awb|txn\s*id|transaction\s*id|payment\s*id|batch\s*(no|number|id)|reference/i,
	],
	// F1: the money a refund took out of the payout ("Refund", "Chargeback refund"), never its reference, day or fee.
	['refund', /^(?!.*\b(ref|reference|id|no|number|date|fees?|gst|tax|type)\b).*(refund|chargeback)/i],
	// Revision 7, D2: what a gateway kept back from the payout ("Balance recovery", "Reserve", "Withheld").
	['keptBack', /kept|recover|reserve|withh?eld|\bhold/i],
	['gst', /gst|tax/i],
	['charges', /fee|charge|commission|tdr|mdr/i],
	['gross', /gross|cod\s*amount|txn\s*amount|amount/i],
];

/** The heading row (the first with three cells or more) and each field's column, from the headings. */
export function guessPayoutColumns(rows: readonly (readonly string[])[]): {
	headingAt: number;
	columns: PayoutColumns;
} {
	const headingAt = Math.max(
		0,
		rows.findIndex((row) => row.filter((cell) => cell.trim()).length >= 3),
	);
	const heading = rows[headingAt] ?? [];
	const columns = Object.fromEntries(PAYOUT_FIELDS.map((field) => [field, null])) as PayoutColumns;
	const taken = new Set<number>();
	for (const [field, words] of GUESSES) {
		const at = heading.findIndex((cell, index) => !taken.has(index) && words.test(cell.trim()));
		if (at >= 0) {
			columns[field] = at;
			taken.add(at);
		}
	}
	return { headingAt, columns };
}

/**
 * The file's rows after the heading as payout rows, in paise; rows that can't be read are named by their number. F1:
 * with `refunds` (a gateway's or card machine's file), a row with money in its Refund taken column, called a refund by
 * its type column, or with an amount below nothing is a refund row: what it took out goes in `refundPaise`, its gross
 * is 0. Without, an amount below nothing reads as the amount, as before.
 */
export function payoutRows(
	rows: readonly (readonly string[])[],
	headingAt: number,
	columns: PayoutColumns,
	format: StatementDateFormat,
	refunds = true,
): { rows: SettlementRowWrite[]; problems: number[] } {
	const out: SettlementRowWrite[] = [];
	const problems: number[] = [];
	const cell = (row: readonly string[], index: number | null) => (index === null ? '' : (row[index] ?? '').trim());
	rows.forEach((row, at) => {
		if (at <= headingAt || row.every((c) => !c.trim())) return;
		const date = statementDate(cell(row, columns.date), format);
		const salesDate = columns.salesDate === null ? null : statementDate(cell(row, columns.salesDate), format);
		const gross = statementAmount(cell(row, columns.gross));
		const charges = statementAmount(cell(row, columns.charges));
		const gst = statementAmount(cell(row, columns.gst));
		const keptBack = statementAmount(cell(row, columns.keptBack));
		const refund = statementAmount(cell(row, columns.refund));
		const payoutReference = cell(row, columns.payoutReference);
		const reference = cell(row, columns.reference);
		const terminalId = cell(row, columns.terminalId);
		const cardType = cell(row, columns.cardType);
		const unreadable = columns.salesDate !== null && !salesDate;
		if (
			!date ||
			gross === null ||
			charges === null ||
			gst === null ||
			keptBack === null ||
			refund === null ||
			!payoutReference ||
			!reference ||
			unreadable
		) {
			problems.push(at + 1);
			return;
		}
		const isRefund = refunds && (refund !== 0 || /refund/i.test(cell(row, columns.rowType)) || gross < 0);
		out.push({
			payoutReference,
			date,
			reference,
			grossPaise: isRefund ? 0 : Math.abs(gross),
			chargesPaise: Math.abs(charges),
			gstPaise: Math.abs(gst),
			salesDate,
			keptBackPaise: Math.abs(keptBack),
			...(terminalId ? { terminalId } : {}),
			...(cardType ? { cardType } : {}),
			...(isRefund ? { refundPaise: Math.abs(refund || gross) } : {}),
		});
	});
	return { rows: out, problems };
}
