import { describe, expect, it } from 'vitest';

import { commissionPlainWords, ruleRupees } from './plain-words';

import type {
	CommissionCondition,
	CommissionConditionField,
	CommissionNode,
	CommissionResult,
	CommissionRuleSetBody,
	RuleOperator,
} from '@saha-textile/contracts';

/** A commission rule set read back in plain words: the words' keys with what is put in them, in the lines' order. */

const t = (key: string, params: Record<string, string> = {}) => {
	const inside = Object.entries(params).map(([name, value]) => `${name}=${value}`);
	return inside.length ? `${key}(${inside.join(', ')})` : key;
};
const names: Record<string, string> = { cat_silk: 'Silk', cat_cotton: 'Cotton', loc_1: 'Test shop' };
const labelOf = (_field: CommissionConditionField, value: string) => names[value] ?? value;
const day = (iso: string) => `on ${iso}`;

const SALE_MONTH = { after: 'saleMonth' } as const;
const result = (value: CommissionResult): CommissionNode => ({ kind: 'result', id: 'r', result: value });
const percent = (rate: number | null, days?: number | null) =>
	result({ kind: 'percent', percent: rate, pay: days === undefined ? SALE_MONTH : { after: 'days', days } });
const nothing = result({ kind: 'nothing' });
const is = (
	field: CommissionConditionField | null,
	op: RuleOperator | null,
	value: CommissionCondition['value'],
): CommissionCondition => ({ kind: 'condition', id: 'c', field, op, value });
const when = (join: 'all' | 'any', ...items: (CommissionCondition | ReturnType<typeof group>)[]) => group(join, items);
function group(join: 'all' | 'any', items: unknown[]) {
	return { kind: 'group' as const, id: 'g', join, items: items as CommissionCondition[] };
}
const choose = (condition: ReturnType<typeof group>, then: CommissionNode | null, otherwise: CommissionNode | null) =>
	({ kind: 'if', id: 'i', when: condition, then, otherwise }) as CommissionNode;

const body = (nodes: (CommissionNode | null)[], over: Partial<CommissionRuleSetBody> = {}) =>
	({
		steps: nodes.map((node, i) => ({ id: `s${i}`, scope: 'eachLine', node })),
		combine: 'sum',
		adjust: [],
		leavesOut: { saleEventPieces: false, discountAbovePercent: null },
		inForce: { from: null, to: null },
		...over,
	}) as unknown as CommissionRuleSetBody;
const words = (of: CommissionRuleSetBody) => commissionPlainWords(of, t, labelOf, day);
/** The words of one step, without the opening line and the closing ones. */
const step = (node: CommissionNode | null) => words(body([node]))[1];

describe('what a step earns, in words', () => {
	it.each([
		['a rate paid with the sale’s month', percent(2.5), '2.5%, scm_w_pay_sale_month'],
		['a rate paid later', percent(2.5, 90), '2.5%, scm_w_pay_days(days=90)'],
		['a rate still to be typed, and its days', percent(null, null), '…%, scm_w_pay_days(days=…)'],
		[
			'an amount a line',
			result({ kind: 'amount', amount: 10_000, per: 'line', pay: SALE_MONTH }),
			'scm_w_amount_line(amount=₹10,000, pay=scm_w_pay_sale_month)',
		],
		[
			'an amount a piece, still to be typed',
			result({ kind: 'amount', amount: null, per: 'piece', pay: SALE_MONTH }),
			'scm_w_amount_piece(amount=₹…, pay=scm_w_pay_sale_month)',
		],
		['nothing', nothing, 'scm_w_nothing'],
		['no block yet', null, 'scm_w_no_block'],
	])('%s', (_name, node, said) => {
		expect(step(node)).toBe(`scm_w_step_line(words=${said})`);
	});

	it('writes rupees with English digits and Indian commas', () => {
		expect([ruleRupees(1_250_000), ruleRupees(2500.5)]).toEqual(['₹12,50,000', '₹2,500.5']);
	});
});

describe('bands, in words', () => {
	const band = (from: number | null, to: number | null, then: CommissionNode | null = percent(1)) => ({
		id: 'b',
		from,
		to,
		then,
	});
	const bands = (field: string | null, list: ReturnType<typeof band>[], otherwise: CommissionNode | null = null) =>
		step({ kind: 'bands', id: 'n', field, bands: list, otherwise } as CommissionNode);
	const paid = '1%, scm_w_pay_sale_month';

	it('are under, between and above, in the field’s own unit, with what every other line earns', () => {
		expect(bands('line.taxableValue', [band(0, 1_000), band(1_000, 5_000), band(5_000, null)], nothing)).toBe(
			'scm_w_step_line(words=scm_w_bands(field=scm_f_line_taxableValue, bands=' +
				`scm_w_band_under(to=₹1,000) ${paid}; scm_w_band_between(from=₹1,000, to=₹5,000) ${paid}; ` +
				`scm_w_band_above(from=₹5,000) ${paid}); scm_w_else(otherwise=scm_w_nothing))`,
		);
		expect(bands('line.discountPercent', [band(10, null, null)])).toContain(
			'scm_w_band_above(from=10%) scm_w_no_block',
		);
	});

	it('say what is still to be chosen: the field, and where a band starts', () => {
		expect(bands(null, [band(null, null), band(2, 4)])).toBe(
			'scm_w_step_line(words=scm_w_bands(field=…, bands=' +
				`scm_w_band_above(from=…) ${paid}; scm_w_band_between(from=2, to=4) ${paid}))`,
		);
	});
});

describe('an If, in words', () => {
	const ask = (condition: ReturnType<typeof group>) => {
		const [, first] = words(body([choose(condition, percent(1), null)]));
		return first?.replace('scm_w_if_line(when=', '').replace(', then=1%, scm_w_pay_sale_month)', '');
	};

	it.each([
		['picked names', is('line.category', 'isAnyOf' as RuleOperator, ['cat_silk', 'cat_cotton']), 'Silk, Cotton'],
		['one picked name', is('bill.store', 'is' as RuleOperator, 'loc_1'), 'Test shop'],
		['yes', is('line.discounted', 'is' as RuleOperator, true), 'yes'],
		['no', is('line.discounted', 'is' as RuleOperator, false), 'no'],
		['rupees', is('bill.value', 'moreThan' as RuleOperator, 10_000), '₹10,000'],
		['a share', is('line.discountPercent', 'moreThan' as RuleOperator, 20), '20%'],
		['a count', is('line.quantity', 'moreThan' as RuleOperator, 3), '3'],
		['two rupee ends', is('bill.value', 'between' as RuleOperator, [1_000, 2_000]), '₹1,000 ship_and_word ₹2,000'],
		[
			'two days',
			is('month.saleDate', 'between' as RuleOperator, ['2026-10-01', '2026-10-31']),
			'2026-10-01 ship_and_word 2026-10-31',
		],
	])('%s', (_name, condition, value) => {
		expect(ask(when('all', condition))).toBe(
			`scm_f_${String(condition.field).replace('.', '_')} ship_op_${condition.op} ${value}`,
		);
	});

	it('leaves dots for a field, a comparison or a value still to be chosen', () => {
		expect(ask(when('all', is(null, null, null)))).toBe('… … …');
		expect(ask(when('all', is('bill.value', null, null)))).toBe('scm_f_bill_value … …');
	});

	it('brackets a group inside a group only when it holds more than one condition', () => {
		const silk = is('line.discounted', 'is' as RuleOperator, true);
		const big = is('line.quantity', 'moreThan' as RuleOperator, 3);
		const s = 'scm_f_line_discounted ship_op_is yes';
		const b = 'scm_f_line_quantity ship_op_moreThan 3';
		expect(ask(when('any', silk, when('all', silk, big)))).toBe(`${s} ship_or (${s} ship_and ${b})`);
		expect(ask(when('any', silk, when('all', big)))).toBe(`${s} ship_or ${b}`);
	});

	it('reads as two lines when a step opens with it, and inside another block in one', () => {
		const condition = when('all', is('line.discounted', 'is' as RuleOperator, true));
		const s = 'scm_f_line_discounted ship_op_is yes';
		expect(words(body([choose(condition, nothing, choose(condition, nothing, null))])).slice(1, 3)).toEqual([
			`scm_w_if_line(when=${s}, then=scm_w_nothing)`,
			`scm_w_otherwise_line(otherwise=scm_w_if(when=${s}, then=scm_w_nothing, otherwise=scm_w_no_block))`,
		]);
	});
});

describe('the rule set’s closing lines', () => {
	it('say how steps combine, the limits, what earns nothing and when it is in force', () => {
		const all = body([], {
			combine: 'highest',
			adjust: [
				{ kind: 'maximum', id: 'a', amount: 5_000 },
				{ kind: 'minimum', id: 'b', amount: null },
				{ kind: 'roundDown', id: 'c', to: 10 },
				{ kind: 'roundDown', id: 'd', to: null },
			],
			leavesOut: { saleEventPieces: true, discountAbovePercent: 30 },
			inForce: { from: '2026-10-01', to: '2026-10-31' },
		} as Partial<CommissionRuleSetBody>);
		expect(words(all)).toEqual([
			'scm_w_each_line',
			'scm_w_combine_highest; scm_w_adjust_maximum(amount=₹5,000); scm_w_adjust_minimum(amount=₹…); ' +
				'scm_w_adjust_roundDown(amount=₹10); scm_w_adjust_roundDown(amount=₹…).',
			'scm_w_out(list=scm_w_out_always, scm_w_out_sale_event, scm_w_out_discount(percent=30))',
			'scm_w_in_force_between(from=on 2026-10-01, to=on 2026-10-31)',
		]);
	});

	it.each([
		[{ from: '2026-10-01', to: null }, 'scm_w_in_force_from(from=on 2026-10-01)'],
		[{ from: null, to: '2026-10-31' }, 'scm_w_in_force_to(to=on 2026-10-31)'],
	])('names the one day it has: %o', (inForce, line) => {
		expect(words(body([], { inForce })).at(-1)).toBe(line);
	});

	it('leaves the dates out when it has none', () => {
		expect(words(body([]))).toEqual(['scm_w_each_line', 'scm_w_combine_sum.', 'scm_w_out(list=scm_w_out_always)']);
	});
});
