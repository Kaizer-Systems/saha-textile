import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';

import { PersonPage } from './person-page';
import { PersonPlaces } from '../person-places/person-places';

import type { AdminUserUpdate } from '@saha-textile/contracts';

/** Add user and Edit user (Users and Roles brief, pictures 2, 3 and 4): names, one role, extras and locations. */

const role = (id: string, over: object = {}) => ({
	id,
	key: id,
	label: id,
	description: null,
	baseRole: 'staff',
	isSystem: false,
	permissions: [] as string[],
	...over,
});
const MANAGER = role('manager', { label: 'Manager', permissions: ['tag.index', 'tag.create', 'cash.count'] });
const HELPER = role('helper', { label: 'Helper', permissions: ['tag.index'] });
const OWNER = role('owner', { label: 'Owner', permissions: ['tag.index', 'cash.manage'] });

/** When the account was last saved as the page opens, and by the page's own save. */
const OPENED = '2026-12-30T06:00:00.000Z';
const SAVED = '2026-12-30T07:00:00.000Z';

const person = (over: object = {}) => ({
	userId: 'u1',
	email: 'test@example.test',
	firstName: 'Test',
	surname: 'Person',
	displayName: null,
	staffId: 'pete1234',
	status: 'active',
	role: 'staff',
	administrator: false,
	roles: [{ roleId: 'manager', key: 'manager', label: 'Manager', baseRole: 'staff' }],
	extras: [{ code: 'faq.create', givenByName: 'Second Person', givenAt: '2026-11-20T10:00:00.000Z' }],
	places: null,
	effectivePermissions: [],
	updatedAt: OPENED,
	...over,
});
const EVERYTHING = [
	'role.index',
	'admin_user.create',
	'admin_user.update',
	'admin_user_role.assign',
	'admin_user_role.revoke',
	'payroll.edit',
	'setting.index',
	'location.edit',
];
/** A refusal as the browser gets it: its code, and the part of the person it is about. */
const refusal = (code: string, part = 'request') =>
	throwError(() => ({ error: { error: { issues: [{ code, path: [part] }] } } }));

/** The person as the server answers a save: the parts sent are theirs, in a newer copy. */
const saved = (held: object, { name, roleId, places, status }: AdminUserUpdate) => ({
	...held,
	...name,
	...(roleId ? { roles: [{ roleId, key: roleId, label: roleId, baseRole: 'staff' }] } : {}),
	...(places ? { places: { ...places, updatedAt: SAVED } } : {}),
	...(status ? { status } : {}),
	updatedAt: SAVED,
});

interface Options {
	/** The person's id; none is Add user. */
	id?: string;
	person?: unknown;
	permissions?: string[];
	givable?: { roles: unknown[]; extras: string[] };
	roles?: unknown[];
	logins?: unknown[];
	places?: object;
	/** The locations card is not on the page. */
	noPlaces?: boolean;
	/** The pop-up of the extras is not on the page yet. */
	noPopup?: boolean;
	answers?: Partial<Record<'savePerson' | 'giveExtras' | 'takeExtraAway' | 'invite', () => unknown>>;
}
async function open(options: Options = {}) {
	const permissions = options.permissions ?? EVERYTHING;
	const held = options.person ?? person();
	const answer = (name: keyof NonNullable<Options['answers']>, usual: unknown) =>
		(options.answers?.[name]?.() ?? of(usual)) as never;
	const gateway = {
		givable: vi.fn(() =>
			of(options.givable ?? { roles: [MANAGER, HELPER], extras: ['faq.create', 'faq.index', 'tag.destroy'] }),
		),
		roles: vi.fn(() => of(options.roles ?? [MANAGER, HELPER, OWNER])),
		person: vi.fn((_id: string) => of(held) as never),
		savePerson: vi.fn((_id: string, change: AdminUserUpdate) =>
			answer('savePerson', saved(held as object, change)),
		),
		giveExtras: vi.fn((_id: string, _codes: string[]) => answer('giveExtras', held)),
		takeExtraAway: vi.fn((_id: string, _code: string) =>
			answer('takeExtraAway', { ...(held as object), extras: [] }),
		),
		invite: vi.fn((_invite: unknown) => answer('invite', { staffId: 'pete1234', emailStatus: 'sent' })),
	};
	const locations = {
		list: vi.fn(() =>
			of([
				{ id: 'bar', name: 'Test shop', active: true },
				{ id: 'mad', name: 'Second shop', active: true },
			]),
		),
		adminUserLocations: vi.fn((_id: string) =>
			of(options.places ?? { worksAt: ['bar'], looksAt: [], homeLocationId: 'bar', everyPlace: 'none' }),
		),
	};
	const payroll = { employeeLogins: vi.fn(() => of(options.logins ?? [])) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const router = { navigateByUrl: vi.fn() };
	const popup = { close: vi.fn() };
	const modals = { open: vi.fn((_template: unknown, _options: unknown) => popup) };
	const params = new BehaviorSubject(convertToParamMap(options.id ? { id: options.id } : {}));
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: AdminUsersGateway, useValue: gateway },
			{ provide: LocationsGateway, useValue: locations },
			{ provide: PayrollGateway, useValue: payroll },
			{ provide: Router, useValue: router },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: ErrorService, useValue: { getClientErrorMessage: () => 'could not be reached' } },
			{
				provide: AuthStore,
				useValue: {
					permissions: () => permissions,
					administrator: () => true,
					user: () => ({ id: 'me', role: 'admin' }),
				},
			},
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
				},
			},
			{ provide: ActivatedRoute, useValue: { paramMap: params } },
		],
	});
	TestBed.overrideComponent(PersonPlaces, { set: { imports: [], template: '' } });
	const card = `<app-person-places
		[userId]="mode() === 'edit' ? userId() : ''" [giver]="giver()" [refused]="refusedAt()['places'] ?? ''"
		(changed)="placesDraft.set($event)" />`;
	TestBed.overrideComponent(PersonPage, {
		set: {
			imports: options.noPlaces ? [] : [PersonPlaces],
			template: `${options.noPlaces ? '' : card}${options.noPopup ? '' : '<ng-template #extrasPopup />'}`,
		},
	});
	const fixture = TestBed.createComponent(PersonPage);
	fixture.componentRef.setInput('mode', options.id ? 'edit' : 'add');
	const settle = async () => {
		for (let i = 0; i < 6; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	await settle();
	const c = fixture.componentInstance;
	const card$ = () => {
		const found = fixture.debugElement.children.find((child) => child.componentInstance instanceof PersonPlaces);
		if (!found) throw new Error('no locations card');
		return found.componentInstance as PersonPlaces;
	};
	const tick = (code: string) => {
		const found = c
			.popupModules()
			.flatMap((module) => module.ticks)
			.find((t) => t.code === code);
		if (!found) throw new Error(`no tick for ${code}`);
		return found;
	};
	return { c, gateway, locations, payroll, notifier, router, popup, modals, params, settle, places: card$, tick };
}
/** Fills Add user with what an invitation needs. */
function fill(c: PersonPage, over: { email?: string; first?: string; surname?: string; role?: string | null } = {}) {
	c.email.set(over.email ?? ' new@example.test ');
	c.firstName.set(over.first ?? ' New ');
	c.surname.set(over.surname ?? ' Person ');
	c.roleId.set(over.role === undefined ? 'manager' : over.role);
}

describe('Edit user as it opens', () => {
	it('fills the boxes with what the server holds: names, the one role, extras and who gave them', async () => {
		const { c, gateway, payroll } = await open({
			id: 'u1',
			logins: [
				{ userId: 'u9', employeeName: 'Other' },
				{ userId: 'u1', employeeName: 'Test Person' },
			],
		});
		expect(gateway.person).toHaveBeenCalledWith('u1');
		expect([c.email(), c.firstName(), c.surname(), c.roleId(), c.active()]).toEqual([
			'test@example.test',
			'Test',
			'Person',
			'manager',
			true,
		]);
		expect(c.extras()).toEqual([
			{
				code: 'faq.create',
				by: 'Second Person',
				at: '2026-11-20T10:00:00.000Z',
				moduleKey: 'perm_module_content',
				nameKey: 'perm_name_faq_create',
				care: false,
				inRole: false,
			},
		]);
		expect([c.staffId(), c.idLetters(), c.ownAccount()]).toEqual(['pete1234', 'pete', false]);
		expect(c.counts()).toEqual({ permissions: 4, modules: 3 });
		expect(c.newExtras()).toBe(1);
		expect(payroll.employeeLogins).toHaveBeenCalledTimes(1);
		expect(c.employeeOf()).toEqual({ userId: 'u1', employeeName: 'Test Person' });
	});

	it('shows a person with no names, email or role as empty boxes, and one switched off as off', async () => {
		const { c } = await open({
			id: 'me',
			person: person({
				userId: 'me',
				email: null,
				firstName: null,
				surname: null,
				staffId: null,
				status: 'disabled',
				roles: [],
				extras: [],
			}),
		});
		expect([c.email(), c.firstName(), c.surname(), c.roleId(), c.active()]).toEqual(['', '', '', null, false]);
		expect([c.role(), c.heldRoleId(), c.staffId(), c.idLetters()]).toEqual([null, null, null, null]);
		expect([c.ownAccount(), c.employeeOf(), c.cashLine()]).toEqual([true, null, 'ur_sum_cash_none']);
	});

	it('reads only what the reader may: no roles, no givable list and no employee links without the right', async () => {
		const { c, gateway, payroll } = await open({ id: 'u1', permissions: ['admin_user.update'] });
		expect(gateway.givable).not.toHaveBeenCalled();
		expect(gateway.roles).not.toHaveBeenCalled();
		expect(payroll.employeeLogins).not.toHaveBeenCalled();
		// The role they hold is still named, with nothing known of what it gives.
		expect(c.roleOptions()).toEqual([{ label: 'Manager', value: 'manager' }]);
		expect([c.role(), c.roleGives()]).toEqual([null, []]);
		// Nothing is theirs to give, so nothing could be ticked.
		expect(c.popupModules().flatMap((module) => module.ticks.filter((t) => c.tickable(t)))).toEqual([]);
	});
});

describe('the one role', () => {
	it('lists the roles the reader may give, and the one already held', async () => {
		const { c } = await open({
			id: 'u1',
			person: person({ roles: [{ roleId: 'owner', key: 'owner', label: 'Owner', baseRole: 'admin' }] }),
		});
		expect(c.roleOptions()).toEqual([
			{ label: 'Manager', value: 'manager' },
			{ label: 'Helper', value: 'helper' },
			{ label: 'Owner', value: 'owner' },
		]);
		// Its permissions come from the roles the reader may see, though it is not theirs to give.
		expect(c.roles().map((r) => r.id)).toEqual(['manager', 'helper', 'owner']);
		expect([c.role()?.label, c.cashLine()]).toEqual(['Owner', 'ur_sum_cash_all']);
		const usual = await open({ id: 'u1' });
		expect(usual.c.roleOptions()).toHaveLength(2);
	});

	it('changes what the person gets as another is picked, and an emptied box is no role', async () => {
		const { c } = await open();
		c.pickRole({ value: 'manager' } as never);
		expect([c.role()?.label, c.cashLine(), c.roleBad()]).toEqual(['Manager', 'ur_sum_cash_own', false]);
		expect(c.roleGives().map((module) => module.key)).toEqual(['products', 'cash']);
		for (const value of [null, undefined, '']) {
			c.pickRole({ value } as never);
			expect([c.roleId(), c.roleBad()]).toEqual([null, true]);
		}
	});
});

describe('the pop-up of extra permissions', () => {
	it('opens on the modules the role touches, and not for someone who may not give', async () => {
		const { c, modals } = await open({ id: 'u1' });
		c.find.set('left from before');
		c.picked.set(['tag.destroy']);
		c.openExtras();
		expect(modals.open).toHaveBeenCalledWith(expect.anything(), { size: 'lg', centered: true, scrollable: true });
		expect([c.find(), c.picked(), c.opened()]).toEqual(['', [], ['products', 'cash']]);
		c.toggleModule('cash');
		c.toggleModule('inbox');
		expect(c.opened()).toEqual(['products', 'inbox']);
		const reader = await open({ id: 'u1', permissions: ['admin_user.update'] });
		reader.c.openExtras();
		expect(reader.modals.open).not.toHaveBeenCalled();
		const early = await open({ id: 'u1', noPopup: true });
		early.c.openExtras();
		expect(early.modals.open).not.toHaveBeenCalled();
	});

	it('says why each can or cannot be ticked: in the role, held, not in use, or not the giver’s', async () => {
		const { c, tick } = await open({ id: 'u1' });
		expect(tick('tag.create')).toMatchObject({ inRole: true, held: false });
		expect(tick('faq.create')).toMatchObject({ inRole: false, held: true });
		expect(tick('tax.index')).toMatchObject({ notInUse: true, notYours: false });
		expect(tick('role.destroy')).toMatchObject({ notInUse: false, notYours: true, care: true });
		expect(
			['tag.create', 'faq.create', 'tax.index', 'role.destroy', 'tag.destroy'].map((code) =>
				c.tickable(tick(code)),
			),
		).toEqual([false, false, false, false, true]);
		c.tick(tick('role.destroy'), true);
		expect(c.picked()).toEqual([]);
		c.tick(tick('tag.destroy'), true);
		c.tick(tick('tag.destroy'), true);
		expect(c.picked()).toEqual(['tag.destroy']);
		c.tick(tick('tag.destroy'), false);
		expect(c.picked()).toEqual([]);
	});

	it('finds by the words, and can hide what the role gives', async () => {
		const { c } = await open({ id: 'u1' });
		c.toggleModule('cash');
		expect(c.popupModules().find((m) => m.key === 'cash')).toMatchObject({ open: true, inRole: 1 });
		c.find.set(' TAG_CREATE ');
		expect(c.popupModules().map((m) => [m.key, m.open, m.ticks.map((t) => t.code)])).toEqual([
			['products', true, ['tag.create']],
		]);
		c.hideGiven.set(true);
		expect(c.popupModules()).toEqual([]);
	});

	it('brings the See of the module along, once, and none the person already has', async () => {
		const { c } = await open({ id: 'u1', person: person({ extras: [] }) });
		c.picked.set(['faq.create']);
		expect(c.pickedWithSee()).toEqual(['faq.create', 'faq.index']);
		expect([...c.seeComing()]).toEqual(['faq.index']);
		c.picked.set(['tag.destroy']);
		expect(c.pickedWithSee()).toEqual(['tag.destroy']);
	});
});

describe('giving and taking away extras on Edit user', () => {
	it('gives them at once, with their See, and shows the person as the server answers', async () => {
		const given = person({ extras: [{ code: 'tag.destroy', givenByName: null, givenAt: null }] });
		const { c, gateway, notifier, popup, settle } = await open({
			id: 'u1',
			person: person({ extras: [] }),
			answers: { giveExtras: () => of(given) },
		});
		await c.addPicked();
		expect(gateway.giveExtras).not.toHaveBeenCalled();
		c.openExtras();
		c.picked.set(['faq.create']);
		await c.addPicked();
		expect(gateway.giveExtras).toHaveBeenCalledExactlyOnceWith('u1', ['faq.create', 'faq.index']);
		expect(popup.close).toHaveBeenCalledTimes(1);
		expect(notifier.showSuccess).toHaveBeenCalledWith('ur_extras_given(2)');
		await settle();
		expect(c.extras().map((extra) => extra.code)).toEqual(['tag.destroy']);
	});

	it('keeps the pop-up open with the reason when refused, and never sends twice', async () => {
		const waiting = new Subject<unknown>();
		const { c, gateway, notifier, popup } = await open({ id: 'u1', answers: { giveExtras: () => waiting } });
		c.openExtras();
		c.picked.set(['tag.destroy']);
		const first = c.addPicked();
		await c.addPicked();
		await c.takeAway('faq.create');
		await c.save();
		expect(gateway.giveExtras).toHaveBeenCalledTimes(1);
		expect(gateway.takeExtraAway).not.toHaveBeenCalled();
		waiting.error({ error: { error: { issues: [{ code: 'grant_beyond_own' }] } } });
		await first;
		expect(notifier.showError).toHaveBeenCalledWith('ur_refused_grant_beyond_own');
		expect(popup.close).not.toHaveBeenCalled();
		expect(c.busy()).toBe(false);
	});

	it('takes one away at once, or says why not; without the right it asks nothing', async () => {
		const { c, gateway, notifier, settle } = await open({ id: 'u1' });
		await c.takeAway('faq.create');
		await settle();
		expect(gateway.takeExtraAway).toHaveBeenCalledWith('u1', 'faq.create');
		expect(notifier.showSuccess).toHaveBeenCalledWith('ur_extra_taken_away');
		expect(c.extras()).toEqual([]);
		const needed = await open({ id: 'u1', answers: { takeExtraAway: () => refusal('see_needed_by_extra') } });
		await needed.c.takeAway('faq.index');
		expect(needed.notifier.showError).toHaveBeenCalledWith('ur_refused_see_needed_by_extra');
		const reader = await open({ id: 'u1', permissions: ['admin_user_role.assign'] });
		await reader.c.takeAway('faq.create');
		expect(reader.gateway.takeExtraAway).not.toHaveBeenCalled();
	});

	it('still lists an extra the role now gives too, and one no module places', async () => {
		const { c } = await open({
			id: 'u1',
			person: person({
				extras: [
					{ code: 'tag.create', givenByName: null, givenAt: null },
					{ code: 'loom.weave', givenByName: null, givenAt: null },
				],
			}),
		});
		expect(c.extras().map((extra) => [extra.code, extra.inRole, extra.moduleKey])).toEqual([
			['tag.create', true, 'perm_module_products'],
			['loom.weave', false, 'perm_module_settings'],
		]);
		expect(c.newExtras()).toBe(1);
	});
});

describe('Add user', () => {
	it('holds the extras until the invitation is sent, and a See stays while another needs it', async () => {
		const { c, gateway, notifier, popup, tick } = await open();
		c.pickRole({ value: 'helper' } as never);
		c.openExtras();
		c.tick(tick('faq.create'), true);
		await c.addPicked();
		expect(c.draftExtras()).toEqual(['faq.create', 'faq.index']);
		expect(popup.close).toHaveBeenCalledTimes(1);
		expect(gateway.giveExtras).not.toHaveBeenCalled();
		expect(c.extras().map((extra) => [extra.code, extra.by, extra.at])).toEqual([
			['faq.create', null, null],
			['faq.index', null, null],
		]);
		expect(tick('faq.create').held).toBe(true);
		await c.takeAway('faq.index');
		expect(notifier.showError).toHaveBeenCalledWith('ur_refused_see_needed_by_extra');
		expect(c.draftExtras()).toHaveLength(2);
		await c.takeAway('faq.create');
		await c.takeAway('faq.index');
		expect(c.draftExtras()).toEqual([]);
		c.picked.set(['tag.destroy']);
		await c.addPicked();
		expect(c.draftExtras()).toEqual(['tag.destroy']);
	});

	it('sends one invitation carrying the names, the role, the extras and the locations', async () => {
		const { c, gateway, notifier, router, places, settle } = await open();
		fill(c);
		c.draftExtras.set(['faq.index']);
		places().mark('bar', 'work');
		await settle();
		expect(c.placesDraft()).toMatchObject({ worksAt: ['bar'], homeLocationId: 'bar' });
		await c.send();
		expect(gateway.invite).toHaveBeenCalledExactlyOnceWith({
			email: 'new@example.test',
			firstName: 'New',
			surname: 'Person',
			roleId: 'manager',
			extras: ['faq.index'],
			places: { worksAt: ['bar'], looksAt: [], homeLocationId: 'bar', everyPlace: 'none' },
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('ur_invite_sent_id(new@example.test|pete1234)');
		expect(router.navigateByUrl).toHaveBeenCalledWith('/admin-user');
		// Nobody is there yet: no person is read, and no employee is linked.
		expect(gateway.person).not.toHaveBeenCalled();
		expect([c.person(), c.employeeOf()]).toEqual([null, null]);
	});

	it('says when the email did not go; the invitation waits on the Users list all the same', async () => {
		const { c, notifier, router } = await open({
			answers: { invite: () => of({ staffId: 'pete1234', emailStatus: 'failed' }) },
		});
		fill(c);
		await c.send();
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		expect(notifier.showError).toHaveBeenCalledWith('email_not_sent', { title: 'new@example.test' });
		expect(router.navigateByUrl).toHaveBeenCalledWith('/admin-user');
	});

	it('sends no locations when none is marked or they are not the reader’s to set, any kind otherwise', async () => {
		const none = await open({ answers: { invite: () => of({ staffId: null, emailStatus: 'sent' }) } });
		fill(none.c, { surname: '' });
		await none.c.send();
		expect(none.gateway.invite).toHaveBeenCalledWith({
			email: 'new@example.test',
			firstName: 'New',
			surname: '',
			roleId: 'manager',
		});
		expect(none.notifier.showSuccess).toHaveBeenCalledWith('ur_invite_sent(new@example.test|)');
		const looks = await open();
		fill(looks.c);
		looks.places().mark('mad', 'look');
		await looks.c.send();
		expect(looks.gateway.invite.mock.calls[0]?.[0]).toMatchObject({ places: { looksAt: ['mad'] } });
		const every = await open();
		fill(every.c);
		every.places().answer('look');
		await every.c.send();
		expect(every.gateway.invite.mock.calls[0]?.[0]).toMatchObject({ places: { everyPlace: 'look' } });
		for (const options of [{ permissions: ['admin_user.create', 'admin_user_role.assign'] }, { noPlaces: true }]) {
			const { c, gateway } = await open(options);
			fill(c);
			await c.send();
			expect(gateway.invite.mock.calls[0]?.[0]).not.toHaveProperty('places');
		}
	});

	it('sends nothing without an email, a first name, a role or the right to invite', async () => {
		const { c, gateway } = await open();
		for (const over of [{ email: 'new@example' }, { first: '  ' }, { role: null }]) {
			fill(c, over);
			await c.send();
		}
		expect([c.touched(), c.emailBad(), c.firstBad(), c.roleBad()]).toEqual([true, false, false, true]);
		expect(gateway.invite).not.toHaveBeenCalled();
		// An invitation gives a role, so it needs that right as well.
		const reader = await open({ permissions: ['admin_user.create'] });
		fill(reader.c);
		await reader.c.send();
		expect(reader.c.canInvite()).toBe(false);
		expect(reader.gateway.invite).not.toHaveBeenCalled();
	});

	it('sends once however often it is pressed, and stays with the reason when refused', async () => {
		const waiting = new Subject<unknown>();
		const { c, gateway, notifier, router } = await open({ answers: { invite: () => waiting } });
		fill(c);
		const first = c.send();
		await c.send();
		expect(gateway.invite).toHaveBeenCalledTimes(1);
		waiting.error(new Error('down'));
		await first;
		expect(notifier.showError).toHaveBeenCalledWith('could not be reached');
		expect(router.navigateByUrl).not.toHaveBeenCalled();
		expect(c.busy()).toBe(false);
	});
});

describe('saving Edit user', () => {
	it('sends what was changed in one request, and goes on from the copy it made', async () => {
		const { c, gateway, locations, notifier, places, settle } = await open({ id: 'u1' });
		c.firstName.set(' Changed ');
		c.surname.set('');
		c.roleId.set('helper');
		c.active.set(false);
		places().mark('mad', 'look');
		const marks = { worksAt: ['bar'], looksAt: ['mad'], homeLocationId: 'bar', everyPlace: 'none' };
		locations.adminUserLocations.mockReturnValue(of({ ...marks, updatedAt: SAVED }));
		await c.save();
		expect(gateway.savePerson).toHaveBeenCalledExactlyOnceWith('u1', {
			expectedUpdatedAt: OPENED,
			name: { firstName: 'Changed', surname: '' },
			roleId: 'helper',
			places: { ...marks, expectedUpdatedAt: null },
			status: 'disabled',
		});
		expect(notifier.showSuccess).toHaveBeenCalledExactlyOnceWith('ur_saved');
		await settle();
		// The name reads as it was saved, and nothing is left to save.
		expect([c.firstName(), c.roleId(), c.active()]).toEqual(['Changed', 'helper', false]);
		await c.save();
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('ur_nothing_to_save');
		c.active.set(true);
		places().mark('mad', 'none');
		await c.save();
		expect(gateway.savePerson).toHaveBeenLastCalledWith('u1', {
			expectedUpdatedAt: SAVED,
			places: { ...marks, looksAt: [], expectedUpdatedAt: SAVED },
			status: 'active',
		});
	});

	it('names no copy of the locations next time when none are left of them', async () => {
		const { c, gateway, places } = await open({
			id: 'u1',
			answers: { savePerson: () => of(person({ places: null, updatedAt: SAVED })) },
		});
		for (const marked of ['look', 'work'] as const) {
			places().mark('mad', marked);
			await c.save();
		}
		const copies = gateway.savePerson.mock.calls.map(([, { places }]) => places?.expectedUpdatedAt);
		expect(copies).toEqual([null, null]);
	});

	it('says there is nothing to save, and needs a first name', async () => {
		const { c, gateway, notifier } = await open({ id: 'u1', noPlaces: true });
		await c.save();
		expect(notifier.showSuccess).toHaveBeenCalledWith('ur_nothing_to_save');
		c.firstName.set(' ');
		await c.save();
		expect(gateway.savePerson).not.toHaveBeenCalled();
		expect(c.touched()).toBe(true);
		const nobody = await open();
		await nobody.c.save();
		expect(nobody.notifier.showSuccess).not.toHaveBeenCalled();
	});

	it('leaves out the parts the reader may not change, and a person who has not joined is not switched', async () => {
		const reader = await open({ id: 'u1', permissions: ['admin_user_role.revoke'] });
		reader.c.firstName.set('Changed');
		reader.c.roleId.set('helper');
		reader.c.active.set(false);
		await reader.c.save();
		expect(reader.gateway.savePerson).not.toHaveBeenCalled();
		expect(reader.notifier.showSuccess).toHaveBeenCalledWith('ur_nothing_to_save');
		const invited = await open({
			id: 'u1',
			person: person({ status: 'pending', firstName: null, surname: null, roles: [] }),
		});
		// Emptied names are the names they have: none.
		await invited.c.save();
		expect(invited.gateway.savePerson).not.toHaveBeenCalled();
	});

	it('switches someone back on, and sends that alone', async () => {
		const { c, gateway } = await open({ id: 'u1', person: person({ status: 'disabled' }) });
		c.active.set(true);
		await c.save();
		expect(gateway.savePerson).toHaveBeenCalledExactlyOnceWith('u1', {
			expectedUpdatedAt: OPENED,
			status: 'active',
		});
	});

	it('shows a refusal at the part it is about until something is changed, and keeps what was typed', async () => {
		const { c, gateway, notifier, places } = await open({
			id: 'u1',
			answers: { savePerson: () => refusal('last_administrator', 'role') },
		});
		c.roleId.set('helper');
		c.active.set(false);
		await c.save();
		expect(notifier.showError).toHaveBeenCalledExactlyOnceWith('ur_refused_last_administrator');
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		expect([c.refusedAt(), places().refused()]).toEqual([{ role: 'ur_refused_last_administrator' }, '']);
		expect([c.roleId(), c.active(), c.busy()]).toEqual(['helper', false, false]);
		c.active.set(true);
		expect(c.refusedAt()).toEqual({});

		gateway.savePerson.mockReturnValue(refusal('places_beyond_own', 'places') as never);
		places().mark('mad', 'look');
		await vi.waitFor(() => expect(c.placesDraft()?.looksAt).toEqual(['mad']));
		await c.save();
		expect(c.refusedAt()).toEqual({ places: 'ur_refused_places_beyond_own' });
	});

	it('keeps what was typed when somebody else saved the person meanwhile, and names the copy it came from', async () => {
		const { c, gateway, settle } = await open({ id: 'u1' });
		// Nothing typed yet: the boxes follow.
		gateway.person.mockReturnValue(of(person({ firstName: 'Second', updatedAt: SAVED })) as never);
		await c.personQuery.refetch();
		await settle();
		expect(c.firstName()).toBe('Second');
		c.surname.set('Typed');
		const theirs = { roles: [], updatedAt: '2026-12-30T08:00:00.000Z' };
		gateway.person.mockReturnValue(of(person({ firstName: 'Second', ...theirs })) as never);
		await c.personQuery.refetch();
		await settle();
		expect([c.surname(), c.roleId()]).toEqual(['Typed', 'manager']);
		await c.save();
		expect(gateway.savePerson).toHaveBeenCalledExactlyOnceWith('u1', {
			expectedUpdatedAt: SAVED,
			name: { firstName: 'Second', surname: 'Typed' },
			roleId: 'manager',
		});
	});

	it('keeps a name being typed while an extra is given, and then names the copy that made', async () => {
		const { c, gateway, settle } = await open({
			id: 'u1',
			answers: { giveExtras: () => of(person({ updatedAt: SAVED })) },
		});
		c.firstName.set('Changed');
		c.openExtras();
		c.picked.set(['tag.destroy']);
		await c.addPicked();
		await settle();
		expect(c.firstName()).toBe('Changed');
		await c.save();
		expect(gateway.savePerson.mock.lastCall?.[1].expectedUpdatedAt).toBe(SAVED);
	});

	it('puts an answer with the person it is about when the page has gone on to another', async () => {
		const waiting = new Subject<unknown>();
		const { c, gateway, params, settle } = await open({ id: 'u1', answers: { savePerson: () => waiting } });
		c.firstName.set('Changed');
		const saving = c.save();
		gateway.person.mockReturnValue(of(person({ userId: 'u2', firstName: 'Second' })) as never);
		params.next(convertToParamMap({ id: 'u2' }));
		await settle();
		waiting.next(person({ firstName: 'Changed', updatedAt: SAVED }));
		waiting.complete();
		await saving;
		await settle();
		expect([c.person()?.userId, c.firstName()]).toEqual(['u2', 'Second']);
		// The second person's own copy is named.
		c.surname.set('Typed');
		gateway.savePerson.mockReturnValue(of(person({ userId: 'u2' })) as never);
		await c.save();
		expect(gateway.savePerson).toHaveBeenLastCalledWith(
			'u2',
			expect.objectContaining({ expectedUpdatedAt: OPENED }),
		);
	});

	it('leaves the boxes alone when the save was never answered, so the same press can go again', async () => {
		const { c, gateway, notifier } = await open({
			id: 'u1',
			answers: { savePerson: () => throwError(() => new Error('down')) },
		});
		c.firstName.set('Changed');
		await c.save();
		await c.save();
		expect(notifier.showError).toHaveBeenLastCalledWith('could not be reached');
		const [first, second] = gateway.savePerson.mock.calls;
		expect(second).toEqual(first);
	});
});
