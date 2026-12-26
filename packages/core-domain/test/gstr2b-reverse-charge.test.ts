import { describe, expect, it } from 'vitest';

import { claimFrom2b, match2b, type BooksBill, type Gstr2bLine } from '../src/gst/gstr2b-rules';
import { GST_LAW, GST_RETURN_RULES, LAW_YEARS } from '../src/templates/law-packs';

/**
 * Audit NB-09: a registered supplier's bill under reverse charge stays in the 2B match, marked, and claims nothing
 * there, because its credit is the self-invoice's (4(A)(3)). Left out, its line would read "only in 2B", and accepting
 * that line holds the month's GSTR-3B until a bill we already have is entered. Amounts are paise.
 */
const MONTH = '2026-06';
const TRANSPORTER = '19AAACK1234F1Z5';
const NIL = { igst: 0, cgst: 0, sgst: 0 };
const ours = (over: Partial<BooksBill> = {}): BooksBill => ({
	entryId: 'eb_1',
	entryNumber: 'EB/26-27/000001',
	supplierGstin: TRANSPORTER,
	supplierName: 'Kolkata Carriers',
	billNumber: 'T/101',
	billDate: '2026-06-10',
	creditFrom: '2026-06-10',
	taxable: 1_000_000,
	igst: 0,
	cgst: 25_000,
	sgst: 25_000,
	reverseCharge: true,
	...over,
});
const line = (over: Partial<Gstr2bLine> = {}): Gstr2bLine => ({
	key: `${TRANSPORTER}|invoice|T/101`,
	kind: 'invoice',
	supplierGstin: TRANSPORTER,
	supplierName: 'Kolkata Carriers',
	number: 'T/101',
	date: '2026-06-10',
	supplierPeriod: MONTH,
	filedOn: null,
	taxable: 1_000_000,
	igst: 0,
	cgst: 25_000,
	sgst: 25_000,
	reverseCharge: true,
	itcAvailable: true,
	reason: null,
	amends: null,
	...over,
});
const june = (lines: Gstr2bLine[], bills: BooksBill[], decisions: Record<string, 'accept' | 'pending'> = {}) =>
	match2b({
		month: MONTH,
		imports: [{ month: MONTH, lines, decisions }],
		bills,
		law: [...GST_LAW.entries, ...LAW_YEARS.entries],
		rules: GST_RETURN_RULES.entries,
	});

describe('a reverse-charge bill in the 2B match', () => {
	it.each([
		['the supplier marked it, with the tax', line(), 'matched'],
		['marked, with the value alone', line(NIL), 'matched'],
		['marked, for another value', line({ taxable: 1_100_000 }), 'different'],
		['the supplier did not mark it', line({ reverseCharge: false }), 'matched'],
		['not marked, and no tax on it', line({ ...NIL, reverseCharge: false }), 'different'],
	] as const)('%s: found, marked, and nothing claimed whatever is recorded for it', (_what, one, result) => {
		for (const decisions of [{}, { [one.key]: 'accept' as const }, { [one.key]: 'pending' as const }]) {
			const { rows, credit } = june([one], [ours()], decisions);
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ entryId: 'eb_1', result, reverseCharge: true });
			expect(claimFrom2b(rows)).toEqual(NIL);
			expect(credit).toEqual([]);
		}
	});

	it('with no line from the supplier yet is not said to be missing from 2B, unlike a bill that claims its credit', () => {
		expect(june([], [ours()]).rows).toEqual([]);
		const { reverseCharge, ...plain } = ours();
		expect(reverseCharge).toBe(true);
		expect(june([], [plain]).rows).toMatchObject([{ entryId: 'eb_1', result: 'only_books', reverseCharge: false }]);
	});

	it('takes nothing off, or from, another bill of the month', () => {
		const other = ours({ entryId: 'eb_2', entryNumber: 'EB/26-27/000002', billNumber: 'T/102' });
		delete other.reverseCharge;
		const charged = line({ key: `${TRANSPORTER}|invoice|T/102`, number: 'T/102', reverseCharge: false });
		const { rows } = june([line(), charged], [ours(), other]);
		expect(claimFrom2b(rows)).toEqual({ igst: 0, cgst: 25_000, sgst: 25_000 });
	});

	it('a marked line with no bill of ours is still "only in 2B": the bill is asked for', () => {
		expect(june([line()], []).rows).toMatchObject([{ entryId: null, result: 'only_2b', reverseCharge: true }]);
	});
});
