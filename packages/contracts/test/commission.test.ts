import { describe, expect, it } from 'vitest';

import {
	AdminCommissionWhere,
	CommissionAmountINR,
	CommissionEntry,
	CommissionExceptionWrite,
	CommissionMonthView,
	CommissionNode,
	CommissionRuleSet,
	CommissionRuleSetActivateResult,
	CommissionRuleSetBody,
	CommissionSale,
	CommissionShopsWrite,
	CommissionStatement,
	CommissionTryRequest,
	CounterCommissionStatus,
	CounterSalesmenQuery,
	OrderSalesmanWrite,
} from '../src/commission';
import { Order, OrderSalesman } from '../src/order';
import { Payslip, PayrollRow, PayrollRulesWrite } from '../src/payroll';
import { RuleIssueView, ruleBuilderSchemas } from '../src/rule-builder';
import { ShippingIssueView, ShippingNode } from '../src/shipping-rules';
import { z } from 'zod';

/** Salesman and commission (brief decided 23 Dec 2026): the shapes the API and the admin share. */

const body = {
	steps: [
		{
			id: 's1',
			node: {
				kind: 'if',
				id: 'if1',
				when: {
					kind: 'group',
					id: 'g1',
					join: 'all',
					items: [
						{ kind: 'condition', id: 'c1', field: 'line.category', op: 'isOneOf', value: ['cat_silk'] },
					],
				},
				then: {
					kind: 'bands',
					id: 'b1',
					field: 'line.taxableValue',
					bands: [
						{
							id: 'b1-1',
							from: 0,
							to: 10_000,
							then: {
								kind: 'result',
								id: 'r1',
								result: { kind: 'percent', percent: 1.5, pay: { after: 'saleMonth' } },
							},
						},
						{
							id: 'b1-2',
							from: 10_000,
							to: null,
							then: {
								kind: 'result',
								id: 'r2',
								result: { kind: 'percent', percent: 2, pay: { after: 'days', days: 60 } },
							},
						},
					],
					otherwise: null,
				},
				otherwise: {
					kind: 'result',
					id: 'r3',
					result: { kind: 'amount', amount: 25, per: 'piece', pay: { after: 'saleMonth' } },
				},
			},
		},
	],
	adjust: [{ kind: 'maximum', id: 'a1', amount: 5000 }],
};

describe('commission contracts', () => {
	it('takes a rule set body on the shared builder blocks, with what earns nothing and the dates in force', () => {
		const parsed = CommissionRuleSetBody.parse(body);
		expect(parsed).toMatchObject({
			combine: 'sum',
			leavesOut: { saleEventPieces: false, discountAbovePercent: null },
			inForce: { from: null, to: null },
		});
		expect(parsed.steps[0]?.scope).toBe('eachLine');
		// A festival is a date range; a draft may leave amounts and days empty.
		expect(
			CommissionNode.parse({
				kind: 'if',
				id: 'f',
				when: {
					kind: 'group',
					id: 'g',
					join: 'any',
					items: [
						{
							kind: 'condition',
							id: 'd',
							field: 'month.saleDate',
							op: 'between',
							value: ['2026-10-01', '2026-10-31'],
						},
						{ kind: 'group', id: 'g2', join: 'all', items: [] },
					],
				},
				then: { kind: 'result', id: 'n', result: { kind: 'nothing' } },
				otherwise: {
					kind: 'result',
					id: 'x',
					result: { kind: 'amount', amount: null, per: 'line', pay: { after: 'days', days: null } },
				},
			}).kind,
		).toBe('if');
		expect(CommissionNode.safeParse({ kind: 'result', id: 'BAD ID', result: { kind: 'nothing' } }).success).toBe(
			false,
		);
		expect(
			CommissionNode.safeParse({
				kind: 'condition',
				id: 'c',
				field: 'cart.subtotal',
				op: 'is',
				value: 1,
			}).success,
		).toBe(false);
		expect(CommissionAmountINR.safeParse(1.234).success).toBe(false);
		expect(CommissionAmountINR.parse(12.5)).toBe(12.5);
	});

	it('keeps rule sets, the counter sale snapshot, entries and the statements', () => {
		const set = CommissionRuleSet.parse({
			id: 'crs_1',
			name: 'Madhyamgram — sales staff',
			kind: 'own',
			draft: body,
		});
		expect(set).toMatchObject({
			use: 'counter',
			activeVersion: null,
			hasDraftChanges: true,
			testSales: [],
			revision: 0,
		});
		const sale = CommissionSale.parse({
			saleDate: '2026-05-02',
			locationId: 'loc_mad',
			lines: [
				{
					lineId: 'l1',
					productId: 'p1',
					title: 'Saree',
					quantity: 1,
					taxableINR: 1523.81,
					sellingPriceINR: 1600,
				},
			],
			salesman: { employeeId: 'emp_1', joinedOn: '2025-04-01' },
			returnWindowDays: 7,
		});
		expect(sale.lines[0]).toMatchObject({
			categoryIds: [],
			giftCard: false,
			soldBy: 'piece',
			returnWindowDays: null,
		});
		expect(sale).toMatchObject({ paidBy: [], buyerHasGstin: false, salesmanSalesThisMonthINR: 0 });
		const entry = CommissionEntry.parse({
			id: 'cme_1',
			kind: 'earned',
			key: 'earn:sale:ord_1:l1:each',
			employeeId: 'emp_1',
			employeeName: 'Sohini Pal',
			locationId: 'loc_mad',
			orderId: 'ord_1',
			orderNumber: 'ST-2612-1',
			lineId: 'l1',
			itemTitle: 'Saree',
			saleDate: '2026-05-02',
			taxableINR: 1523.81,
			amountINR: 15.24,
			earnedINR: 15.24,
			payDate: '2026-05-09',
			createdAt: '2026-05-02T10:00:00.000Z',
		});
		expect(entry).toMatchObject({
			status: 'open',
			paidMonth: null,
			cuts: [],
			recovered: [],
			takesBack: null,
			version: 0,
		});
		const view = CommissionMonthView.parse({
			month: '2026-05',
			runStatus: null,
			commissionOn: true,
			rows: [],
			totals: { earnedThisYearINR: 0, onHoldINR: 0, dueINR: 0, paidINR: 0, takenBackINR: 0 },
		});
		expect(view.rows).toEqual([]);
		const statement = CommissionStatement.parse({
			month: '2026-05',
			commissionOn: false,
			employee: {
				id: 'emp_1',
				name: 'Sohini Pal',
				code: 'E015',
				designation: 'Sales',
				locationId: 'loc_mad',
				locationName: 'Madhyamgram shop',
				ruleSetName: null,
			},
			figures: view.totals,
			counts: { all: 1, onHold: 0, due: 1, paid: 0, takenBack: 0 },
			rows: [{ ...entry, standing: 'due', payrollMonth: '2026-05' }],
		});
		expect(statement.rows[0]?.standing).toBe('due');
		expect(
			CommissionRuleSetActivateResult.parse({
				outcome: 'testSalesChanged',
				changes: [{ testSaleId: 't1', name: 'A', fromINR: null, toINR: 1 }],
			}).outcome,
		).toBe('testSalesChanged');
		expect(
			CommissionTryRequest.parse({
				body,
				locationId: 'loc_mad',
				saleDate: '2026-05-02',
				lines: [{ productId: 'p1', quantity: 1 }],
			}),
		).toMatchObject({ employeeId: null, paidBy: ['cash'], buyerHasGstin: false });
	});

	it('takes where rules apply, exceptions, the counter search and a salesman change', () => {
		expect(
			CommissionShopsWrite.parse({
				shops: [{ locationId: 'loc_mad', enabled: true, ruleSetId: 'crs_1' }],
				revision: 0,
			}).shops,
		).toHaveLength(1);
		expect(
			CommissionExceptionWrite.parse({
				target: { kind: 'designation', designation: 'Store manager' },
				choice: { kind: 'none' },
			}),
		).toMatchObject({ locationId: null, note: '' });
		expect(
			CommissionExceptionWrite.safeParse({
				target: { kind: 'designation', designation: '' },
				choice: { kind: 'none' },
			}).success,
		).toBe(false);
		expect(
			AdminCommissionWhere.parse({ settings: {}, shops: [], exceptions: [], ruleSets: [], designations: [] })
				.settings,
		).toMatchObject({ enabled: false, shops: [], switchedAt: null, revision: 0 });
		expect(CounterSalesmenQuery.parse({ locationId: 'loc_mad' }).q).toBe('');
		expect(CounterCommissionStatus.parse({ businessOn: true, shopOn: false, ruleSet: null }).ruleSet).toBeNull();
		expect(OrderSalesmanWrite.safeParse({ employeeId: 'emp_1', reason: 'no' }).success).toBe(false);
		expect(OrderSalesman.parse({ employeeId: 'emp_1', name: 'Sohini Pal' })).toEqual({
			employeeId: 'emp_1',
			name: 'Sohini Pal',
			code: '',
			commissionOn: false,
		});
		expect(Order.shape.salesman.safeParse(undefined).success).toBe(true);
	});

	it('puts the Sales commission on the payroll row, the payslip and the payroll rules', () => {
		const counts = {
			pfWages: false,
			esi: false,
			bonusWages: false,
			gratuityWages: false,
			halfPayAddBack: true,
			tds: true,
			pt: true,
		};
		const commission = PayrollRow.shape.commission.parse({
			earnedPaise: 202762,
			duePaise: 204762,
			takenBackPaise: 2000,
			deductionPaise: 0,
			entries: [{ entryId: 'cme_1', paise: 147619 }],
			takeBacks: [{ entryId: 'cme_9', paise: 2000, deducted: false }],
			onHold: [{ month: '2026-06', paise: 191429 }],
			counts,
		});
		expect(commission).toMatchObject({
			carriedPaise: 0,
			writtenOffPaise: 0,
			finalSettlement: false,
			counts: { source: '' },
		});
		expect(PayrollRulesWrite.shape.earnings.parse({ salesCommission: counts })?.salesCommission.tds).toBe(true);
		expect(
			Payslip.shape.otherEarnings.parse([{ key: 'sales_commission', name: 'Sales commission', paise: 1 }]),
		).toHaveLength(1);
		expect(Payslip.shape.commissionOnHold.parse(undefined)).toBeUndefined();
	});

	it('gives shipping and commission one set of builder blocks and one issue shape (decision S1)', () => {
		expect(ShippingIssueView).toBe(RuleIssueView);
		const tree = ruleBuilderSchemas({
			field: z.enum(['a']),
			value: z.number(),
			bandField: z.enum(['b']),
			result: z.object({ n: z.number() }),
		});
		expect(
			tree.Node.parse({
				kind: 'bands',
				id: 'x',
				field: 'b',
				bands: [{ id: 'y', from: null, to: 3, then: { kind: 'result', id: 'z', result: { n: 1 } } }],
				otherwise: null,
			}).kind,
		).toBe('bands');
		expect(
			tree.Condition.safeParse({ kind: 'condition', id: 'c', field: 'nope', op: 'is', value: 1 }).success,
		).toBe(false);
		expect(ShippingNode.safeParse({ kind: 'result', id: 'r', result: { kind: 'free' } }).success).toBe(true);
	});
});
