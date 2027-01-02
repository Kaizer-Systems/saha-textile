import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { newNode, newStep } from '@core/commission/blocks';
import { CommissionPicks } from '@core/commission/commission-picks';
import { CommissionGateway } from '@core/commission/commission.gateway';
import { AuthStore } from '@core/state/auth.store';
import { UnsavedChanges } from '@core/unsaved/unsaved-changes';
import { CategoryService } from '@data-access/services/category.service';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPhone } from '@features/media/file-manager/fm-phone';

import { CommissionRuleBuilder } from './commission-rule-builder';

import type { CommissionRuleSetBody, CommissionStep, CommissionTestSale } from '@saha-textile/contracts';

const h = vi.hoisted(() => ({ confirm: true, asked: vi.fn() }));
vi.mock('@features/purchasing/shared/popups', () => ({
	askConfirm: async (...args: unknown[]) => {
		h.asked(args[1]);
		return h.confirm;
	},
}));

/** Settings › Commission rules › a rule set (pictures c1 and c2): editing, checking, saving and making it active. */

const percentStep = (id: string, percent = 2): CommissionStep =>
	({
		...newStep(),
		id,
		node: { ...newNode('percent'), result: { kind: 'percent', percent, pay: { after: 'saleMonth' } } },
	}) as CommissionStep;
const bodyOf = (over: Partial<CommissionRuleSetBody> = {}): CommissionRuleSetBody => ({
	steps: [percentStep('step-1')],
	combine: 'sum',
	adjust: [],
	leavesOut: { saleEventPieces: false, discountAbovePercent: null },
	inForce: { from: null, to: null },
	...over,
});
const testSale = (id: string, expectedINR: number, over: Partial<CommissionTestSale> = {}) =>
	({
		id,
		name: `Sale ${id}`,
		locationId: 'loc_1',
		saleDate: '2026-11-20',
		employeeId: null,
		lines: [{ productId: 'p1', variationId: null, quantity: 1 }],
		expectedINR,
		...over,
	}) as CommissionTestSale;

const detailOf = (set: object = {}, over: object = {}) => ({
	ruleSet: {
		id: 'crs_1',
		name: 'Counter',
		description: 'All shops',
		use: 'counter',
		kind: 'own',
		premadeKey: null,
		copiedFromId: null,
		activeVersion: null,
		draft: bodyOf(),
		testSales: [],
		revision: 3,
		...set,
	},
	usage: { locationIds: [], exceptionIds: [] },
	usedAt: [],
	versions: [],
	issues: [],
	canActivate: true,
	...over,
});
const WHERE = {
	settings: { enabled: true, revision: 1 },
	shops: [{ locationId: 'loc_1', name: 'Test shop' }],
	designations: ['Manager'],
};
const staleOrNot = (code: string) => ({ error: { error: { message: code } } });

interface Options {
	detail?: ReturnType<typeof detailOf>;
	permissions?: string[];
	phone?: boolean;
	id?: string | null;
	where?: unknown;
	popups?: boolean;
}
const ALL = ['payroll.edit', 'payroll.post', 'category.index', 'accounts.index'];

async function setup(options: Options = {}) {
	const start = options.detail ?? detailOf();
	const gateway = {
		ruleSet: vi.fn(() => of(start)),
		where: vi.fn(() => (options.where === null ? throwError(() => new Error('down')) : of(options.where ?? WHERE))),
		tryIt: vi.fn((_body: unknown) => of({ status: 'worked', totalINR: 100 }) as never),
		save: vi.fn(
			(_id: string, body: { revision: number }) =>
				of(detailOf({ ...body, revision: body.revision + 1 })) as never,
		),
		activate: vi.fn(
			(_id: string, _body: unknown) =>
				of({ outcome: 'activated', version: 1, detail: detailOf({ activeVersion: 1, revision: 9 }) }) as never,
		),
		create: vi.fn((_body: unknown) => of(detailOf({ id: 'crs_copy' })) as never),
	};
	const picks = {
		follow: vi.fn(),
		kindOf: (field: string) => (field === 'line.product' ? 'product' : null),
		nameOf: (id: string) => `named ${id}`,
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const router = { navigate: vi.fn() };
	const popup = { close: vi.fn() };
	const modals = { open: vi.fn(() => popup) };
	const params = options.id === null ? {} : { id: 'crs_1' };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: CommissionGateway, useValue: gateway },
			{
				provide: PayrollGateway,
				useValue: {
					employees: () =>
						of([
							{ id: 'emp_1', name: 'Test Person', code: 'E001' },
							{ id: 'emp_2', name: 'Second Person', code: null },
						]),
				},
			},
			{
				provide: CategoryService,
				useValue: {
					getCategoryRows: () =>
						of([
							{ id: 'cat_1', path: 'Sarees › Silk', name: { en: 'Silk' } },
							{ id: 'cat_2', path: null, name: { en: 'Cotton' } },
							{ id: 'cat_3', path: null, name: {} },
						]),
				},
			},
			{ provide: NotificationService, useValue: notifier },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key,
				},
			},
			{ provide: AuthStore, useValue: { permissions: () => options.permissions ?? ALL } },
			{ provide: NgbModal, useValue: modals },
			{ provide: Router, useValue: router },
			{ provide: FmPhone, useValue: { is: () => options.phone ?? false } },
			{
				provide: ActivatedRoute,
				useValue: {
					paramMap: of(convertToParamMap(params)),
					snapshot: { paramMap: convertToParamMap(params) },
				},
			},
		],
	});
	TestBed.overrideComponent(CommissionRuleBuilder, {
		set: {
			imports: [],
			styleUrls: [],
			providers: [{ provide: CommissionPicks, useValue: picks }],
			template: options.popups === false ? '' : '<ng-template #changesPopup /><ng-template #versionsPopup />',
		},
	});
	const fixture = TestBed.createComponent(CommissionRuleBuilder);
	const c = fixture.componentInstance;
	const settle = async (ms = 20) => {
		fixture.detectChanges();
		await new Promise((done) => setTimeout(done, ms));
		fixture.detectChanges();
	};
	for (let i = 0; i < 100 && (i < 2 || (options.id !== null && !c.detail())); i += 1) await settle(5);
	await settle();
	return { c, fixture, gateway, picks, notifier, router, popup, modals, settle };
}

beforeEach(() => {
	h.confirm = true;
	h.asked.mockClear();
});

describe('opening a rule set', () => {
	it('shows what is saved, with the lists its conditions pick from', async () => {
		const { c, picks } = await setup();
		expect([c.name(), c.description(), c.use(), c.revision(), c.dirty()]).toEqual([
			'Counter',
			'All shops',
			'counter',
			3,
			false,
		]);
		expect(c.lists()).toEqual({
			categories: [
				{ value: 'cat_1', label: 'Sarees › Silk' },
				{ value: 'cat_2', label: 'Cotton' },
				{ value: 'cat_3', label: 'cat_3' },
			],
			shops: [{ value: 'loc_1', label: 'Test shop' }],
			designations: [{ value: 'Manager', label: 'Manager' }],
			people: [
				{ value: 'emp_1', label: 'Test Person · E001' },
				{ value: 'emp_2', label: 'Second Person' },
			],
		});
		expect(c.combineOptions().map((option) => option.value)).toEqual(['sum', 'highest']);
		expect(c.scopeOptions().map((option) => option.value)).toEqual(['eachLine']);
		expect([c.readOnly(), c.off(), c.shownName(), c.hasResult()]).toEqual([false, false, 'Counter', true]);
		expect(picks.follow).toHaveBeenCalled();
	});

	it('is read only for a pre-made set, on a phone and without Prepare or Pay payroll', async () => {
		const premade = await setup({ detail: detailOf({ kind: 'premade', premadeKey: 'same-percent' }) });
		expect([premade.c.readOnly(), premade.c.shownName()]).toEqual([true, 'scm_premade_same-percent']);
		expect(await premade.c.save()).toBe(false);
		expect((await setup({ phone: true })).c.readOnly()).toBe(true);
		const reader = await setup({ permissions: [], detail: detailOf({ testSales: [testSale('t1', 5)] }) });
		expect([reader.c.readOnly(), reader.c.canActivate(), reader.c.lists().people]).toEqual([true, false, []]);
		// Someone who may only read can't try a sale, so nothing is asked for the saved ones.
		await reader.settle(550);
		expect(reader.gateway.tryIt).not.toHaveBeenCalled();
		expect((await setup({ permissions: ['payroll.edit'] })).c.readOnly()).toBe(false);
	});

	it('says sales commission is switched off, and nothing while that is not known', async () => {
		const off = await setup({ where: { ...WHERE, settings: { enabled: false, revision: 1 } } });
		expect(off.c.off()).toBe(true);
		const unknown = await setup({ where: null });
		expect([unknown.c.off(), unknown.c.shopOptions(), unknown.c.lists().designations]).toEqual([false, [], []]);
	});

	it('without a set of its own shows blank blocks and does nothing', async () => {
		const { c, gateway } = await setup({ id: null });
		expect([c.id(), c.detail(), c.premade(), c.shownName()]).toEqual(['', null, false, '']);
		expect(c.errors().map((issue) => issue.code)).toEqual(['no_steps']);
		expect(c.usageWords()).toBe('ship_status_not_used');
		await c.confirmActivate();
		await c.makeCopy();
		await c.activate();
		expect([gateway.ruleSet, gateway.create, gateway.activate].map((fn) => fn.mock.calls.length)).toEqual([
			0, 0, 0,
		]);
	});

	it('says where it is used: the shops, else its exceptions, else not yet', async () => {
		const at = await setup({ detail: detailOf({}, { usedAt: ['Test shop', 'Second shop'] }) });
		expect(at.c.usageWords()).toBe('scm_status_used_at(Test shop, Second shop)');
		const by = await setup({ detail: detailOf({}, { usage: { locationIds: [], exceptionIds: ['x1', 'x2'] } }) });
		expect(by.c.usageWords()).toBe('ship_status_used_exceptions(2)');
	});

	it('keeps unsaved blocks when the saved ones are read again', async () => {
		const { c, gateway, settle } = await setup();
		c.name.set('Mine');
		c.touch();
		expect(TestBed.inject(UnsavedChanges).hasUnsaved()).toBe(true);
		gateway.ruleSet.mockReturnValue(of(detailOf({ name: 'Theirs', revision: 4 })));
		await c.query.refetch();
		await settle();
		expect([c.name(), c.revision()]).toEqual(['Mine', 3]);
		c.dirty.set(false);
		gateway.ruleSet.mockReturnValue(of(detailOf({ name: 'Theirs', revision: 5 })));
		await c.query.refetch();
		await settle();
		expect([c.name(), c.revision()]).toEqual(['Theirs', 5]);
	});
});

describe('editing the blocks', () => {
	it('steps back and forward through the edits, a new edit ending what could be redone', async () => {
		const { c } = await setup();
		c.undo();
		c.redo();
		expect(c.dirty()).toBe(false);
		c.addStep();
		c.removeStep(0);
		expect(c.body().steps).toHaveLength(1);
		c.undo();
		expect(c.body().steps).toHaveLength(2);
		c.undo();
		expect([c.body().steps.length, c.canUndo(), c.canRedo()]).toEqual([1, false, true]);
		c.redo();
		expect(c.body().steps).toHaveLength(2);
		c.patchBody({ combine: 'highest' });
		expect([c.canRedo(), c.canUndo(), c.body().combine]).toEqual([false, true, 'highest']);
	});

	it('adds, changes, copies and moves steps, five at most', async () => {
		const { c } = await setup();
		c.addStep();
		c.setStep(1, { node: newNode('nothing') });
		expect(c.body().steps.map((step) => step.node?.kind)).toEqual(['result', 'result']);
		c.duplicate(0);
		c.duplicate(9);
		const [first, copy] = c.body().steps;
		expect(copy?.id).not.toBe(first?.id);
		expect(copy?.node).toMatchObject({ result: { kind: 'percent', percent: 2 } });
		c.drop({ previousIndex: 0, currentIndex: 0 } as never);
		c.drop({ previousIndex: 0, currentIndex: 2 } as never);
		expect(c.body().steps[2]?.id).toBe('step-1');
		expect(c.combineNumber()).toBe(4);
		c.addStep();
		c.addStep();
		c.addStep();
		c.duplicate(0);
		expect(c.body().steps).toHaveLength(5);
	});

	it('leaves out pieces sold far below MRP only while the limit is ticked and typed', async () => {
		const { c, settle } = await setup();
		const limit = () => c.body().leavesOut.discountAbovePercent;
		c.setDiscountLimitOn(true);
		expect([c.discountLimitOn(), limit()]).toEqual([true, null]);
		c.setDiscountLimitOn(false);
		expect(c.dirty()).toBe(false);
		const typed = ['30', '150', '-5', 'x', '', null].map((value) => {
			c.setDiscountLimit(value);
			return limit();
		});
		expect(typed).toEqual([30, 100, 0, null, null, null]);
		c.setDiscountLimit('30');
		await settle();
		expect(c.discountLimitOn()).toBe(true);
		c.setDiscountLimitOn(false);
		expect([c.discountLimitOn(), limit()]).toEqual([false, null]);
	});

	it('holds the days it is in force and the total’s adjustments', async () => {
		const { c } = await setup();
		c.setInForce({ from: '2026-10-01', to: '' });
		expect(c.body().inForce).toEqual({ from: '2026-10-01', to: null });
		c.addAdjust('maximum');
		c.addAdjust('roundDown');
		c.setAdjustValue(0, '500');
		c.setAdjustValue(1, '10');
		expect(c.body().adjust.map((adjust) => c.adjustValue(adjust))).toEqual([500, 10]);
		for (const typed of ['', null, 'x']) {
			c.setAdjustValue(0, typed);
			expect(c.adjustValue(c.body().adjust[0]!)).toBeNull();
		}
		c.removeAdjust(0);
		expect(c.body().adjust.map((adjust) => adjust.kind)).toEqual(['roundDown']);
	});

	it('names each mistake, its step and its field, and stops the set being made active', async () => {
		const { c, gateway } = await setup();
		c.addStep();
		expect(c.errors().map((issue) => c.issueText(issue))).toEqual(['ship_issue_in_step(2)ship_issue_step_empty']);
		expect(c.errorIds()).toEqual(new Set([c.body().steps[1]?.id]));
		expect(c.warnings()).toEqual([]);
		const said = (issue: object) =>
			c.issueText({ severity: 'error', blockId: 'b', stepId: null, ...issue } as never);
		expect(said({ code: 'round_down_zero' })).toBe('scm_issue_round_down_zero');
		expect(said({ code: 'value_missing', stepId: 'gone', params: { field: 'bill.value', at: 3 } })).toBe(
			'ship_issue_value_missing(scm_f_bill_value|3)',
		);
		await c.activate();
		await c.confirmActivate();
		expect(gateway.activate).not.toHaveBeenCalled();
	});

	it('writes the blocks in plain words, a category by its name and a product by the pick list’s', async () => {
		const only = (field: string, value: string) =>
			bodyOf({
				steps: [
					{
						...newStep(),
						id: 'step-1',
						node: {
							...newNode('if'),
							when: {
								kind: 'group',
								id: 'g1',
								join: 'all',
								items: [{ kind: 'condition', id: 'c1', field, op: 'is', value }],
							},
							then: percentStep('x').node,
						},
					} as unknown as CommissionStep,
				],
			});
		const { c } = await setup({ detail: detailOf({ draft: only('line.category', 'cat_1') }) });
		const words = () => JSON.stringify(c.words());
		expect(words()).toContain('Sarees › Silk');
		c.edit(only('line.product', 'prod_1'));
		expect(words()).toContain('named prod_1');
		c.edit(only('line.category', 'cat_gone'));
		expect(words()).toContain('cat_gone');
		c.setInForce({ from: '2026-10-01', to: '' });
		expect(words()).toContain('Oct 2026');
	});
});

describe('the saved test sales', () => {
	it('are worked out again as the blocks change: a shop’s own, the first shop for one with none', async () => {
		const sales = [testSale('t1', 100), testSale('t2', 90, { locationId: null, saleDate: null } as never)];
		const { c, gateway, settle } = await setup({ detail: detailOf({ testSales: sales }) });
		gateway.tryIt.mockReturnValueOnce(of({ status: 'none', totalINR: 0 }) as never);
		await settle(600);
		expect(gateway.tryIt.mock.calls.map(([body]) => body)).toEqual([
			expect.objectContaining({ locationId: 'loc_1', saleDate: '2026-11-20', paidBy: ['cash'] }),
			expect.objectContaining({ locationId: 'loc_1', saleDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }),
		]);
		expect(c.testSaleNow()).toEqual({ t1: null, t2: 100 });
		expect(c.changedSales().map((sale) => sale.id)).toEqual(['t1', 't2']);
		expect(c.changesAllWorked()).toBe(false);
		gateway.tryIt.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		c.setInForce({ from: '2026-10-01', to: '' });
		await settle(600);
		expect(c.testSaleNow()).toEqual({ t1: null, t2: 100 });
	});

	it('wait while there is no shop to try them at', async () => {
		const sales = [testSale('t1', 100, { locationId: null } as never)];
		const { c, gateway, settle } = await setup({ detail: detailOf({ testSales: sales }), where: null });
		await settle(600);
		expect(gateway.tryIt).not.toHaveBeenCalled();
		expect([c.testSaleNow(), c.changedSales()]).toEqual([{}, []]);
	});

	it('are added and removed as edits of the set', async () => {
		const { c, notifier } = await setup();
		c.addTestSale(testSale('t1', 100));
		expect([c.testSales().length, c.dirty()]).toEqual([1, true]);
		expect(notifier.showSuccess).toHaveBeenCalledWith('scm_test_sale_added');
		c.dirty.set(false);
		c.removeTestSale('t1');
		expect([c.testSales().length, c.dirty()]).toEqual([0, true]);
	});

	it('accepted at their new amounts are forgotten by the next edit', async () => {
		const { c, gateway, settle } = await setup({ detail: detailOf({ testSales: [testSale('t1', 80)] }) });
		await settle(600);
		c.acceptNewAmounts();
		expect(c.accepted()).toEqual([{ testSaleId: 't1', name: 'Sale t1', fromINR: 80, toINR: 100 }]);
		expect(c.changesAllWorked()).toBe(true);
		c.addAdjust('maximum');
		await settle();
		expect(c.accepted()).toBeNull();
		gateway.tryIt.mockReturnValue(of({ status: 'none', totalINR: 0 }) as never);
		c.removeAdjust(0);
		await settle(600);
		c.acceptNewAmounts();
		expect(c.accepted()).toEqual([{ testSaleId: 't1', name: 'Sale t1', fromINR: 80, toINR: null }]);
	});
});

describe('saving a draft', () => {
	it('sends the whole set at the revision it was read at, and says whether a version is in force', async () => {
		const { c, gateway, notifier } = await setup();
		c.name.set('  Counter 2 ');
		c.addAdjust('maximum');
		expect(await c.save()).toBe(true);
		expect(gateway.save).toHaveBeenCalledWith('crs_1', {
			name: 'Counter 2',
			description: 'All shops',
			use: 'counter',
			draft: c.body(),
			testSales: [],
			revision: 3,
		});
		expect([c.revision(), c.dirty(), c.busy()]).toEqual([4, false, false]);
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('scm_draft_saved_inactive');
		gateway.save.mockReturnValueOnce(of(detailOf({ activeVersion: 2, revision: 5 })) as never);
		await c.save();
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('scm_draft_saved');
	});

	it('refused keeps the edits and says why; a second press while it saves does nothing', async () => {
		const { c, gateway, notifier } = await setup();
		gateway.save.mockReturnValueOnce(throwError(() => staleOrNot('rule_set_not_active')) as never);
		c.touch();
		expect(await c.save()).toBe(false);
		expect(notifier.showError).toHaveBeenCalledWith('ship_err_rule_set_not_active');
		expect([c.dirty(), c.busy()]).toEqual([true, false]);
		c.busy.set(true);
		expect(await c.save()).toBe(false);
		expect(gateway.save).toHaveBeenCalledTimes(1);
	});
});

describe('making a version active', () => {
	it('asks first, naming the next version and how the test sales stand, then does it', async () => {
		const { c, gateway, notifier } = await setup({
			detail: detailOf({}, { versions: [{ version: 4 }, { version: 2 }] }),
		});
		h.confirm = false;
		await c.confirmActivate();
		expect(h.asked).toHaveBeenLastCalledWith(
			expect.objectContaining({ params: { version: 5 }, items: ['scm_no_sales_to_check(0)'] }),
		);
		expect(gateway.activate).not.toHaveBeenCalled();
		h.confirm = true;
		await c.confirmActivate();
		expect(gateway.activate).toHaveBeenCalledWith('crs_1', { revision: 3, acceptChanges: [] });
		expect(gateway.save).not.toHaveBeenCalled();
		expect(notifier.showSuccess).toHaveBeenCalledWith('ship_activated(1)');
		expect(c.dirty()).toBe(false);
	});

	it('saves unsaved blocks first, and stops when that is refused', async () => {
		const { c, gateway, notifier } = await setup();
		c.touch();
		gateway.save.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await c.activate();
		expect(gateway.activate).not.toHaveBeenCalled();
		await c.activate();
		expect(gateway.activate).toHaveBeenCalledWith('crs_1', { revision: 4, acceptChanges: [] });
		// The quiet save has no message of its own: only the new version is told.
		expect(notifier.showSuccess.mock.calls).toEqual([['ship_activated(1)']]);
	});

	it('with every test sale still giving its amount says they match', async () => {
		const { c, settle } = await setup({ detail: detailOf({ testSales: [testSale('t1', 100)] }) });
		await settle(600);
		await c.confirmActivate();
		expect(h.asked).toHaveBeenLastCalledWith(expect.objectContaining({ items: ['scm_all_sales_match(1)'] }));
	});

	it('with changed test sales lists them, then goes ahead once their new amounts are accepted', async () => {
		const { c, gateway, modals, popup, settle } = await setup({
			detail: detailOf({ testSales: [testSale('t1', 80)] }),
		});
		await settle(600);
		const changes = [
			{ testSaleId: 't1', name: 'Sale t1', fromINR: 80, toINR: 100 },
			{ testSaleId: 't2', name: 'Sale t2', fromINR: 10, toINR: null },
		];
		gateway.activate.mockReturnValueOnce(of({ outcome: 'testSalesChanged', changes }) as never);
		await c.confirmActivate();
		expect(h.asked).not.toHaveBeenCalled();
		expect(modals.open).toHaveBeenCalledTimes(1);
		expect([c.changes(), c.changesAcceptable()]).toEqual([changes, false]);
		// The pop-up's own Yes sends the amounts that still work out, and closes it.
		await c.activate(changes);
		expect(gateway.activate).toHaveBeenLastCalledWith('crs_1', {
			revision: 3,
			acceptChanges: [{ testSaleId: 't1', toINR: 100 }],
		});
		expect(popup.close).toHaveBeenCalledTimes(1);
	});

	it('names how many changed amounts were accepted, and sends them', async () => {
		const { c, gateway, settle } = await setup({ detail: detailOf({ testSales: [testSale('t1', 80)] }) });
		await settle(600);
		c.acceptNewAmounts();
		await c.confirmActivate();
		expect(h.asked).toHaveBeenLastCalledWith(expect.objectContaining({ items: ['scm_sales_accepted(1)'] }));
		expect(gateway.activate).toHaveBeenLastCalledWith('crs_1', {
			revision: 3,
			acceptChanges: [{ testSaleId: 't1', toINR: 100 }],
		});
	});

	it('says to fix the blocks when the server finds a mistake, and why when it is refused', async () => {
		const { c, gateway, notifier } = await setup({ popups: false });
		gateway.activate.mockReturnValueOnce(of({ outcome: 'invalid', issues: [] }) as never);
		await c.activate();
		expect(notifier.showError).toHaveBeenLastCalledWith('ship_fix_first');
		gateway.activate.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await c.activate();
		expect(notifier.showError).toHaveBeenLastCalledWith('ship_err_general');
		gateway.activate.mockReturnValueOnce(of({ outcome: 'testSalesChanged', changes: [] }) as never);
		await c.activate();
		expect([c.changesAcceptable(), c.busy()]).toEqual([true, false]);
	});
});

describe('its versions and its copy', () => {
	it('opens the list of versions where the page has it', async () => {
		const open = await setup();
		open.c.showVersions();
		expect(open.modals.open).toHaveBeenCalledTimes(1);
		const without = await setup({ popups: false });
		without.c.showVersions();
		expect(without.modals.open).not.toHaveBeenCalled();
	});

	it('copies a pre-made set under its own name and opens the copy, or says why not', async () => {
		const { c, gateway, router, notifier } = await setup({
			detail: detailOf({ kind: 'premade', premadeKey: 'same-percent' }),
		});
		await c.makeCopy();
		expect(gateway.create).toHaveBeenCalledWith({
			name: 'ship_copy_name(scm_premade_same-percent)',
			description: 'All shops',
			use: 'counter',
			copyFromId: 'crs_1',
		});
		expect(router.navigate).toHaveBeenCalledWith(['/setting/commission-rules', 'crs_copy']);
		gateway.create.mockReturnValueOnce(throwError(() => new Error('down')) as never);
		await c.makeCopy();
		expect(notifier.showError).toHaveBeenCalledWith('ship_err_general');
	});
});

describe('the figures the page writes', () => {
	it('are rupees with paise and Indian days', async () => {
		const { c } = await setup();
		expect(c.money(1_234.5)).toBe('₹1,234.50');
		expect(c.day('2026-10-01')).toContain('Oct 2026');
	});
});
