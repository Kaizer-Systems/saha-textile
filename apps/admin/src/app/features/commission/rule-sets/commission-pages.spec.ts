import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { refused } from '@core/accounts/cash-short.testing';
import { CommissionGateway } from '@core/commission/commission.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CommissionRuleSets, commissionRuleSetNameKey } from './commission-rule-sets';
import { NewCommissionRuleSet } from './new-commission-rule-set';
import { WhereCommissionApplies } from '../where/where-commission-applies';

const h = vi.hoisted(() => ({ confirm: true, asked: vi.fn() }));
vi.mock('@features/purchasing/shared/popups', () => ({
	askConfirm: async (...args: unknown[]) => {
		h.asked(args[1]);
		return h.confirm;
	},
}));

/** Settings › Commission rules: the list, a new rule set, and Where commission rules apply (Salesman and commission brief). */

const down = () => throwError(() => new Error('down')) as never;
const refusal = (code: string) => throwError(() => ({ error: { error: { message: code } } })) as never;

const setRow = (id: string, set: object = {}, over: object = {}) => ({
	ruleSet: {
		id,
		name: `Set ${id}`,
		description: 'words',
		use: 'counter',
		kind: 'own',
		premadeKey: null,
		activeVersion: 1,
		revision: 2,
		updatedAt: '2026-11-20T20:00:00.000Z',
		...set,
	},
	usage: { locationIds: [], exceptionIds: [] },
	usedAt: [],
	updatedByName: 'Test Person',
	...over,
});
const SETS = [
	setRow('a'),
	setRow('b', { activeVersion: null }),
	setRow('p', { kind: 'premade', premadeKey: 'same-percent' }),
];
const exceptionOf = (id: string, over: object = {}, words: object = {}) => ({
	exception: {
		id,
		target: { kind: 'employee', employeeId: 'emp_1' },
		locationId: 'loc_1',
		choice: { kind: 'ruleSet', ruleSetId: 'a' },
		note: 'why',
		...over,
	},
	employeeName: 'Test Person',
	employeeCode: 'E001',
	locationName: 'Test shop',
	ruleSetName: 'Set a',
	activeVersion: 1,
	...words,
});
const WHERE = {
	settings: { enabled: true, revision: 7 },
	shops: [
		{ locationId: 'loc_1', name: 'Test shop', enabled: true, ruleSetId: 'a', since: '2026-10-01' },
		{ locationId: 'loc_2', name: 'Second shop', enabled: false, ruleSetId: null, since: null },
	],
	ruleSets: [
		{ id: 'a', name: 'Set a', activeVersion: 1 },
		{ id: 'b', name: 'Set b', activeVersion: null },
	],
	designations: ['Manager'],
	people: [
		{ employeeId: 'emp_1', name: 'Test Person', code: 'E001' },
		{ employeeId: 'emp_2', name: 'Second Person', code: null },
	],
	exceptions: [exceptionOf('x1')],
};

interface Options {
	sets?: unknown;
	where?: unknown;
	permissions?: string[];
	template?: string;
}
async function open<T>(type: Type<T>, options: Options = {}) {
	const answer = (value: unknown) => (value === null ? down() : of(value));
	const gateway = {
		ruleSets: vi.fn(() => answer(options.sets === undefined ? SETS : options.sets)),
		where: vi.fn(() => answer(options.where === undefined ? WHERE : options.where)),
		create: vi.fn((_body: unknown, _copyOf?: string) => of({ ruleSet: { id: 'made' } }) as never),
		remove: vi.fn((_id: string, _revision: number) => of({ ok: true }) as never),
		setSwitch: vi.fn((_body: unknown) => of(WHERE) as never),
		saveShops: vi.fn((_body: unknown) => of(WHERE) as never),
		saveException: vi.fn((_id: string | null, _body: unknown) => of({}) as never),
		removeException: vi.fn((_id: string) => of({ ok: true }) as never),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const router = { navigate: vi.fn() };
	const popup = { close: vi.fn() };
	const modals = { open: vi.fn(() => popup) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: CommissionGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: Router, useValue: router },
			{ provide: NgbModal, useValue: modals },
			{ provide: AuthStore, useValue: { permissions: () => options.permissions ?? ['payroll.post'] } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
				},
			},
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: options.template ?? '' } });
	const fixture = TestBed.createComponent(type);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
		fixture.detectChanges();
	};
	await settle();
	return { c: fixture.componentInstance, gateway, notifier, router, modals, popup, settle };
}

beforeEach(() => {
	h.confirm = true;
	h.asked.mockClear();
});

describe('the rule sets', () => {
	it('are listed by who made them and whether one is still a draft', async () => {
		const { c } = await open(CommissionRuleSets);
		expect(c.filters.map((filter) => [filter, c.count(filter)])).toEqual([
			['all', 3],
			['own', 2],
			['premade', 1],
			['drafts', 1],
		]);
		c.filter.set('drafts');
		expect(c.rows().map((row) => row.ruleSet.id)).toEqual(['b']);
		expect(c.off()).toBe(false);
		const unread = await open(CommissionRuleSets, { sets: null, where: null });
		expect([unread.c.rows(), unread.c.count('all'), unread.c.off()]).toEqual([[], '—', false]);
		const off = await open(CommissionRuleSets, {
			where: { ...WHERE, settings: { enabled: false, revision: 7 } },
		});
		expect(off.c.off()).toBe(true);
	});

	it('are named in the reader’s language when pre-made, else as they were named', () => {
		expect(commissionRuleSetNameKey({ kind: 'premade', premadeKey: 'same-percent' })).toBe(
			'scm_premade_same-percent',
		);
		expect(commissionRuleSetNameKey({ kind: 'premade', premadeKey: null })).toBeNull();
		expect(commissionRuleSetNameKey({ kind: 'own', premadeKey: null })).toBeNull();
	});

	it('say where they are used, and who edited them last and when in India', async () => {
		const { c } = await open(CommissionRuleSets);
		const row = (over: object = {}, set: object = {}) => setRow('a', set, over) as never;
		expect(c.whereUsed(row())).toEqual([]);
		expect(
			c.whereUsed(row({ usedAt: ['Test shop'], usage: { locationIds: ['loc_1'], exceptionIds: ['x1', 'x2'] } })),
		).toEqual(['Test shop', 'ship_used_exceptions(2)']);
		expect(c.edited(row())).toBe('21 Nov · Test');
		expect(c.edited(row({ updatedByName: null }))).toBe('21 Nov');
		expect(c.edited(row({}, { updatedAt: null }))).toBe('—');
		expect(c.edited(SETS[2] as never)).toBe('—');
	});

	it('are edited by whoever prepares payroll, only viewed by others, and pre-made ones never', async () => {
		const may = async (permissions: string[]) => {
			const { c } = await open(CommissionRuleSets, { permissions });
			return [c.edits(SETS[0] as never), c.edits(SETS[2] as never), c.canPost()];
		};
		expect(await may(['payroll.post'])).toEqual([true, false, true]);
		expect(await may(['payroll.edit'])).toEqual([true, false, false]);
		expect(await may([])).toEqual([false, false, false]);
	});

	it('are copied under their own name, the copy opening at once', async () => {
		const { c, gateway, router, notifier } = await open(CommissionRuleSets);
		await c.copy(SETS[0] as never);
		// Named by the set it copies: the page stays open over the copies of several.
		expect(gateway.create).toHaveBeenLastCalledWith(
			{ name: 'ship_copy_name(Set a)', description: 'words', use: 'counter', copyFromId: 'a' },
			'a',
		);
		expect(router.navigate).toHaveBeenCalledWith(['/setting/commission-rules', 'made']);
		await c.copy(SETS[2] as never);
		expect(gateway.create).toHaveBeenLastCalledWith(
			expect.objectContaining({ name: 'ship_copy_name(scm_premade_same-percent)' }),
			expect.any(String),
		);
		gateway.create.mockReturnValueOnce(refusal('rule_set_not_active'));
		await c.copy(SETS[0] as never);
		expect(notifier.showError).toHaveBeenCalledWith('ship_err_rule_set_not_active');
	});

	it('are deleted only when nothing uses them, after asking', async () => {
		const { c, gateway, notifier } = await open(CommissionRuleSets);
		for (const usage of [
			{ locationIds: ['loc_1'], exceptionIds: [] },
			{ locationIds: [], exceptionIds: ['x1'] },
		])
			await c.remove(setRow('a', {}, { usage }) as never);
		expect(notifier.showError.mock.calls).toEqual([['ship_err_rule_set_in_use'], ['ship_err_rule_set_in_use']]);
		expect(h.asked).not.toHaveBeenCalled();
		h.confirm = false;
		await c.remove(SETS[0] as never);
		expect(gateway.remove).not.toHaveBeenCalled();
		h.confirm = true;
		await c.remove(SETS[0] as never);
		expect(gateway.remove).toHaveBeenCalledWith('a', 2);
		expect(notifier.showSuccess).toHaveBeenCalledWith('ship_rule_set_deleted');
		gateway.remove.mockReturnValueOnce(refusal('rule_set_in_use'));
		await c.remove(SETS[0] as never);
		expect(notifier.showError).toHaveBeenLastCalledWith('ship_err_rule_set_in_use');
	});
});

describe('a new rule set', () => {
	it('starts blank or from a pre-made one, each with its own icon', async () => {
		const { c } = await open(NewCommissionRuleSet);
		expect(c.premades().map((set) => set.id)).toEqual(['p']);
		expect([c.icon('same-percent'), c.icon('unknown'), c.icon(null)]).toEqual([
			'ri-percent-line',
			'ri-file-list-3-line',
			'ri-file-list-3-line',
		]);
		expect((await open(NewCommissionRuleSet, { sets: null })).c.premades()).toEqual([]);
	});

	it('needs a name, is made once and opens at once', async () => {
		const { c, gateway, router } = await open(NewCommissionRuleSet);
		c.name.set('   ');
		await c.create();
		expect(gateway.create).not.toHaveBeenCalled();
		c.name.set(' Festival ');
		c.use.set('both');
		c.from.set('p');
		c.busy.set(true);
		await c.create();
		expect(gateway.create).not.toHaveBeenCalled();
		c.busy.set(false);
		await c.create();
		expect(gateway.create).toHaveBeenCalledWith({
			name: 'Festival',
			description: '',
			use: 'both',
			copyFromId: 'p',
		});
		expect(router.navigate).toHaveBeenCalledWith(['/setting/commission-rules', 'made']);
		expect(c.busy()).toBe(false);
	});

	it('refused stays on the page with the reason', async () => {
		const { c, gateway, router, notifier } = await open(NewCommissionRuleSet);
		gateway.create.mockReturnValueOnce(down());
		c.name.set('Festival');
		await c.create();
		expect(notifier.showError).toHaveBeenCalledWith('ship_err_general');
		expect([router.navigate.mock.calls.length, c.busy()]).toEqual([0, false]);
	});
});

describe('where commission rules apply', () => {
	it('offers the active rule sets with their version, the shops, the designations and the people', async () => {
		const { c } = await open(WhereCommissionApplies);
		expect(c.ruleSetOptions()).toEqual([
			{ value: '', label: 'ship_choose_rule_set' },
			{ value: 'a', label: 'Set a · V1' },
		]);
		expect(c.choiceOptions().map((option) => option.value)).toEqual(['a', 'none']);
		expect(c.shopOptions().map((option) => option.label)).toEqual(['scm_every_shop', 'Test shop', 'Second shop']);
		expect(c.designationOptions()).toEqual([{ value: 'Manager', label: 'Manager' }]);
		expect(c.personOptions().map((option) => option.label)).toEqual(['Test Person · E001', 'Second Person']);
		expect([c.ruleSetLabel(null, 1), c.ruleSetLabel('Set', null)]).toEqual(['—', 'Set']);
		expect(c.day('2026-10-01')).toContain('Oct 2026');
	});

	it('is empty and changes nothing until it is read', async () => {
		const { c, gateway } = await open(WhereCommissionApplies, { where: null, permissions: [] });
		expect([c.on(), c.canChange(), c.shops(), c.changed(), c.missing()]).toEqual([false, false, [], false, false]);
		expect(
			[c.ruleSetOptions(), c.shopOptions(), c.designationOptions(), c.personOptions()].map((o) => o.length),
		).toEqual([1, 1, 0, 0]);
		c.saveShops();
		await c.toggle({ checked: true } as HTMLInputElement);
		expect(h.asked).not.toHaveBeenCalled();
		expect(gateway.saveShops).not.toHaveBeenCalled();
		c.patchShop('loc_1', { enabled: true });
		expect(c.changed()).toBe(false);
	});

	it('is switched on or off for the business only after a yes, showing what is saved until then', async () => {
		const { c, gateway, notifier } = await open(WhereCommissionApplies);
		const off = { checked: false } as HTMLInputElement;
		h.confirm = false;
		await c.toggle(off);
		expect([off.checked, gateway.setSwitch.mock.calls.length]).toEqual([true, 0]);
		h.confirm = true;
		await c.toggle({ checked: false } as HTMLInputElement);
		expect(h.asked).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'scm_switch_off_title' }));
		expect(gateway.setSwitch).toHaveBeenLastCalledWith({ enabled: false, revision: 7 });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('scm_switched_off');
		await c.toggle({ checked: true } as HTMLInputElement);
		expect(h.asked).toHaveBeenLastCalledWith(
			expect.objectContaining({ title: 'scm_switch_on_title', yes: 'scm_switch_on_yes' }),
		);
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('scm_switched_on');
		gateway.setSwitch.mockReturnValueOnce(down());
		await c.toggle({ checked: false } as HTMLInputElement);
		expect([notifier.showError.mock.calls.at(-1), c.saving()]).toEqual([['ship_err_general'], false]);
		c.saving.set(true);
		await c.toggle({ checked: false } as HTMLInputElement);
		expect(gateway.setSwitch).toHaveBeenCalledTimes(3);
	});

	it('saves the shops once each one that is on has its rule set', async () => {
		const { c, gateway, notifier } = await open(WhereCommissionApplies);
		expect([c.changed(), c.missing()]).toEqual([false, false]);
		c.patchShop('loc_2', { enabled: true });
		expect([c.changed(), c.missing()]).toEqual([true, true]);
		c.saveShops();
		expect(gateway.saveShops).not.toHaveBeenCalled();
		c.patchShop('loc_2', { ruleSetId: 'a' });
		c.saveShops();
		expect(gateway.saveShops).toHaveBeenCalledWith({
			shops: [
				{ locationId: 'loc_1', enabled: true, ruleSetId: 'a' },
				{ locationId: 'loc_2', enabled: true, ruleSetId: 'a' },
			],
			revision: 7,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('scm_shops_saved');
		gateway.saveShops.mockReturnValueOnce(refusal('commission_shop_twice'));
		c.saveShops();
		expect(notifier.showError).toHaveBeenCalledWith('scm_err_commission_shop_twice');
		c.shops.update((shops) => [...shops, { ...shops[0]!, locationId: 'new' }]);
		expect(c.changed()).toBe(true);
		c.shops.set(WHERE.shops.map((shop) => ({ ...shop, ruleSetId: 'a' })));
		expect(c.changed()).toBe(true);
	});

	it('reads an exception as who, at which shop, and what they get', async () => {
		const { c } = await open(WhereCommissionApplies);
		const said = (row: object) => [c.appliesTo(row as never), c.choiceLabel(row as never)];
		expect(said(exceptionOf('x1'))).toEqual(['Test Person · E001 · Test shop', 'Set a · V1']);
		expect(
			said(
				exceptionOf(
					'x2',
					{ target: { kind: 'designation', designation: 'Manager' }, choice: { kind: 'none' } },
					{ locationName: null },
				),
			),
		).toEqual(['scm_exception_designation(Manager) · scm_every_shop_lower', 'scm_no_commission']);
		expect(c.appliesTo(exceptionOf('x3', {}, { employeeName: null, employeeCode: null }) as never)).toBe(
			'emp_1 · Test shop',
		);
	});

	it('adds an exception for a person or a designation, at every shop or one', async () => {
		const { c, gateway, modals, popup, notifier } = await open(WhereCommissionApplies, {
			template: '<ng-template #exceptionPopup />',
		});
		c.patch({ note: 'nothing open' });
		c.saveException();
		expect([c.draft(), c.draftValid()]).toEqual([null, false]);
		c.add();
		expect(modals.open).toHaveBeenCalledTimes(1);
		c.saveException();
		c.patch({ choice: 'none' });
		expect(c.draftValid()).toBe(false);
		c.patch({ employeeId: 'emp_2', note: ' long leave ' });
		c.saveException();
		expect(gateway.saveException).toHaveBeenLastCalledWith(
			null,
			{
				target: { kind: 'employee', employeeId: 'emp_2' },
				locationId: null,
				choice: { kind: 'none' },
				note: 'long leave',
			},
			null,
		);
		expect(popup.close).toHaveBeenCalledTimes(1);
		expect(notifier.showSuccess).toHaveBeenCalledWith('ship_exception_saved');
		c.patch({ kind: 'designation' });
		expect(c.draftValid()).toBe(false);
		c.patch({ designation: 'Manager', locationId: 'loc_1', choice: 'a' });
		gateway.saveException.mockReturnValueOnce(down());
		c.saveException();
		expect(gateway.saveException).toHaveBeenLastCalledWith(
			null,
			{
				target: { kind: 'designation', designation: 'Manager' },
				locationId: 'loc_1',
				choice: { kind: 'ruleSet', ruleSetId: 'a' },
				note: 'long leave',
			},
			null,
		);
		expect(notifier.showError).toHaveBeenCalledWith('ship_err_general');
	});

	it('changes an exception from what it holds, keeping its person', async () => {
		const { c, modals, gateway, notifier } = await open(WhereCommissionApplies);
		const updatedAt = '2026-12-30T06:00:00.000Z';
		c.edit(exceptionOf('x1', { updatedAt }) as never);
		expect(modals.open).not.toHaveBeenCalled();
		expect(c.draft()).toEqual({
			id: 'x1',
			updatedAt,
			kind: 'employee',
			employeeId: 'emp_1',
			designation: '',
			locationId: 'loc_1',
			choice: 'a',
			note: 'why',
		});
		expect(c.personName(c.draft()!)).toBe('Test Person · E001');
		expect(c.personName({ ...c.draft()!, id: 'gone' })).toBe('emp_1');
		c.patch({ note: 'on leave' });
		gateway.saveException.mockReturnValueOnce(throwError(() => refused('stale_revision')) as never);
		c.saveException();
		expect(gateway.saveException).toHaveBeenCalledWith(
			'x1',
			expect.objectContaining({ note: 'on leave' }),
			updatedAt,
		);
		// Somebody else's went in first: what was typed stays in the pop-up.
		expect(notifier.showError).toHaveBeenCalledWith('ship_err_stale_revision');
		expect(c.draft()).toMatchObject({ id: 'x1', note: 'on leave' });
		// One saved before exceptions carried a day has none to name.
		c.edit(exceptionOf('x1') as never);
		expect(c.draft()?.updatedAt).toBeNull();
		c.edit(
			exceptionOf('x2', {
				target: { kind: 'designation', designation: 'Manager' },
				locationId: null,
				choice: { kind: 'none' },
			}) as never,
		);
		expect(c.draft()).toMatchObject({
			kind: 'designation',
			designation: 'Manager',
			employeeId: '',
			choice: 'none',
		});
	});

	it('deletes an exception after a yes that names who it was for', async () => {
		const { c, gateway, notifier } = await open(WhereCommissionApplies);
		h.confirm = false;
		await c.remove(exceptionOf('x1') as never);
		expect(gateway.removeException).not.toHaveBeenCalled();
		expect(h.asked).toHaveBeenCalledWith(
			expect.objectContaining({ params: { who: 'Test Person · E001 · Test shop' } }),
		);
		h.confirm = true;
		await c.remove(exceptionOf('x1') as never);
		expect(gateway.removeException).toHaveBeenCalledWith('x1');
		expect(notifier.showSuccess).toHaveBeenCalledWith('ship_exception_deleted');
		gateway.removeException.mockReturnValueOnce(down());
		await c.remove(exceptionOf('x1') as never);
		expect(notifier.showError).toHaveBeenCalledWith('ship_err_general');
	});
});
