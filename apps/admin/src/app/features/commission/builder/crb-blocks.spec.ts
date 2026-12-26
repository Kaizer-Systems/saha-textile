import { type Type, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { newNode, newResult } from '@core/commission/blocks';
import { CommissionPicks } from '@core/commission/commission-picks';

import { CrbGroup, NO_CRB_LISTS } from './crb-group';
import { CrbNode } from './crb-node';

import type {
	CommissionBandsNode,
	CommissionCondition,
	CommissionConditionGroup,
	CommissionIfNode,
	CommissionNode,
	CommissionResultNode,
	RuleOperator,
} from '@saha-textile/contracts';

/** The commission rule builder's own blocks: what each control on a block changes, and nothing else on it. */

const lang = signal('en');
const picks = {
	kindOf: (field: string | null) => (field === 'line.product' ? 'product' : null),
	options: vi.fn(() => [{ value: 'p1', label: 'Silk · SKU-1' }]),
	ask: vi.fn(),
};

function bare<T>(type: Type<T>, inputs: Record<string, unknown>) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: CommissionPicks, useValue: picks },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, string>) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
					selectTranslation: () => of({}),
					getActiveLang: () => lang(),
				},
			},
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(type);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	return fixture.componentInstance;
}

function node(start: CommissionNode | null) {
	const c = bare(CrbNode, { node: start });
	const out: (CommissionNode | null)[] = [];
	c.nodeChange.subscribe((next) => out.push(next));
	return { c, last: () => out.at(-1), count: () => out.length };
}
const values = (options: { value: unknown }[] | null) => options?.map((option) => option.value);

describe('a commission block', () => {
	it('is added by its kind and removed', () => {
		const { c, last } = node(null);
		c.add('bands');
		expect(last()).toMatchObject({ kind: 'bands' });
		c.remove();
		expect(last()).toBeNull();
		const made = newNode('if');
		expect([c.asIf(made), c.asBands(made), c.asResult(made), c.asAny(made)]).toEqual([made, made, made, made]);
	});

	it('offers its kinds, how an amount counts, how conditions join and what bands go by', () => {
		const { c } = node(null);
		expect(values(c.kindOptions())).toEqual(['percent', 'amount', 'nothing']);
		expect(values(c.perOptions())).toEqual(['line', 'piece']);
		expect(values(c.joinOptions())).toEqual(['all', 'any']);
		expect(c.bandFieldOptions()[0]).toEqual({
			value: 'line.taxableValue',
			label: 'scm_fg_line › scm_f_line_taxableValue (₹)',
		});
	});

	it('offers when it is paid, short in a band’s row and in full under a result', () => {
		const { c } = node(null);
		expect(values(c.payShort())).toEqual(['saleMonth', '30', '60', '90', 'days']);
		expect(c.payShort()[1]?.label).toBe('scm_pay_after_days_short(30)');
		expect(c.payLong().map((option) => option.label)).toEqual([
			'scm_pay_sale_month',
			'scm_pay_after_days(30)',
			'scm_pay_after_days(60)',
			'scm_pay_after_days(90)',
			'scm_pay_after_other',
		]);
	});

	it('reads and sets when it is paid: the sale’s month, a listed number of days, or one that is typed', () => {
		const { c } = node(null);
		expect(c.payChoice({ after: 'saleMonth' })).toBe('saleMonth');
		expect(c.payChoice({ after: 'days', days: 60 })).toBe('60');
		expect(c.payChoice({ after: 'days', days: 45 })).toBe('days');
		expect(c.payChoice({ after: 'days', days: null })).toBe('days');
		expect(c.payOf('saleMonth', { after: 'days', days: 60 })).toEqual({ after: 'saleMonth' });
		expect(c.payOf('90', { after: 'saleMonth' })).toEqual({ after: 'days', days: 90 });
		// "After … days" keeps a number already typed and starts empty from a listed one.
		expect(c.payOf('days', { after: 'days', days: 45 })).toEqual({ after: 'days', days: 45 });
		expect(c.payOf('days', { after: 'days', days: null })).toEqual({ after: 'days', days: null });
		expect(c.payOf('days', { after: 'days', days: 60 })).toEqual({ after: 'days', days: null });
		expect(c.payOf('days', { after: 'saleMonth' })).toEqual({ after: 'days', days: null });
	});

	it('that is an If takes another condition, a group that joins the other way, and its own join', () => {
		const start = newNode('if') as CommissionIfNode;
		const { c, last } = node(start);
		const items = () => (last() as CommissionIfNode).when.items;
		c.addCondition(start);
		expect(items().map((item) => item.kind)).toEqual(['condition', 'condition']);
		c.addGroup(start);
		expect(items()[1]).toMatchObject({ kind: 'group', join: 'any' });
		c.addGroup({ ...start, when: { ...start.when, join: 'any' } });
		expect(items()[1]).toMatchObject({ kind: 'group', join: 'all' });
		c.setJoin(start, 'any');
		expect((last() as CommissionIfNode).when.join).toBe('any');
	});

	it('that is a choice by value adds, changes and removes bands, a new one starting where the last ends', () => {
		const start = newNode('bands') as CommissionBandsNode;
		const { c, last, count } = node(start);
		const bands = () => (last() as CommissionBandsNode).bands;
		c.addBand(start);
		expect(bands().map((band) => band.from)).toEqual([0, null]);
		c.addBand({ ...start, bands: [] });
		expect(bands().map((band) => band.from)).toEqual([null]);
		c.patchBand(start, 0, { to: 1_000 });
		c.addBand(last() as CommissionBandsNode);
		expect(bands().map((band) => [band.from, band.to])).toEqual([
			[0, 1_000],
			[1_000, null],
		]);
		// Changing one band leaves the others as they are.
		c.patchBand(last() as CommissionBandsNode, 1, { to: 5_000 });
		expect(bands().map((band) => [band.from, band.to])).toEqual([
			[0, 1_000],
			[1_000, 5_000],
		]);
		c.removeBand(last() as CommissionBandsNode, 0);
		expect(bands().map((band) => band.from)).toEqual([1_000]);
		c.setBandRate(start, 0, { percent: 2.5 });
		expect(c.rateOf(bands()[0]?.then ?? null)).toMatchObject({ kind: 'percent', percent: 2.5 });
		// No such band, an empty one, and one that gives an amount have no rate in their row to change.
		const before = count();
		c.setBandRate(start, 5, { percent: 1 });
		const other = (then: CommissionNode | null) => ({ ...start, bands: [{ id: 'b', from: 0, to: null, then }] });
		c.setBandRate(other(null), 0, { percent: 1 });
		c.setBandRate(other(newNode('amount')), 0, { percent: 1 });
		expect(count()).toBe(before);
		expect([c.bandUnit(start), c.bandUnit({ ...start, field: null })]).toEqual(['₹', '#']);
	});

	it('that is a result keeps when it is paid as its kind changes, and has none when it earns nothing', () => {
		const start = {
			...newNode('percent'),
			result: { kind: 'percent', percent: 2, pay: { after: 'days', days: 60 } },
		} as CommissionResultNode;
		const { c, last, count } = node(start);
		c.setKind(start, 'percent');
		expect(count()).toBe(0);
		c.setKind(start, 'amount');
		expect((last() as CommissionResultNode).result).toEqual({
			kind: 'amount',
			amount: null,
			per: 'line',
			pay: { after: 'days', days: 60 },
		});
		c.setKind(start, 'nothing');
		const nothing = last() as CommissionResultNode;
		expect(nothing.result).toEqual({ kind: 'nothing' });
		c.setKind(nothing, 'percent');
		expect((last() as CommissionResultNode).result).toEqual(newResult('percent'));
		c.patchResult(start, { percent: 3 });
		expect((last() as CommissionResultNode).result).toMatchObject({ percent: 3, pay: { days: 60 } });
		expect(c.payOfResult(start.result)).toEqual({ after: 'days', days: 60 });
		expect(c.payOfResult({ kind: 'nothing' })).toBeNull();
	});

	it('takes a typed figure as a number or nothing, and days as whole days from one', () => {
		const { c } = node(null);
		expect(['', null, 'x', '0', '2.5'].map((typed) => c.numberOrNull(typed))).toEqual([null, null, null, 0, 2.5]);
		expect(['', '0', '1', '45.9'].map((typed) => c.daysOrNull(typed))).toEqual([null, null, 1, 45]);
	});
});

const condition = (
	field: CommissionCondition['field'],
	op: string | null,
	value: CommissionCondition['value'] = null,
): CommissionCondition => ({ kind: 'condition', id: 'c1', field, op: op as RuleOperator | null, value });

function group(items: CommissionCondition[], inputs: Record<string, unknown> = {}, join: 'all' | 'any' = 'all') {
	const start: CommissionConditionGroup = { kind: 'group', id: 'g1', join, items };
	const c = bare(CrbGroup, { group: start, ...inputs });
	const out: CommissionConditionGroup[] = [];
	c.groupChange.subscribe((next) => out.push(next));
	const last = () => out.at(-1)?.items ?? [];
	return { c, last, whole: () => out.at(-1), count: () => out.length };
}

describe('a group of conditions', () => {
	it('adds, replaces and removes a condition, and changes how they join', () => {
		const first = condition('line.quantity', 'greaterThan', 2);
		const { c, last, whole } = group([first, first]);
		c.addCondition();
		expect(last()).toHaveLength(3);
		c.addGroup();
		expect(last()[2]).toMatchObject({ kind: 'group', join: 'any' });
		c.replace(1, null);
		expect(last()).toEqual([first]);
		c.setJoin('any');
		expect(whole()?.join).toBe('any');
		expect(c.joinLabel()).toBe('ship_and');
		const other = group([first], {}, 'any');
		other.c.addGroup();
		expect(other.last()[1]).toMatchObject({ kind: 'group', join: 'all' });
		expect(other.c.joinLabel()).toBe('ship_or');
		expect(values(c.joinOptions())).toEqual(['all', 'any']);
		expect(values(c.yesNo())).toEqual(['yes', 'no']);
		expect(c.asCondition(first)).toBe(first);
		expect(c.asGroup(whole() as CommissionConditionGroup)).toBe(whole());
	});

	it('starts a chosen field at its first comparison, a yes/no one at yes', () => {
		const empty = condition(null, null);
		const { c, last } = group([empty]);
		c.setField(0, empty, 'line.discounted');
		expect(last()[0]).toMatchObject({ field: 'line.discounted', value: true });
		c.setField(0, empty, 'bill.value');
		const [money] = last() as CommissionCondition[];
		expect(money).toMatchObject({ field: 'bill.value', value: null });
		expect(money?.op).toBe(c.operatorOptions('bill.value')[0]?.value);
	});

	it('keeps the value when the new comparison takes the same shape, and clears it when it does not', () => {
		const money = condition('bill.value', 'atLeast', 1_000);
		const { c, last, count } = group([money]);
		const ops = values(c.operatorOptions('bill.value')) as RuleOperator[];
		const shape = (op: RuleOperator) => c.shape({ ...money, op });
		const same = ops.find((op) => op !== 'between' && shape(op) === shape(ops[0]!) && op !== ops[0])!;
		const start = { ...money, op: ops[0]! };
		c.setOperator(0, start, ops[0]!);
		c.setOperator(0, condition(null, null), same);
		expect(count()).toBe(0);
		c.setOperator(0, start, same);
		expect(last()[0]).toMatchObject({ op: same, value: 1_000 });
		c.setOperator(0, start, 'between');
		expect(last()[0]).toMatchObject({ op: 'between', value: null });
		c.setOperator(0, condition('bill.value', null, 5), 'between');
		expect(last()[0]).toMatchObject({ op: 'between', value: null });
	});

	it('shows no value box until a field and a comparison are chosen, then the one its value needs', () => {
		const { c } = group([]);
		expect(c.shape(condition(null, null))).toBeNull();
		expect(c.shape(condition('bill.value', null))).toBeNull();
		expect(c.shape(condition('bill.value', 'nonsense'))).toBeNull();
		expect(c.shape(condition('bill.value', 'between'))).toBe('range');
		const several = c
			.operatorOptions('line.soldBy')
			.map((option) => c.shape(condition('line.soldBy', String(option.value))));
		// "is one of" picks several from the field's own choices; the others pick one.
		expect(new Set(several)).toEqual(new Set(['choice', 'choices'].filter((one) => several.includes(one))));
		expect(several).toContain('choice');
	});

	it('picks from the page’s lists where the reader may see them, else a value is typed', () => {
		const lists = {
			categories: [{ value: 'cat_1', label: 'Silk' }],
			shops: [{ value: 'loc_1', label: 'Test shop' }],
			designations: [{ value: 'Manager', label: 'Manager' }],
			people: [{ value: 'emp_1', label: 'Test Person' }],
		};
		const full = group([], { lists }).c;
		const none = group([], { lists: NO_CRB_LISTS }).c;
		const FIELDS = [
			['line.category', 'cat_1'],
			['line.mainCategory', 'cat_1'],
			['bill.store', 'loc_1'],
			['salesman.designation', 'Manager'],
			['salesman.person', 'emp_1'],
		] as const;
		for (const [field, value] of FIELDS) {
			expect(values(full.choices(field))).toEqual([value]);
			expect(none.choices(field)).toBeNull();
		}
		expect(values(none.choices('line.soldBy'))).toEqual(['piece', 'metre']);
		expect(values(none.choices('bill.paidBy'))).toEqual(['cash', 'upi', 'card', 'wallet', 'giftCard']);
		expect(none.choices('bill.value')).toBeNull();
	});

	it('names the days of the week in the reader’s language', () => {
		lang.set('en');
		expect(group([]).c.choices('month.dayOfWeek')?.[0]).toEqual({ value: 'sunday', label: 'Sunday' });
		lang.set('bn');
		expect(group([]).c.choices('month.dayOfWeek')?.[0]?.label).toBe('রবিবার');
		lang.set('en');
	});

	it('asks the server for a product as it is typed, and never for a field picked from the page', () => {
		const { c } = group([]);
		expect(values(c.choices('line.product'))).toEqual(['p1']);
		expect([c.searches('line.product'), c.searches('bill.store')]).toEqual([true, false]);
		c.search('line.product', { search: 'silk' } as never);
		c.search('bill.store', { search: 'x' } as never);
		expect(picks.ask.mock.calls).toEqual([['product', 'silk']]);
	});

	it('reads what was picked or typed into a value, nothing being no value yet', () => {
		const one = condition('line.category', 'isOneOf');
		const { c, last } = group([one]);
		const value = () => (last()[0] as CommissionCondition).value;
		c.setChoices(0, one, ['a', 2]);
		expect(value()).toEqual(['a', '2']);
		c.setChoices(0, one, []);
		expect(value()).toBeNull();
		c.setChoices(0, one, undefined);
		expect(value()).toBeNull();
		expect(c.listOf(' a, ,b ')).toEqual(['a', 'b']);
		expect(c.listOf(' , ')).toBeNull();
		expect([c.listText(['a', 'b']), c.listText('a'), c.listText(5)]).toEqual(['a, b', 'a', '']);
		expect([c.selectedList(['a']), c.selectedList(null)]).toEqual([['a'], []]);
		expect(['', null, 'x', '12.5'].map((typed) => c.numberOf(typed))).toEqual([null, null, null, 12.5]);
	});

	it('changes one end of a number range, and has no range without both', () => {
		const range = condition('bill.value', 'between', [1_000, 2_000]);
		const { c, last } = group([range]);
		const value = () => (last()[0] as CommissionCondition).value;
		c.setRange(0, range, 1, '3000');
		expect(value()).toEqual([1_000, 3_000]);
		c.setRange(0, range, 0, '');
		expect(value()).toBeNull();
		expect([c.rangeOf(range.value), c.rangeOf(null), c.rangeOf(['a', 'b'])]).toEqual([
			[1_000, 2_000],
			[null, null],
			[null, null],
		]);
	});

	it('keeps the first day of a pair on the screen until the second is there', () => {
		const days = condition('month.saleDate', 'between');
		const { c, last } = group([days]);
		const value = () => (last()[0] as CommissionCondition).value;
		expect(c.daysOf(days)).toEqual(['', '']);
		c.setDay(0, days, 0, '2026-10-01');
		expect(value()).toBeNull();
		expect(c.daysOf(days)).toEqual(['2026-10-01', '']);
		c.setDay(0, days, 1, '2026-10-31');
		expect(value()).toEqual(['2026-10-01', '2026-10-31']);
		expect(c.daysOf(last()[0] as CommissionCondition)).toEqual(['2026-10-01', '2026-10-31']);
	});
});
