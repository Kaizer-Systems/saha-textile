import type { GstMonthRow } from '@saha-textile/contracts';

/**
 * Brief 26 B11: each month's GST for one GSTIN, from its GST ledgers in the books: output tax (sales less credit
 * notes), input credit taken, credit reversed, tax paid in cash, and the credit carried at the month's end, split by
 * CGST, SGST and IGST; the credit the month's GSTR-2B allows sits beside the input credit. The set-off journal and the
 * challan (both kept on the month's GSTR-3B) use credit and pay tax; they are neither tax charged nor credit taken.
 */

export type GstHead = 'cgst' | 'sgst' | 'igst';
export const GST_HEADS: readonly GstHead[] = ['cgst', 'sgst', 'igst'];

interface Line {
	voucherId: string;
	date: string;
	debitPaise: number;
	creditPaise: number;
}

export interface GstMonthInput {
	months: readonly string[];
	output: Readonly<Record<GstHead, readonly Line[]>>;
	input: Readonly<Record<GstHead, readonly Line[]>>;
	/** The vouchers that set off and pay the tax (GSTR-3B's set-off journals and challans). */
	setOff: ReadonlySet<string>;
	/** Each input ledger's debit balance before the first month. */
	inputOpening: Readonly<Record<GstHead, number>>;
	/** The month's GSTR-2B credit (accepted lines), when one is imported. */
	in2b: Readonly<Record<string, Record<GstHead, number> | null>>;
}

const heads = (value: (head: GstHead) => number) => {
	const split = { cgst: value('cgst'), sgst: value('sgst'), igst: value('igst') };
	return { ...split, total: split.cgst + split.sgst + split.igst };
};

export function gstByMonth(input: GstMonthInput): GstMonthRow[] {
	const inMonth = (lines: readonly Line[], month: string) => lines.filter((l) => l.date.startsWith(month));
	const carried = { ...input.inputOpening };
	return input.months.map((month) => {
		const out = (head: GstHead) => inMonth(input.output[head], month);
		const inp = (head: GstHead) => inMonth(input.input[head], month);
		const ordinary = (lines: readonly Line[]) => lines.filter((l) => !input.setOff.has(l.voucherId));
		const used = (lines: readonly Line[]) => lines.filter((l) => input.setOff.has(l.voucherId));
		const sum = (lines: readonly Line[], side: 'debitPaise' | 'creditPaise') =>
			lines.reduce((total, l) => total + l[side], 0);
		const outputTax = heads((h) => sum(ordinary(out(h)), 'creditPaise') - sum(ordinary(out(h)), 'debitPaise'));
		const inputCredit = heads((h) => sum(ordinary(inp(h)), 'debitPaise'));
		const reversed = heads((h) => sum(ordinary(inp(h)), 'creditPaise'));
		// Tax paid off in the set-off and challan, less what credit paid of it, is what cash paid.
		const settled = heads((h) => sum(used(out(h)), 'debitPaise'));
		const creditUsed = heads((h) => sum(used(inp(h)), 'creditPaise'));
		for (const h of GST_HEADS) carried[h] += sum(inp(h), 'debitPaise') - sum(inp(h), 'creditPaise');
		const twoB = input.in2b[month] ?? null;
		return {
			month,
			output: outputTax,
			input: inputCredit,
			reversed,
			paidInCashPaise: settled.total - creditUsed.total,
			carried: heads((h) => carried[h]),
			in2b: twoB ? heads((h) => twoB[h]) : null,
		};
	});
}
