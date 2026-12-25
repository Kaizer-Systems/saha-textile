import type {
	CommissionEntry,
	CommissionException,
	CommissionNode,
	CommissionRuleSetBody,
	CommissionRuleSetVersion,
	CommissionSale,
	CommissionSaleLine,
	CommissionSettings,
} from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	COMMISSION_FIELD_TYPES,
	PREMADE_COMMISSION_RULE_SETS,
	commissionBillFacts,
	commissionBodyInForce,
	commissionByLine,
	commissionEarning,
	commissionFactValue,
	commissionFigures,
	commissionNetByLine,
	commissionOnAt,
	commissionPayDate,
	commissionRuleFor,
	commissionRunPlan,
	commissionStanding,
	commissionVersionOn,
	commissionWeekdayOf,
	evaluateCommission,
	lineDiscountPercent,
	nextMonth,
	NO_COMMISSION,
	payrollMonthOf,
	planCommissionTakeBack,
	premadeCommissionRuleSetId,
	settleCommissionRun,
	sharePaise,
	sumCommissionFigures,
	takeBackLeftINR,
	validateCommissionRuleSet,
	wholeMonthsBetween,
} from '../src/commission/index';

/** Salesman and commission (brief decided by the owner, 23 Dec 2026): the commission core. */

const silkOrValue: CommissionNode = {
	kind: 'if',
	id: 'silk',
	when: {
		kind: 'group',
		id: 'silk-when',
		join: 'all',
		items: [
			{
				kind: 'condition',
				id: 'silk-cat',
				field: 'line.category',
				op: 'isOneOf',
				value: ['cat_silk', 'cat_jamdani'],
			},
		],
	},
	then: {
		kind: 'bands',
		id: 'slabs',
		field: 'line.taxableValue',
		bands: [
			{
				id: 'slab-1',
				from: 0,
				to: 10_000,
				then: {
					kind: 'result',
					id: 'r1',
					result: { kind: 'percent', percent: 1.5, pay: { after: 'saleMonth' } },
				},
			},
			{
				id: 'slab-2',
				from: 10_000,
				to: 50_000,
				then: {
					kind: 'result',
					id: 'r2',
					result: { kind: 'percent', percent: 2, pay: { after: 'days', days: 60 } },
				},
			},
			{
				id: 'slab-3',
				from: 50_000,
				to: null,
				then: {
					kind: 'result',
					id: 'r3',
					result: { kind: 'percent', percent: 2.5, pay: { after: 'days', days: 90 } },
				},
			},
		],
		otherwise: null,
	},
	otherwise: { kind: 'result', id: 'else', result: { kind: 'percent', percent: 1, pay: { after: 'saleMonth' } } },
};

type LineIn = Partial<CommissionSaleLine> &
	Pick<CommissionSaleLine, 'lineId' | 'productId' | 'title' | 'quantity' | 'taxableINR' | 'sellingPriceINR'>;
const lineOf = (line: LineIn): CommissionSaleLine => ({
	categoryIds: [],
	mainCategoryId: null,
	soldBy: 'piece',
	mrpINR: null,
	onSaleEvent: false,
	saleEventId: null,
	giftCard: false,
	returnWindowDays: null,
	...line,
});

const bodyOf = (input: Partial<CommissionRuleSetBody> = {}): CommissionRuleSetBody => ({
	steps: [{ id: 'each', scope: 'eachLine', node: silkOrValue }],
	combine: 'sum',
	adjust: [],
	leavesOut: { saleEventPieces: false, discountAbovePercent: null },
	inForce: { from: null, to: null },
	...input,
});
const stepsOf = (...nodes: Array<[string, CommissionNode | null]>): CommissionRuleSetBody =>
	bodyOf({ steps: nodes.map(([id, node]) => ({ id, scope: 'eachLine' as const, node })) });

const saleOf = (input: Partial<Omit<CommissionSale, 'lines'>> & { lines?: LineIn[] } = {}): CommissionSale => ({
	saleDate: '2026-05-02',
	locationId: 'loc_mad',
	paidBy: ['cash'],
	buyerHasGstin: false,
	salesmanSalesThisMonthINR: 0,
	salesman: { employeeId: 'emp_sohini', designation: 'Sales', department: 'Counter', joinedOn: '2025-03-15' },
	returnWindowDays: 7,
	...input,
	lines: (
		input.lines ?? [
			{
				lineId: 'l1',
				productId: 'p_jamdani',
				title: 'Pure silk Jamdani saree',
				categoryIds: ['cat_jamdani'],
				quantity: 1,
				taxableINR: 59_047.62,
				sellingPriceINR: 62_000,
				mrpINR: 62_000,
			},
			{
				lineId: 'l2',
				productId: 'p_cotton',
				title: 'Cotton Kalamkari saree',
				categoryIds: ['cat_cotton'],
				quantity: 1,
				taxableINR: 1523.81,
				sellingPriceINR: 1600,
				mrpINR: 2000,
			},
		]
	).map(lineOf),
});

const entryOf = (input: Partial<CommissionEntry> & { id: string }): CommissionEntry => ({
	kind: 'earned',
	key: `earn:sale:ord_1:${input.lineId ?? 'l1'}:${input.id}`,
	stepId: 'each',
	employeeId: 'emp_sohini',
	employeeName: 'Sohini Pal',
	employeeCode: '',
	locationId: 'loc_mad',
	orderId: 'ord_1',
	orderNumber: 'ST-1',
	invoiceId: null,
	invoiceNumber: null,
	lineId: 'l1',
	itemTitle: 'Saree',
	saleDate: '2026-05-02',
	taxableINR: 1000,
	amountINR: 10,
	earnedINR: 10,
	ruleSetId: null,
	ruleSetName: '',
	ruleSetVersion: null,
	trace: null,
	saleFacts: null,
	payDate: '2026-05-09',
	paidMonth: null,
	paidRunId: null,
	cuts: [],
	takesBack: null,
	recovered: [],
	status: 'open',
	writtenOffBy: null,
	createdAt: '2026-05-02T10:00:00.000Z',
	createdBy: null,
	version: 0,
	...input,
});
const takeBackOf = (entryId: string) => ({
	entryId,
	creditNoteId: null,
	creditNoteNumber: null,
	reason: 'return' as const,
	paidMonth: null,
});

describe('commission facts', () => {
	it('reads the line, the bill, the salesman and the month', () => {
		const sale = saleOf({ paidBy: ['cash', 'giftCard'], buyerHasGstin: true, salesmanSalesThisMonthINR: 250_000 });
		const bill = commissionBillFacts({
			lines: [...sale.lines, { ...sale.lines[1]!, lineId: 'gc', giftCard: true, taxableINR: 500 }],
		});
		expect(bill).toEqual({ valueINR: 60_571.43, pieces: 2 });
		const line = sale.lines[1]!;
		const read = (field: keyof typeof COMMISSION_FIELD_TYPES) => commissionFactValue(field, sale, bill, line);
		expect(read('line.category')).toEqual(['cat_cotton']);
		expect(read('line.mainCategory')).toBeNull();
		expect(read('line.product')).toBe('p_cotton');
		expect(read('line.taxableValue')).toBe(1523.81);
		expect(read('line.sellingPrice')).toBe(1600);
		expect(read('line.mrp')).toBe(2000);
		expect(read('line.discounted')).toBe(true);
		expect(read('line.discountPercent')).toBe(20);
		expect(read('line.onSaleEvent')).toBe(false);
		expect(read('line.saleEvent')).toBeNull();
		expect(read('line.soldBy')).toBe('piece');
		expect(read('line.quantity')).toBe(1);
		expect(read('bill.value')).toBe(60_571.43);
		expect(read('bill.pieces')).toBe(2);
		expect(read('bill.paidBy')).toEqual(['cash', 'giftCard']);
		expect(read('bill.buyerHasGstin')).toBe(true);
		expect(read('bill.store')).toBe('loc_mad');
		expect(read('salesman.designation')).toBe('Sales');
		expect(read('salesman.department')).toBe('Counter');
		expect(read('salesman.person')).toBe('emp_sohini');
		expect(read('salesman.monthsSinceJoining')).toBe(13);
		expect(read('month.dayOfWeek')).toBe('saturday');
		expect(read('month.saleDate')).toBe('2026-05-02');
		expect(read('month.salesmanSales')).toBe(250_000);
		expect(lineDiscountPercent({ sellingPriceINR: 100, mrpINR: null })).toBe(0);
		expect(lineDiscountPercent({ sellingPriceINR: 100, mrpINR: 100 })).toBe(0);
		expect(commissionWeekdayOf('2026-12-21')).toBe('monday');
		expect(wholeMonthsBetween('2026-05-20', '2026-06-19')).toBe(0);
		expect(wholeMonthsBetween('2026-07-01', '2026-06-01')).toBe(0);
	});
});

describe('commission pay dates (S6) and payroll months', () => {
	it('pays no earlier than the end of the return window, else after the rule’s delay', () => {
		expect(commissionPayDate('2026-03-28', { after: 'saleMonth' }, 7)).toBe('2026-04-04');
		expect(commissionPayDate('2026-05-02', { after: 'days', days: 90 }, 7)).toBe('2026-07-31');
		expect(commissionPayDate('2026-05-02', { after: 'days', days: null }, 10)).toBe('2026-05-12');
		expect(payrollMonthOf('2026-05-09', new Set(['2026-05', '2026-06']))).toBe('2026-07');
		expect(payrollMonthOf('2026-05-09', new Set())).toBe('2026-05');
		expect(sharePaise(100, [1, 1, 1])).toEqual([34, 33, 33]);
		expect(sharePaise(100, [0, 0])).toEqual([0, 0]);
		expect(sharePaise(10, [5, 5])).toEqual([5, 5]);
	});
});

describe('the commission engine (picture c1)', () => {
	it('works each line on its taxable value with its rule and pay date', () => {
		const out = evaluateCommission(bodyOf(), saleOf());
		expect(out.status).toBe('worked');
		expect(out.totalINR).toBe(1491.43);
		expect(out.lines[0]).toMatchObject({ amountINR: 1476.19, leftOut: null });
		expect(out.lines[0]!.parts[0]).toMatchObject({
			payDate: '2026-07-31',
			trace: { band: 3, otherwise: false, result: 'percent', percent: 2.5, delayDays: 90 },
		});
		expect(out.lines[1]!.parts[0]).toMatchObject({
			amountINR: 15.24,
			payDate: '2026-05-09',
			trace: { otherwise: true, band: null },
		});
	});

	it('leaves out gift cards, sale event pieces and pieces sold too far below MRP; the line’s own window wins', () => {
		const sale = saleOf({
			lines: [
				{
					lineId: 'gc',
					productId: 'p_gc',
					title: 'Gift card',
					quantity: 1,
					taxableINR: 500,
					sellingPriceINR: 500,
					giftCard: true,
				},
				{
					lineId: 'ev',
					productId: 'p1',
					title: 'On sale',
					quantity: 1,
					taxableINR: 500,
					sellingPriceINR: 500,
					onSaleEvent: true,
				},
				{
					lineId: 'dc',
					productId: 'p2',
					title: 'Cut price',
					quantity: 1,
					taxableINR: 700,
					sellingPriceINR: 700,
					mrpINR: 1000,
				},
				{
					lineId: 'ok',
					productId: 'p3',
					title: 'Kept',
					quantity: 2,
					taxableINR: 900,
					sellingPriceINR: 450,
					mrpINR: 500,
					returnWindowDays: 15,
				},
			],
		});
		const out = evaluateCommission(
			bodyOf({ leavesOut: { saleEventPieces: true, discountAbovePercent: 20 } }),
			sale,
		);
		expect(out.lines.map((l) => l.leftOut)).toEqual(['giftCard', 'saleEvent', 'discount', null]);
		expect(out.lines[3]!.parts[0]!.payDate).toBe('2026-05-17');
		expect(out.totalINR).toBe(9);
	});

	it('pays a rupee amount per line or per piece, or nothing; a blank draft gives no result', () => {
		const node = (result: unknown): CommissionNode => ({ kind: 'result', id: 'r', result }) as CommissionNode;
		const sale = saleOf({
			lines: [
				{
					lineId: 'l',
					productId: 'p',
					title: 'Fabric',
					soldBy: 'metre',
					quantity: 2.5,
					taxableINR: 1000,
					sellingPriceINR: 400,
				},
			],
		});
		const run = (result: unknown) => evaluateCommission(stepsOf(['s', node(result)]), sale);
		expect(run({ kind: 'amount', amount: 20, per: 'piece', pay: { after: 'saleMonth' } }).totalINR).toBe(50);
		expect(
			run({ kind: 'amount', amount: 20, per: 'line', pay: { after: 'saleMonth' } }).lines[0]!.parts[0]!.trace
				.unitAmountINR,
		).toBe(20);
		expect(run({ kind: 'nothing' })).toMatchObject({ status: 'worked', totalINR: 0 });
		expect(run({ kind: 'amount', amount: null, per: 'line', pay: { after: 'saleMonth' } }).status).toBe('noResult');
		expect(run({ kind: 'percent', percent: null, pay: { after: 'saleMonth' } }).noResult[0]).toEqual({
			stepId: 's',
			lineIds: ['l'],
			blockId: 'r',
		});
		expect(run({ kind: 'percent', percent: 1, pay: { after: 'days', days: null } }).status).toBe('noResult');
		const empty = evaluateCommission(stepsOf(['s', null]), sale);
		expect(empty.noResult[0]).toEqual({ stepId: 's', lineIds: ['l'], blockId: 's' });
	});

	it('combines the highest line only, then caps, lifts and rounds the bill, spreading it over the lines', () => {
		const highest = evaluateCommission(bodyOf({ combine: 'highest' }), saleOf());
		expect(highest.lines.map((l) => l.amountINR)).toEqual([1476.19, 0]);
		const capped = evaluateCommission(bodyOf({ adjust: [{ kind: 'maximum', id: 'cap', amount: 1000 }] }), saleOf());
		expect(capped.totalINR).toBe(1000);
		expect(capped.lines.map((l) => l.amountINR)).toEqual([989.78, 10.22]);
		expect(capped.adjustments).toEqual([{ adjustId: 'cap', kind: 'maximum', fromINR: 1491.43, toINR: 1000 }]);
		const lifted = evaluateCommission(
			bodyOf({
				adjust: [
					{ kind: 'minimum', id: 'min', amount: 2000 },
					{ kind: 'roundDown', id: 'round', to: 300 },
					{ kind: 'roundDown', id: 'zero', to: 0 },
				],
			}),
			saleOf(),
		);
		expect(lifted.totalINR).toBe(1800);
		expect(lifted.adjustments.map((a) => a.kind)).toEqual(['minimum', 'roundDown']);
		const gifts = saleOf({
			lines: [
				{
					lineId: 'gc',
					productId: 'p',
					title: 'Card',
					quantity: 1,
					taxableINR: 1,
					sellingPriceINR: 1,
					giftCard: true,
				},
			],
		});
		expect(
			evaluateCommission(bodyOf({ adjust: [{ kind: 'minimum', id: 'min', amount: 50 }] }), gifts).totalINR,
		).toBe(0);
		const blank = evaluateCommission(bodyOf({ adjust: [{ kind: 'maximum', id: 'cap', amount: null }] }), saleOf());
		expect(blank.noResult).toEqual([{ stepId: 'adjust', lineIds: ['l1', 'l2'], blockId: 'cap' }]);
		expect(
			evaluateCommission(bodyOf({ adjust: [{ kind: 'maximum', id: 'cap', amount: 99_999 }] }), saleOf())
				.adjustments,
		).toEqual([]);
	});

	it('picks the version in force on the sale day, newest first', () => {
		const v = (version: number, from: string | null, to: string | null) =>
			({
				ruleSetId: 'crs',
				version,
				body: bodyOf({ inForce: { from, to } }),
				activatedAt: '2026-04-01T00:00:00.000Z',
				activatedBy: null,
				acceptedChanges: [],
			}) as CommissionRuleSetVersion;
		const versions = [v(1, null, null), v(2, '2026-06-01', null), v(3, '2026-04-01', '2026-04-30')];
		expect(commissionVersionOn(versions, '2026-05-02')?.version).toBe(1);
		expect(commissionVersionOn(versions, '2026-06-02')?.version).toBe(2);
		expect(commissionVersionOn(versions, '2026-04-10')?.version).toBe(3);
		expect(commissionVersionOn([v(4, '2027-01-01', null)], '2026-05-02')).toBeNull();
		expect(commissionVersionOn([v(2, null, null), v(1, null, null)], '2026-05-02')?.version).toBe(2);
		expect(commissionBodyInForce({ inForce: { from: null, to: '2026-01-01' } }, '2026-05-02')).toBe(false);
	});
});

describe('which rule wins (picture b2)', () => {
	const settings = (enabled: boolean, shopOn: boolean): CommissionSettings => ({
		enabled,
		switchedAt: null,
		switchedBy: null,
		shops: [{ locationId: 'loc_mad', enabled: shopOn, ruleSetId: 'crs_shop', since: null, updatedBy: null }],
		revision: 1,
		updatedBy: null,
	});
	const exc = (
		id: string,
		target: CommissionException['target'],
		locationId: string | null,
		choice: CommissionException['choice'],
	): CommissionException => ({
		id,
		target,
		locationId,
		choice,
		note: '',
		updatedBy: null,
	});
	const input = { employeeId: 'emp_sohini', designation: 'Sales', locationId: 'loc_mad' };

	it('works nothing out while the business or the shop has it off', () => {
		expect(commissionRuleFor({ ...input, settings: null, exceptions: [] }).on).toBe(false);
		expect(commissionRuleFor({ ...input, settings: settings(false, true), exceptions: [] }).via).toBe('off');
		expect(commissionRuleFor({ ...input, settings: settings(true, false), exceptions: [] }).on).toBe(false);
		expect(
			commissionRuleFor({ ...input, locationId: 'loc_other', settings: settings(true, true), exceptions: [] }).on,
		).toBe(false);
		expect(commissionOnAt(settings(true, true), 'loc_mad')).toBe(true);
		expect(commissionOnAt(null, 'loc_mad')).toBe(false);
		expect(commissionOnAt(settings(true, true), 'loc_x')).toBe(false);
	});

	it('a person’s exception, then their designation’s (this shop first), then the shop’s rule set', () => {
		const on = settings(true, true);
		expect(commissionRuleFor({ ...input, settings: on, exceptions: [] })).toEqual({
			on: true,
			ruleSetId: 'crs_shop',
			via: 'shop',
			exceptionId: null,
		});
		const role = [
			exc('e_all', { kind: 'designation', designation: 'sales' }, null, { kind: 'none' }),
			exc('e_here', { kind: 'designation', designation: 'SALES ' }, 'loc_mad', {
				kind: 'ruleSet',
				ruleSetId: 'crs_role',
			}),
			exc('e_elsewhere', { kind: 'employee', employeeId: 'emp_sohini' }, 'loc_other', {
				kind: 'ruleSet',
				ruleSetId: 'crs_x',
			}),
		];
		expect(commissionRuleFor({ ...input, settings: on, exceptions: role })).toEqual({
			on: true,
			ruleSetId: 'crs_role',
			via: 'designation',
			exceptionId: 'e_here',
		});
		expect(commissionRuleFor({ ...input, settings: on, exceptions: role.slice(0, 1) })).toMatchObject({
			ruleSetId: null,
			via: 'designation',
		});
		const person = [
			...role,
			exc('e_me', { kind: 'employee', employeeId: 'emp_sohini' }, null, { kind: 'ruleSet', ruleSetId: 'crs_me' }),
		];
		expect(commissionRuleFor({ ...input, settings: on, exceptions: person })).toMatchObject({
			ruleSetId: 'crs_me',
			via: 'employee',
		});
		expect(commissionRuleFor({ ...input, designation: ' ', settings: on, exceptions: role })).toMatchObject({
			via: 'shop',
		});
	});
});

describe('take-backs (S7)', () => {
	it('cuts what isn’t paid and takes back what is, by what each line earns now', () => {
		const entries = [
			entryOf({ id: 'e1', lineId: 'l1', amountINR: 30, earnedINR: 30 }),
			entryOf({ id: 'e2', lineId: 'l1', amountINR: 10, earnedINR: 10, paidMonth: '2026-05', paidRunId: 'run_5' }),
			entryOf({ id: 'e3', lineId: 'l2', amountINR: 20, earnedINR: 20, paidMonth: '2026-05', paidRunId: 'run_5' }),
			entryOf({
				id: 't1',
				kind: 'takeBack',
				lineId: 'l2',
				amountINR: -5,
				earnedINR: 0,
				takesBack: takeBackOf('e3'),
			}),
			entryOf({ id: 'x', lineId: 'l3', amountINR: 0, earnedINR: 7, status: 'cancelled' }),
			entryOf({
				id: 'tx',
				kind: 'takeBack',
				lineId: 'l9',
				amountINR: -1,
				earnedINR: 0,
				takesBack: takeBackOf('nope'),
			}),
		];
		expect([...commissionNetByLine(entries)]).toEqual([
			['l1', 40],
			['l2', 15],
		]);
		const plan = planCommissionTakeBack(entries, new Map([['l1', 20]]));
		expect(plan.map((p) => [p.entry.id, p.amountINR, p.paid])).toEqual([
			['e1', 15, false],
			['e2', 5, true],
			['e3', 15, true],
		]);
		expect(
			planCommissionTakeBack(
				entries,
				new Map([
					['l1', 50],
					['l2', 15],
				]),
			),
		).toEqual([]);
		const spent = [
			entryOf({ id: 'f1', lineId: 'l1', amountINR: 10, earnedINR: 10, paidMonth: '2026-05' }),
			entryOf({ id: 'f2', lineId: 'l1', amountINR: 10, earnedINR: 10 }),
			entryOf({
				id: 'ft',
				kind: 'takeBack',
				lineId: 'l1',
				amountINR: -10,
				earnedINR: 0,
				takesBack: takeBackOf('f1'),
			}),
			entryOf({ id: 'loose', kind: 'takeBack', lineId: 'l1', amountINR: -1, earnedINR: 0 }),
			entryOf({
				id: 'gone',
				kind: 'takeBack',
				lineId: 'l1',
				amountINR: -9,
				earnedINR: 0,
				status: 'cancelled',
				takesBack: takeBackOf('f2'),
			}),
		];
		expect(planCommissionTakeBack(spent, new Map([['l1', 4]])).map((p) => [p.entry.id, p.amountINR])).toEqual([
			['f2', 6],
		]);
		expect([
			...commissionByLine({ lines: [{ lineId: 'a', amountINR: 3, taxableINR: 0, leftOut: null, parts: [] }] }),
		]).toEqual([['a', 3]]);
	});
});

describe('commission in a payroll run (S6–S8)', () => {
	const entries = [
		entryOf({ id: 'due1', amountINR: 1476.19, payDate: '2026-05-03' }),
		entryOf({ id: 'due2', amountINR: 571.43, payDate: '2026-05-13', createdAt: '2026-03-14T00:00:00.000Z' }),
		entryOf({ id: 'hold', amountINR: 1666.67, payDate: '2026-06-18' }),
		entryOf({ id: 'hold2', amountINR: 247.62, payDate: '2026-06-09' }),
		entryOf({ id: 'paid', amountINR: 15.24, payDate: '2026-04-09', paidMonth: '2026-04', paidRunId: 'r4' }),
		entryOf({
			id: 'tb',
			kind: 'takeBack',
			amountINR: -20,
			earnedINR: 0,
			payDate: '2026-05-02',
			takesBack: takeBackOf('x'),
		}),
		entryOf({
			id: 'later',
			kind: 'takeBack',
			amountINR: -9,
			earnedINR: 0,
			payDate: '2026-06-02',
			takesBack: takeBackOf('x'),
		}),
		entryOf({
			id: 'done',
			kind: 'takeBack',
			amountINR: -4,
			earnedINR: 0,
			payDate: '2026-04-02',
			recovered: [{ month: '2026-04', amountINR: 4, runId: 'r4' }],
		}),
		entryOf({ id: 'cut', amountINR: 0, payDate: '2026-05-01', status: 'cancelled' }),
	];

	it('takes what falls due, nets the take-backs from it and keeps the rest on hold', () => {
		const plan = commissionRunPlan(entries, '2026-05', false);
		expect(plan).toMatchObject({
			duePaise: 204_762,
			entries: [
				{ entryId: 'due1', paise: 147_619 },
				{ entryId: 'due2', paise: 57_143 },
			],
			takeBacks: [{ entryId: 'tb', paise: 2000 }],
			onHold: [{ month: '2026-06', paise: 191_429 }],
		});
		expect(commissionEarning(plan)).toBe(202_762);
		expect(settleCommissionRun(plan, 0)).toEqual({
			earnedPaise: 202_762,
			takenBackPaise: 2000,
			deductionPaise: 0,
			carriedPaise: 0,
			writtenOffPaise: 0,
			takeBacks: [{ entryId: 'tb', paise: 2000, deducted: false }],
		});
		expect(takeBackLeftINR(entries[7]!)).toBe(0);
	});

	it('orders entries of one day by when they were made and lists each month on hold', () => {
		const plan = commissionRunPlan(
			[
				entryOf({ id: 'b', amountINR: 2, payDate: '2026-05-03', createdAt: '2026-05-02T11:00:00.000Z' }),
				entryOf({ id: 'a', amountINR: 1, payDate: '2026-05-03', createdAt: '2026-05-02T10:00:00.000Z' }),
				entryOf({ id: 'j', amountINR: 3, payDate: '2026-07-01' }),
				entryOf({ id: 'h', amountINR: 4, payDate: '2026-06-01' }),
			],
			'2026-05',
			false,
		);
		expect(plan.entries.map((e) => e.entryId)).toEqual(['a', 'b']);
		expect(plan.onHold.map((h) => h.month)).toEqual(['2026-06', '2026-07']);
	});

	it('deducts a take-back from salary within the room when no commission covers it, and carries the rest', () => {
		const plan = commissionRunPlan([entries[5]!, entries[6]!], '2026-06', false);
		expect(commissionEarning(plan)).toBe(0);
		expect(settleCommissionRun(plan, 2500)).toMatchObject({
			earnedPaise: 0,
			deductionPaise: 2500,
			carriedPaise: 400,
			takeBacks: [
				{ entryId: 'tb', paise: 2000, deducted: true },
				{ entryId: 'later', paise: 500, deducted: true },
			],
		});
		expect(settleCommissionRun(plan, -5).carriedPaise).toBe(2900);
	});

	it('pays everything on hold in the full and final settlement and writes off what it can’t recover', () => {
		const plan = commissionRunPlan(entries, '2026-05', true);
		expect(plan.onHold).toEqual([]);
		expect(plan.duePaise).toBe(396_191);
		const leaver = commissionRunPlan([entries[5]!], '2026-05', true);
		expect(settleCommissionRun(leaver, 500)).toMatchObject({
			deductionPaise: 500,
			carriedPaise: 0,
			writtenOffPaise: 1500,
		});
	});
});

describe('statements (d1, d2)', () => {
	const approved = new Set(['2026-04']);
	it('says where each entry stands for the month and adds up a person’s figures', () => {
		const e = {
			due: entryOf({
				id: 'due',
				amountINR: 571.43,
				earnedINR: 571.43,
				payDate: '2026-05-13',
				saleDate: '2026-03-14',
			}),
			hold: entryOf({
				id: 'hold',
				amountINR: 247.62,
				earnedINR: 247.62,
				payDate: '2026-06-09',
				saleDate: '2026-04-10',
			}),
			paid: entryOf({
				id: 'paid',
				amountINR: 15.24,
				earnedINR: 15.24,
				payDate: '2026-04-09',
				saleDate: '2026-04-02',
				paidMonth: '2026-04',
			}),
			late: entryOf({ id: 'late', amountINR: 10, earnedINR: 10, payDate: '2026-04-20', saleDate: '2026-04-05' }),
			cut: entryOf({
				id: 'cut',
				amountINR: 0,
				earnedINR: 30.48,
				status: 'cancelled',
				saleDate: '2026-04-05',
				cuts: [
					{
						at: '2026-04-09T10:00:00.000Z',
						by: null,
						amountINR: 30.48,
						creditNoteId: null,
						creditNoteNumber: null,
						reason: 'return',
					},
				],
			}),
			tb: entryOf({
				id: 'tb',
				kind: 'takeBack',
				amountINR: -20,
				earnedINR: 0,
				payDate: '2026-05-02',
				takesBack: takeBackOf('x'),
			}),
			tbDone: entryOf({
				id: 'tbDone',
				kind: 'takeBack',
				amountINR: -3,
				earnedINR: 0,
				payDate: '2026-04-02',
				recovered: [{ month: '2026-04', amountINR: 3, runId: 'r' }],
			}),
		};
		expect(commissionStanding(e.due, '2026-05', approved)).toEqual({ standing: 'due', payrollMonth: '2026-05' });
		expect(commissionStanding(e.hold, '2026-05', approved)).toEqual({
			standing: 'onHold',
			payrollMonth: '2026-06',
		});
		expect(commissionStanding(e.paid, '2026-05', approved)).toEqual({ standing: 'paid', payrollMonth: '2026-04' });
		expect(commissionStanding(e.late, '2026-05', approved)).toEqual({ standing: 'due', payrollMonth: '2026-05' });
		expect(commissionStanding(e.cut, '2026-05', approved)).toEqual({ standing: 'takenBack', payrollMonth: null });
		expect(commissionStanding(e.tb, '2026-05', approved)).toEqual({
			standing: 'takenBack',
			payrollMonth: '2026-05',
		});
		expect(commissionStanding(e.tbDone, '2026-05', approved)).toEqual({
			standing: 'takenBack',
			payrollMonth: '2026-04',
		});
		const older = [
			entryOf({
				id: 'old',
				amountINR: 5,
				earnedINR: 5,
				saleDate: '2025-12-01',
				payDate: '2025-12-08',
				paidMonth: '2025-12',
				cuts: [
					{
						at: '2025-12-05T10:00:00.000Z',
						by: null,
						amountINR: 1,
						creditNoteId: null,
						creditNoteNumber: null,
						reason: 'return',
					},
				],
			}),
			entryOf({
				id: 'oldTb',
				kind: 'takeBack',
				amountINR: -2,
				earnedINR: 0,
				payDate: '2026-03-02',
				status: 'writtenOff',
				takesBack: takeBackOf('old'),
			}),
			entryOf({
				id: 'nextTb',
				kind: 'takeBack',
				amountINR: -2,
				earnedINR: 0,
				payDate: '2026-06-02',
				takesBack: takeBackOf('old'),
			}),
		];
		const figures = commissionFigures([...Object.values(e), ...older], '2026-05', approved);
		expect(figures).toEqual({
			earnedThisYearINR: 303.34,
			onHoldINR: 247.62,
			dueINR: 561.43,
			paidINR: 15.24,
			takenBackINR: 53.48,
		});
		expect(commissionFigures(older, '2026-05', approved).takenBackINR).toBe(0);
		// A minus line whose credit note was cancelled took nothing back, though it is dated this year.
		const dropped = entryOf({
			id: 'gone',
			kind: 'takeBack',
			amountINR: -9,
			earnedINR: 0,
			payDate: '2026-05-31',
			status: 'cancelled',
		});
		expect(commissionFigures([dropped], '2026-05', approved)).toEqual(NO_COMMISSION);
		expect(sumCommissionFigures([figures, figures]).paidINR).toBe(30.48);
	});
});

describe('commission checks and pre-made sets', () => {
	it('blocks going live on blank results, delays, adjustments and backwards dates', () => {
		expect(validateCommissionRuleSet(bodyOf())).toMatchObject({ issues: [], canActivate: true });
		const bad = bodyOf({
			steps: [
				{ id: 's1', scope: 'eachLine', node: null },
				{
					id: 's2',
					scope: 'eachLine',
					node: {
						kind: 'if',
						id: 'i',
						when: {
							kind: 'group',
							id: 'g',
							join: 'all',
							items: [{ kind: 'condition', id: 'c', field: 'line.quantity', op: 'lessThan', value: 1 }],
						},
						then: {
							kind: 'result',
							id: 'p',
							result: { kind: 'percent', percent: null, pay: { after: 'days', days: null } },
						},
						otherwise: {
							kind: 'result',
							id: 'a',
							result: { kind: 'amount', amount: null, per: 'line', pay: { after: 'saleMonth' } },
						},
					},
				},
				{ id: 's3', scope: 'eachLine', node: { kind: 'result', id: 'n', result: { kind: 'nothing' } } },
			],
			adjust: [
				{ kind: 'minimum', id: 'min', amount: 500 },
				{ kind: 'maximum', id: 'max', amount: 100 },
				{ kind: 'roundDown', id: 'rd', to: 0 },
				{ kind: 'roundDown', id: 'rd2', to: null },
				{ kind: 'maximum', id: 'n', amount: 1 },
			],
			inForce: { from: '2026-05-01', to: '2026-04-01' },
		});
		const out = validateCommissionRuleSet(bad);
		expect(out.canActivate).toBe(false);
		expect(out.issues.map((i) => i.code)).toEqual([
			'step_empty',
			'condition_impossible',
			'percent_missing',
			'pay_days_missing',
			'amount_missing',
			'round_down_zero',
			'adjust_amount_missing',
			'minimum_above_maximum',
			'in_force_backwards',
			'duplicate_block_id',
		]);
		expect(validateCommissionRuleSet(bodyOf({ steps: [] })).issues[0]?.code).toBe('no_steps');
		expect(
			validateCommissionRuleSet(
				bodyOf({
					steps: [
						{ id: 's', scope: 'eachLine', node: { kind: 'result', id: 'r', result: { kind: 'nothing' } } },
					],
					adjust: [
						{ kind: 'minimum', id: 'm', amount: 5 },
						{ kind: 'maximum', id: 'x', amount: null },
					],
				}),
			).issues.map((i) => i.code),
		).toEqual(['adjust_amount_missing']);
	});

	it('pre-made sets pass their own checks and work a sale', () => {
		for (const set of PREMADE_COMMISSION_RULE_SETS) {
			expect(validateCommissionRuleSet(set.body).canActivate).toBe(true);
			expect(evaluateCommission(set.body, saleOf()).status).toBe('worked');
		}
		expect(premadeCommissionRuleSetId('same-percent')).toBe('crs-premade-same-percent');
	});
});
