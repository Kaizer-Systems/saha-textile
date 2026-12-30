import type { TaxRuleEntry, VoucherSourceType } from '@saha-textile/contracts';

import { dayAfter, daysBetween } from '../days/days';
import { entriesInForce } from '../templates/rule-lookup';

import { eachHead, type Rule37Reversal } from './credit-moves';
import type { TaxHeads } from './gstr2b-rules';

/**
 * GSTR-3B (accounts brief G6, Q7). Pure: the month's outward supplies come from the filed GSTR-1 (the portal locks
 * them since July 2025; corrections go through GSTR-1A), reverse-charge tax from our self-invoices, input credit from
 * the lines of GSTR-2B accepted on the portal, credit taken back from the books (goods lost or written off, s.17(5)(h);
 * bills unpaid past rule 37's limit), then the set-off of s.49 and rule 88A and the cash to pay. Amounts are paise;
 * the summary and the portal file give rupees.
 */

const HEADS = ['igst', 'cgst', 'sgst'] as const;
const zero = (): TaxHeads => ({ igst: 0, cgst: 0, sgst: 0 });
const rupees = (p: number): number => Math.round(p) / 100;
const paise = (inr: unknown): number => (typeof inr === 'number' && Number.isFinite(inr) ? Math.round(inr * 100) : 0);
const add = (a: TaxHeads, b: TaxHeads, sign = 1): TaxHeads => ({
	igst: a.igst + sign * b.igst,
	cgst: a.cgst + sign * b.cgst,
	sgst: a.sgst + sign * b.sgst,
});
const total = (t: TaxHeads) => t.igst + t.cgst + t.sgst;
/** Each head, never below nil. */
const nilFloor = (t: TaxHeads): TaxHeads => ({
	igst: Math.max(0, t.igst),
	cgst: Math.max(0, t.cgst),
	sgst: Math.max(0, t.sgst),
});

/** Each credit's use in the set-off, and what is left to pay in cash and to carry forward. */
export interface SetOff {
	liability: TaxHeads;
	credit: TaxHeads;
	/** IGST credit used against IGST, then CGST and SGST. */
	igstUsed: TaxHeads;
	/** CGST credit used against CGST, then IGST; never against SGST. */
	cgstUsed: { cgst: number; igst: number };
	/** SGST credit used against SGST, then IGST; never against CGST. */
	sgstUsed: { sgst: number; igst: number };
	cash: TaxHeads;
	carried: TaxHeads;
	/**
	 * Audit 2 C-14 (GSTR-3B only): output tax below nil, by head, carried to lower the next month's same head, as the
	 * portal's negative liability statement does.
	 */
	negativeCarried?: TaxHeads | null;
	/** Audit V-04 (GSTR-3B only): interest of table 5.1, by head, paid in cash with the challan (never from credit). */
	interest?: TaxHeads | null;
	/**
	 * Audit C-16 (GSTR-3B only): the part of `liability` that is credit taken back beyond the credit claimed, by head.
	 * It is paid like tax, but it is not output tax: `setOffPostings` books its payment to the input ledger.
	 */
	takenBack?: TaxHeads | null;
}

/**
 * s.49(5) and rule 88A: IGST credit first against IGST, and then, because CGST and SGST credit may only be used once
 * the IGST credit is used up (s.49A), against CGST and SGST, first where their own credit falls short; CGST credit
 * then pays CGST and then IGST, SGST credit pays SGST and then IGST. CGST credit never pays SGST, nor SGST credit CGST.
 */
export function setOff(liability: TaxHeads, credit: TaxHeads): SetOff {
	const owe = { ...liability };
	const have = { ...credit };
	const use = (from: keyof TaxHeads, against: keyof TaxHeads, cap = Infinity): number => {
		const amount = Math.max(0, Math.min(have[from], owe[against], cap));
		have[from] -= amount;
		owe[against] -= amount;
		return amount;
	};
	const igstUsed = zero();
	igstUsed.igst = use('igst', 'igst');
	igstUsed.cgst = use('igst', 'cgst', Math.max(0, owe.cgst - have.cgst));
	igstUsed.sgst = use('igst', 'sgst', Math.max(0, owe.sgst - have.sgst));
	igstUsed.cgst += use('igst', 'cgst');
	igstUsed.sgst += use('igst', 'sgst');
	const cgstUsed = { cgst: use('cgst', 'cgst'), igst: use('cgst', 'igst') };
	const sgstUsed = { sgst: use('sgst', 'sgst'), igst: use('sgst', 'igst') };
	return { liability, credit, igstUsed, cgstUsed, sgstUsed, cash: owe, carried: have };
}

/** Table 3.1 and 3.2 from a filed GSTR-1's portal file. */
export interface Outward {
	/** 3.1(a): taxable supplies, notes netted in. */
	taxable: TaxHeads & { taxable: number; records: number };
	/** 3.1(b): exports (zero rated), notes on them netted in. */
	zeroRated: { taxable: number; igst: number; records: number };
	/** 3.2: inter-State supplies to unregistered buyers, by place of supply. */
	unregisteredInterState: { pos: string; taxable: number; igst: number }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);
const details = (doc: Record<string, unknown>) =>
	list(doc['itms']).map((item) => (isRecord(item['itm_det']) ? item['itm_det'] : item));

/** What a filed GSTR-1 says was supplied, as 3B's tables 3.1(a), 3.1(b) and 3.2 take it. */
export function outwardFromGstr1(portal: Readonly<Record<string, unknown>>): Outward {
	const taxable = { taxable: 0, ...zero(), records: 0 };
	const zeroRated = { taxable: 0, igst: 0, records: 0 };
	const unreg = new Map<string, { taxable: number; igst: number }>();
	const toUnreg = (pos: unknown, txval: number, igst: number) => {
		const key = typeof pos === 'string' ? pos : '';
		const row = unreg.get(key) ?? { taxable: 0, igst: 0 };
		unreg.set(key, { taxable: row.taxable + txval, igst: row.igst + igst });
	};
	const intoTaxable = (doc: Record<string, unknown>, sign: number, pos?: unknown) => {
		taxable.records += 1;
		for (const item of details(doc)) {
			taxable.taxable += sign * paise(item['txval']);
			taxable.igst += sign * paise(item['iamt']);
			taxable.cgst += sign * paise(item['camt']);
			taxable.sgst += sign * paise(item['samt']);
			if (pos !== undefined) toUnreg(pos, sign * paise(item['txval']), sign * paise(item['iamt']));
		}
	};
	const intoZero = (doc: Record<string, unknown>, sign: number) => {
		zeroRated.records += 1;
		for (const item of details(doc)) {
			zeroRated.taxable += sign * paise(item['txval']);
			zeroRated.igst += sign * paise(item['iamt']);
		}
	};
	for (const party of list(portal['b2b'])) for (const doc of list(party['inv'])) intoTaxable(doc, 1);
	for (const group of list(portal['b2cl'])) for (const doc of list(group['inv'])) intoTaxable(doc, 1, group['pos']);
	for (const row of list(portal['b2cs'])) {
		taxable.records += 1;
		taxable.taxable += paise(row['txval']);
		taxable.igst += paise(row['iamt']);
		taxable.cgst += paise(row['camt']);
		taxable.sgst += paise(row['samt']);
		if (row['sply_ty'] === 'INTER') toUnreg(row['pos'], paise(row['txval']), paise(row['iamt']));
	}
	for (const group of list(portal['exp'])) for (const doc of list(group['inv'])) intoZero(doc, 1);
	for (const party of list(portal['cdnr']))
		for (const note of list(party['nt'])) intoTaxable(note, note['ntty'] === 'D' ? 1 : -1);
	for (const note of list(portal['cdnur'])) {
		const sign = note['ntty'] === 'D' ? 1 : -1;
		if (note['typ'] === 'EXPWOP' || note['typ'] === 'EXPWP') intoZero(note, sign);
		else intoTaxable(note, sign, note['pos']);
	}
	// A GSTR-1 filed outside the app, whose totals differ from the books' working (`gstr1FiledOutside`).
	const filed = isRecord(portal['filed_difference']) ? portal['filed_difference'] : {};
	taxable.taxable += paise(filed['txval']);
	taxable.igst += paise(filed['iamt']);
	taxable.cgst += paise(filed['camt']);
	taxable.sgst += paise(filed['samt']);
	return {
		taxable,
		zeroRated,
		unregisteredInterState: [...unreg.entries()]
			.filter(([, row]) => row.taxable !== 0 || row.igst !== 0)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([pos, row]) => ({ pos, ...row })),
	};
}

/**
 * A change the accountant makes to a 3B table (5.1: the interest suggested), with the reason it is kept with. `4B` is
 * credit taken back and `4D1` credit claimed again that an earlier return took back; each names its ground (`reversal`).
 */
export interface Gstr3bAdjustment extends TaxHeads {
	table: '3.1d' | '4A' | '4B' | '4D1' | '5.1';
	reason: string;
	reversal?: string | null;
}

/** The grounds of the reversals the books work out by themselves (codes of `itc_reversal_row`). */
export const REVERSAL_IN_BOOKS = 's17_5';
export const REVERSAL_RULE_37 = 'rule_37';
export const REVERSAL_MISTAKE = 'mistake';
/** Table 4(B)'s row of credit that may be claimed again. */
const MAY_COME_BACK = 2;

/**
 * Audit C-16: the grounds credit can be taken back on in a return period, each with its row of table 4(B): dated rule
 * data (RS-GST-RETURNS `itc_reversal_row`), read on the period's first day.
 */
export function reversalGrounds(
	month: string,
	rules: readonly TaxRuleEntry[],
): { code: string; name: string; row: number }[] {
	return entriesInForce(rules, `${month}-01`).flatMap((entry) =>
		entry.key === 'itc_reversal_row' && entry.tableRow
			? [{ code: entry.code, name: entry.name, row: entry.tableRow }]
			: [],
	);
}

/**
 * Audit C-16: the credit a GSTIN took back in table 4(B)(2) and has not claimed again, by head, as the portal's own
 * reversal statement counts it: what it stood at when its returns moved here, plus each earlier return's 4(B)(2), less its
 * 4(D)(1), read from the return files as approved.
 */
export function reclaimBalance(
	portals: readonly Readonly<Record<string, unknown>>[],
	opening: TaxHeads | null = null,
): TaxHeads {
	let balance = opening ?? zero();
	const row = (portal: Readonly<Record<string, unknown>>, part: string, ty: string): TaxHeads => {
		const credit = isRecord(portal['itc_elg']) ? portal['itc_elg'] : {};
		const found = list(credit[part]).find((one) => one['ty'] === ty) ?? {};
		return { igst: paise(found['iamt']), cgst: paise(found['camt']), sgst: paise(found['samt']) };
	};
	for (const portal of portals)
		balance = add(add(balance, row(portal, 'itc_rev', 'OTH')), row(portal, 'itc_inelg', 'RUL'), -1);
	return balance;
}

export interface Gstr3bInput {
	gstin: string;
	month: string;
	/** The month's GSTR-1 as filed; for a quarter, with what its filed IFFs reported (core `quarterSupplies`). */
	gstr1Portal: Readonly<Record<string, unknown>>;
	/** The papers entered late whose tax this return pays though another period's GSTR-1 lists them, as a file. */
	outwardToo?: Readonly<Record<string, unknown>>;
	/** The papers entered late that its GSTR-1 lists but another return pays the tax of, as a file of their own. */
	outwardElsewhere?: Readonly<Record<string, unknown>>;
	/** The tax of papers entered late this return pays, which table 5.1's interest is suggested on (s.50(1)). */
	lateTax?: readonly LateTax[];
	/** Self-invoices issued in the month (reverse charge, 3.1(d) and 4A(3)). */
	/** Reverse charge, by self-invoice; an import of services (revision 10, H2) is claimed in 4(A)(2), the rest in 4(A)(3). */
	selfInvoices: readonly (TaxHeads & { taxable: number; importOfServices?: boolean })[];
	/** Whether a GSTR-2B has been imported for the month. */
	twoBImported: boolean;
	/** Credit from 2B's accepted lines (4A(5)). */
	itc2b: TaxHeads;
	/** How many lines are accepted on the portal but not yet entered in our books. */
	acceptedNotInBooks: number;
	/** How many suppliers' notes are tied to no bill of ours and wait for a person to say which bill each is on. */
	notesAsked?: number;
	/** Credit taken back in the books this month: goods lost, stolen or written off (s.17(5)(h), 4B(1)). */
	reversedInBooks: TaxHeads;
	/**
	 * CA question D7.10 (a): the blocked part (s.17(5)) of the reverse-charge tax on the month's self-invoices. It is
	 * claimed in 4(A)(2) or 4(A)(3) with the rest of their tax and taken back in 4(B)(1); the books keep it in the cost.
	 */
	blockedReverseCharge?: TaxHeads;
	/**
	 * The part of the month's other bills' tax that is never credit (s.17(5)), as 2B gives it on their lines: in 4(A)(5)
	 * with the rest, and taken back in 4(B)(1) (Circular 170/02/2022, para 4.3). Less than nil when suppliers' notes on
	 * such bills beat them.
	 */
	blockedOnBills?: TaxHeads;
	/**
	 * Credit an earlier return claimed on a bill cancelled since, or entered again with less tax (core `match2b`): given
	 * back in the row of a mistake in an earlier return.
	 */
	changed?: TaxHeads;
	/** Bills unpaid past rule 37's limit (4B(2)), and credit claimed back on paying them (4D(1)). */
	rule37: TaxHeads;
	reclaimed: TaxHeads;
	/** Audit V-04: each bill's part of `rule37`, which table 5.1's interest is suggested on. */
	rule37Reversals?: readonly Rule37Reversal[];
	/**
	 * Audit V-04: what table 5.1's suggested interest is worked with: the return's due date (RS-DUE) and the RS-GST
	 * entries (`interest_wrong_itc`). Left out, no interest is suggested.
	 */
	interest?: { returnDueOn: string | null; law: readonly TaxRuleEntry[] };
	adjustments: readonly Gstr3bAdjustment[];
	/**
	 * Audit C-16: the GST return rules (RS-GST-RETURNS), which say the row of table 4(B) of each ground. Left out (a
	 * deposit worked out on a month's figures), goods lost go to row 1 and unpaid bills to row 2.
	 */
	returnRules?: readonly TaxRuleEntry[];
	/** Credit taken back in 4(B)(2) by earlier returns and still to claim again (`reclaimBalance`); none given, unchecked. */
	toReclaim?: TaxHeads;
	/** Audit C-16 (NB-17), 4(D)(2): credit the period's 2B marks as not available (core `restrictedIn2b`). */
	restricted?: TaxHeads;
	/**
	 * Audit V-01: the first GSTR-3B worked out here with nothing recorded of the credit ledger it starts from
	 * (`unanswered`), or for a period recorded as filed elsewhere (`filed_elsewhere`): it can't be approved.
	 */
	opening?: 'unanswered' | 'filed_elsewhere' | null;
	/** The latest earlier period marked filed whose figures nobody recorded, so what it carried isn't known, or null. */
	earlierWithoutFigures?: string | null;
	/** Credit an input service distributor passed to this GSTIN in the period (4A(4)). */
	isdCredit?: TaxHeads;
	/**
	 * Brief 26 B13: the credit the last 3B left in the electronic credit ledger. It is used before cash, as s.49 allows;
	 * without it a month's own credit was all the set-off saw and carried credit was paid again in cash.
	 */
	carriedIn?: TaxHeads;
	/** Audit V-04, table 5: the month's inward supplies with no GST on them (paise); none given, nil. */
	inward?: InwardSupplies;
	/** Audit 2 C-14: output tax below nil the last 3B carried (`SetOff.negativeCarried`), which lowers this month's. */
	negativeIn?: TaxHeads;
}

/** Table 5: inward supplies from composition suppliers, exempt and nil rated ("GST"), and non-GST, by where from. */
export interface InwardSupplies {
	gst: { inter: number; intra: number };
	nonGst: { inter: number; intra: number };
}

/** A bill's line as table 5 reads it (paise). */
export interface InwardLine {
	taxable: number;
	ratePct: number;
	/** Goods outside GST on the bill's day, by its HSN (core `nonGstOn` over the RS-GST rule set). */
	nonGst: boolean;
	interState: boolean;
	/** From a supplier under composition: a bill of supply, the whole of it in table 5. */
	composition: boolean;
}

/** Audit V-04: table 5 from the month's bills: lines with no tax, by kind and by where they come from. */
export function inwardSupplies(lines: readonly InwardLine[]): InwardSupplies {
	const out: InwardSupplies = { gst: { inter: 0, intra: 0 }, nonGst: { inter: 0, intra: 0 } };
	for (const line of lines) {
		if (!line.composition && line.ratePct > 0) continue;
		const nonGst = !line.composition && line.nonGst;
		out[nonGst ? 'nonGst' : 'gst'][line.interState ? 'inter' : 'intra'] += line.taxable;
	}
	return out;
}

export type Gstr3bTable =
	'3.1a' | '3.1b' | '3.1d' | '4A' | '4B' | '4B1' | '4B2' | '4C' | '4D1' | '4D2' | '5' | '5.1' | '6';

export interface Gstr3bResult {
	summary: { table: Gstr3bTable; records: number; taxable: number; tax: number }[];
	problems: { table: Gstr3bTable; problem: string; document: string }[];
	/** In paise: the set-off and the cash to pay, reverse charge apart (always paid in cash). */
	setOff: SetOff;
	reverseChargeCash: TaxHeads;
	portal: Record<string, unknown>;
}

const adjusted = (adjustments: readonly Gstr3bAdjustment[], table: Gstr3bAdjustment['table']) =>
	adjustments.filter((a) => a.table === table).reduce((sum, a) => add(sum, a), zero());
const amt = (t: TaxHeads) => ({ iamt: rupees(t.igst), camt: rupees(t.cgst), samt: rupees(t.sgst), csamt: 0 });

/** Interest at one of RS-GST's yearly rates on tax that was due on a day, to the day the return is due. */
function interestAt(
	rate: 'interest_wrong_itc' | 'interest_late_payment',
	owed: readonly { dueOn: string; tax: TaxHeads }[],
	returnDueOn: string,
	law: readonly TaxRuleEntry[],
): { interest: TaxHeads; bills: number; uncovered: number } {
	const rates = law.filter((entry) => entry.key === rate);
	const interest = zero();
	let bills = 0;
	let uncovered = 0;
	for (const { dueOn, tax } of owed) {
		const start = dayAfter(dueOn);
		if (returnDueOn < start) continue;
		bills += 1;
		let covered = 0;
		for (let day = start; day <= returnDueOn;) {
			const entry = entriesInForce(rates, day)[0];
			const until = entry?.to && entry.to < returnDueOn ? entry.to : returnDueOn;
			if (entry) {
				const days = daysBetween(day, until) + 1;
				covered += days;
				for (const head of HEADS)
					interest[head] += Math.round((tax[head] * entry.ratePercent * days) / (100 * 365));
				day = dayAfter(until);
			} else day = dayAfter(day);
		}
		if (covered < daysBetween(start, returnDueOn) + 1) uncovered += 1;
	}
	return { interest, bills, uncovered };
}

/**
 * Audit V-04 (s.50(3), rule 37): the interest suggested in table 5.1 on credit rule 37 takes back: each bill's reversed
 * tax, head by head, at RS-GST's `interest_wrong_itc` rate (per cent a year, of 365 days) for each day from the day
 * after its unpaid limit to the return's due date, a rate change inside the period splitting it; to the paisa. The
 * whole reversal counts: whether the credit was used (rule 88B) is the CA's point, and the accountant may change the
 * figure with a reason. `uncovered` counts reversals with days no entry covers.
 */
export const rule37Interest = (
	reversals: readonly Rule37Reversal[],
	returnDueOn: string,
	law: readonly TaxRuleEntry[],
): ReturnType<typeof interestAt> => interestAt('interest_wrong_itc', reversals, returnDueOn, law);

/** The tax of a paper entered after the return of its own period was closed, with the day it was due by that return. */
export interface LateTax {
	/** Null when no due day is known for the paper's own period (RS-DUE). */
	dueOn: string | null;
	tax: TaxHeads;
}

/**
 * s.50(1): interest on tax paid with a later return than its own, at RS-GST's `interest_late_payment` rate, from the day
 * after its own return's due day to this return's. On the whole tax: rule 88B lets only a return filed late for the
 * supply's own period count the part paid in cash.
 */
const lateTaxInterest = (
	late: readonly LateTax[],
	returnDueOn: string,
	law: readonly TaxRuleEntry[],
): ReturnType<typeof interestAt> =>
	interestAt(
		'interest_late_payment',
		late.flatMap(({ dueOn, tax }) => (dueOn ? [{ dueOn, tax }] : [])),
		returnDueOn,
		law,
	);

/** One period's supplies with another file's added, or taken out (`sign`); `counted` are the rows that come or go. */
function joined(a: Outward, b: Outward, sign: 1 | -1, counted: Outward = b): Outward {
	const states = new Map(a.unregisteredInterState.map((row) => [row.pos, row]));
	for (const row of b.unregisteredInterState) {
		const { taxable, igst } = states.get(row.pos) ?? { taxable: 0, igst: 0 };
		states.set(row.pos, { pos: row.pos, taxable: taxable + sign * row.taxable, igst: igst + sign * row.igst });
	}
	return {
		taxable: {
			...add(a.taxable, b.taxable, sign),
			taxable: a.taxable.taxable + sign * b.taxable.taxable,
			records: a.taxable.records + sign * counted.taxable.records,
		},
		zeroRated: {
			taxable: a.zeroRated.taxable + sign * b.zeroRated.taxable,
			igst: a.zeroRated.igst + sign * b.zeroRated.igst,
			records: a.zeroRated.records + sign * counted.zeroRated.records,
		},
		unregisteredInterState: [...states.values()]
			.filter((row) => row.taxable !== 0 || row.igst !== 0)
			.sort((one, other) => one.pos.localeCompare(other.pos)),
	};
}

/** The period's supplies: its GSTR-1's, with those another file of the GSTIN lists, less those another return pays. */
function outwardOf({ gstr1Portal, outwardToo, outwardElsewhere }: Gstr3bInput): Outward {
	const listed = outwardFromGstr1(gstr1Portal);
	const all = outwardToo ? joined(listed, outwardFromGstr1(outwardToo), 1) : listed;
	if (!outwardElsewhere) return all;
	// Small sales share a row of table 7 with others of their State and rate, so taking one out leaves the row.
	const numbered = outwardFromGstr1({ ...outwardElsewhere, b2cs: [] });
	return joined(all, outwardFromGstr1(outwardElsewhere), -1, numbered);
}

/** GSTR-3B for a GSTIN and month: its tables, what stops approval, the set-off and the file for the portal. */
export function gstr3b(input: Gstr3bInput): Gstr3bResult {
	const outward = outwardOf(input);
	const rcmTaxable = input.selfInvoices.reduce((sum, s) => sum + s.taxable, 0);
	const rcm = add(
		input.selfInvoices.reduce((sum, s) => add(sum, s), zero()),
		adjusted(input.adjustments, '3.1d'),
	);
	const imported = input.selfInvoices.filter((s) => s.importOfServices).reduce((sum, s) => add(sum, s), zero());
	const adjusted4A = adjusted(input.adjustments, '4A');
	// Audit C-16: credit claimed again, by the books (rule 37) and by hand: in 4(A)(5), and shown in 4(D)(1).
	const reclaimedByHand = adjusted(input.adjustments, '4D1');
	const reclaimed = add(input.reclaimed, reclaimedByHand);
	// Tax that is never credit is claimed and taken back in one return, so it changes no credit. A note on a bill an
	// earlier return showed lowers both rows only as far as 4(B)(1) has something to lower: it is never below nil.
	const takenOut = add(input.reversedInBooks, input.blockedReverseCharge ?? zero());
	const never = input.blockedOnBills ?? zero();
	const blocked = eachHead((head) => Math.max(never[head], 0 - Math.max(0, takenOut[head])));
	// Audit V-04: 4(A)(5) is never below nil; a head where 2B's credit notes beat its invoices goes to 4(B)(2).
	const otherIn = add(add(add(input.itc2b, blocked), reclaimed), adjusted4A);
	const itcOther = nilFloor(otherIn);
	const isd = input.isdCredit ?? zero();
	const available = add(add(itcOther, rcm), isd);
	// Audit C-16: each reversal goes to its ground's row of table 4(B), by the return period's own rules.
	const problems: Gstr3bResult['problems'] = [];
	const rows = new Map(reversalGrounds(input.month, input.returnRules ?? []).map((g) => [g.code, g.row]));
	const reversals4B = [
		{ ground: REVERSAL_IN_BOOKS, tax: add(takenOut, blocked), row: 1 },
		{ ground: REVERSAL_RULE_37, tax: input.rule37, row: MAY_COME_BACK },
		{ ground: REVERSAL_MISTAKE, tax: input.changed ?? zero(), row: MAY_COME_BACK },
		...input.adjustments
			.filter((a) => a.table === '4B')
			.map((a) => ({ ground: a.reversal ?? null, tax: a as TaxHeads, row: 1 })),
	];
	let reversedRules = zero();
	let reversedOther = add(itcOther, otherIn, -1);
	for (const { ground, tax, row } of reversals4B) {
		if (HEADS.every((head) => !tax[head])) continue;
		const at = ground === null ? undefined : rows.get(ground);
		if (input.returnRules && at === undefined)
			problems.push({
				table: '4B',
				problem: ground === null ? 'reversal_ground_missing' : 'reversal_row_missing',
				document: ground ?? '',
			});
		if ((at ?? row) === MAY_COME_BACK) reversedOther = add(reversedOther, tax);
		else reversedRules = add(reversedRules, tax);
	}
	const reversed = add(reversedRules, reversedOther);
	const net = add(available, reversed, -1);
	const restricted = input.restricted ?? zero();
	const inward = input.inward ?? { gst: { inter: 0, intra: 0 }, nonGst: { inter: 0, intra: 0 } };
	// Audit V-04, table 5.1: interest suggested on rule 37's reversals and on tax paid with a later return than its own,
	// with the accountant's change; paid in cash.
	const reversals = input.rule37Reversals ?? [];
	const lateTax = input.lateTax ?? [];
	const dueOn = input.interest?.returnDueOn ?? null;
	const suggested =
		input.interest && dueOn
			? [
					rule37Interest(reversals, dueOn, input.interest.law),
					lateTaxInterest(lateTax, dueOn, input.interest.law),
				]
			: [];
	const interestRows = suggested.reduce((sum, { bills }) => sum + bills, 0);
	const uncovered = suggested.reduce((sum, one) => sum + one.uncovered, 0);
	const interest = nilFloor(
		add(
			suggested.reduce((sum, one) => add(sum, one.interest), zero()),
			adjusted(input.adjustments, '5.1'),
		),
	);

	// Audit 2 C-14: a table whose credit notes beat its supplies shows nil, as the portal can't take less; what it went
	// below nil, with what earlier months carried, is carried on to lower the next month's tax on the same head.
	const ownA: TaxHeads = { igst: outward.taxable.igst, cgst: outward.taxable.cgst, sgst: outward.taxable.sgst };
	const ownB: TaxHeads = { igst: outward.zeroRated.igst, cgst: 0, sgst: 0 };
	const shownA = nilFloor(ownA);
	const shownB = nilFloor(ownB);
	const owed = add(add(shownA, shownB), input.negativeIn ?? zero(), -1);
	const outputTax = nilFloor(owed);
	const negativeCarried = add(add(add(shownA, ownA, -1), add(shownB, ownB, -1)), add(outputTax, owed, -1));
	// Credit that went below nothing (more taken back than claimed) is paid like tax.
	const takenBack = nilFloor(add(zero(), net, -1));
	const liability = add(outputTax, takenBack);
	const credit = add(
		{ igst: Math.max(0, net.igst), cgst: Math.max(0, net.cgst), sgst: Math.max(0, net.sgst) },
		input.carriedIn ?? zero(),
	);
	const result = setOff(liability, credit);

	if (input.opening === 'unanswered')
		problems.push({ table: '4A', problem: 'opening_credit_unanswered', document: input.month });
	if (input.opening === 'filed_elsewhere')
		problems.push({ table: '4A', problem: 'opening_filed_elsewhere', document: input.month });
	if (input.earlierWithoutFigures)
		problems.push({ table: '4A', problem: 'earlier_figures_missing', document: input.earlierWithoutFigures });
	if (!input.twoBImported) problems.push({ table: '4A', problem: 'gstr2b_missing', document: input.month });
	if (input.acceptedNotInBooks > 0)
		problems.push({ table: '4A', problem: 'accepted_not_in_books', document: String(input.acceptedNotInBooks) });
	if (input.notesAsked)
		problems.push({ table: '4A', problem: 'supplier_note_without_bill', document: String(input.notesAsked) });
	if (HEADS.some((head) => adjusted4A[head] > 0))
		problems.push({ table: '4A', problem: 'credit_over_2b', document: '' });
	for (const a of input.adjustments) {
		if (!a.reason.trim()) problems.push({ table: a.table, problem: 'adjustment_reason', document: '' });
		// Only what went to 4(B)(2) can be claimed again.
		if (a.table === '4D1' && input.returnRules && rows.get(a.reversal ?? '') !== MAY_COME_BACK)
			problems.push({ table: '4D1', problem: 'reclaim_ground', document: '' });
	}
	const stillToReclaim = input.toReclaim && add(add(input.toReclaim, reversedOther), input.reclaimed, -1);
	if (stillToReclaim && HEADS.some((head) => reclaimedByHand[head] > Math.max(0, stillToReclaim[head])))
		problems.push({ table: '4D1', problem: 'reclaim_over_reversed', document: '' });
	if (
		input.interest &&
		((!dueOn && (reversals.length > 0 || lateTax.length > 0)) || lateTax.some((late) => !late.dueOn))
	)
		problems.push({ table: '5.1', problem: 'interest_due_date_missing', document: input.month });
	if (uncovered) problems.push({ table: '5.1', problem: 'interest_rate_missing', document: String(uncovered) });

	const summary: Gstr3bResult['summary'] = [
		{
			table: '3.1a',
			records: outward.taxable.records,
			taxable: rupees(Math.max(0, outward.taxable.taxable)),
			tax: rupees(total(shownA)),
		},
		{
			table: '3.1b',
			records: outward.zeroRated.records,
			taxable: rupees(Math.max(0, outward.zeroRated.taxable)),
			tax: rupees(shownB.igst),
		},
		{ table: '3.1d', records: input.selfInvoices.length, taxable: rupees(rcmTaxable), tax: rupees(total(rcm)) },
		{ table: '4A', records: 0, taxable: 0, tax: rupees(total(available)) },
		{ table: '4B', records: 0, taxable: 0, tax: rupees(total(reversed)) },
		{ table: '4B1', records: 0, taxable: 0, tax: rupees(total(reversedRules)) },
		{ table: '4B2', records: 0, taxable: 0, tax: rupees(total(reversedOther)) },
		{ table: '4C', records: 0, taxable: 0, tax: rupees(total(net)) },
		{ table: '4D1', records: 0, taxable: 0, tax: rupees(total(reclaimed)) },
		{ table: '4D2', records: 0, taxable: 0, tax: rupees(total(restricted)) },
		{
			table: '5',
			records: 0,
			taxable: rupees(inward.gst.inter + inward.gst.intra + inward.nonGst.inter + inward.nonGst.intra),
			tax: 0,
		},
		{ table: '5.1', records: interestRows, taxable: 0, tax: rupees(total(interest)) },
		{ table: '6', records: 0, taxable: 0, tax: rupees(total(result.cash) + total(rcm) + total(interest)) },
	];

	const [year, month] = input.month.split('-');
	const portal = {
		gstin: input.gstin,
		ret_period: `${month}${year}`,
		sup_details: {
			osup_det: { txval: rupees(Math.max(0, outward.taxable.taxable)), ...amt(shownA) },
			osup_zero: { txval: rupees(Math.max(0, outward.zeroRated.taxable)), iamt: rupees(shownB.igst), csamt: 0 },
			osup_nil_exmp: { txval: 0 },
			isup_rev: { txval: rupees(rcmTaxable), ...amt(rcm) },
			osup_nongst: { txval: 0 },
		},
		inter_sup: {
			unreg_details: outward.unregisteredInterState
				.filter((row) => row.taxable > 0 || row.igst > 0)
				.map((row) => ({
					pos: row.pos,
					txval: rupees(Math.max(0, row.taxable)),
					iamt: rupees(Math.max(0, row.igst)),
				})),
			comp_details: [],
			uin_details: [],
		},
		itc_elg: {
			itc_avl: [
				{ ty: 'IMPG', ...amt(zero()) },
				{ ty: 'IMPS', ...amt(imported) },
				{ ty: 'ISRC', ...amt(add(rcm, imported, -1)) },
				{ ty: 'ISD', ...amt(isd) },
				{ ty: 'OTH', ...amt(itcOther) },
			],
			itc_rev: [
				{ ty: 'RUL', ...amt(reversedRules) },
				{ ty: 'OTH', ...amt(reversedOther) },
			],
			itc_net: amt(net),
			itc_inelg: [
				// 4(D)(1): what 4(A)(5) claims again; 4(D)(2): what the period's 2B marks as not available.
				{ ty: 'RUL', ...amt(reclaimed) },
				{ ty: 'OTH', ...amt(restricted) },
			],
		},
		inward_sup: {
			isup_details: [
				{ ty: 'GST', inter: rupees(inward.gst.inter), intra: rupees(inward.gst.intra) },
				{ ty: 'NONGST', inter: rupees(inward.nonGst.inter), intra: rupees(inward.nonGst.intra) },
			],
		},
		intr_ltfee: { intr_details: amt(interest) },
	};
	return {
		summary,
		problems,
		setOff: { ...result, negativeCarried, interest, takenBack },
		reverseChargeCash: rcm,
		portal,
	};
}

/**
 * The postings that take input credit back in the books, and their undoing: goods lost, stolen, destroyed or written
 * off (s.17(5)(h)), from stock adjustments, a year-end count's differences (whose input tax is a voucher of its own, in
 * the first open GST month) and written-off returned pieces.
 *
 * A bill cancelled is not among them, nor credit written off as time-barred: the return gives back what a filed return
 * claimed on the bill, not what the books took (`settleDocument`).
 */
export const ITC_REVERSAL_SOURCES: readonly VoucherSourceType[] = [
	'stockAdjustment',
	'purchaseItcReversal',
	'creditNoteInputTax',
	'creditNoteInputTaxCancel',
	'debitNoteInputTax',
];

interface VoucherLike {
	source?: { type: string } | null;
	lines: readonly { ledgerId: string; locationId: string; debitPaise: number; creditPaise: number }[];
}

/** 4B(1) from the books: input tax credited (less restored) by reversal postings at a GSTIN's locations. */
export function reversedInBooks(
	vouchers: readonly VoucherLike[],
	inputLedgers: Readonly<Record<keyof TaxHeads, string>>,
	locationIds: ReadonlySet<string>,
): TaxHeads {
	const reversed = zero();
	for (const voucher of vouchers) {
		if (!ITC_REVERSAL_SOURCES.some((type) => type === voucher.source?.type)) continue;
		for (const line of voucher.lines) {
			if (!locationIds.has(line.locationId)) continue;
			for (const head of HEADS)
				if (line.ledgerId === inputLedgers[head]) reversed[head] += line.creditPaise - line.debitPaise;
		}
	}
	return reversed;
}

/** A posting row by role (paise), as the books' posting rules write them. */
export interface GstPostingRow {
	role: string;
	debitPaise?: number;
	creditPaise?: number;
}

const OUTPUT_ROLE: Record<keyof TaxHeads, string> = { igst: 'output_igst', cgst: 'output_cgst', sgst: 'output_sgst' };

/** Audit V-04: the role and the ledger GST interest (table 5.1) is paid to, made the first time it is needed. */
export const GST_INTEREST_LEDGER = {
	role: 'gst_interest',
	name: 'Interest on GST',
	groupKey: 'indirect_expenses',
} as const;
const INPUT_ROLE: Record<keyof TaxHeads, string> = { igst: 'input_igst', cgst: 'input_cgst', sgst: 'input_sgst' };

/**
 * Q7 "Post the set-off": the set-off journal and the challan's payment.
 *
 * - Journal: output tax debited by the credit used against each head; input credit credited by the credit each head
 *   gave, reverse-charge credit first from Input GST (reverse charge), where self-invoices put it.
 * - Audit C-16: a head's liability beyond its output tax is credit taken back (`takenBack`): credit and cash pay the
 *   output tax first, and what they pay beyond it is debited to that head's input ledger, never to output tax, so the
 *   output ledgers come to nothing for the month and the input ledger is left holding just the credit taken back.
 * - Challan: output tax debited by the cash for each head, GST payable on reverse charge by its cash and table 5.1's
 *   interest (audit V-04) to the GST interest ledger; the bank is credited with `cashPaise` by the caller.
 */
export function setOffPostings(
	s: SetOff,
	reverseChargeCash: TaxHeads,
	deposited: TaxHeads | null = null,
): { journal: GstPostingRow[]; challan: GstPostingRow[]; cashPaise: number } {
	const against: TaxHeads = {
		igst: s.igstUsed.igst + s.cgstUsed.igst + s.sgstUsed.igst,
		cgst: s.igstUsed.cgst + s.cgstUsed.cgst,
		sgst: s.igstUsed.sgst + s.sgstUsed.sgst,
	};
	const from: TaxHeads = {
		igst: total(s.igstUsed),
		cgst: s.cgstUsed.cgst + s.cgstUsed.igst,
		sgst: s.sgstUsed.sgst + s.sgstUsed.igst,
	};
	let rcmCredit = 0;
	// What is still to pay of each head's output tax; past it, a payment settles credit taken back.
	const output = add(s.liability, s.takenBack ?? zero(), -1);
	const debits = (paid: TaxHeads): GstPostingRow[] =>
		HEADS.flatMap((head) => {
			const tax = Math.min(paid[head], output[head]);
			output[head] -= tax;
			return [
				{ role: OUTPUT_ROLE[head], debitPaise: tax },
				{ role: INPUT_ROLE[head], debitPaise: paid[head] - tax },
			];
		});
	const journal: GstPostingRow[] = debits(against);
	for (const head of HEADS) {
		const fromRcm = Math.min(from[head], Math.max(0, reverseChargeCash[head]));
		rcmCredit += fromRcm;
		journal.push({ role: INPUT_ROLE[head], creditPaise: from[head] - fromRcm });
	}
	journal.push({ role: 'input_gst_rcm', creditPaise: rcmCredit });
	// QRMP: the quarter's PMT-06 deposits pay each head's cash first, from the cash ledger; the challan pays the rest.
	const fromDeposits: TaxHeads = deposited
		? {
				igst: Math.min(s.cash.igst, deposited.igst),
				cgst: Math.min(s.cash.cgst, deposited.cgst),
				sgst: Math.min(s.cash.sgst, deposited.sgst),
			}
		: zero();
	journal.push(...debits(fromDeposits));
	journal.push({ role: 'gst_cash_ledger', creditPaise: total(fromDeposits) });
	const rcmCash = total(reverseChargeCash);
	// Audit V-04: table 5.1's interest is paid with the challan, into the interest ledger.
	const interestCash = total(s.interest ?? zero());
	const challan: GstPostingRow[] = [
		...debits(add(s.cash, fromDeposits, -1)),
		{ role: 'rcm_payable', debitPaise: rcmCash },
		{ role: GST_INTEREST_LEDGER.role, debitPaise: interestCash },
	];
	const nonZero = (row: GstPostingRow) => (row.debitPaise ?? 0) > 0 || (row.creditPaise ?? 0) > 0;
	return {
		journal: journal.filter(nonZero),
		challan: challan.filter(nonZero),
		cashPaise: total(s.cash) - total(fromDeposits) + rcmCash + interestCash,
	};
}

/**
 * Audit 2 C-14: whether a return's set-off posts nothing at all — no credit set against tax, no PMT-06 deposit used,
 * no cash and no reverse-charge tax to pay. Such a month is settled as it stands, with no voucher and nothing left open.
 */
export function setOffPostsNothing(s: SetOff & { reverseChargeCash: TaxHeads; deposited?: TaxHeads | null }): boolean {
	const posted = setOffPostings(s, s.reverseChargeCash, s.deposited ?? null);
	return !posted.journal.length && !posted.cashPaise;
}

/** 4A(4) from the books: input tax an ISD's posted distribution gave a GSTIN's locations (debits less credits). */
export function isdCreditInBooks(
	vouchers: readonly VoucherLike[],
	inputLedgers: Readonly<Record<keyof TaxHeads, string>>,
	locationIds: ReadonlySet<string>,
): TaxHeads {
	const credit = zero();
	for (const voucher of vouchers) {
		if (voucher.source?.type !== 'isdDistribution') continue;
		for (const line of voucher.lines) {
			if (!locationIds.has(line.locationId)) continue;
			for (const head of HEADS)
				if (line.ledgerId === inputLedgers[head]) credit[head] += line.debitPaise - line.creditPaise;
		}
	}
	return { igst: Math.max(0, credit.igst), cgst: Math.max(0, credit.cgst), sgst: Math.max(0, credit.sgst) };
}
