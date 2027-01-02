import { type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';

import { People } from './people';
import { ADMINISTRATOR_ONLY_STEPS, PersonAccess } from '../person-access/person-access';

/** Users: the list (Users and Roles brief, picture 1) and what one person can do and where. */

const places = (over: object = {}) => ({
	everyPlace: 'none',
	worksAt: ['loc_1'],
	looksAt: [] as string[],
	homeLocationId: null,
	...over,
});
const personRow = (id: string, over: object = {}) => ({
	id,
	firstName: 'Test',
	surname: id.toUpperCase(),
	displayName: null,
	username: null,
	email: `${id}@example.test`,
	staffId: `S-${id}`,
	roles: [{ key: 'manager', label: 'Manager', baseRole: 'staff' }],
	extras: 1,
	places: places(),
	lastLoginAt: '2026-11-20T10:00:00.000Z',
	status: 'active',
	...over,
});
const invite = (id: string, over: object = {}) => ({
	id,
	firstName: 'Invited',
	surname: 'Person',
	emailNormalized: `${id}@example.test`,
	staffId: null,
	roleId: 'role_1',
	role: 'staff',
	roleLabel: 'Manager',
	extras: ['a.b'],
	places: places({ looksAt: ['loc_2'] }),
	createdAt: '2026-11-19T10:00:00.000Z',
	expiresAt: '2026-11-26T10:00:00.000Z',
	...over,
});
const LOCATIONS = [
	{ id: 'loc_1', name: 'Test shop', active: true },
	{ id: 'loc_2', name: 'Second shop', active: true },
	{ id: 'loc_3', name: 'Closed shop', active: false },
];
const EVERYTHING = [
	'admin_user.create',
	'admin_user_role.assign',
	'admin_user.update',
	'role.index',
	'setting.index',
	'location.edit',
];
const refusal = (code: string) => throwError(() => ({ error: { error: { issues: [{ code }] } } })) as never;
const down = () => throwError(() => new Error('down')) as never;

interface Options {
	people?: unknown[] | null;
	person?: unknown;
	invites?: unknown[];
	locations?: unknown[] | null;
	permissions?: string[];
	user?: unknown;
	params?: Record<string, string>;
	query?: Record<string, string>;
}
async function open<T>(type: Type<T>, options: Options = {}) {
	const list = options.people === undefined ? [personRow('u1')] : options.people;
	const gateway = {
		people: vi.fn(
			(_query: unknown) => (list === null ? down() : of({ items: list, meta: { total: list.length } })) as never,
		),
		invites: vi.fn(() => of(options.invites ?? [invite('i1')])),
		roles: vi.fn(() => of([{ id: 'role_1', label: 'Manager' }])),
		person: vi.fn((_id: string) => of(options.person)),
		switchPerson: vi.fn((_id: string, _status: string) => of({}) as never),
		resendInvite: vi.fn((_id: string) => of({ sent: true, emailStatus: 'sent' }) as never),
		withdrawInvite: vi.fn((_id: string) => of({ ok: true }) as never),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: AdminUsersGateway, useValue: gateway },
			{
				provide: LocationsGateway,
				useValue: { list: () => (options.locations === null ? down() : of(options.locations ?? LOCATIONS)) },
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: ErrorService, useValue: { getClientErrorMessage: () => 'could not be reached' } },
			{
				provide: AuthStore,
				useValue: {
					permissions: () => options.permissions ?? EVERYTHING,
					user: () => (options.user === undefined ? { id: 'me' } : options.user),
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
					paramMap: of(convertToParamMap(options.params ?? {})),
					queryParamMap: of(convertToParamMap(options.query ?? {})),
				},
			},
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(type);
	const settle = async () => {
		for (let i = 0; i < 5; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
		fixture.detectChanges();
	};
	await settle();
	return { c: fixture.componentInstance, gateway, notifier, settle };
}

describe('the list of users', () => {
	it('shows everyone who has joined, then the invited, each with where they work and look', async () => {
		const { c, gateway } = await open(People, {
			people: [
				personRow('u1', { extras: null }),
				personRow('u2', {
					firstName: null,
					surname: null,
					displayName: 'Second',
					roles: [
						{ key: 'administrator', label: 'Administrator', baseRole: 'admin' },
						{ key: 'manager', label: 'Manager', baseRole: 'staff' },
					],
					places: places({ worksAt: ['loc_1', 'gone', 'loc_3'], looksAt: ['loc_2'] }),
				}),
				personRow('u3', { firstName: null, surname: null, username: 'third', email: null, staffId: null }),
				personRow('u4', { firstName: null, surname: null, roles: [], places: places({ everyPlace: 'look' }) }),
				personRow('u5', {
					firstName: null,
					surname: null,
					email: null,
					roles: null,
					extras: null,
					places: null,
					lastLoginAt: null,
				}),
			],
		});
		expect(gateway.people).toHaveBeenCalledWith({
			page: 1,
			pageSize: 30,
			search: undefined,
			roleId: undefined,
			locationId: undefined,
			status: undefined,
		});
		expect(
			c.lines().map((line) => [line.name, line.email, line.role, line.level, line.extras, line.status]),
		).toEqual([
			['Test U1', 'u1@example.test', 'Manager', 'staff', 0, 'active'],
			['Second', 'u2@example.test', 'Administrator, Manager', 'admin', 1, 'active'],
			['third', '', 'Manager', 'staff', 1, 'active'],
			['u4@example.test', 'u4@example.test', '', null, 1, 'active'],
			['u5', '', '', null, 0, 'active'],
			['Invited Person', 'i1@example.test', 'Manager', 'staff', 1, 'invited'],
		]);
		expect(c.lines().map((line) => line.places)).toEqual([
			{ all: false, looksEverywhere: false, works: 'Test shop', looks: '' },
			{ all: true, looksEverywhere: false, works: 'Test shop, ur_n_other_locations(2)', looks: 'Second shop' },
			{ all: false, looksEverywhere: false, works: 'Test shop', looks: '' },
			{ all: false, looksEverywhere: true, works: 'Test shop', looks: '' },
			{ all: false, looksEverywhere: false, works: '', looks: '' },
			{ all: false, looksEverywhere: false, works: 'Test shop', looks: 'Second shop' },
		]);
		expect([c.total(), c.loading(), c.failed(), c.ownId()]).toEqual([5, false, false, 'me']);
		expect([c.roles().length, c.locations().map((l) => l.id)]).toEqual([1, ['loc_1', 'loc_2']]);
	});

	it('opens on the role the Roles list asked for, and asks the server for each filter from the first page', async () => {
		const { c, gateway, settle } = await open(People, { query: { role: 'role_1' } });
		expect(c.roleId()).toBe('role_1');
		c.page.set(3);
		c.setFilter('location', 'loc_1');
		c.setFilter('status', 'disabled');
		c.setFilter('size', '50');
		c.setFilter('search', ' ra ');
		c.setFilter('role', '');
		await settle();
		expect(gateway.people).toHaveBeenLastCalledWith({
			page: 1,
			pageSize: 50,
			search: 'ra',
			roleId: undefined,
			locationId: 'loc_1',
			status: 'disabled',
		});
		// The switched off have joined, so no invitation is among them.
		expect(c.lines().some((line) => line.invite)).toBe(false);
		c.setFilter('size', 'all');
		c.setFilter('status', 'active');
		await settle();
		expect(gateway.people).toHaveBeenLastCalledWith(expect.objectContaining({ pageSize: 30, status: 'active' }));
	});

	it('of the invited alone asks for no people, and finds them by role, place and words', async () => {
		const { c, gateway, settle } = await open(People, {
			invites: [
				invite('i1'),
				invite('i2', {
					firstName: null,
					surname: null,
					roleId: 'role_2',
					roleLabel: null,
					places: null,
					staffId: 'S-9',
				}),
			],
		});
		c.setFilter('status', 'invited');
		await settle();
		const names = () => c.lines().map((line) => line.name);
		expect(names()).toEqual(['Invited Person', 'i2@example.test']);
		expect([c.total(), c.loading(), c.failed(), gateway.people.mock.calls.length]).toEqual([0, false, false, 1]);
		expect(c.lines()[1]).toMatchObject({ role: '', level: null, sentAt: '2026-11-19T10:00:00.000Z' });
		c.setFilter('search', 's-9');
		expect(names()).toEqual(['i2@example.test']);
		c.setFilter('search', '');
		c.setFilter('role', 'role_1');
		expect(names()).toEqual(['Invited Person']);
		c.setFilter('role', '');
		c.setFilter('location', 'loc_2');
		expect(names()).toEqual(['Invited Person']);
		c.setFilter('location', 'loc_1');
		expect(names()).toEqual(['Invited Person']);
		c.setFilter('location', '');
		c.setFilter('status', '');
		c.page.set(2);
		expect(c.lines().some((line) => line.invite)).toBe(false);
	});

	it('shows a reader neither the invited nor the lists they may not read', async () => {
		const { c, gateway } = await open(People, {
			people: null,
			permissions: [],
			locations: null,
			user: null,
		});
		expect([c.failed(), c.lines(), c.total(), c.roles(), c.locations()]).toEqual([true, [], 0, [], []]);
		expect([gateway.invites, gateway.roles].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
		expect([c.canInvite(), c.canGive(), c.canOpenEdit(), c.ownId()]).toEqual([false, false, false, '']);
	});

	it('shows no invitation until they are read', async () => {
		const { c, gateway, settle } = await open(People);
		gateway.invites.mockReturnValue(down());
		await TestBed.inject(QueryClient).resetQueries({ queryKey: ['admin-users', 'invites'] });
		await settle();
		expect(c.lines().map((line) => line.id)).toEqual(['u1']);
	});
});

describe('switching a person on or off from the list', () => {
	it('tells it is done, and says in words why the server refused', async () => {
		const { c, gateway, notifier } = await open(People);
		const line = c.lines()[0]!;
		await c.switchPerson(line, false);
		expect(gateway.switchPerson).toHaveBeenLastCalledWith('u1', 'disabled');
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ur_switched_off_done');
		await c.switchPerson(line, true);
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ur_switched_on_done');
		gateway.switchPerson.mockReturnValueOnce(refusal('last_administrator'));
		await c.switchPerson(line, false);
		gateway.switchPerson.mockReturnValueOnce(down());
		await c.switchPerson(line, false);
		expect(notifier.showError.mock.calls.at(-1)).toEqual(['could not be reached']);
		expect(c.busy()).toBeNull();
	});

	it('does nothing for an invitation, without Edit users, or while another is on its way', async () => {
		const { c, gateway } = await open(People);
		await c.switchPerson(c.lines()[1]!, true);
		c.busy.set('u9');
		await c.switchPerson(c.lines()[0]!, true);
		const reader = await open(People, { permissions: [] });
		await reader.c.switchPerson(reader.c.lines()[0]!, true);
		expect([gateway.switchPerson, reader.gateway.switchPerson].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
	});
});

describe('an invitation still waiting', () => {
	it('is sent again, or said to be gone', async () => {
		const { c, gateway, notifier } = await open(People);
		const [person, line] = c.lines();
		await c.resend(line!);
		expect(gateway.resendInvite).toHaveBeenCalledWith('i1');
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ur_invite_sent_again(i1@example.test)');
		gateway.resendInvite.mockReturnValueOnce(of({ sent: true, emailStatus: 'failed' }) as never);
		await c.resend(line!);
		expect(notifier.showError).toHaveBeenLastCalledWith('email_not_sent', { title: 'i1@example.test' });
		gateway.resendInvite.mockReturnValueOnce(of({ sent: false, emailStatus: 'not_sent' }) as never);
		await c.resend(line!);
		expect(notifier.showError).toHaveBeenLastCalledWith('ur_invite_gone');
		gateway.resendInvite.mockReturnValueOnce(down());
		await c.resend(line!);
		expect(notifier.showError).toHaveBeenLastCalledWith('could not be reached');
		await c.resend(person!);
		c.busy.set('x');
		await c.resend(line!);
		expect(gateway.resendInvite).toHaveBeenCalledTimes(4);
	});

	it('is withdrawn, or the reason it was not', async () => {
		const { c, gateway, notifier } = await open(People);
		const [person, line] = c.lines();
		await c.withdraw(line!);
		expect(gateway.withdrawInvite).toHaveBeenCalledWith('i1');
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ur_invite_withdrawn(i1@example.test)');
		gateway.withdrawInvite.mockReturnValueOnce(down());
		await c.withdraw(line!);
		expect(notifier.showError).toHaveBeenLastCalledWith('could not be reached');
		await c.withdraw(person!);
		c.busy.set('x');
		await c.withdraw(line!);
		expect(gateway.withdrawInvite).toHaveBeenCalledTimes(2);
	});
});

const authority = (over: object = {}) => ({
	firstName: 'Test',
	surname: 'Person',
	displayName: null,
	email: 'person@example.test',
	role: 'staff',
	roles: [{ label: 'Manager' }, { label: 'Counter' }],
	administrator: false,
	extras: [{ code: 'order.edit' }],
	effectivePermissions: ['order.index', 'order.edit', 'cash.manage', 'attendance.index', 'stock.cost'],
	places: places({ worksAt: ['loc_1', 'gone'], looksAt: ['loc_2'], homeLocationId: 'loc_1' }),
	...over,
});

describe('what a person can do and where', () => {
	it('is read by their name, role, places and limits, module by module with the extras among it', async () => {
		const { c, gateway } = await open(PersonAccess, { person: authority(), params: { id: 'u1' } });
		expect(gateway.person).toHaveBeenCalledWith('u1');
		expect([c.name(), c.first(), c.role(), c.level()]).toEqual([
			'Test Person',
			'Test',
			'Manager, Counter',
			'ur_level_staff',
		]);
		expect(c.where()).toEqual({
			every: 'none',
			works: ['Test shop'],
			home: 'Test shop',
			looks: ['Second shop'],
			unnamedWorks: 1,
			unnamedLooks: 0,
		});
		expect(c.modules().reduce((all, module) => all + module.can.length, 0)).toBe(5);
		expect(c.modules().flatMap((module) => module.extras)).toHaveLength(1);
		expect(c.limits().map((limit) => limit.value)).toEqual([
			'ur_sum_cash_all',
			'ur_limit_attendance_locations',
			'ur_limit_cost_shown',
		]);
		expect([c.steps.length, c.steps[0], c.canOpenEdit()]).toEqual([
			ADMINISTRATOR_ONLY_STEPS,
			'perm_admin_only_1',
			true,
		]);
	});

	it('is every place for an Administrator, and their own only for someone at the counter', async () => {
		const admin = await open(PersonAccess, {
			person: authority({
				role: 'admin',
				administrator: true,
				places: null,
				firstName: null,
				surname: null,
				displayName: 'Boss',
			}),
			params: { id: 'u1' },
		});
		expect([admin.c.name(), admin.c.first(), admin.c.level(), admin.c.where().every]).toEqual([
			'Boss',
			'Boss',
			'ur_level_admin',
			'work',
		]);
		const own = await open(PersonAccess, {
			person: authority({
				firstName: null,
				surname: null,
				effectivePermissions: ['cash.count', 'attendance.use'],
				places: places({ everyPlace: 'look' }),
			}),
			params: { id: 'u1' },
			locations: null,
		});
		expect([own.c.name(), own.c.where().every, own.c.where().home, own.c.where().works]).toEqual([
			'person@example.test',
			'look',
			null,
			[],
		]);
		expect(own.c.limits().map((limit) => limit.value)).toEqual([
			'ur_sum_cash_own',
			'ur_limit_attendance_own',
			'ur_limit_cost_hidden',
		]);
	});

	it('is empty until a person is chosen and read', async () => {
		const { c, gateway } = await open(PersonAccess, { permissions: [] });
		expect(gateway.person).not.toHaveBeenCalled();
		expect([c.person(), c.name(), c.first(), c.role(), c.modules(), c.canOpenEdit()]).toEqual([
			null,
			'',
			'',
			'',
			[],
			false,
		]);
		expect(c.where()).toMatchObject({ every: 'none', works: [], looks: [], unnamedWorks: 0 });
		expect(c.limits().map((limit) => limit.value)).toEqual([
			'ur_sum_cash_none',
			'ur_limit_attendance_none',
			'ur_limit_cost_hidden',
		]);
		const nameless = authority({ firstName: null, surname: null, email: null });
		expect((await open(PersonAccess, { person: nameless, params: { id: 'u1' } })).c.name()).toBe('');
	});
});
