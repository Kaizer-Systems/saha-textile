import { RULE_OPERATORS_BY_TYPE, ruleValueShape, type RuleFieldType } from '@saha-textile/core-domain/commission';

import { blockId } from '@core/shipping/blocks';

import type {
	CommissionAdjust,
	CommissionBandField,
	CommissionCondition,
	CommissionConditionField,
	CommissionConditionGroup,
	CommissionNode,
	CommissionPayWhen,
	CommissionResult,
	CommissionRuleSetBody,
	CommissionStep,
	RuleOperator,
} from '@saha-textile/contracts';

/**
 * The commission rule builder's block factories and lists (Salesman and commission brief, pictures c1 and c2). The
 * blocks are the shared rule builder's (decision S1): the same shapes, ids, conditions and bands as the shipping rule
 * builder, with commission's fields and results. Every block gets a short id the checks point at.
 */

/** What a condition can look at, grouped as the field menu shows them (picture c2). */
export const COMMISSION_FIELD_GROUPS: ReadonlyArray<{
	group: 'line' | 'bill' | 'salesman' | 'month';
	fields: CommissionConditionField[];
}> = [
	{
		group: 'line',
		fields: [
			'line.category',
			'line.mainCategory',
			'line.product',
			'line.taxableValue',
			'line.sellingPrice',
			'line.mrp',
			'line.discounted',
			'line.discountPercent',
			'line.onSaleEvent',
			'line.saleEvent',
			'line.soldBy',
			'line.quantity',
		],
	},
	{ group: 'bill', fields: ['bill.value', 'bill.pieces', 'bill.paidBy', 'bill.buyerHasGstin', 'bill.store'] },
	{
		group: 'salesman',
		fields: ['salesman.designation', 'salesman.department', 'salesman.person', 'salesman.monthsSinceJoining'],
	},
	{ group: 'month', fields: ['month.dayOfWeek', 'month.saleDate', 'month.salesmanSales'] },
];

/** The fields a "Choose by value" block can band on (the slabs), in the order its list offers them. */
export const COMMISSION_BAND_FIELDS: readonly CommissionBandField[] = [
	'line.taxableValue',
	'line.sellingPrice',
	'line.mrp',
	'line.discountPercent',
	'line.quantity',
	'bill.value',
	'bill.pieces',
	'salesman.monthsSinceJoining',
	'month.salesmanSales',
];

/** What each band field is measured in: rupees, a percentage or a count. */
export const COMMISSION_BAND_UNITS: Readonly<Record<CommissionBandField, string>> = {
	'line.taxableValue': '₹',
	'line.sellingPrice': '₹',
	'line.mrp': '₹',
	'line.discountPercent': '%',
	'line.quantity': '#',
	'bill.value': '₹',
	'bill.pieces': '#',
	'salesman.monthsSinceJoining': '#',
	'month.salesmanSales': '₹',
};

/** The translation key of a field's name: `line.taxableValue` → `scm_f_line_taxableValue`. */
export const commissionFieldKey = (field: string): string => `scm_f_${field.replace(/\./g, '_')}`;
/** "line", "bill", "salesman" or "month": every field is "<group>.<name>". */
export const commissionFieldGroup = (field: string): string => field.split('.', 1)[0] as string;

/**
 * The operators a field type takes and the shape of value each needs: the shared rule builder's own tables, handed to
 * the browser by core-domain's commission entry. A type the tables don't know takes no operator and no value.
 */
const isRuleFieldType = (type: string): type is RuleFieldType => Object.hasOwn(RULE_OPERATORS_BY_TYPE, type);
export function commissionOperators(type: string): readonly RuleOperator[] {
	return isRuleFieldType(type) ? RULE_OPERATORS_BY_TYPE[type] : [];
}
export function commissionValueShape(type: string, op: RuleOperator): string | null {
	return isRuleFieldType(type) ? ruleValueShape(type, op) : null;
}

/** The days a payout can wait that the list offers; any other number is typed. */
export const PAY_DAY_CHOICES: readonly number[] = [30, 60, 90];
export const PAID_IN_SALE_MONTH: CommissionPayWhen = { after: 'saleMonth' };

export const newCondition = (): CommissionCondition => ({
	kind: 'condition',
	id: blockId('c'),
	field: null,
	op: null,
	value: null,
});

export const newGroup = (join: 'all' | 'any' = 'all'): CommissionConditionGroup => ({
	kind: 'group',
	id: blockId('g'),
	join,
	items: [newCondition()],
});

export type CommissionResultKind = CommissionResult['kind'];

export function newResult(kind: CommissionResultKind): CommissionResult {
	if (kind === 'percent') return { kind, percent: null, pay: PAID_IN_SALE_MONTH };
	if (kind === 'amount') return { kind, amount: null, per: 'line', pay: PAID_IN_SALE_MONTH };
	return { kind };
}

export type CommissionNodeKind = 'if' | 'bands' | CommissionResultKind;

/** The "Add a block inside" menu: decisions and results that can sit in a branch. */
export const COMMISSION_NODE_MENU: ReadonlyArray<{ group: 'decisions' | 'results'; kinds: CommissionNodeKind[] }> = [
	{ group: 'decisions', kinds: ['if', 'bands'] },
	{ group: 'results', kinds: ['percent', 'amount', 'nothing'] },
];

/** A new band earns a percentage, paid in the sale's month, so its row is a rate and when it is paid (picture c1). */
export const newBand = (from: number | null) => ({
	id: blockId('band'),
	from,
	to: null,
	then: { kind: 'result' as const, id: blockId('r'), result: newResult('percent') },
});

export function newNode(kind: CommissionNodeKind): CommissionNode {
	if (kind === 'if') return { kind: 'if', id: blockId('if'), when: newGroup('all'), then: null, otherwise: null };
	if (kind === 'bands')
		return {
			kind: 'bands',
			id: blockId('bands'),
			field: 'line.taxableValue',
			bands: [newBand(0)],
			otherwise: null,
		};
	return { kind: 'result', id: blockId('r'), result: newResult(kind) };
}

export const newStep = (): CommissionStep => ({ id: blockId('step'), scope: 'eachLine', node: null });

export function newAdjust(kind: CommissionAdjust['kind']): CommissionAdjust {
	if (kind === 'maximum') return { kind, id: blockId('max'), amount: null };
	if (kind === 'minimum') return { kind, id: blockId('min'), amount: null };
	return { kind, id: blockId('round'), to: null };
}

/** A copy of a step with every block id renewed, for Duplicate. */
export function duplicateCommissionStep(step: CommissionStep): CommissionStep {
	const renew = (value: unknown): unknown => {
		if (Array.isArray(value)) return value.map(renew);
		if (value && typeof value === 'object') {
			const copy: Record<string, unknown> = {};
			for (const [key, inner] of Object.entries(value))
				copy[key] =
					key === 'id' && typeof inner === 'string' ? blockId(inner.split('-')[0] || 'b') : renew(inner);
			return copy;
		}
		return value;
	};
	return renew(step) as CommissionStep;
}

/** Whether any block of the body gives a result yet; until one does, Try it has nothing to work out. */
export function hasCommissionResult(body: CommissionRuleSetBody): boolean {
	return JSON.stringify(body.steps).includes('"kind":"result"');
}
