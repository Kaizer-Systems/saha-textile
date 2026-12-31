import { statementAmount, statementDate } from '@saha-textile/core-domain/bank-statement';

import type { SettlementRowWrite, StatementDateFormat } from '@saha-textile/contracts';

/**
 * Reading a payout file (accounts brief Q10): which column holds the payout's reference, its day, the payment it pays,
 * and the money; guessed from the gateway's or courier's own headings, changeable before reading. A card machine's file
 * may also name each batch's sales day (revision 6, C2); a gateway's, what it kept back to make up its balance below zero
 * (revision 7, D2). Brief "Refunds, fees and draft entries" F1 (19 Dec 2026): a gateway's or card machine's file may
 * hold refunds it took out of the payout, in a "Refund taken" column, as rows its type column calls a refund, or as
 * amounts below nothing.
 *
 * A payout is booked with every row it has or not at all (31 Dec 2026): while one of its rows can't be counted, the whole
 * payout waits, because it would be booked too small or too large (`payoutRows`).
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

/**
 * A heading that names a currency ("Currency", "Txn Currency", "currency_code"), never money said in one ("Amount in
 * settlement currency"). Such a column is read by itself: there is nothing to pick, and no money is read from it.
 */
const NAMES_A_CURRENCY = /^(?!(.*[\s_-])?in[\s_-]).*(currency|\bccy|\bcurr)\.?([\s_-]*(code|name|type))?$/i;
/** The rupee as a currency column writes it: its code, its number in ISO 4217, its sign or its name. */
const RUPEES = /^(INR|356|₹|RS|(INDIAN)?RUPEES?)$/;
const inRupees = (text: string) => RUPEES.test(text.replace(/[\s.]/g, '').toUpperCase());

/** A day's heading that says the money was paid out on it. */
const PAID_OUT_ON = /settle|pay\s*out|remit|withdraw/i;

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
		const at = heading.findIndex(
			(cell, index) => !taken.has(index) && words.test(cell.trim()) && !NAMES_A_CURRENCY.test(cell.trim()),
		);
		if (at >= 0) {
			columns[field] = at;
			taken.add(at);
		}
	}
	return { headingAt, columns };
}

/** A payout that can't be taken yet, and the numbers of the rows that hold it back. */
export interface WaitingPayout {
	payoutReference: string;
	rows: number[];
}

/** What comes off a payout, each in a column of its own: the file writes all of a column with one sign. */
const TAKEN_OFF = ['charges', 'gst', 'keptBack', 'refund'] as const;

/**
 * The file's rows after the heading as payout rows, in paise. F1: with `refunds` (a gateway's or card machine's file), a
 * row with money in its Refund taken column, called a refund by its type column, or with an amount below nothing is a
 * refund row: what it took out goes in `refundPaise`, its gross is 0.
 *
 * A payout waits, with all its rows, while one of them can't be counted:
 *
 * - its day, an amount or its payment can't be read;
 * - a column of the file names a currency, and the row's isn't the rupee;
 * - its amount is below nothing in a file without refunds: a courier's deduction, never money it collected;
 * - a charge, its GST, what was kept back or a refund has the other sign than the file's others: money given back. Files
 *   write a charge with or without a minus, so the sign most payments have (or most rows, where no payment has any) is
 *   the one that takes off; with as many of the one as of the other, none can be told.
 *
 * A row that names no payout is left out and named (`problems`): it is not paid out yet. But where the file's day is the
 * payout's own ("Settlement date", not just "Date"), a payment with the day of a payout was paid out that day and the
 * file doesn't say in which: every payout of that day waits too, because none can be shown to be complete.
 */
export function payoutRows(
	rows: readonly (readonly string[])[],
	headingAt: number,
	columns: PayoutColumns,
	format: StatementDateFormat,
	refunds = true,
): { rows: SettlementRowWrite[]; problems: number[]; waiting: WaitingPayout[] } {
	const cell = (row: readonly string[], index: number | null) => (index === null ? '' : (row[index] ?? '').trim());
	const heading = rows[headingAt] ?? [];
	const currencies = heading.flatMap((name, at) => (NAMES_A_CURRENCY.test(name.trim()) ? [at] : []));
	const saysPaidOut = PAID_OUT_ON.test(cell(heading, columns.date));
	const read = rows.flatMap((row, at) => {
		if (at <= headingAt || row.every((c) => !c.trim())) return [];
		const gross = statementAmount(cell(row, columns.gross));
		const refund = statementAmount(cell(row, columns.refund));
		return {
			line: at + 1,
			payoutReference: cell(row, columns.payoutReference),
			date: statementDate(cell(row, columns.date), format),
			reference: cell(row, columns.reference),
			salesDate: columns.salesDate === null ? null : statementDate(cell(row, columns.salesDate), format),
			gross,
			charges: statementAmount(cell(row, columns.charges)),
			gst: statementAmount(cell(row, columns.gst)),
			keptBack: statementAmount(cell(row, columns.keptBack)),
			refund,
			isRefund: refunds && (!!refund || /refund/i.test(cell(row, columns.rowType)) || (gross ?? 0) < 0),
			inRupees: currencies.every((column) => inRupees(cell(row, column))),
			terminalId: cell(row, columns.terminalId),
			cardType: cell(row, columns.cardType),
		};
	});
	const named = read.filter((row) => row.payoutReference);
	const signs = TAKEN_OFF.map((field) => {
		const written = named.filter((row) => row[field]);
		const payments = written.filter((row) => !row.isRefund);
		return Math.sign(
			(payments.length ? payments : written).reduce((sum, row) => sum + Math.sign(row[field] as number), 0),
		);
	});

	const problems: number[] = [];
	const out: SettlementRowWrite[] = [];
	const waiting = new Map<string, number[]>();
	const hold = (payoutReference: string, line: number) => {
		const lines = waiting.get(payoutReference) ?? [];
		lines.push(line);
		waiting.set(payoutReference, lines);
	};
	const ofDay = new Map<string, Set<string>>();
	for (const { date, payoutReference } of named)
		if (date) ofDay.set(date, (ofDay.get(date) ?? new Set()).add(payoutReference));
	for (const row of read) {
		const { line, payoutReference, date, reference, salesDate, gross, charges, gst, keptBack, refund } = row;
		if (!payoutReference) {
			problems.push(line);
			if (saysPaidOut && date && reference) for (const payout of ofDay.get(date) ?? []) hold(payout, line);
			continue;
		}
		if (
			!date ||
			!reference ||
			(columns.salesDate !== null && !salesDate) ||
			gross === null ||
			charges === null ||
			gst === null ||
			keptBack === null ||
			refund === null ||
			!row.inRupees ||
			(gross < 0 && !refunds) ||
			TAKEN_OFF.some((field, at) => row[field] && Math.sign(row[field]) !== signs[at])
		) {
			hold(payoutReference, line);
			continue;
		}
		out.push({
			payoutReference,
			date,
			reference,
			grossPaise: row.isRefund ? 0 : Math.abs(gross),
			chargesPaise: Math.abs(charges),
			gstPaise: Math.abs(gst),
			salesDate,
			keptBackPaise: Math.abs(keptBack),
			...(row.terminalId ? { terminalId: row.terminalId } : {}),
			...(row.cardType ? { cardType: row.cardType } : {}),
			...(row.isRefund ? { refundPaise: Math.abs(refund || gross) } : {}),
		});
	}
	return {
		rows: out.filter((row) => !waiting.has(row.payoutReference)),
		problems,
		waiting: [...waiting].map(([payoutReference, lines]) => ({ payoutReference, rows: lines })),
	};
}
