import type { GstReturnCredit } from '@saha-textile/contracts';

import { creditTotals } from './credit-moves';
import { cmp08 } from './gst-schemes';
import { outwardFromGstr1, type Gstr3bResult, type SetOff } from './gstr3b-rules';

import type { TaxHeads } from './gstr2b-rules';

/**
 * A return filed outside the app (the portal's own forms, another program): the figures that were filed, as a person
 * read them off it, turned into what the app keeps of a return it prepared itself. So the next period starts from the
 * credit it left, its set-off and challan can be posted, and the year's GSTR-9 counts what was really filed. Pure;
 * amounts are paise, the summary and the portal file rupees.
 */

const HEADS = ['igst', 'cgst', 'sgst'] as const;
const zero = (): TaxHeads => ({ igst: 0, cgst: 0, sgst: 0 });
const rupees = (p: number): number => Math.round(p) / 100;
const total = (t: TaxHeads): number => t.igst + t.cgst + t.sgst;
const add = (a: TaxHeads, b: TaxHeads, sign = 1): TaxHeads => ({
	igst: a.igst + sign * b.igst,
	cgst: a.cgst + sign * b.cgst,
	sgst: a.sgst + sign * b.sgst,
});
const nilFloor = (t: TaxHeads): TaxHeads => ({
	igst: Math.max(0, t.igst),
	cgst: Math.max(0, t.cgst),
	sgst: Math.max(0, t.sgst),
});
const amt = (t: TaxHeads) => ({ iamt: rupees(t.igst), camt: rupees(t.cgst), samt: rupees(t.sgst), csamt: 0 });

/** Where a GSTR-1 filed outside differs from the books' own working: read back by `outwardFromGstr1`. */
const DIFFERENCE = 'filed_difference';

/** A GSTR-1 as filed: the value of its supplies, exports among them and notes netted in, and their tax. */
export interface FiledGstr1 {
	taxable: number;
	tax: TaxHeads;
}

/**
 * A GSTR-1 filed outside: the books' own working of the period, with the difference from what was filed as a line of its
 * own, so its tables stay readable and its totals are the filed ones. GSTR-3B takes its 3.1(a) from those totals.
 */
export function gstr1FiledOutside(
	worked: {
		summary: readonly { table: string; records: number; taxable: number; tax: number }[];
		portal: Readonly<Record<string, unknown>>;
	},
	filed: FiledGstr1,
): {
	summary: { table: string; records: number; taxable: number; tax: number }[];
	portal: Record<string, unknown>;
	/** What was filed less what the books give. */
	difference: FiledGstr1;
} {
	const books = outwardFromGstr1(worked.portal);
	const tax = add(
		filed.tax,
		{
			igst: books.taxable.igst + books.zeroRated.igst,
			cgst: books.taxable.cgst,
			sgst: books.taxable.sgst,
		},
		-1,
	);
	const taxable = filed.taxable - books.taxable.taxable - books.zeroRated.taxable;
	const same = !taxable && HEADS.every((head) => !tax[head]);
	return {
		summary: [
			...worked.summary.map((row) => ({ ...row })),
			...(same ? [] : [{ table: DIFFERENCE, records: 0, taxable: rupees(taxable), tax: rupees(total(tax)) }]),
		],
		portal: { ...worked.portal, ...(same ? {} : { [DIFFERENCE]: { txval: rupees(taxable), ...amt(tax) } }) },
		difference: { taxable, tax },
	};
}

/** A GSTR-3B as filed, by head, named by its own tables. */
export interface FiledGstr3b {
	/** 3.1(a) and 3.1(b): the value of the taxed supplies and exports. */
	taxable: number;
	/** 3.1(a) and 3.1(b): their tax. */
	outputTax: TaxHeads;
	/** 3.1(d): tax on reverse charge, always paid in cash. */
	reverseCharge: TaxHeads;
	/** 4(A): all credit claimed. */
	credit: TaxHeads;
	/** 4(B)(1): credit taken back for good. */
	reversedForGood: TaxHeads;
	/** 4(B)(2): credit taken back that may be claimed again. */
	reversedMayReturn: TaxHeads;
	/** 4(D)(1): credit claimed again, part of 4(A). */
	reclaimed: TaxHeads;
	/** 6.1: tax paid in cash, reverse charge and interest apart. */
	cash: TaxHeads;
	/** 5.1: interest paid. */
	interest: TaxHeads;
	/** The electronic credit ledger's balance after the return. */
	carried: TaxHeads;
}

export interface FiledGstr3bInput {
	gstin: string;
	month: string;
	filed: FiledGstr3b;
	/** The credit the period before left. */
	carriedIn: TaxHeads;
	/** Output tax the period before carried below nil (`SetOff.negativeCarried`). */
	negativeIn?: TaxHeads | null;
}

type FiledRefusal = { problem: string; used: number; paid: number };

/**
 * Which credit paid which tax (s.49(5)), or why the payment doesn't add up: `from` is the credit each head gave,
 * `liability` the tax due and `cash` what was paid in cash, by head.
 */
function creditUsed(
	liability: TaxHeads,
	from: TaxHeads,
	cash: TaxHeads,
): FiledRefusal | ({ problem: null } & Pick<SetOff, 'liability' | 'igstUsed' | 'cgstUsed' | 'sgstUsed'>) {
	const against = add(liability, cash, -1);
	const refused = (problem: string) => ({ problem, used: total(from), paid: total(against) });
	if (HEADS.some((head) => from[head] < 0)) return refused('credit_does_not_add_up');
	if (HEADS.some((head) => against[head] < 0)) return refused('cash_over_tax');
	if (total(from) !== total(against)) return refused('tax_does_not_add_up');
	// Each State head's credit pays its own tax first and IGST with the rest; IGST credit pays what is left of each.
	const cgst = Math.min(from.cgst, against.cgst);
	const sgst = Math.min(from.sgst, against.sgst);
	const igstUsed: TaxHeads = {
		igst: against.igst - (from.cgst - cgst) - (from.sgst - sgst),
		cgst: against.cgst - cgst,
		sgst: against.sgst - sgst,
	};
	if (igstUsed.igst < 0) return refused('credit_used_across');
	return {
		problem: null,
		liability,
		igstUsed,
		cgstUsed: { cgst, igst: from.cgst - cgst },
		sgstUsed: { sgst, igst: from.sgst - sgst },
	};
}

/**
 * A GSTR-3B filed outside, or why its figures can't be what was filed. The tax due counts to the paisa or, as the
 * portal's payment table has it (s.170), to the nearest rupee on each head:
 *
 * - `credit_does_not_add_up`: by head, the credit brought in, less what it took back, with what it claimed, must cover
 *   the credit left; what it doesn't was never there;
 * - `cash_over_tax`: more was paid in cash on a head than its tax;
 * - `tax_does_not_add_up`: the credit used and the cash paid must come to the tax; `used` and `paid` give both sides;
 * - `credit_used_across`: CGST credit never pays SGST, nor SGST credit CGST (s.49(5)).
 */
export function gstr3bFiledOutside(
	input: FiledGstr3bInput,
): FiledRefusal | (Pick<Gstr3bResult, 'summary' | 'portal' | 'reverseChargeCash'> & { problem: null; setOff: SetOff }) {
	const { filed } = input;
	const owed = add(filed.outputTax, input.negativeIn ?? zero(), -1);
	const outputTax = nilFloor(owed);
	const reversed = add(filed.reversedForGood, filed.reversedMayReturn);
	const net = add(filed.credit, reversed, -1);
	// Credit taken back beyond what the return claimed is paid like tax, as `gstr3b` has it.
	const takenBack = nilFloor(add(zero(), net, -1));
	const due = add(outputTax, takenBack);
	const credit = add(nilFloor(net), input.carriedIn);
	const from = add(credit, filed.carried, -1);
	const whole = (p: number): number => Math.round(p / 100) * 100;
	const inRupees: TaxHeads = { igst: whole(due.igst), cgst: whole(due.cgst), sgst: whole(due.sgst) };
	const exact = creditUsed(due, from, filed.cash);
	const paid = exact.problem === null ? exact : creditUsed(inRupees, from, filed.cash);
	// The refusal names the exact figures, as typed: the rounded ones are only tried when those are refused too.
	if (paid.problem !== null) return exact as FiledRefusal;
	const { liability, igstUsed, cgstUsed, sgstUsed } = paid;
	const [year, month] = input.month.split('-');
	const row = (table: Gstr3bResult['summary'][number]['table'], tax: number, taxable = 0) => ({
		table,
		records: 0,
		taxable: rupees(taxable),
		tax: rupees(tax),
	});
	return {
		problem: null,
		summary: [
			row('3.1a', total(filed.outputTax), filed.taxable),
			row('3.1b', 0),
			row('3.1d', total(filed.reverseCharge)),
			row('4A', total(filed.credit)),
			row('4B', total(reversed)),
			row('4B1', total(filed.reversedForGood)),
			row('4B2', total(filed.reversedMayReturn)),
			row('4C', total(net)),
			row('4D1', total(filed.reclaimed)),
			row('5.1', total(filed.interest)),
			row('6', total(filed.cash) + total(filed.reverseCharge) + total(filed.interest)),
		],
		setOff: {
			liability,
			credit,
			igstUsed,
			cgstUsed,
			sgstUsed,
			cash: filed.cash,
			carried: filed.carried,
			negativeCarried: add(outputTax, owed, -1),
			interest: filed.interest,
			takenBack: {
				igst: Math.min(takenBack.igst, liability.igst),
				cgst: Math.min(takenBack.cgst, liability.cgst),
				sgst: Math.min(takenBack.sgst, liability.sgst),
			},
		},
		reverseChargeCash: filed.reverseCharge,
		portal: {
			gstin: input.gstin,
			ret_period: `${month}${year}`,
			sup_details: {
				osup_det: { txval: rupees(filed.taxable), ...amt(filed.outputTax) },
				isup_rev: { txval: 0, ...amt(filed.reverseCharge) },
			},
			itc_elg: {
				itc_avl: [
					{ ty: 'ISRC', ...amt(filed.reverseCharge) },
					{ ty: 'OTH', ...amt(add(filed.credit, filed.reverseCharge, -1)) },
				],
				itc_rev: [
					{ ty: 'RUL', ...amt(filed.reversedForGood) },
					{ ty: 'OTH', ...amt(filed.reversedMayReturn) },
				],
				itc_net: amt(net),
				itc_inelg: [{ ty: 'RUL', ...amt(filed.reclaimed) }],
			},
			intr_ltfee: { intr_details: amt(filed.interest) },
		},
	};
}

/**
 * The part of a filed GSTR-3B's credit that came from suppliers' bills: 4(A) less reverse charge and what an ISD
 * distributed to the GSTIN. `claimed` says any was; `net` is it less 4(B)(2), where credit taken back on a bill goes.
 */
export function billCreditFiled(
	filed: Pick<FiledGstr3bInput['filed'], 'credit' | 'reverseCharge' | 'reversedMayReturn'>,
	isd: readonly TaxHeads[],
): { claimed: boolean; net: TaxHeads } {
	const others = isd.reduce((sum, one) => add(sum, one), filed.reverseCharge);
	const from = add(filed.credit, others, -1);
	return { claimed: total(nilFloor(from)) > 0, net: add(from, filed.reversedMayReturn, -1) };
}

/** Table 4's figures may be typed in whole rupees: a difference below one says nothing. */
const RUPEE = 100;

/**
 * How far the bills' credit in a return filed outside is from what the books and its 2B give, by head: more was claimed
 * (plus) or less (minus); null when they agree. The bills are then listed as worked out, so the difference is looked at.
 *
 * `reversedForGood` is its 4(B)(1). Tax that is never credit (s.17(5)) may have been left out of the return, or claimed in
 * 4(A)(5) and taken back there: either way the credit is the same. Claimed and not taken back, it is a difference.
 */
export function creditNotAsFiled(
	net: TaxHeads,
	credit: readonly GstReturnCredit[],
	reversedForGood: TaxHeads = zero(),
): TaxHeads | null {
	const worked = creditTotals(credit);
	const given = add(worked.changed, worked.unpaid);
	const over = add(net, add(add(worked.from2b, worked.paid), given, -1), -1);
	const apart = (tax: TaxHeads) => HEADS.some((head) => Math.abs(tax[head]) >= RUPEE);
	const takenBack = HEADS.every((head) => reversedForGood[head] > worked.blocked[head] - RUPEE);
	const beyond = add(over, worked.blocked, -1);
	return !apart(over) || (takenBack && !apart(beyond)) ? null : takenBack ? beyond : over;
}

/** A CMP-08 as filed: the quarter's turnover, its tax by half, and reverse charge. */
export interface FiledCmp08 {
	turnover: number;
	cgst: number;
	sgst: number;
	reverseCharge: TaxHeads;
}

/** A CMP-08 filed outside: the quarter's statement with the tax that was filed in place of the tax worked out. */
export function cmp08FiledOutside(input: {
	gstin: string;
	quarterEnd: string;
	ratePercent: number;
	filed: FiledCmp08;
}): Pick<ReturnType<typeof cmp08>, 'summary' | 'portal' | 'tax'> {
	const { filed } = input;
	const worked = cmp08({
		gstin: input.gstin,
		quarterEnd: input.quarterEnd,
		ratePercent: input.ratePercent,
		turnoverPaise: filed.turnover,
		bills: 0,
		reverseCharge: { ...filed.reverseCharge, taxable: 0, records: 0 },
	});
	const outward: TaxHeads = { igst: 0, cgst: filed.cgst, sgst: filed.sgst };
	const tax = add(outward, filed.reverseCharge);
	return {
		tax,
		summary: worked.summary.map((row) =>
			row.table === 'cmp_outward'
				? { ...row, tax: rupees(total(outward)) }
				: row.table === 'cmp_total'
					? { ...row, tax: rupees(total(tax)) }
					: row,
		),
		portal: {
			...worked.portal,
			outward_supplies: { txval: rupees(filed.turnover), ...amt(outward) },
			tax_payable: amt(tax),
		},
	};
}
