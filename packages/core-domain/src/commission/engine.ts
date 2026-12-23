import type {
	CommissionPayWhen,
	CommissionResult,
	CommissionRuleSetBody,
	CommissionRuleSetVersion,
	CommissionRuleTrace,
	CommissionSale,
	CommissionSaleLine,
} from '@saha-textile/contracts';

import { roundMoney } from '../pricing/money';
import { ruleGroupHolds } from '../rule-builder/conditions';
import { walkRuleTree } from '../rule-builder/walk';
import {
	COMMISSION_FIELD_TYPES,
	commissionBillFacts,
	commissionFactValue,
	lineDiscountPercent,
	type CommissionBillFacts,
} from './facts';
import { commissionPayDate, sharePaise } from './pay';

/**
 * The commission engine (Salesman and commission brief, picture c1). Pure: it works out a bill's commission line by
 * line on each line's taxable value, with the rule that decided each line and its pay date, then the bill's
 * adjustments ("at most ₹5,000 per bill"). Try it on a sale and the counter sale call the same function, so what staff
 * test is what salesmen earn.
 *
 * Never earning: GST (the taxable value is before GST), gift cards sold (money held for the buyer), pieces taken back
 * (a return takes commission back). If the set says so: pieces on a sale event, and pieces sold more than a set %
 * below MRP. Paying with a gift card or the wallet does not lower commission: the sale is still the sale.
 */

/** One step's piece of one line's commission. */
export interface CommissionPart {
	stepId: string;
	amountINR: number;
	trace: CommissionRuleTrace;
	/** Null when the part earns nothing (it has no pay date). */
	payDate: string | null;
}

export interface CommissionLineOutcome {
	lineId: string;
	taxableINR: number;
	leftOut: 'giftCard' | 'saleEvent' | 'discount' | null;
	amountINR: number;
	parts: CommissionPart[];
}

export interface CommissionAdjustTrace {
	adjustId: string;
	kind: 'maximum' | 'minimum' | 'roundDown';
	fromINR: number;
	toINR: number;
}

export interface CommissionNoResult {
	stepId: string;
	lineIds: string[];
	blockId: string;
}

export interface CommissionOutcome {
	status: 'worked' | 'noResult';
	totalINR: number;
	lines: CommissionLineOutcome[];
	adjustments: CommissionAdjustTrace[];
	noResult: CommissionNoResult[];
}

/** Why a line earns nothing whatever the rules say, or null when the rules decide. */
function leftOutOf(line: CommissionSaleLine, body: CommissionRuleSetBody): CommissionLineOutcome['leftOut'] {
	if (line.giftCard) return 'giftCard';
	if (body.leavesOut.saleEventPieces && line.onSaleEvent) return 'saleEvent';
	const limit = body.leavesOut.discountAbovePercent;
	if (limit !== null && lineDiscountPercent(line) > limit + 1e-9) return 'discount';
	return null;
}

const toPaise = (inr: number): number => Math.round(roundMoney(inr) * 100);

/** One result for a line: its amount and when it is paid, or null when a draft left it blank. */
function priced(
	result: CommissionResult,
	line: CommissionSaleLine,
): { amountINR: number; pay: CommissionPayWhen | null; percent: number | null; unit: number | null } | null {
	if (result.kind === 'nothing') return { amountINR: 0, pay: null, percent: null, unit: null };
	if (result.pay.after === 'days' && result.pay.days === null) return null;
	if (result.kind === 'percent') {
		if (result.percent === null) return null;
		return {
			amountINR: roundMoney((line.taxableINR * result.percent) / 100),
			pay: result.pay,
			percent: result.percent,
			unit: null,
		};
	}
	if (result.amount === null) return null;
	const amount = result.per === 'piece' ? result.amount * line.quantity : result.amount;
	return { amountINR: roundMoney(amount), pay: result.pay, percent: null, unit: result.amount };
}

/** Work out a bill's commission with one rule set body. */
export function evaluateCommission(body: CommissionRuleSetBody, sale: CommissionSale): CommissionOutcome {
	const bill: CommissionBillFacts = commissionBillFacts(sale);
	const noResult: CommissionNoResult[] = [];
	const lines: CommissionLineOutcome[] = sale.lines.map((line) => {
		const leftOut = leftOutOf(line, body);
		const base = { lineId: line.lineId, taxableINR: line.taxableINR, leftOut };
		if (leftOut) return { ...base, amountINR: 0, parts: [] };
		const window = line.returnWindowDays ?? sale.returnWindowDays;
		const read = (field: Parameters<typeof commissionFactValue>[0]) => commissionFactValue(field, sale, bill, line);
		const parts: CommissionPart[] = body.steps.map((step) => {
			const walked = walkRuleTree(
				step.node,
				{
					holds: (group) => ruleGroupHolds(group, { types: COMMISSION_FIELD_TYPES, read }),
					bandValue: (field) => read(field),
				},
				[step.id],
				step.id,
			);
			const trace: CommissionRuleTrace = {
				stepId: step.id,
				path: walked.path,
				band: walked.band,
				otherwise: walked.otherwise,
				result: walked.result?.kind ?? 'none',
				percent: null,
				unitAmountINR: null,
				delayDays: null,
			};
			const worked = walked.result ? priced(walked.result, line) : null;
			if (!worked) {
				noResult.push({ stepId: step.id, lineIds: [line.lineId], blockId: walked.emptyAt });
				return { stepId: step.id, amountINR: 0, trace, payDate: null };
			}
			return {
				stepId: step.id,
				amountINR: worked.amountINR,
				trace: {
					...trace,
					percent: worked.percent,
					unitAmountINR: worked.unit,
					delayDays: worked.pay?.after === 'days' ? (worked.pay.days as number) : null,
				},
				payDate: worked.pay ? commissionPayDate(sale.saleDate, worked.pay, window) : null,
			};
		});
		return { ...base, amountINR: roundMoney(parts.reduce((s, p) => s + p.amountINR, 0)), parts };
	});

	// Combine the lines: every line, or the highest line only (the earliest on a tie).
	if (body.combine === 'highest') {
		const top = lines.reduce<CommissionLineOutcome | null>(
			(best, line) => (best === null || line.amountINR > best.amountINR ? line : best),
			null,
		);
		for (const line of lines)
			if (line !== top) {
				line.amountINR = 0;
				line.parts = line.parts.map((p) => ({ ...p, amountINR: 0 }));
			}
	}

	const adjustments: CommissionAdjustTrace[] = [];
	const before = roundMoney(lines.reduce((s, l) => s + l.amountINR, 0));
	let total = before;
	for (const adjust of body.adjust) {
		const value = adjust.kind === 'roundDown' ? adjust.to : adjust.amount;
		if (value === null) {
			noResult.push({ stepId: 'adjust', lineIds: sale.lines.map((l) => l.lineId), blockId: adjust.id });
			continue;
		}
		const from = total;
		if (adjust.kind === 'maximum') total = Math.min(total, value);
		// A minimum only lifts a bill that earns something: a bill of gift cards still earns nothing.
		else if (adjust.kind === 'minimum') total = total > 0 ? Math.max(total, value) : total;
		else if (value > 0) total = Math.floor(toPaise(total) / toPaise(value)) * value;
		total = roundMoney(total);
		if (total !== from) adjustments.push({ adjustId: adjust.id, kind: adjust.kind, fromINR: from, toINR: total });
	}
	if (total !== before) spread(lines, toPaise(total));
	return {
		status: noResult.length > 0 ? 'noResult' : 'worked',
		totalINR: total,
		lines,
		adjustments,
		noResult,
	};
}

/** Shares the adjusted total over the parts that earn, by what each earned; every part keeps its pay date. */
function spread(lines: CommissionLineOutcome[], totalPaise: number): void {
	const parts = lines.flatMap((line) => line.parts.filter((p) => p.payDate !== null).map((p) => ({ line, p })));
	const shares = sharePaise(
		totalPaise,
		parts.map(({ p }) => toPaise(p.amountINR)),
	);
	parts.forEach(({ p }, i) => {
		p.amountINR = (shares[i] as number) / 100;
	});
	for (const line of lines) line.amountINR = roundMoney(line.parts.reduce((s, p) => s + p.amountINR, 0));
}

/** The version of a rule set in force on a day: the newest made active whose dates cover it; null when none does. */
export function commissionVersionOn(
	versions: readonly CommissionRuleSetVersion[],
	day: string,
): CommissionRuleSetVersion | null {
	return versions
		.filter((v) => commissionBodyInForce(v.body, day))
		.reduce<CommissionRuleSetVersion | null>(
			(best, v) => (best === null || v.version > best.version ? v : best),
			null,
		);
}

/** Whether a body's dates cover a day (Try it says when a sale falls outside them). */
export function commissionBodyInForce(body: Pick<CommissionRuleSetBody, 'inForce'>, day: string): boolean {
	return (
		(body.inForce.from === null || body.inForce.from <= day) && (body.inForce.to === null || day <= body.inForce.to)
	);
}
