import type { JournalLine, JournalVoucher, Ledger } from '@saha-textile/contracts';

import { BANK_CHARGE_SAC, taxHalves, taxIncluded } from '../bank/reconcile-rules';
import { roundMoney } from '../pricing/money';
import { rolesOf } from './roles';

/**
 * B6-ED3 (owner, 22 Dec 2026, brief "Refunds, fees and draft entries" round 6): "Edit keeps the tax lines the entry
 * already has and works them out again from its charge line at that day's GST rate (no tax typed by hand)". Pure: the
 * API works the tax lines out and refuses any other figure, and the voucher form shows the same figures as it is typed.
 *
 * A journal line keeps no link to the charge its tax is on, nor the rate it was worked out at, so the tie is read from
 * the entry's shape and never guessed: one set of tax lines (CGST and SGST, or IGST) on one side, and exactly one other
 * line on that side, its charge. Anything else is refused.
 *
 * B7-ED3T (owner, 22 Dec 2026, round 7): "Yes: typing the bank line's total works the charge and the tax back from it,
 * the way Reconcile drafted it". The bank (or cash) line is the one line on the other side, when there is exactly one;
 * its figure is the charge and the tax together. Either the charge or that total is typed, and the rest follows: from
 * the charge forward (the charge times the rate), from the total back with Reconcile's own split (`taxIncluded`, then
 * `taxHalves`, as `ruleEntryRows` drafts a bank's charge). Still no tax typed by hand.
 */

export type TaxHead = 'cgst' | 'sgst' | 'igst';

/** The GST head each tax role carries, input or output (roles are template data; these are the engine's names). */
const HEAD_OF_ROLE: Readonly<Record<string, TaxHead>> = {
	input_cgst: 'cgst',
	input_sgst: 'sgst',
	input_igst: 'igst',
	output_cgst: 'cgst',
	output_sgst: 'sgst',
	output_igst: 'igst',
};

/** The GST head a ledger carries by the role it plays, or null for any other ledger. */
export function taxHeadOf(ledger: Pick<Ledger, 'systemKey' | 'roles'> | undefined): TaxHead | null {
	for (const role of ledger ? rolesOf(ledger) : []) {
		const head = HEAD_OF_ROLE[role];
		if (head) return head;
	}
	return null;
}

/**
 * The service whose dated GST rate an entry's tax was worked out at, from what posted the entry: a bank line's charge
 * (Reconcile's bank-charges draft takes the rate RS-HSN-RATES gives a bank's charges, SAC heading 9971, on the line's
 * day). Every other source took its tax as a figure (a payout file's GST, a supplier's bill, a rate a person picked, a
 * credit note's items) that the books don't keep, so its tax lines can't be worked out again: null.
 */
export function taxRatedService(source: JournalVoucher['source']): string | null {
	return source?.type === 'bankLine' ? BANK_CHARGE_SAC : null;
}

type Line = Pick<JournalLine, 'ledgerId' | 'locationId' | 'debitPaise' | 'creditPaise'>;

/** B7-ED3T: the figure an edit's tax lines are worked from: the charge line, or the bank (or cash) line's total. */
export type EditTaxFrom = 'charge' | 'total';

/**
 * Why an entry's tax lines can't be worked out on an edit: its tax came as a figure, not from a rate; tax lines were
 * added, taken out or moved to another ledger; they can't be tied to one charge line; no rate is in force that day.
 */
export type EditTaxRefusal = 'tax_not_worked_out' | 'tax_lines_changed' | 'tax_lines_untied' | 'tax_rate_unknown';

/** A tax line as worked out: its place in the lines given, its head, and the figures it must carry. */
export interface WorkedTaxLine extends Line {
	index: number;
	head: TaxHead;
}

export interface EditTaxPlan {
	/** The charge line's place in the lines given. */
	charge: number;
	/** The side the charge and its tax lines sit on; the total line sits on the other. */
	side: 'debit' | 'credit';
	/** B7-ED3T: what the charge line carries: as given when worked from it, worked back from the total otherwise. */
	chargePaise: number;
	/** B7-ED3T: the total line's place in the lines given (the one line on the other side), or null when there is none. */
	total: number | null;
	/** B7-ED3T: the charge and its tax together, what the total line carries. */
	totalPaise: number;
	/** B7-ED3T: the figure the plan was worked from (the charge when there is no total line to work from). */
	from: EditTaxFrom;
	ratePercent: number;
	/** The tax lines, in the order of the lines given. */
	lines: WorkedTaxLine[];
}

export interface EditTaxInput {
	/** The version being edited, as posted. */
	previous: readonly Line[];
	/** The edit's lines as sent (in the form: as typed, the tax lines as they were). */
	lines: readonly Line[];
	ledgers: readonly Pick<Ledger, 'id' | 'systemKey' | 'roles'>[];
	/** Whether the entry's tax is worked out from a rate (`taxRatedService`), and that rate on the edit's day. */
	rated: boolean;
	ratePercent: number | null;
	/** B7-ED3T: the figure being changed, so the one to work from (the form: the one typed last). Default: the charge. */
	from?: EditTaxFrom;
}

export interface EditTaxResult {
	plan: EditTaxPlan | null;
	refusal: EditTaxRefusal | null;
}

type Side = 'debit' | 'credit';
interface TaxAt {
	line: Line;
	index: number;
	head: TaxHead;
}

const onSide = (line: Line, side: Side) => (side === 'debit' ? line.debitPaise : line.creditPaise);

/** The side every tax line of the entry sits on, when it is one side and one set of heads; otherwise null. */
function taxSide(taxes: readonly TaxAt[]): Side | null {
	const side: Side = (taxes[0] as TaxAt).line.debitPaise > 0 ? 'debit' : 'credit';
	const other: Side = side === 'debit' ? 'credit' : 'debit';
	if (taxes.some((t) => !onSide(t.line, side) || onSide(t.line, other))) return null;
	const heads = taxes
		.map((t) => t.head)
		.sort()
		.join(' ');
	return heads === 'cgst sgst' || heads === 'igst' ? side : null;
}

/** The one line besides the tax lines on their side, its charge; null when there is none or more than one. */
function chargeOf(lines: readonly Line[], side: Side, isTax: (line: Line) => boolean): number | null {
	const charges = lines.flatMap((line, index) => (!isTax(line) && onSide(line, side) > 0 ? [index] : []));
	return charges.length === 1 ? (charges[0] as number) : null;
}

/** B7-ED3T: the one line on the side across from the tax, the bank (or cash) line; null when there is none or more. */
function totalOf(lines: readonly Line[], side: Side): number | null {
	const across: Side = side === 'debit' ? 'credit' : 'debit';
	const totals = lines.flatMap((line, index) => (onSide(line, across) > 0 ? [index] : []));
	return totals.length === 1 ? (totals[0] as number) : null;
}

/**
 * B6-ED3: the tax lines of an edit, worked out from its charge line at the rate in force on the edit's day, with the
 * split the entry already has (CGST and SGST, or IGST; never a State decided here), each at the charge line's location.
 * The tax is the charge times the rate, rounded to the paisa half up (the money rule). When nothing it hangs on changed
 * (the same charge, and a rate the posted tax still fits as worked out from what was paid), the figures stay as posted:
 * Reconcile took them out of what the bank took, which can differ from the charge times the rate by a paisa.
 *
 * B7-ED3T: worked `from` the total instead, the charge and the tax come back out of the total line's figure exactly as
 * Reconcile drafts a bank's charge (₹10.00 at 18% = ₹8.47 + CGST ₹0.76 + SGST ₹0.77; IGST takes the tax whole), and
 * the figures stay as posted while the total and the rate stay as they were. With no single total line, the charge.
 *
 * Worked out on every edit and kept as posted: a version keeps its tax as worked out on its day, and a later change
 * to the rate data changes only versions made after it.
 */
export function editTaxLines(input: EditTaxInput): EditTaxResult {
	const byId = new Map(input.ledgers.map((ledger) => [ledger.id, ledger]));
	const headOf = (line: Line) => taxHeadOf(byId.get(line.ledgerId));
	const taxes = (lines: readonly Line[]): TaxAt[] =>
		lines.flatMap((line, index) => {
			const head = headOf(line);
			return head ? [{ line, index, head }] : [];
		});
	const before = taxes(input.previous);
	// No tax lines: nothing to work out (a tax ledger typed in by hand is refused as a system ledger).
	if (!before.length) return { plan: null, refusal: null };
	if (!input.rated) return { plan: null, refusal: 'tax_not_worked_out' };
	const after = taxes(input.lines);
	const ledgersOf = (list: readonly TaxAt[]) =>
		list
			.map((t) => t.line.ledgerId)
			.sort()
			.join(' ');
	if (ledgersOf(before) !== ledgersOf(after)) return { plan: null, refusal: 'tax_lines_changed' };
	const side = taxSide(before);
	const isTax = (line: Line) => headOf(line) !== null;
	const wasCharge = side ? chargeOf(input.previous, side, isTax) : null;
	const charge = side ? chargeOf(input.lines, side, isTax) : null;
	if (!side || wasCharge === null || charge === null) return { plan: null, refusal: 'tax_lines_untied' };
	if (input.ratePercent === null) return { plan: null, refusal: 'tax_rate_unknown' };
	const rate = input.ratePercent;
	const chargeLine = input.lines[charge] as Line;
	const across: Side = side === 'debit' ? 'credit' : 'debit';
	const total = totalOf(input.lines, side);
	const totalLine = total === null ? null : (input.lines[total] as Line);
	// Worked from the total only when asked and there is one total line; otherwise from the charge.
	const byTotal = input.from === 'total' ? totalLine : null;
	const postedCharge = onSide(input.previous[wasCharge] as Line, side);
	const postedTax = before.reduce((sum, t) => sum + onSide(t.line, side), 0);
	// The figure worked from, as given and as posted (a total line the posted version did not have was never posted).
	const wasTotal = totalOf(input.previous, side);
	const given = byTotal ? onSide(byTotal, across) : onSide(chargeLine, side);
	const postedTotal = wasTotal === null ? null : onSide(input.previous[wasTotal] as Line, across);
	const posted = byTotal ? postedTotal : postedCharge;
	const keep = given === posted && taxIncluded(postedCharge + postedTax, rate).taxable === postedCharge;
	const worked = byTotal ? taxIncluded(given, rate) : { taxable: given, tax: roundMoney((given * rate) / 100, 0) };
	const chargePaise = keep ? postedCharge : worked.taxable;
	const tax = keep ? postedTax : worked.tax;
	const halves = taxHalves(tax);
	const figure = (t: TaxAt): number => {
		if (keep) return onSide((before.find((b) => b.line.ledgerId === t.line.ledgerId) as TaxAt).line, side);
		return t.head === 'igst' ? tax : halves[t.head];
	};
	return {
		plan: {
			charge,
			side,
			chargePaise,
			total,
			totalPaise: chargePaise + tax,
			from: byTotal ? 'total' : 'charge',
			ratePercent: rate,
			lines: after.map((t) => {
				const paise = figure(t);
				return {
					index: t.index,
					head: t.head,
					ledgerId: t.line.ledgerId,
					locationId: chargeLine.locationId,
					debitPaise: side === 'debit' ? paise : 0,
					creditPaise: side === 'credit' ? paise : 0,
				};
			}),
		},
		refusal: null,
	};
}

/**
 * Whether the lines sent carry each tax line exactly as worked out (ledger, location and figures), and the charge line
 * the charge as worked out (B7-ED3T: worked back from the total, it is not the figure typed).
 */
export function taxLinesMatch(lines: readonly Line[], plan: EditTaxPlan): boolean {
	const charge = lines[plan.charge];
	return (
		!!charge &&
		onSide(charge, plan.side) === plan.chargePaise &&
		plan.lines.every((worked) => {
			const sent = lines[worked.index];
			return (
				!!sent &&
				sent.ledgerId === worked.ledgerId &&
				sent.locationId === worked.locationId &&
				sent.debitPaise === worked.debitPaise &&
				sent.creditPaise === worked.creditPaise
			);
		})
	);
}

/** Why the API refuses an edit's tax lines: they can't be worked out, or the lines sent carry other figures. */
export type EditTaxCheckRefusal = EditTaxRefusal | 'tax_lines_differ';

/**
 * B7-ED3T: the API's check of an edit's tax lines. The lines sent may carry either shape: worked forward from the charge
 * line, or worked back from the bank (or cash) line's total; whichever of the two they carry is the plan, and anything
 * else is refused (`tax_lines_differ`). A total the charge was typed for follows forward and works back to the same
 * figures (the charge plus its tax, split back, gives that charge again), so the form's two ways meet the same check.
 */
export function checkEditTax(input: Omit<EditTaxInput, 'from'>): {
	plan: EditTaxPlan | null;
	refusal: EditTaxCheckRefusal | null;
} {
	const fromCharge = editTaxLines(input);
	if (!fromCharge.plan) return fromCharge;
	const fromTotal = fromCharge.plan.total === null ? null : editTaxLines({ ...input, from: 'total' }).plan;
	const plan = [fromCharge.plan, fromTotal].find((p) => !!p && taxLinesMatch(input.lines, p));
	return plan ? { plan, refusal: null } : { plan: null, refusal: 'tax_lines_differ' };
}
