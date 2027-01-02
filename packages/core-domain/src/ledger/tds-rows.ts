import type { TaxRuleEntry, TdsChallan, TdsDeduction, TdsPayableRow, TdsPayee } from '@saha-textile/contracts';

import { entriesInForce } from '../templates/rule-lookup';

/**
 * The rows of TDS payable, and which row each challan pays. A row is a month's TDS of one section, one line of it (the
 * section code the challan and the return quote, RS-TDS-CHALLANS) and one class of payee: rent of ₹6,000 and a
 * contractor's ₹800 of one month are both section 393, on two rows, each with its own challan. Money here is in paise.
 */

/** Where a deduction stands inside its section; both null where the section has no lines. */
export interface TdsLine {
	line: string | null;
	payee: TdsPayee | null;
}

/** One row of TDS payable. */
export interface TdsRow extends TdsLine {
	month: string;
	code: string;
}

/** A deduction with the line it stands on (`onTdsLines`). */
export type LinedDeduction = Pick<TdsDeduction, 'date' | 'code' | 'amountINR' | 'reversed'> &
	Partial<Pick<TdsDeduction, 'challanId'>> &
	TdsLine;

type RowChallan = Pick<TdsChallan, 'id' | 'month' | 'code' | 'amountINR'> &
	Partial<Pick<TdsChallan, 'line' | 'payee' | 'undone'>>;

/** What a row holds: the TDS deducted, what was paid of it, and by which challans. */
export interface TdsRowMoney<C> {
	row: TdsRow;
	deductedPaise: number;
	paidPaise: number;
	paidBy: { challan: C; paise: number }[];
	/** What challans recorded for the whole section have left, when it can't be said which line it pays. */
	unplaced: boolean;
}

const paise = (inr: number) => Math.round(inr * 100);
const rowKey = (row: TdsRow) => [row.month, row.code, row.line ?? '', row.payee ?? ''].join('|');
const sectionKey = (of: { month: string; code: string }) => `${of.month}|${of.code}`;

/** The row a deduction stands on. */
export function tdsRowOf(deduction: Pick<LinedDeduction, 'date' | 'code' | 'line' | 'payee'>): TdsRow {
	return {
		month: deduction.date.slice(0, 7),
		code: deduction.code,
		line: deduction.line,
		payee: deduction.payee,
	};
}

/** Whether two rows are the same one. */
export function sameTdsRow(a: TdsRow, b: TdsRow): boolean {
	return rowKey(a) === rowKey(b);
}

/**
 * Each deduction with the line of its section, by the entry of RS-TDS-CHALLANS for its section's key in force on its
 * own day, and whether the payee is a company where the entry puts those on a challan apart: by the letter of the PAN
 * the entry names. A payee without a PAN stands with the others. Worked out each time from the deduction's own key, day
 * and PAN, so nothing is copied; a deduction no entry covers stands on its section alone.
 */
export function onTdsLines<D extends { date: string; key?: string; partyPan?: string }>(
	entries: readonly TaxRuleEntry[],
	deductions: readonly D[],
): (D & TdsLine)[] {
	return deductions.map((deduction) => {
		const entry = entriesInForce(entries, deduction.date).find(
			(each) => each.key === deduction.key && !!each.challan,
		);
		if (!entry) return { ...deduction, line: null, payee: null };
		const companyPan = entry.challan?.companyPan;
		const payee = companyPan ? (deduction.partyPan?.charAt(3) === companyPan ? 'company' : 'others') : null;
		return { ...deduction, line: entry.code, payee };
	});
}

/** The words of a line of a section in a month, from RS-TDS-CHALLANS; null for a section with no lines. */
export function tdsLineName(entries: readonly TaxRuleEntry[], month: string, line: string | null): string | null {
	if (line === null) return null;
	return entriesInForce(entries, `${month}-01`).find((each) => !!each.challan && each.code === line)?.name ?? line;
}

/**
 * The TDS sections (their keys in RS-TDS) a row holds: those of its line by RS-TDS-CHALLANS, or those that share its
 * section code where it has no line. A due-date rule with a day of its own is found by them.
 */
export function tdsRowSections(
	row: TdsRow,
	sections: readonly TaxRuleEntry[],
	lines: readonly TaxRuleEntry[],
): string[] {
	const day = `${row.month}-01`;
	const entries =
		row.line === null
			? entriesInForce(sections, day).filter((each) => each.code === row.code)
			: entriesInForce(lines, day).filter((each) => !!each.challan && each.code === row.line);
	return [...new Set(entries.map((each) => each.key))];
}

/** The rows a month and section have among its standing deductions, each once. */
export function tdsRowsOf(deductions: readonly LinedDeduction[], month: string, code: string): TdsRow[] {
	const rows = new Map<string, TdsRow>();
	for (const deduction of deductions.filter((d) => !d.reversed)) {
		const row = tdsRowOf(deduction);
		if (row.month === month && row.code === code) rows.set(rowKey(row), row);
	}
	return [...rows.values()];
}

/**
 * The row a standing challan pays: the one it was recorded for; for a challan recorded for the section as a whole
 * (before lines were kept), the only row its month and section have. Null when the section has several: which one it
 * pays can't be said, so it keeps the deductions it was matched to and nothing more.
 */
export function challanRow(
	challan: Pick<RowChallan, 'month' | 'code' | 'line' | 'payee'>,
	deductions: readonly LinedDeduction[],
): TdsRow | null {
	const { month, code } = challan;
	if (challan.line) return { month, code, line: challan.line, payee: challan.payee ?? null };
	const rows = tdsRowsOf(deductions, month, code);
	if (rows.length > 1) return null;
	return rows[0] ?? { month, code, line: null, payee: null };
}

/**
 * Every row with its money. A challan pays the row it was recorded for. One that can't be placed on a row pays the
 * deductions it was matched to, on whatever rows they stand, and what it has left stands on a row of its own
 * (`unplaced`), so nothing paid is lost and nothing is paid twice.
 */
export function tdsRowMoney<C extends RowChallan>(
	deductions: readonly LinedDeduction[],
	challans: readonly C[],
): TdsRowMoney<C>[] {
	const rows = new Map<string, TdsRowMoney<C>>();
	const at = (row: TdsRow, unplaced = false) => {
		const key = `${rowKey(row)}|${unplaced}`;
		const found = rows.get(key) ?? { row, deductedPaise: 0, paidPaise: 0, paidBy: [], unplaced };
		rows.set(key, found);
		return found;
	};
	const pay = (money: TdsRowMoney<C>, challan: C, amount: number) => {
		money.paidPaise += amount;
		const part = money.paidBy.find((each) => each.challan === challan);
		if (part) part.paise += amount;
		else money.paidBy.push({ challan, paise: amount });
	};
	const standing = deductions.filter((d) => !d.reversed);
	for (const deduction of standing) at(tdsRowOf(deduction)).deductedPaise += paise(deduction.amountINR);
	const notPlaced = new Map<string, C[]>();
	for (const challan of challans.filter((c) => !c.undone)) {
		const row = challanRow(challan, standing);
		if (row) pay(at(row), challan, paise(challan.amountINR));
		else notPlaced.set(sectionKey(challan), [...(notPlaced.get(sectionKey(challan)) ?? []), challan]);
	}
	for (const pool of notPlaced.values()) {
		const [{ month, code }] = pool as [C];
		let left = pool.reduce((sum, challan) => sum + paise(challan.amountINR), 0);
		for (const deduction of standing) {
			const by = pool.find((challan) => challan.id === deduction.challanId);
			if (!by) continue;
			pay(at(tdsRowOf(deduction)), by, paise(deduction.amountINR));
			left -= paise(deduction.amountINR);
		}
		if (left <= 0) continue;
		const own = at({ month, code, line: null, payee: null }, true);
		own.paidPaise = left;
		own.paidBy = pool.map((challan) => ({ challan, paise: paise(challan.amountINR) }));
	}
	return [...rows.values()];
}

/**
 * What a row still owes, in paise: the TDS deducted on it (reversed deductions left out) less the challans that paid
 * it (undone ones left out), and less what older challans of its section have left without a row, which may be for it.
 * A challan is never recorded for more than this.
 */
export function tdsOwedPaise(
	deductions: readonly LinedDeduction[],
	challans: readonly RowChallan[],
	row: TdsRow,
): number {
	return tdsRowMoney(deductions, challans)
		.filter((money) => sectionKey(money.row) === sectionKey(row) && (money.unplaced || sameTdsRow(money.row, row)))
		.reduce((sum, money) => sum + money.deductedPaise - money.paidPaise, 0);
}

/**
 * R2-14: how much of a challan pays the TDS of a firm's partners. The year's closing holds that TDS on a ledger of its
 * own, every other deduction stands on TDS payable, and a challan is set against the ledger its money stands on. In a
 * month and section with both, the other deductions are paid first.
 */
export function partnersPartPaise(
	deductions: readonly (LinedDeduction & Partial<Pick<TdsDeduction, 'source'>>)[],
	challans: readonly RowChallan[],
	row: TdsRow,
	amountPaise: number,
): number {
	const onRow = deductions.filter((d) => !d.reversed && sameTdsRow(tdsRowOf(d), row));
	const partners = onRow.filter((d) => d.source?.type === 'partnerShare');
	if (!partners.length) return 0;
	const others = onRow.filter((d) => !partners.includes(d)).reduce((sum, d) => sum + paise(d.amountINR), 0);
	const paid = tdsRowMoney(deductions, challans)
		.filter((money) => !money.unplaced && sameTdsRow(money.row, row))
		.reduce((sum, money) => sum + money.paidPaise, 0);
	return amountPaise - Math.min(amountPaise, Math.max(0, others - paid));
}

/**
 * B3: each row's TDS, what is due, and the challans that paid it, newest month first. The due day is the TDS due-date
 * rules' for the row's month and sections (`tdsDueOn` of RS-TDS-DUE) and the line's words RS-TDS-CHALLANS's, never
 * written here.
 */
export function tdsPayableRows(
	deductions: readonly LinedDeduction[],
	challans: readonly (RowChallan & Pick<TdsChallan, 'cin' | 'paidOn'>)[],
	dueOn: (row: TdsRow) => string,
	lineName: (month: string, line: string) => string,
): TdsPayableRow[] {
	return tdsRowMoney(deductions, challans)
		.sort(
			(a, b) =>
				b.row.month.localeCompare(a.row.month) ||
				a.row.code.localeCompare(b.row.code) ||
				Number(a.unplaced) - Number(b.unplaced) ||
				rowKey(a.row).localeCompare(rowKey(b.row)),
		)
		.map(({ row, deductedPaise, paidPaise, paidBy, unplaced }) => ({
			month: row.month,
			code: row.code,
			line: row.line === null ? null : { code: row.line, name: lineName(row.month, row.line) },
			payee: row.payee,
			unplaced,
			deductedINR: deductedPaise / 100,
			dueOn: dueOn(row),
			paidINR: paidPaise / 100,
			challans: paidBy.map(({ challan, paise: amount }) => ({
				id: challan.id,
				cin: challan.cin,
				paidOn: challan.paidOn,
				amountINR: amount / 100,
			})),
		}));
}
