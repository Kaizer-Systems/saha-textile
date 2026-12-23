import type { CommissionNode, CommissionResult, CommissionRuleSetBody } from '@saha-textile/contracts';

/**
 * The pre-made commission rule sets (picture b1): locked, the same for every business; a business copies one and
 * changes the copy ("New rule set: blank, or a copy of a pre-made set"). Their rates and bands are starting values to
 * change in the copy, not a rule of ours.
 */
export interface PremadeCommissionRuleSet {
	key: string;
	name: string;
	description: string;
	body: CommissionRuleSetBody;
}

const result = (id: string, value: CommissionResult): CommissionNode => ({ kind: 'result', id, result: value });
const inSaleMonth = { after: 'saleMonth' } as const;

const body = (node: CommissionNode, adjust: CommissionRuleSetBody['adjust'] = []): CommissionRuleSetBody => ({
	steps: [{ id: 'each-line', scope: 'eachLine', node }],
	combine: 'sum',
	adjust,
	leavesOut: { saleEventPieces: false, discountAbovePercent: null },
	inForce: { from: null, to: null },
});

export const PREMADE_COMMISSION_RULE_SETS: readonly PremadeCommissionRuleSet[] = [
	{
		key: 'same-percent',
		name: 'The same percentage on every line',
		description: 'A percentage of each line’s taxable value, paid in the month of the sale.',
		body: body(result('rate', { kind: 'percent', percent: 1, pay: inSaleMonth })),
	},
	{
		key: 'by-line-value',
		name: 'By the line’s value, high-value pieces paid later',
		description:
			'Bands on each line’s taxable value; the higher bands paid after 60 and 90 days, with a cap per bill.',
		body: body(
			{
				kind: 'bands',
				id: 'by-value',
				field: 'line.taxableValue',
				bands: [
					{
						id: 'band-1',
						from: 0,
						to: 10_000,
						then: result('rate-1', { kind: 'percent', percent: 1.5, pay: inSaleMonth }),
					},
					{
						id: 'band-2',
						from: 10_000,
						to: 50_000,
						then: result('rate-2', { kind: 'percent', percent: 2, pay: { after: 'days', days: 60 } }),
					},
					{
						id: 'band-3',
						from: 50_000,
						to: null,
						then: result('rate-3', { kind: 'percent', percent: 2.5, pay: { after: 'days', days: 90 } }),
					},
				],
				otherwise: null,
			},
			[{ kind: 'maximum', id: 'cap', amount: 5000 }],
		),
	},
];

export const premadeCommissionRuleSetId = (key: string): string => `crs-premade-${key}`;
