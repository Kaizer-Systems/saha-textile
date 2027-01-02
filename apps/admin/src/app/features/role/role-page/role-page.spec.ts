import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { PERMISSION_MODULES } from '@core/admin-roles/permission-modules';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';

import { RolePage, roleKeyFromName } from './role-page';

/** Add role and Edit role (Users and Roles brief, pictures 7, 8 and 9): what may be ticked, and what a save says and does. */

/** Permissions the registry holds and no module places yet: none today, so a test names one. */
const registry = vi.hoisted(() => ({ gained: [] as string[] }));
vi.mock('@core/admin-roles/permission-modules', async (original) => {
	const actual = await original<typeof import('@core/admin-roles/permission-modules')>();
	return { ...actual, unplaced: (codes: readonly string[]) => [...actual.unplaced(codes), ...registry.gained] };
});
beforeEach(() => {
	registry.gained = [];
});

/** When each role was last saved, and somebody else's save after it. */
const SAVED_AT = '2026-12-31T10:00:00.000Z';
const SAVED_SINCE = '2026-12-31T10:05:00.000Z';

const role = (id: string, over: object = {}) => ({
	id,
	key: id,
	label: id,
	description: null as string | null,
	baseRole: 'staff',
	isSystem: false,
	permissions: [] as string[],
	updatedAt: SAVED_AT,
	...over,
});
const ROLES = [
	role('manager', {
		label: 'Manager',
		description: 'Runs one shop',
		permissions: ['tag.index', 'tag.create', 'cash.count'],
	}),
	role('administrator', {
		label: 'Administrator',
		isSystem: true,
		baseRole: 'admin',
		permissions: ['role.index', 'role.create', 'tax.index', 'tag.index'],
	}),
	role('empty', { label: 'Empty' }),
];
const holder = (id: string, over: object = {}) => ({
	id,
	firstName: null,
	surname: null,
	displayName: null,
	email: null,
	...over,
});
const refusal = (code: string) => throwError(() => ({ error: { error: { issues: [{ code }] } } }));

interface Options {
	id?: string;
	from?: string;
	roles?: unknown[];
	permissions?: string[];
	administrator?: boolean;
	level?: string;
	holders?: unknown[];
	people?: (ask: number) => unknown;
	create?: (attempt: number) => unknown;
	update?: () => unknown;
	seeKept?: () => unknown;
}
async function open(options: Options = {}) {
	const permissions = options.permissions ?? [
		'role.create',
		'role.update',
		'admin_user.index',
		'tag.index',
		'tag.create',
		'cash.count',
	];
	const holders = options.holders ?? [];
	let attempt = 0;
	let asks = 0;
	const gateway = {
		create: vi.fn((_role: unknown) => (options.create ?? (() => of({})))((attempt += 1)) as never),
		update: vi.fn((_id: string, _role: unknown) => (options.update ?? (() => of({})))() as never),
		seeKept: vi.fn((_id: string, _codes: string[]) => (options.seeKept ?? (() => of({ people: 0 })))() as never),
	};
	const users = {
		roles: vi.fn(() => of(options.roles ?? ROLES)),
		people: vi.fn(
			(_query: unknown): never =>
				(options.people ?? (() => of({ items: holders, meta: { total: holders.length } })))(
					(asks += 1),
				) as never,
		),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const router = { navigateByUrl: vi.fn() };
	const popup = { close: vi.fn() };
	const modals = { open: vi.fn((_template: unknown, _options: unknown) => popup) };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const refreshed = vi.spyOn(client, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: AdminRolesGateway, useValue: gateway },
			{ provide: AdminUsersGateway, useValue: users },
			{ provide: LocationsGateway, useValue: {} },
			{ provide: Router, useValue: router },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: ErrorService, useValue: { getClientErrorMessage: () => 'could not be reached' } },
			{
				provide: AuthStore,
				useValue: {
					permissions: () => permissions,
					administrator: () => options.administrator ?? false,
					user: () => ({ id: 'me', role: options.level ?? 'staff' }),
				},
			},
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
				},
			},
			{
				provide: ActivatedRoute,
				useValue: {
					paramMap: of(convertToParamMap(options.id ? { id: options.id } : {})),
					queryParamMap: of(convertToParamMap(options.from ? { from: options.from } : {})),
				},
			},
		],
	});
	TestBed.overrideComponent(RolePage, { set: { imports: [], template: '<ng-template #savePopup />' } });
	const fixture = TestBed.createComponent(RolePage);
	fixture.componentRef.setInput('mode', options.id ? 'edit' : 'add');
	const settle = async () => {
		for (let i = 0; i < 5; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	await settle();
	const c = fixture.componentInstance;
	const tick = (code: string) => {
		const found = c
			.modules()
			.flatMap((module) => module.ticks)
			.find((t) => t.code === code);
		if (!found) throw new Error(`no tick for ${code}`);
		return found;
	};
	const module = (key: string) => {
		const found = c.modules().find((m) => m.key === key);
		if (!found) throw new Error(`no module ${key}`);
		return found;
	};
	return { c, client, fixture, gateway, users, notifier, router, popup, modals, refreshed, settle, tick, module };
}

describe('a new role’s key', () => {
	it('is its name in lower case with hyphens, starting with a letter and at most 60 long', () => {
		expect(roleKeyFromName('  Catalog Editor! ')).toBe('catalog-editor');
		expect(roleKeyFromName('2nd floor')).toBe('r-2nd-floor');
		expect(roleKeyFromName('দোকান')).toBe('role');
		expect(roleKeyFromName('x')).toBe('role');
		expect(roleKeyFromName('a'.repeat(80))).toHaveLength(60);
	});
});

describe('the role page as it opens', () => {
	it('Edit role follows the saved role, its modules open, and names who holds it', async () => {
		const { c, users, module } = await open({
			id: 'manager',
			holders: [
				holder('u1', { firstName: 'Test', surname: 'Person' }),
				holder('u2', { displayName: 'Second' }),
				holder('u3', { email: 'third@example.test' }),
				holder('u4'),
			],
		});
		expect([c.name(), c.description(), c.level()]).toEqual(['Manager', 'Runs one shop', 'staff']);
		expect(c.ticked()).toEqual(['tag.index', 'tag.create', 'cash.count']);
		expect([c.missing(), c.system(), c.readOnly()]).toEqual([false, false, false]);
		expect(users.people).toHaveBeenCalledWith({ roleId: 'manager', page: 1, pageSize: 100 });
		expect(c.holders().map((h) => h.name)).toEqual(['Test Person', 'Second', 'third@example.test', 'u4']);
		expect(c.holderCount()).toBe(4);
		expect(c.counts()).toEqual({ permissions: 3, modules: 2 });
		expect(module('cash').open).toBe(true);
		expect(module('users').open).toBe(false);
	});

	it('says when the role is no longer there, and shows a role with no words of its own as empty', async () => {
		const gone = await open({ id: 'gone' });
		expect([gone.c.missing(), gone.c.saved(), gone.c.name()]).toEqual([true, null, '']);
		const empty = await open({ id: 'empty' });
		expect([empty.c.name(), empty.c.description(), empty.c.ticked()]).toEqual(['Empty', '', []]);
	});

	it('a built-in role, or a reader who may not change roles, changes nothing', async () => {
		const builtIn = await open({ id: 'administrator', administrator: true });
		expect([builtIn.c.system(), builtIn.c.readOnly()]).toEqual([true, true]);
		expect(builtIn.c.mayTick(builtIn.tick('tag.index'))).toBe(false);
		builtIn.c.toggle(builtIn.tick('tag.index'), false);
		builtIn.c.allOf(builtIn.module('cash'), true);
		builtIn.c.submit();
		expect(builtIn.c.ticked()).toEqual(['role.index', 'role.create', 'tax.index', 'tag.index']);
		expect(builtIn.gateway.update).not.toHaveBeenCalled();
		const reader = await open({ id: 'manager', permissions: ['role.index'] });
		expect([reader.c.readOnly(), reader.c.canSeePeople()]).toEqual([true, false]);
		expect(reader.users.people).not.toHaveBeenCalled();
		expect([reader.c.holders(), reader.c.holderCount()]).toEqual([[], 0]);
	});
});

describe('starting from another role', () => {
	it('copies the ticks the editor may add, and says how many were left out', async () => {
		const { c } = await open({ from: 'administrator' });
		expect(c.startFrom()).toBe('administrator');
		// Not held: role.index and role.create is (it is what lets them in); not in use yet: tax.index.
		expect(c.ticked()).toEqual(['role.create', 'tag.index']);
		expect(c.leftOut()).toBe(2);
		// An Admin-level role is not theirs to make.
		expect([c.mayMakeAdmin(), c.level()]).toEqual([false, 'staff']);
		expect(c.startOptions()).toContainEqual({ label: 'Manager', value: 'manager' });
	});

	it('takes the level along for someone of that level, and for an Administrator', async () => {
		const manager = await open({ from: 'administrator', level: 'admin' });
		expect([manager.c.mayMakeAdmin(), manager.c.level()]).toEqual([true, 'admin']);
		const administrator = await open({ from: 'administrator', administrator: true });
		expect([administrator.c.mayMakeAdmin(), administrator.c.level()]).toEqual([true, 'admin']);
		// An Administrator may add everything in use.
		expect([administrator.c.ticked(), administrator.c.leftOut()]).toEqual([
			['role.index', 'role.create', 'tag.index'],
			1,
		]);
	});

	it('picks a role from the box, and keeps the ticks when the box is emptied', async () => {
		const { c } = await open();
		c.pickStart({ value: 'manager' } as never);
		expect([c.startFrom(), c.ticked()]).toEqual(['manager', ['tag.index', 'tag.create', 'cash.count']]);
		c.pickStart({ value: null } as never);
		expect([c.startFrom(), c.ticked().length]).toEqual(['', 3]);
		c.pickStart({ value: undefined } as never);
		expect(c.startFrom()).toBe('');
	});

	it('does not copy again once a role was picked, and an edit never copies', async () => {
		const { c, client, users, settle } = await open({ from: 'administrator' });
		c.pickStart({ value: 'manager' } as never);
		// The roles are read again, one more among them.
		users.roles.mockReturnValue(of([...ROLES, role('new', { label: 'New' })]));
		await client.invalidateQueries({ queryKey: ['admin-roles'] });
		await settle();
		expect(c.startOptions()).toHaveLength(4);
		expect([c.startFrom(), c.ticked()]).toEqual(['manager', ['tag.index', 'tag.create', 'cash.count']]);
		const edit = await open({ id: 'empty', from: 'manager' });
		expect([edit.c.startFrom(), edit.c.ticked()]).toEqual(['', []]);
	});
});

describe('ticking', () => {
	it('lets only what the editor holds be added; what the role has may always be taken off', async () => {
		const { c, tick } = await open({
			id: 'manager',
			permissions: ['role.update', 'tag.index', 'tag.create'],
		});
		expect(tick('tag.create')).toMatchObject({ notYours: false, notInUse: false });
		expect(tick('role.destroy')).toMatchObject({ notYours: true, care: true });
		expect(tick('tax.index')).toMatchObject({ notYours: false, notInUse: true });
		expect(['role.destroy', 'tax.index', 'cash.count'].map((code) => c.mayTick(tick(code)))).toEqual([
			false,
			false,
			true,
		]);
		c.toggle(tick('role.destroy'), true);
		expect(c.isOn('role.destroy')).toBe(false);
		c.toggle(tick('cash.count'), false);
		expect([...c.ticked()].sort()).toEqual(['tag.create', 'tag.index']);
		// Off the role now, and not held: it cannot come back.
		expect(c.mayTick(tick('cash.count'))).toBe(false);
	});

	it('"See" comes along with any action of its group, and taking it off takes the group off', async () => {
		const { c, tick } = await open();
		c.toggle(tick('tag.create'), true);
		expect([...c.ticked()].sort()).toEqual(['tag.create', 'tag.index']);
		c.toggle(tick('cash.count'), true);
		c.toggle(tick('tag.create'), false);
		expect([...c.ticked()].sort()).toEqual(['cash.count', 'tag.index']);
		c.toggle(tick('tag.create'), true);
		c.toggle(tick('tag.index'), false);
		expect(c.ticked()).toEqual(['cash.count']);
	});

	it('leaves "See" out when the editor does not hold it, the group has none, or nothing uses it yet', async () => {
		const { c, tick } = await open({
			permissions: ['role.create', 'tag.create', 'dashboard.orders', 'refund.action', 'refund.index'],
		});
		c.toggle(tick('tag.create'), true);
		c.toggle(tick('dashboard.orders'), true);
		c.toggle(tick('refund.action'), true);
		expect([...c.ticked()].sort()).toEqual(['dashboard.orders', 'refund.action', 'tag.create']);
	});

	it('a module’s switch adds all the editor may add, or takes all off', async () => {
		const { c, module } = await open({ permissions: ['role.create', 'role.index', 'admin_user.index'] });
		expect(c.allOn(module('users'))).toBe(false);
		c.allOf(module('users'), true);
		expect([...c.ticked()].sort()).toEqual(['admin_user.index', 'role.create', 'role.index']);
		expect(c.allOn(module('users'))).toBe(true);
		// Nothing of the inbox is theirs to give: its switch is never on.
		expect(c.allOn(module('inbox'))).toBe(false);
		c.allOf(module('users'), false);
		expect(c.ticked()).toEqual([]);
	});

	it('opens and closes a module, and names the ticks needing care', async () => {
		const { c, module } = await open({ administrator: true });
		c.toggleModule('cash');
		expect(module('cash').open).toBe(true);
		c.toggleModule('cash');
		expect(module('cash').open).toBe(false);
		c.ticked.set(['tag.index', 'role.destroy']);
		expect(c.careNames()).toEqual(['perm_name_role_destroy']);
	});
});

describe('finding a permission', () => {
	it('narrows by its words or its code, opening what it finds, or to what is ticked', async () => {
		const { c } = await open({ id: 'manager' });
		expect(c.modules()).toHaveLength(PERMISSION_MODULES.length);
		c.find.set(' ROLE_DESTROY ');
		expect(c.modules().map((m) => [m.key, m.open, m.ticks.map((t) => t.code)])).toEqual([
			['users', true, ['role.destroy']],
		]);
		c.find.set('mailbox.use');
		expect(c.modules().map((m) => m.key)).toEqual(['inbox']);
		c.find.set('');
		c.onlyTicked.set(true);
		expect(c.modules().every((m) => m.on > 0)).toBe(true);
		expect(c.modules().map((m) => m.key)).toContain('cash');
		expect(c.modules().map((m) => m.key)).not.toContain('inbox');
	});

	it('shows a permission no module places in a last group, under its own name', async () => {
		registry.gained = ['loom.weave'];
		const { c } = await open({ administrator: true });
		expect(c.modules().at(-1)).toMatchObject({ key: 'other', nameKey: null, hintKey: null, total: 1 });
		c.find.set('loom.w');
		expect(c.modules().map((m) => m.key)).toEqual(['other']);
	});
});

describe('saving a role', () => {
	it('needs a name, and sends a new role once under the key made from it', async () => {
		const { c, gateway, notifier, router, refreshed, popup } = await open();
		c.submit();
		expect(c.touched()).toBe(true);
		expect(gateway.create).not.toHaveBeenCalled();
		c.name.set('  Shop Helper ');
		c.description.set('  Helps at the counter ');
		c.ticked.set(['tag.index']);
		c.submit();
		c.submit();
		await vi.waitFor(() => expect(router.navigateByUrl).toHaveBeenCalledWith('/role'));
		expect(gateway.create).toHaveBeenCalledExactlyOnceWith({
			key: 'shop-helper',
			label: 'Shop Helper',
			description: 'Helps at the counter',
			baseRole: 'staff',
			permissions: ['tag.index'],
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('ur_role_saved(Shop Helper)');
		expect(refreshed).toHaveBeenCalledWith({ queryKey: ['admin-roles'] });
		expect(popup.close).not.toHaveBeenCalled();
	});

	it('tries the next number when the key is taken, and stops after six', async () => {
		const taken = await open({ create: (attempt) => (attempt < 3 ? refusal('role_key_taken') : of({})) });
		taken.c.name.set('Helper');
		await taken.c.save();
		expect(taken.gateway.create.mock.calls.map(([sent]) => (sent as { key: string }).key)).toEqual([
			'helper',
			'helper-2',
			'helper-3',
		]);
		expect((taken.gateway.create.mock.calls[0]?.[0] as { description: unknown }).description).toBeNull();
		expect(taken.notifier.showSuccess).toHaveBeenCalledTimes(1);
		const never = await open({ create: () => refusal('role_key_taken') });
		never.c.name.set('Helper');
		await never.c.save();
		expect(never.gateway.create).toHaveBeenCalledTimes(6);
		expect(never.notifier.showError).toHaveBeenCalledWith('ur_refused_role_key_taken');
		expect(never.router.navigateByUrl).not.toHaveBeenCalled();
	});

	it('says any other refusal in words, or that the server was not reached, and stays', async () => {
		const refused = await open({ create: () => refusal('grant_beyond_own') });
		refused.c.name.set('Helper');
		await refused.c.save();
		expect(refused.gateway.create).toHaveBeenCalledTimes(1);
		expect(refused.notifier.showError).toHaveBeenCalledWith('ur_refused_grant_beyond_own');
		expect(refused.c.busy()).toBe(false);
		const down = await open({ id: 'manager', update: () => throwError(() => new Error('down')) });
		await down.c.save();
		expect(down.notifier.showError).toHaveBeenCalledWith('could not be reached');
		expect(down.router.navigateByUrl).not.toHaveBeenCalled();
	});

	it('saves without a question when nobody holds the role, or only its words changed', async () => {
		const nobody = await open({ id: 'manager' });
		nobody.c.toggle(nobody.tick('cash.count'), false);
		nobody.c.submit();
		await vi.waitFor(() => expect(nobody.router.navigateByUrl).toHaveBeenCalled());
		expect(nobody.modals.open).not.toHaveBeenCalled();
		expect(nobody.gateway.update).toHaveBeenCalledWith('manager', {
			label: 'Manager',
			description: 'Runs one shop',
			permissions: ['tag.create', 'tag.index'],
			expectedUpdatedAt: SAVED_AT,
		});
		const words = await open({ id: 'manager', holders: [holder('u1')] });
		words.c.name.set('Shop manager');
		words.c.submit();
		await vi.waitFor(() => expect(words.gateway.update).toHaveBeenCalledTimes(1));
		expect(words.modals.open).not.toHaveBeenCalled();
	});

	describe('when somebody else saves the role while the page is open', () => {
		const since = (over: object = {}) => [
			role('manager', {
				label: 'Manager',
				description: 'Runs one shop',
				permissions: ['tag.index'],
				updatedAt: SAVED_SINCE,
				...over,
			}),
		];

		it('shows their role while nothing was changed here, and names it as the copy', async () => {
			const { c, client, gateway, router, settle } = await open({ id: 'manager' });
			client.setQueryData(['admin-roles', 'with-permissions'], since());
			await settle();
			expect(c.ticked()).toEqual(['tag.index']);
			c.name.set('Shop manager');
			c.submit();
			await vi.waitFor(() => expect(router.navigateByUrl).toHaveBeenCalled());
			expect(gateway.update).toHaveBeenCalledWith(
				'manager',
				expect.objectContaining({ permissions: ['tag.index'], expectedUpdatedAt: SAVED_SINCE }),
			);
		});

		it.each([
			['a tick', (c: RolePage) => c.ticked.set(['tag.index', 'tag.create'])],
			['the name', (c: RolePage) => c.name.set('Shop manager')],
			['the words under it', (c: RolePage) => c.description.set('Runs two shops')],
		])(
			'keeps what was changed here, %s, names the copy it was made from, and stays when refused',
			async (_what, change) => {
				const { c, client, gateway, notifier, router, settle } = await open({
					id: 'manager',
					update: () => refusal('stale_revision'),
				});
				change(c);
				const typed = [c.name(), c.description(), c.ticked()];
				client.setQueryData(['admin-roles', 'with-permissions'], since());
				await settle();
				expect([c.name(), c.description(), c.ticked()]).toEqual(typed);
				c.submit();
				await vi.waitFor(() => expect(notifier.showError).toHaveBeenCalledWith('could not be reached'));
				expect(gateway.update).toHaveBeenCalledWith(
					'manager',
					expect.objectContaining({ label: typed[0], expectedUpdatedAt: SAVED_AT }),
				);
				expect(router.navigateByUrl).not.toHaveBeenCalled();
				expect([c.name(), c.description(), c.ticked()]).toEqual(typed);
			},
		);

		it('a role with no words of its own is not taken for a changed one', async () => {
			const { c, client, settle } = await open({ id: 'empty' });
			client.setQueryData(
				['admin-roles', 'with-permissions'],
				[role('empty', { label: 'Empty no more', updatedAt: SAVED_SINCE })],
			);
			await settle();
			expect(c.name()).toBe('Empty no more');
		});
	});

	it('asks first when people hold the role: what is added and taken off, then saves and closes', async () => {
		const { c, gateway, modals, popup, tick } = await open({
			id: 'manager',
			holders: [holder('u1')],
			administrator: true,
		});
		c.toggle(tick('role.create'), true);
		c.toggle(tick('cash.count'), false);
		expect(c.changes()).toEqual({
			added: [
				{ moduleKey: 'perm_module_users', nameKey: 'perm_name_role_create' },
				{ moduleKey: 'perm_module_users', nameKey: 'perm_name_role_index' },
			],
			removed: [{ moduleKey: 'perm_module_cash', nameKey: 'perm_name_cash_count' }],
		});
		c.submit();
		expect(modals.open).toHaveBeenCalledTimes(1);
		expect(gateway.update).not.toHaveBeenCalled();
		// No See is taken out, so nobody is asked about.
		expect(gateway.seeKept).not.toHaveBeenCalled();
		// Pressed twice in the question, it is sent once.
		await Promise.all([c.save(), c.save()]);
		expect(gateway.update).toHaveBeenCalledTimes(1);
		expect(popup.close).toHaveBeenCalledTimes(1);
	});

	it('asks for the people once more when they could not be read, and then asks the question', async () => {
		const down = () => throwError(() => new Error('down'));
		const { c, gateway, modals, notifier, settle, tick } = await open({
			id: 'manager',
			people: (ask) => (ask < 3 ? down() : of({ items: [holder('u1')], meta: { total: 1 } })),
		});
		expect(c.holdersQuery.isLoadingError()).toBe(true);
		c.toggle(tick('tag.create'), false);
		// They can't be read again: the notice says why, and nothing is saved.
		c.submit();
		expect(c.busy()).toBe(true);
		await settle();
		expect([c.busy(), notifier.showError.mock.calls]).toEqual([false, [['could not be reached']]]);
		expect([gateway.update, modals.open].map((call) => call.mock.calls.length)).toEqual([0, 0]);
		c.submit();
		await settle();
		expect(c.holders().map((person) => person.id)).toEqual(['u1']);
		expect([gateway.update, modals.open].map((call) => call.mock.calls.length)).toEqual([0, 1]);
		expect(notifier.showError).toHaveBeenCalledTimes(1);
	});

	it('waits for the people that are on their way, and saves without a question when nobody holds the role', async () => {
		const answer = new Subject<unknown>();
		const { c, gateway, modals, settle, tick } = await open({ id: 'manager', people: () => answer });
		c.toggle(tick('tag.create'), false);
		c.submit();
		c.submit();
		await settle();
		expect(gateway.update).not.toHaveBeenCalled();
		answer.next({ items: [], meta: { total: 0 } });
		answer.complete();
		await settle();
		expect([gateway.update, modals.open].map((call) => call.mock.calls.length)).toEqual([1, 0]);
	});

	it('does nothing more once the page was left while the people were asked for', async () => {
		const answer = new Subject<unknown>();
		const { c, fixture, gateway, modals, tick } = await open({ id: 'manager', people: () => answer });
		c.toggle(tick('tag.create'), false);
		c.submit();
		fixture.destroy();
		answer.next({ items: [holder('u1')], meta: { total: 1 } });
		answer.complete();
		await new Promise((done) => setTimeout(done, 20));
		expect([gateway.update, modals.open].map((call) => call.mock.calls.length)).toEqual([0, 0]);
	});

	it('new words alone are saved without asking for the people, and so is all by someone who may not see them', async () => {
		const down = () => throwError(() => new Error('down'));
		const words = await open({ id: 'manager', people: down });
		words.c.name.set('Shop manager');
		words.c.submit();
		await words.settle();
		expect(words.gateway.update).toHaveBeenCalledTimes(1);
		const blind = await open({ id: 'manager', people: down, permissions: ['role.update', 'tag.index'] });
		blind.c.toggle(blind.tick('tag.create'), false);
		blind.c.submit();
		await blind.settle();
		expect([blind.users.people, blind.gateway.update].map((call) => call.mock.calls.length)).toEqual([0, 1]);
	});

	it('names in the question a permission of the role this page has no module for', async () => {
		const { c, tick } = await open({
			id: 'odd',
			roles: [role('odd', { permissions: ['tag.index', 'loom.weave'] })],
		});
		c.toggle(tick('cash.count'), true);
		expect(c.changes().removed).toEqual([{ moduleKey: 'perm_module_settings', nameKey: 'perm_name_loom_weave' }]);
	});

	it('says how many keep a See taken out, asking afresh each time the question opens', async () => {
		const answers = [new Subject<{ people: number }>(), new Subject<{ people: number }>()];
		let asked = 0;
		const { c, gateway, tick } = await open({
			id: 'manager',
			holders: [holder('u1'), holder('u2')],
			seeKept: () => answers[asked++],
		});
		c.toggle(tick('tag.index'), false);
		c.submit();
		expect(gateway.seeKept).toHaveBeenCalledWith('manager', ['tag.index']);
		expect(c.keepSee()).toBe(0);
		c.submit();
		// The first question's late answer no longer counts.
		answers[0]?.next({ people: 9 });
		expect(c.keepSee()).toBe(0);
		answers[1]?.next({ people: 2 });
		expect(c.keepSee()).toBe(2);
	});

	it('leaves the line out when that cannot be read, and closes the question on a refused save', async () => {
		const { c, notifier, popup, tick } = await open({
			id: 'manager',
			holders: [holder('u1')],
			seeKept: () => throwError(() => new Error('down')),
			update: () => refusal('grant_beyond_own'),
		});
		c.toggle(tick('tag.index'), false);
		c.submit();
		expect(c.keepSee()).toBe(0);
		await c.save();
		expect(popup.close).toHaveBeenCalledTimes(1);
		expect(notifier.showError).toHaveBeenCalledWith('ur_refused_grant_beyond_own');
	});
});
