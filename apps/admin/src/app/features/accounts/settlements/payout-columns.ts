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

/** A payment's reference that calls the line a total: "Total", "UTR1 Sub-total". No payment id or order number does. */
const TOTAL_FOR_PAYMENT = /\b(sub)?totals?\b/i;
/** What a line that adds up others is called in any other column, and nothing else: "Total", "Grand total:". */
const TOTAL = /^((sub|grand|net|day|page|payout|settlement)[\s-]*)?totals?(\s+(amount|settled|paid|payout))*[\s:.]*$/i;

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

/** What comes off a payout, each in a column of its own: the file writes all of a column with one sign. */
const TAKEN_OFF = ['charges', 'gst', 'keptBack', 'refund'] as const;

/** A row's money in paise, null where it can't be read. */
type Money = Record<'gross' | (typeof TAKEN_OFF)[number], number | null> & { isRefund: boolean };

/**
 * Whether a total line says the sum of these rows in each column it has money in, with either sign; its amount may have
 * the refunds taken off or not. A row missing from the file, or one that can't be read, leaves another sum.
 */
function addsUp(total: Money, rows: readonly Money[]): boolean {
	const says = (said: number | null, ...ways: ((row: Money) => number | null)[]) =>
		said === 0 ||
		(said !== null &&
			ways.some((way) => Math.abs(rows.reduce((sum, row) => sum + (way(row) ?? 0), 0)) === Math.abs(said)));
	return (
		says(
			total.gross,
			(row) => row.gross,
			(row) => (row.isRefund ? -Math.abs(Number(row.gross)) : row.gross),
		) && TAKEN_OFF.every((field) => says(total[field], (row) => row[field]))
	);
}

/** A payout that can't be taken yet, and the numbers of the rows that hold it back. */
export interface WaitingPayout {
	payoutReference: string;
	rows: number[];
}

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
 *   the one that takes off; with as many of the one as of the other, none can be told;
 * - a total line of it says another sum than its rows above that line: one of them is missing.
 *
 * A total and the heading said again are no payments, also where they carry a payout's reference: left out and named.
 *
 * A row that names no payout is left out and named (`problems`): it is not paid out yet. Two files say otherwise:
 *
 * - Where the file's day is the payout's own ("Settlement date", not just "Date"), a payment with the day of a payout was
 *   paid out that day and the file doesn't say in which: every payout of that day waits too, because none can be shown
 *   to be complete.
 * - Where no payout is named on two payments, the file may name each only on its first row, as a sheet whose payout cells
 *   were joined is saved, or only on its last. Nothing tells the rest of a payout from what is not paid out yet, so a
 *   payout waits while a payment without a name stands under it; and also while one stands over it, where the file's
 *   first payment has no name: names on first rows would begin with one. A note without money is no payment.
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
	const sameAsHeading = (row: readonly string[]) =>
		row.every((text, at) => text.trim().toLowerCase() === cell(heading, at).toLowerCase());
	const read = rows.flatMap((row, at) => {
		if (at <= headingAt || row.every((c) => !c.trim())) return [];
		const gross = statementAmount(cell(row, columns.gross));
		const refund = statementAmount(cell(row, columns.refund));
		const reference = cell(row, columns.reference);
		const payoutReference = cell(row, columns.payoutReference);
		const charges = statementAmount(cell(row, columns.charges));
		const gst = statementAmount(cell(row, columns.gst));
		const keptBack = statementAmount(cell(row, columns.keptBack));
		return {
			line: at + 1,
			payoutReference: TOTAL.test(payoutReference) ? '' : payoutReference,
			date: statementDate(cell(row, columns.date), format),
			reference,
			isHeading: sameAsHeading(row),
			isTotal: reference ? TOTAL_FOR_PAYMENT.test(reference) : row.some((text) => TOTAL.test(text.trim())),
			salesDate: columns.salesDate === null ? null : statementDate(cell(row, columns.salesDate), format),
			gross,
			charges,
			gst,
			keptBack,
			refund,
			// Neither money nor a payment by its name.
			isNote: !reference && [gross, charges, gst, keptBack, refund].every((sum) => sum === 0),
			isRefund: refunds && (!!refund || /refund/i.test(cell(row, columns.rowType)) || (gross ?? 0) < 0),
			inRupees: currencies.every((column) => inRupees(cell(row, column))),
			terminalId: cell(row, columns.terminalId),
			cardType: cell(row, columns.cardType),
		};
	});
	const named = read.filter((row) => row.payoutReference && !row.isHeading && !row.isTotal);
	const payments = named.filter((row) => row.reference);
	const namesEachRow = new Set(payments.map((row) => row.payoutReference)).size < payments.length;
	const [firstPayment] = read.filter((row) => !row.isHeading && !row.isTotal && !row.isNote);
	const mayNameLastRow = !namesEachRow && firstPayment?.payoutReference === '';
	const signs = TAKEN_OFF.map((field) => {
		const written = named.filter((row) => row[field]);
		const paid = written.filter((row) => !row.isRefund);
		return Math.sign((paid.length ? paid : written).reduce((sum, row) => sum + Math.sign(row[field] as number), 0));
	});

	const problems: number[] = [];
	const out: SettlementRowWrite[] = [];
	const waiting = new Map<string, Set<number>>();
	const hold = (payoutReference: string, ...lines: number[]) => {
		const held = waiting.get(payoutReference) ?? new Set();
		for (const line of lines) held.add(line);
		if (held.size) waiting.set(payoutReference, held);
	};
	const ofDay = new Map<string, Set<string>>();
	for (const { date, payoutReference } of named)
		if (date) ofDay.set(date, (ofDay.get(date) ?? new Set()).add(payoutReference));
	let last = '';
	/** Payments without a name since the last payout, where they may be the next one's. */
	let nameless: number[] = [];
	const above = new Map<string, Money[]>();
	for (const row of read) {
		const { line, payoutReference, date, reference, salesDate, gross, charges, gst, keptBack, refund } = row;
		if (row.isHeading || row.isTotal) {
			problems.push(line);
			if (row.isTotal && payoutReference) {
				hold(payoutReference, ...nameless);
				nameless = [];
				if (!addsUp(row, above.get(payoutReference) ?? [])) hold(payoutReference, line);
			}
			continue;
		}
		if (!payoutReference) {
			problems.push(line);
			if (row.isNote) continue;
			if (saysPaidOut && date && reference) for (const payout of ofDay.get(date) ?? []) hold(payout, line);
			else {
				if (last && !namesEachRow) hold(last, line);
				if (mayNameLastRow) nameless.push(line);
			}
			continue;
		}
		hold(payoutReference, ...nameless);
		nameless = [];
		last = payoutReference;
		const rowsAbove = above.get(payoutReference) ?? [];
		rowsAbove.push(row);
		above.set(payoutReference, rowsAbove);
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
		waiting: [...waiting].map(([payoutReference, lines]) => ({ payoutReference, rows: [...lines] })),
	};
}
