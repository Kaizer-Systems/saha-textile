import { HttpErrorResponse } from '@angular/common/http';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { refused as refusedWith } from '@core/accounts/cash-short.testing';
import { AdminNotificationsGateway } from '@core/admin-notifications/admin-notifications.gateway';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { AdminAuthGateway } from '@core/auth/auth-gateway';
import { SettingStore } from '@core/state/setting.store';
import { BlogService } from '@data-access/services/blog.service';
import { ErrorService } from '@data-access/services/error.service';
import { FaqService } from '@data-access/services/faq.service';
import { NotificationService } from '@data-access/services/notification.service';
import { PointService } from '@data-access/services/point.service';
import { SettingService } from '@data-access/services/setting.service';

import { CustomerLedger } from './customer-ledger/customer-ledger';
import { FormFaq } from './faq/form-faq/form-faq';
import { Point } from './point/point';
import { FormRole } from './role/form-role/form-role';
import { Permissions } from './role/permissions/permissions';
import { NotificationSettings } from './setting/notification-settings/notification-settings';
import { Setting, settingTab } from './setting/setting';
import { FormTag } from './tag/form-tag/form-tag';
import { FormAdminUser } from './user/form-user/form-user';

const client = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
const q = {
	role: signal<unknown>(undefined),
	modules: signal<unknown>(undefined),
	authority: signal<unknown>(undefined),
	users: signal<unknown>(undefined),
	invite: signal<unknown>(undefined),
	tag: signal<unknown>(undefined),
	countries: signal<unknown>(undefined),
	states: signal<unknown>(undefined),
	currencies: signal<unknown>(undefined),
	customers: signal<unknown>(undefined),
	orders: signal<unknown>(undefined),
	provider: signal<unknown>(undefined),
	channels: signal<unknown>(undefined),
	templates: signal<unknown>(undefined),
	categories: signal<unknown>(undefined),
};
const customerSearches: unknown[] = [];
const userSearches: unknown[] = [];
const call = (...getters: (undefined | (() => unknown))[]) => getters.forEach((getter) => getter?.());

vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<object>()),
	injectQueryClient: () => client,
	injectMutation: (
		build: () => {
			mutationFn: (vars: unknown) => Promise<unknown>;
			onSuccess?: () => void;
			onError?: (error: unknown) => void;
		},
	) => {
		const options = build();
		return {
			mutate: (vars: unknown) =>
				void options.mutationFn(vars).then(
					() => options.onSuccess?.(),
					(error: unknown) => options.onError?.(error),
				),
		};
	},
}));
vi.mock('@data-access/queries/role.queries', () => ({
	injectRoleQuery: (id: () => unknown) => (call(id), { data: q.role }),
	injectRoleModulesQuery: () => ({ data: q.modules }),
}));
vi.mock('@data-access/queries/admin-users.queries', () => ({
	injectAdminUserAuthorityQuery: (id: () => unknown) => (call(id), { data: q.authority }),
	injectAdminUsersQuery: (params: () => unknown) => (userSearches.push(params), call(params), { data: q.users }),
	injectRolesForInviteQuery: () => ({ data: q.invite }),
}));
vi.mock('@data-access/queries/tag.queries', () => ({
	injectTagQuery: (id: () => unknown) => (call(id), { data: q.tag }),
}));
vi.mock('@data-access/queries/country.queries', () => ({ injectCountriesQuery: () => ({ data: q.countries }) }));
vi.mock('@data-access/queries/state.queries', () => ({ injectStatesQuery: () => ({ data: q.states }) }));
vi.mock('@data-access/queries/currency.queries', () => ({
	injectCurrenciesQuery: (params: () => unknown) => (call(params), { data: q.currencies }),
}));
vi.mock('@data-access/queries/admin-customers.queries', () => ({
	injectAdminCustomersQuery: (params: () => unknown) => (
		customerSearches.push(params),
		call(params),
		{ data: q.customers }
	),
	injectAdminCustomerOrdersQuery: (id: () => unknown, params: () => unknown) => (
		call(id, params),
		{ data: q.orders }
	),
}));
vi.mock('@data-access/queries/category.queries', () => ({
	injectCategoriesQuery: (params: () => unknown) => (call(params), { data: q.categories }),
}));
vi.mock('@data-access/queries/admin-notifications.queries', () => ({
	injectNotificationProviderQuery: () => ({ data: q.provider }),
	injectNotificationChannelsQuery: () => ({ data: q.channels }),
	injectNotificationTemplatesQuery: () => ({ data: q.templates }),
}));

const render = <T>(
	type: Type<T>,
	providers: unknown[] = [],
	inputs: Record<string, unknown> = {},
	params: Record<string, unknown> = {},
) => {
	const router = { navigateByUrl: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: Router, useValue: router },
			{
				provide: ActivatedRoute,
				useValue: {
					params: new BehaviorSubject(params),
					snapshot: { paramMap: { get: (key: string) => (params[key] as string) ?? null } },
				},
			},
			...(providers as never[]),
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(type);
	for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
	fixture.detectChanges();
	TestBed.tick();
	return { fixture, page: fixture.componentInstance, router };
};
const settle = async () => {
	for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

afterEach(() => {
	for (const value of Object.values(q)) value.set(undefined);
	client.invalidateQueries.mockClear();
	document.body.classList.remove('loader-none');
});

describe('FormRole', () => {
	const setup = (inputs: Record<string, unknown> = { type: 'create' }, params: Record<string, unknown> = {}) => {
		const gateway = { create: vi.fn(() => of({})), update: vi.fn(() => of({})) };
		return { ...render(FormRole, [{ provide: AdminRolesGateway, useValue: gateway }], inputs, params), gateway };
	};
	const filled = (form: FormRole) =>
		form.form.patchValue({ name: 'Packer', key: 'packer', baseRole: 'staff', permissions: ['a.read'] });

	it('slugifies the key from the name', () => {
		const { page } = setup();
		page.form.patchValue({ name: ' Warehouse Lead! ' });
		page.onNameBlur();
		expect(page.form.value.key).toBe('warehouse-lead');
		page.form.controls['key']!.setValue('');
		page.form.patchValue({ name: '9 to 5' });
		page.onNameBlur();
		expect(page.form.value.key).toBe('r-9-to-5');
		page.form.patchValue({ name: '***' });
		page.onNameBlur();
		expect(page.form.value.key).toBe('role');
		page.form.patchValue({ name: null });
		page.onNameBlur();
		expect(page.form.value.key).toBe('role');
	});

	it('leaves a typed key alone, and every key when editing', () => {
		const { page } = setup();
		page.form.controls['key']!.setValue('typed');
		page.form.controls['key']!.markAsDirty();
		page.form.patchValue({ name: 'Other' });
		page.onNameBlur();
		expect(page.form.value.key).toBe('typed');
		const editing = setup({ type: 'edit' }, { id: 'r1' });
		editing.page.form.patchValue({ name: 'Other' });
		editing.page.onNameBlur();
		expect(editing.page.form.value.key).toBe('');
	});

	it('takes the permissions from the picker, ignoring anything else', () => {
		const { page } = setup();
		page.setPermissions(['a']);
		expect(page.permissions).toEqual(['a']);
		page.setPermissions('x' as never);
		expect(page.permissions).toEqual(['a']);
	});

	it('fills the form from a custom role', () => {
		const { page } = setup({ type: 'edit' }, { id: 'r1' });
		q.role.set({
			id: 'r1',
			name: 'Packer',
			key: 'packer',
			baseRole: 'admin',
			description: 'D',
			permissions: ['a', { code: 'b' }, { name: 'c' }, { other: 1 }, 5],
		});
		TestBed.tick();
		expect(page.permissions).toEqual(['a', 'b', 'c']);
		expect(page.form.controls['key']?.disabled).toBe(true);
		expect(page.id).toBe('r1');
	});

	it('fills the defaults for a sparse role, and copes with no permission list', () => {
		const { page } = setup({ type: 'edit' }, { id: 'r1' });
		q.role.set({ id: 'r1', name: 'Packer', permissions: 'none' });
		TestBed.tick();
		expect(page.form.getRawValue()).toMatchObject({ key: '', baseRole: 'staff', description: null });
		expect(page.permissions).toEqual([]);
	});

	it('sends a system role back to the list', () => {
		for (const role of [
			{ id: 'r1', isSystem: true },
			{ id: 'r1', system_reserve: '1' },
		]) {
			const { router } = setup({ type: 'edit' }, { id: 'r1' });
			q.role.set(role);
			TestBed.tick();
			expect(router.navigateByUrl).toHaveBeenCalledWith('/role');
			q.role.set(undefined);
		}
	});

	it('ignores a role while creating', () => {
		const { page } = setup();
		q.role.set({ id: 'r1', name: 'x' });
		TestBed.tick();
		expect(page.id).toBeNull();
	});

	it('stops on an invalid form, or no usable permission', () => {
		const { page, gateway } = setup();
		page.submit();
		filled(page);
		page.form.patchValue({ permissions: [{ other: 1 }] });
		page.submit();
		expect(page.form.controls['permissions']?.errors).toEqual({ required: true });
		expect(gateway.create).not.toHaveBeenCalled();
	});

	it('creates, deriving a missing key', async () => {
		const { page, gateway, router } = setup();
		filled(page);
		page.submit();
		await settle();
		expect(gateway.create).toHaveBeenCalledWith({
			key: 'packer',
			label: 'Packer',
			baseRole: 'staff',
			permissions: ['a.read'],
			description: null,
		});
		expect(router.navigateByUrl).toHaveBeenCalledWith('/role');
		const blank = setup();
		filled(blank.page);
		blank.page.form.controls['key']!.clearValidators();
		blank.page.form.controls['key']!.setValue('');
		blank.page.form.patchValue({ description: 'D' });
		blank.page.submit();
		await settle();
		expect(blank.gateway.create).toHaveBeenCalledWith(expect.objectContaining({ key: 'packer', description: 'D' }));
	});

	it('updates a loaded role', async () => {
		const { page, gateway, router } = setup({ type: 'edit' }, { id: 'r1' });
		const saved = { id: 'r1', name: 'Packer', key: 'packer', baseRole: 'staff', permissions: ['a'] };
		q.role.set({ ...saved, updated_at: '2026-12-31T10:00:00.000Z' });
		TestBed.tick();
		page.form.patchValue({ description: 'D' });
		page.submit();
		await settle();
		expect(gateway.update).toHaveBeenCalledWith('r1', {
			label: 'Packer',
			permissions: ['a'],
			description: 'D',
			expectedUpdatedAt: '2026-12-31T10:00:00.000Z',
		});
		expect(router.navigateByUrl).toHaveBeenCalledWith('/role');
		// A role read without the time of its last save goes out with none, which the API refuses.
		q.role.set(saved);
		TestBed.tick();
		page.form.patchValue({ description: '' });
		page.submit();
		await settle();
		expect(gateway.update).toHaveBeenLastCalledWith(
			'r1',
			expect.objectContaining({ description: null, expectedUpdatedAt: '' }),
		);
	});
});

describe('Permissions', () => {
	const module = () => ({
		id: 'a',
		name: 'a',
		isChecked: false,
		module_permissions: [
			{ permission_id: 'a.index', name: 'index', isChecked: false },
			{ permission_id: 'a.edit', name: 'edit', isChecked: false },
		],
	});
	const setup = () => {
		const { page } = render(Permissions);
		const seen: string[][] = [];
		page.setPermissions.subscribe((value) => seen.push([...value]));
		return { page, seen };
	};
	const change = (ids: unknown) => ({ selectedPermission: { currentValue: ids } }) as never;
	const box = (checked: boolean, value = 'a.edit') => ({ target: { checked, value } }) as never;

	it('marks the held permissions when they arrive', () => {
		const held = module();
		q.modules.set([held]);
		const { page } = setup();
		TestBed.tick();
		page.selectedPermission = ['a.index', 'a.edit'];
		page.ngOnChanges(change(['a.index', 'a.edit']));
		expect(held.isChecked).toBe(true);
		page.ngOnChanges({} as never);
		q.modules.set(undefined);
		TestBed.tick();
	});

	it('ticks and unticks a whole module', () => {
		const { page, seen } = setup();
		const held = module();
		page.checkUncheckAll(box(true), held as never);
		expect(page.selectedPermission).toEqual(['a.index', 'a.edit']);
		expect(held.isChecked).toBe(true);
		page.checkUncheckAll(box(false), held as never);
		expect(page.selectedPermission).toEqual([]);
		expect(seen.at(-1)).toEqual([]);
	});

	it('clears a module from its index box', () => {
		const { page } = setup();
		page.selectedPermission = ['a.index', 'a.edit'];
		page.checkIndex(new Event('change'), module() as never);
		expect(page.selectedPermission).toEqual([]);
	});

	it('ticks index along with any other permission', () => {
		const { page } = setup();
		const held = module();
		page.onPermissionChecked(box(true), held as never);
		expect(page.selectedPermission).toEqual(['a.index', 'a.edit']);
		page.onPermissionChecked(box(true), held as never);
		expect(page.selectedPermission).toEqual(['a.index', 'a.edit']);
		page.onPermissionChecked(box(false), held as never);
		expect(page.selectedPermission).toEqual(['a.index']);
	});

	it('treats an empty module as unchecked', () => {
		const { page } = setup();
		const empty = { module_permissions: [], isChecked: true };
		page.updateCheckBoxStatus(empty as never);
		expect(empty.isChecked).toBe(false);
	});
});

describe('FormAdminUser', () => {
	const setup = (inputs: Record<string, unknown> = { type: 'create' }, params: Record<string, unknown> = {}) => {
		const users = {
			setStatus: vi.fn(() => of(undefined)),
			assignRole: vi.fn(() => of({})),
			revokeRole: vi.fn(() => of({})),
		};
		const auth = { createInvite: vi.fn(() => of(undefined)) };
		const toasts = { showError: vi.fn() };
		return {
			...render(
				FormAdminUser,
				[
					{ provide: AdminUsersGateway, useValue: users },
					{ provide: AdminAuthGateway, useValue: auth },
					{ provide: NotificationService, useValue: toasts },
					{ provide: ErrorService, useValue: { getClientErrorMessage: () => 'As the API said.' } },
					{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
				],
				inputs,
				params,
			),
			users,
			auth,
			toasts,
		};
	};

	it('lists roles not yet assigned', () => {
		const { page } = setup();
		expect(page.assignedRoles()).toEqual([]);
		expect(page.assignableRoleOptions()).toEqual([]);
		q.authority.set({ roles: [{ roleId: 'r1' }] });
		q.invite.set({
			items: [
				{ id: 'r1', label: 'One' },
				{ id: 'r2', label: 'Two' },
			],
		});
		expect(page.assignableRoleOptions()).toEqual([{ label: 'Two', value: 'r2' }]);
	});

	it('fills the form for editing once both reads answer', () => {
		const { page } = setup({ type: 'edit' }, { id: 'u1' });
		q.authority.set({ roles: [] });
		TestBed.tick();
		expect(page.form.value.email).toBe('');
		// The person edited is looked for among every person, not on the newest page.
		expect((userSearches.at(-1) as () => unknown)()).toEqual({ every: true });
		q.users.set({ items: [{ id: 'u1', email: 'a@b.co', role: 'admin', status: 'active' }] });
		TestBed.tick();
		expect(page.form.get('email')?.disabled).toBe(true);
		expect(page.form.getRawValue()).toMatchObject({ email: 'a@b.co', status: true });
	});

	it('invites from a valid form', async () => {
		const { page, auth, router } = setup();
		page.submit();
		expect(auth.createInvite).not.toHaveBeenCalled();
		page.form.patchValue({ email: 'a@b.co', firstName: ' Meera ', surname: 'Das', role: 'role_staff' });
		page.submit();
		await settle();
		expect(auth.createInvite).toHaveBeenCalledWith({
			email: 'a@b.co',
			firstName: 'Meera',
			surname: 'Das',
			roleId: 'role_staff',
		});
		expect(router.navigateByUrl).toHaveBeenCalledWith('/admin-user');
	});

	it('sets the status when editing, and needs an id', async () => {
		const { page, users } = setup({ type: 'edit' }, { id: 'u1' });
		// Once both reads answer, the names and the role rest: they change on their own.
		q.authority.set({ roles: [] });
		q.users.set({ items: [{ id: 'u1', email: 'a@b.co', role: 'admin', status: 'active' }] });
		TestBed.tick();
		page.form.patchValue({ status: false });
		page.submit();
		page.form.patchValue({ status: true });
		page.submit();
		await settle();
		expect(users.setStatus).toHaveBeenCalledWith('u1', { status: 'disabled' });
		expect(users.setStatus).toHaveBeenCalledWith('u1', { status: 'active' });
		const noId = setup({ type: 'edit' });
		noId.page.form.patchValue({ email: 'a@b.co', firstName: 'Meera', surname: 'Das', role: 'role_staff' });
		noId.page.submit();
		expect(noId.users.setStatus).not.toHaveBeenCalled();
	});

	it('does nothing for another mode', () => {
		const { page, users, auth } = setup({ type: 'view' });
		page.form.patchValue({ email: 'a@b.co' });
		page.submit();
		expect(users.setStatus).not.toHaveBeenCalled();
		expect(auth.createInvite).not.toHaveBeenCalled();
	});

	it('assigns a role once one is chosen and the user is known', async () => {
		const { page, users } = setup({ type: 'edit' }, { id: 'u1' });
		page.assignRole();
		expect(users.assignRole).not.toHaveBeenCalled();
		page.roleAssignForm.patchValue({ roleId: 'r1' });
		page.assignRole();
		await settle();
		expect(users.assignRole).toHaveBeenCalledWith('u1', 'r1');
		expect(page.roleAssignForm.value.roleId).toBeNull();
		const noId = setup();
		noId.page.roleAssignForm.patchValue({ roleId: 'r1' });
		noId.page.assignRole();
		expect(noId.users.assignRole).not.toHaveBeenCalled();
	});

	it('says in words why a role with more than one’s own was refused, anything else as it came (audit F-02)', async () => {
		const { page, users, toasts } = setup({ type: 'edit' }, { id: 'u1' });
		const refused = (code: string) =>
			throwError(
				() => new HttpErrorResponse({ status: 400, error: { error: { issues: [{ code, message: code }] } } }),
			);
		users.assignRole.mockReturnValueOnce(refused('grant_beyond_own'));
		page.roleAssignForm.patchValue({ roleId: 'role_system_administrator' });
		page.assignRole();
		await settle();
		users.assignRole.mockReturnValueOnce(refused('something_else'));
		page.roleAssignForm.patchValue({ roleId: 'r2' });
		page.assignRole();
		await settle();
		expect(toasts.showError.mock.calls).toEqual([['ur_refused_grant_beyond_own'], ['As the API said.']]);
	});

	it('revokes a role when the user is known', async () => {
		const { page, users } = setup({ type: 'edit' }, { id: 'u1' });
		page.revokeRole('r1');
		await settle();
		expect(users.revokeRole).toHaveBeenCalledWith('u1', 'r1');
		const noId = setup();
		noId.page.revokeRole('r1');
		expect(noId.users.revokeRole).not.toHaveBeenCalled();
	});
});

describe('FormTag', () => {
	const tagProviders = (save = () => of({ id: 'btag_1' }) as never) => {
		const blogs = { saveTerm: vi.fn(save) };
		const toasts = { showSuccess: vi.fn(), showError: vi.fn() };
		return {
			blogs,
			toasts,
			providers: [
				{ provide: BlogService, useValue: blogs },
				{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
				{ provide: NotificationService, useValue: toasts },
				{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
			],
		};
	};

	afterEach(() => q.tag.set(undefined));

	it('fills from a saved tag', () => {
		const { page } = render(FormTag, tagProviders().providers, { type: 'edit' }, { id: '3' });
		const blog = { id: '3', slug: 'new', name: { en: 'New' }, description: { en: 'D' }, status: 'draft' };
		q.tag.set({ name: 'New', blog });
		TestBed.tick();
		expect(page.form.value).toEqual({ name: 'New', description: 'D', slug: 'new', status: false });
		expect(page.tag).toMatchObject({ name: 'New' });
	});

	it('follows the saved tag until something is typed, and its save names the copy it was filled from', () => {
		const setup = tagProviders(() => throwError(() => refusedWith('stale_revision')) as never);
		const { page } = render(FormTag, setup.providers, { type: 'edit' }, { id: 'btag_1' });
		const saved = (name: string, minute: number) => ({
			name,
			blog: {
				id: 'btag_1',
				slug: 'silk',
				name: { en: name, bn: 'রেশম' },
				description: {},
				status: 'live',
				updatedAt: `2026-12-31T10:0${minute}:00.000Z`,
			},
		});
		q.tag.set(saved('Silk', 0));
		TestBed.tick();
		q.tag.set(saved('Pure silk', 1));
		TestBed.tick();
		expect(page.form.value.name).toBe('Pure silk');
		page.form.patchValue({ slug: null, status: false });
		q.tag.set(saved('Their silk', 2));
		TestBed.tick();
		expect(page.form.value).toMatchObject({ name: 'Pure silk', status: false });
		page.submit();
		expect(setup.blogs.saveTerm).toHaveBeenCalledWith('tags', 'btag_1', {
			name: { en: 'Pure silk', bn: 'রেশম' },
			description: { en: '' },
			slug: 'pure-silk',
			status: 'draft',
			expectedUpdatedAt: '2026-12-31T10:01:00.000Z',
		});
		expect(page.form.value.name).toBe('Pure silk');
	});

	it('fills a blog tag in every language', () => {
		const blog = { id: 'btag_1', slug: 'silk', name: { en: 'Silk', bn: 'রেশম' }, description: {} };
		const { page } = render(FormTag, tagProviders().providers, { type: 'edit' }, { id: 'btag_1' });
		q.tag.set({ name: 'Silk', blog: { ...blog, status: 'draft' } });
		TestBed.tick();
		expect(page.form.value.status).toBe(false);
		q.tag.set({ name: 'Silk', blog: { ...blog, status: 'live' } });
		TestBed.tick();
		expect(page.form.value.status).toBe(true);
		page.switchLanguage('bn');
		expect(page.form.value).toMatchObject({ name: 'রেশম', slug: 'silk' });
		page.openLanguageGap({ key: 'name', locale: 'en' });
		expect(page.fields.locale()).toBe('en');
	});

	it('saves a blog tag through the blog API and goes back to the blog tags', () => {
		const setup = tagProviders();
		const { page, router } = render(FormTag, setup.providers);
		page.submit();
		expect(router.navigateByUrl).not.toHaveBeenCalled();
		page.form.patchValue({ name: 'Wedding Wear' });
		page.submit();
		expect(setup.blogs.saveTerm).toHaveBeenCalledWith('tags', null, {
			name: { en: 'Wedding Wear' },
			description: { en: '' },
			slug: 'wedding-wear',
			status: 'live',
			expectedUpdatedAt: null,
		});
		expect(router.navigateByUrl).toHaveBeenLastCalledWith('/blog/tag');
	});

	it('shows the missing language when a blog tag cannot go live', () => {
		const refusal = new HttpErrorResponse({
			status: 400,
			error: { error: { issues: [{ path: ['name', 'bn'], code: 'go_live_blocked', message: 'x' }] } },
		});
		const setup = tagProviders(() => throwError(() => refusal) as never);
		const { page } = render(FormTag, setup.providers);
		page.form.patchValue({ name: 'Silk' });
		page.submit();
		expect(setup.toasts.showError).toHaveBeenCalledWith('blog_go_live_blocked বাংলা: blog_gap_name');
		expect(page.fields.locale()).toBe('bn');
		page.form.patchValue({ name: '' });
		page.switchLanguage('en');
		page.form.patchValue({ name: '' });
		page.submit();
		expect(setup.blogs.saveTerm).toHaveBeenCalledTimes(1);
		const failing = tagProviders(() => throwError(() => new Error('x')) as never);
		const other = render(FormTag, failing.providers);
		other.page.form.patchValue({ name: 'Silk' });
		other.page.submit();
		expect(failing.toasts.showError).toHaveBeenCalledWith('blog_rejected');
		// A reason with words of its own is said by the notice of the failed call, not here a second time.
		const named = tagProviders(() => throwError(() => refusedWith('web_address_taken')) as never);
		const last = render(FormTag, named.providers);
		last.page.form.patchValue({ name: 'Silk' });
		last.page.submit();
		expect(named.toasts.showError).not.toHaveBeenCalled();
	});
});

describe('FormFaq', () => {
	const setup = (params: Record<string, unknown> = {}, rows: unknown[] = []) => {
		const service = { getFaqs: vi.fn(() => of({ data: rows })), save: vi.fn(() => of({})) };
		return { ...render(FormFaq, [{ provide: FaqService, useValue: service }], {}, params), service };
	};

	it('jumps to a field from the language to-do list', () => {
		const { page } = setup();
		page.openLanguageGap({ key: 'title', locale: 'bn' });
		expect(page.fields.locale()).toBe('bn');
	});

	it('fills from a saved question', () => {
		const { page } = setup({ id: 'f1' }, [
			{ id: 'f0', title: 'Another question', description: 'Another answer' },
			{
				id: 'f1',
				title: 'Q',
				description: 'A',
				scope: 'product',
				categoryIds: ['c'],
				productIds: ['p', 'q'],
			},
		]);
		expect(page.form.value).toMatchObject({
			title: 'Q',
			scope: 'product',
			categoryIds: ['c'],
			productIds: ['p', 'q'],
		});
		expect(page.selectedCategories()).toEqual(['c']);
	});

	it('fills the defaults for a sparse row', () => {
		expect(setup({ id: 'f1' }, [{ id: 'f1' }]).page.form.value).toMatchObject({
			scope: 'global',
			categoryIds: [],
			productIds: [],
		});
	});

	it('lists the categories once they are read', () => {
		const { page } = setup();
		expect(page.categoryOptions()).toEqual([]);
		q.categories.set({ data: [{ id: 'c1', name: 'Sarees' }] });
		expect(page.categoryOptions()).toEqual([{ id: 'c1', name: 'Sarees' }]);
		q.categories.set(undefined);
	});

	it('does not read without an id', () => {
		expect(setup().service.getFaqs).not.toHaveBeenCalled();
	});

	it('saves the chosen lists and returns to the list', () => {
		const { page, service, router } = setup();
		page.switchLanguage('bn');
		page.submit();
		expect(service.save).not.toHaveBeenCalled();
		expect(page.fields.locale()).toBe('en');
		expect(page.form.get('title')?.errors).toEqual({ required: true });
		expect(page.form.get('description')?.errors).toEqual({ required: true });
		page.selectCategories(['c1', 'c2']);
		page.selectCategories('not a list' as never);
		page.form.patchValue({ title: 'Q', productIds: null });
		page.submit();
		expect(page.form.get('title')?.errors).toBeNull();
		expect(service.save).not.toHaveBeenCalled();
		page.form.patchValue({ description: 'A' });
		page.switchLanguage('bn');
		expect(page.onSourceLanguage).toBe(false);
		page.form.patchValue({ title: 'Question' });
		page.refreshMissing();
		expect(page.gaps()['bn']?.length).toBe(1);
		page.submit();
		expect((service.save.mock.lastCall as unknown[])[0]).toMatchObject({
			title: 'Q',
			description: 'A',
			titleBn: 'Question',
			descriptionBn: '',
			categoryIds: ['c1', 'c2'],
			productIds: [],
			id: undefined,
		});
		expect(router.navigateByUrl).toHaveBeenCalledWith('/faq');
	});

	it('names the copy the form was filled from', () => {
		const updatedAt = '2027-01-01T04:30:00.000Z';
		const { page, service } = setup({ id: 'f1' }, [{ id: 'f1', title: 'Q', description: 'A', updatedAt }]);
		page.submit();
		expect((service.save.mock.lastCall as unknown[])[0]).toMatchObject({ id: 'f1', updatedAt });
	});

	it('asks only for what is missing, and saves English alone', () => {
		const { page, service } = setup();
		page.form.patchValue({ description: 'A' });
		page.submit();
		expect(page.form.get('title')?.errors).toEqual({ required: true });
		expect(page.form.get('description')?.errors).toBeNull();
		page.form.patchValue({ title: 'Q' });
		page.submit();
		expect((service.save.mock.lastCall as unknown[])[0]).toMatchObject({ titleBn: '', descriptionBn: '' });
	});

	it('keeps the Bengali text of a saved question', () => {
		const { page } = setup({ id: 'f1' }, [
			{ id: 'f1', title: 'Q', titleBn: 'Question', description: 'A', descriptionBn: 'R' },
		]);
		page.switchLanguage('bn');
		expect(page.form.value).toMatchObject({ title: 'Question', description: 'R' });
		expect(page.fields.source('title')).toBe('Q');
		expect(page.onSourceLanguage).toBe(false);
	});
});

describe('Setting', () => {
	const option = {
		general: {
			site_title: 'Shop',
			default_currency_id: '19',
			default_timezone: 'Asia/Kolkata',
			min_order_amount: 0,
			min_order_free_shipping: 0,
			mode: 'light-only',
		},
		delivery: { same_day_intervals: [{ title: 'Morning', description: '9-12' }] },
	};
	const setup = (values: unknown = option, query: Record<string, string> = {}) => {
		const store = { setting: signal(null), update: vi.fn() };
		const parts = render(Setting, [
			{ provide: SettingStore, useValue: store },
			{ provide: SettingService, useValue: { getBackendSettingOption: () => of({ values }) } },
			{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(query) } } },
		]);
		return { ...parts, store };
	};

	it('opens on General, or on the tab and gateway a worklist row names (brief 26 revision 8, E2)', () => {
		expect([setup().page.active, setup().page.openGateway]).toEqual(['general', null]);
		const named = setup(option, { tab: 'payment_method', gateway: 'paypal' }).page;
		expect([named.active, named.openGateway]).toEqual(['payment_method', 'paypal']);
		expect(settingTab('nowhere')).toBe('general');
	});

	it('fills the form from the saved settings', () => {
		const { page } = setup();
		expect(page.form.value.general).toMatchObject({ site_title: 'Shop', default_currency_id: 19 });
		expect(page.sameDayIntervals.length).toBe(1);
		expect(setup({}).page.sameDayIntervals.length).toBe(0);
	});

	it('lists the currencies', () => {
		const { page } = setup();
		expect(page.currencies()).toEqual([]);
		q.currencies.set({ data: [{ code: 'INR', id: 1 }] });
		expect(page.currencies()).toEqual([{ label: 'INR', value: 1 }]);
	});

	it.each([['selectMaintenance', 'maintenance', 'maintenance_image_id']] as const)(
		'%s stores one image',
		(method, group, field) => {
			const { page } = setup();
			const value = () => (page.form.value[group] as Record<string, unknown>)[field];
			page[method]({ id: 5 } as never);
			expect(value()).toBe(5);
			page[method](null as never);
			expect(value()).toBeNull();
			page[method]([] as never);
			expect(value()).toBeNull();
		},
	);

	it('adds and removes intervals, keeping at least one', () => {
		const { page } = setup();
		const event = new Event('click', { cancelable: true });
		page.addDays(event);
		expect(event.defaultPrevented).toBe(true);
		expect(page.sameDayIntervals.length).toBe(2);
		page.remove(0);
		page.remove(0);
		expect(page.sameDayIntervals.length).toBe(1);
	});

	it('saves a valid form only', () => {
		const { page, store } = setup();
		page.submit();
		expect(store.update).toHaveBeenCalledOnce();
		page.form.get('general.site_title')?.setValue('');
		page.submit();
		expect(store.update).toHaveBeenCalledOnce();
	});
});

describe('NotificationSettings', () => {
	const setup = () => {
		const gateway = { toggleChannel: vi.fn(() => of({})), upsertMessage: vi.fn(() => of({ items: [] })) };
		return {
			...render(NotificationSettings, [
				{ provide: AdminNotificationsGateway, useValue: gateway },
				{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
				{
					provide: TranslocoService,
					useValue: { translate: (key: string) => key, selectTranslation: () => of({}) },
				},
			]),
			gateway,
		};
	};
	const row = (key: string, channel: string, overrides: Record<string, unknown> = {}) => ({
		id: `tpl_${key}_${channel}`,
		key,
		name: key,
		channel,
		category: 'transactional',
		status: 'approved',
		dltHeaderId: null,
		dltTemplateId: null,
		msg91SmsTemplateId: null,
		whatsappTemplateId: null,
		emailTemplateId: null,
		...overrides,
	});
	const shipped = {
		key: 'order_shipped',
		name: 'Shipped',
		category: 'transactional',
		group: 'orders',
		sms: row('order_shipped', 'sms', {
			status: 'pending_approval',
			dltHeaderId: 'SAHAT',
			dltTemplateId: '1777179795511148022',
		}),
		email: row('order_shipped', 'email', { emailTemplateId: 'saha_textile_email_order_shipped' }),
		whatsapp: null,
	};

	it('shows empty lists, then the data', () => {
		const { page } = setup();
		expect(page.provider()).toBeUndefined();
		expect(page.channels()).toEqual([]);
		expect(page.templates()).toEqual([]);
		expect(page.messageGroups()).toEqual([]);
		q.provider.set({ provider: 'msg91' });
		q.channels.set({ items: [{ id: 1 }] });
		q.templates.set({ items: [{ id: 2 }] });
		expect(page.channels()).toHaveLength(1);
		expect(page.templates()).toHaveLength(1);
	});

	it('lists one row per message, in its group and place, with each channel’s row', () => {
		const { page } = setup();
		q.templates.set({
			items: [
				row('newsletter_issue', 'email', { category: 'marketing' }),
				row('zz_staff_note', 'email'),
				row('order_shipped', 'sms', { name: 'Shipped (text)' }),
				row('order_shipped', 'email', { name: 'Shipped' }),
				row('otp_login', 'email'),
				row('otp_register', 'sms'),
				row('aa_staff_note', 'whatsapp'),
				row('promo_staff', 'sms', { category: 'marketing' }),
			],
		});
		const groups = page.messageGroups();
		expect(groups.map((group) => [group.group, group.messages.map((message) => message.key)])).toEqual([
			['account', ['otp_register', 'otp_login', 'aa_staff_note', 'zz_staff_note']],
			['orders', ['order_shipped']],
			['offers', ['newsletter_issue', 'promo_staff']],
		]);
		const message = groups[1]?.messages[0];
		// The email row's name is the message's name; each channel keeps its own row.
		expect(message).toMatchObject({ name: 'Shipped', whatsapp: null });
		expect(message?.sms?.channel).toBe('sms');
		expect(message?.email?.channel).toBe('email');
		expect(groups[0]?.messages[0]).toMatchObject({ sms: { channel: 'sms' }, email: null });
	});

	it('names each status with the order page’s badges', () => {
		const { page } = setup();
		expect(page.badges.approved).toEqual({ css: 'status-success', label: 'ntpl_status_approved' });
		expect(page.badges.pending_approval.css).toBe('status-pending');
		expect(page.badges.draft.css).toBe('status-draft');
		expect(page.badges.disabled.css).toBe('status-danger');
	});

	it('toggles a channel from its checkbox', async () => {
		const { page, gateway } = setup();
		const target = document.createElement('input');
		target.type = 'checkbox';
		target.checked = true;
		const channel = { channel: 'sms', category: 'marketing' } as never;
		page.onEnabledChange(channel, { target } as never);
		page.onEnabledChange(channel, { target: document.body } as never);
		await settle();
		expect(gateway.toggleChannel).toHaveBeenCalledOnce();
		expect(gateway.toggleChannel).toHaveBeenCalledWith({ channel: 'sms', category: 'marketing', enabled: true });
	});

	it('saves a channel’s limit, how often it starts again and what happens at it, only when each changed', async () => {
		const { page, gateway } = setup();
		const plan = { channel: 'sms', category: 'marketing' };
		const channel = { ...plan, planLimit: 500, planPeriod: 'month' } as never;
		const typed = (value: string) =>
			({ target: Object.assign(document.createElement('input'), { value }) }) as never;
		expect(page.periods().map((period) => period.value)).toEqual(['day', 'week', 'month']);
		page.setPeriod(channel, 'month');
		page.setPeriod(channel, 'fortnight');
		page.setLimit(channel, typed('500'));
		page.setLimit(channel, typed('many'));
		await settle();
		expect(gateway.toggleChannel).not.toHaveBeenCalled();
		page.setPeriod(channel, 'week');
		page.setLimit(channel, typed(' 750.6 '));
		page.setLimit(channel, typed(''));
		page.setTurnsOff(channel, {
			target: Object.assign(document.createElement('input'), { checked: true }),
		} as never);
		await settle();
		expect(gateway.toggleChannel.mock.calls).toEqual([
			[{ ...plan, planPeriod: 'week' }],
			[{ ...plan, planLimit: 750 }],
			[{ ...plan, planLimit: null }],
			[{ ...plan, autoDisableAtLimit: true }],
		]);
	});

	it('edits a message: its SMS box, its Email box and the WhatsApp field, empty where it has no row', () => {
		const { page } = setup();
		page.editMessage(shipped as never);
		expect(page.editing()?.key).toBe('order_shipped');
		expect(page.templateForm.getRawValue()).toEqual({
			key: 'order_shipped',
			name: 'Shipped',
			category: 'transactional',
			smsStatus: 'pending_approval',
			dltHeaderId: 'SAHAT',
			dltTemplateId: '1777179795511148022',
			msg91SmsTemplateId: '',
			emailStatus: 'approved',
			emailTemplateId: 'saha_textile_email_order_shipped',
			whatsappTemplateId: '',
		});
		page.editMessage({
			...shipped,
			sms: { ...shipped.sms, dltHeaderId: null, dltTemplateId: null, msg91SmsTemplateId: 'm1' },
			email: { ...shipped.email, emailTemplateId: null },
			whatsapp: row('order_shipped', 'whatsapp', { whatsappTemplateId: 'wa_1' }),
		} as never);
		expect(page.templateForm.getRawValue()).toMatchObject({
			dltHeaderId: '',
			dltTemplateId: '',
			msg91SmsTemplateId: 'm1',
			emailTemplateId: '',
			whatsappTemplateId: 'wa_1',
		});
		page.editMessage({ ...shipped, sms: null, email: null } as never);
		expect(page.templateForm.getRawValue()).toMatchObject({ smsStatus: '', emailStatus: '', dltHeaderId: '' });
	});

	it('brings the form into view when a message is picked', () => {
		const { page, fixture } = setup();
		const form = document.createElement('form');
		fixture.nativeElement.appendChild(form);
		// jsdom has no scrolling: nothing to call, nothing breaks.
		page.editMessage(shipped as never);
		const scrollIntoView = vi.fn();
		form.scrollIntoView = scrollIntoView;
		page.editMessage(shipped as never);
		expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
	});

	it('refuses an incomplete message', () => {
		const { page, gateway } = setup();
		page.submitTemplate();
		expect(gateway.upsertMessage).not.toHaveBeenCalled();
		expect(page.templateForm.touched).toBe(true);
	});

	it('saves the message with both boxes, then resets the form', async () => {
		const { page, gateway } = setup();
		const [first, last] = ['2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z'];
		page.editMessage({
			...shipped,
			sms: { ...shipped.sms, updatedAt: last },
			email: { ...shipped.email, updatedAt: first },
		} as never);
		page.templateForm.patchValue({ msg91SmsTemplateId: 'm1', whatsappTemplateId: 'wa_1' });
		page.submitTemplate();
		await settle();
		expect(gateway.upsertMessage).toHaveBeenCalledWith({
			key: 'order_shipped',
			name: 'Shipped',
			category: 'transactional',
			sms: {
				status: 'pending_approval',
				dltHeaderId: 'SAHAT',
				dltTemplateId: '1777179795511148022',
				msg91SmsTemplateId: 'm1',
			},
			email: { status: 'approved', emailTemplateId: 'saha_textile_email_order_shipped' },
			whatsappTemplateId: 'wa_1',
			// The message's newest row.
			expectedUpdatedAt: last,
		});
		expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['admin-notifications', 'templates'] });
		expect(page.editing()).toBeNull();
		expect(page.templateForm.getRawValue()).toMatchObject({ key: '', smsStatus: '', emailStatus: '' });
	});

	it('sends a box left Not used as null, and empty IDs as null', async () => {
		const { page, gateway } = setup();
		page.templateForm.patchValue({ key: 'staff_note', name: 'Note', smsStatus: 'draft', emailStatus: '' });
		page.submitTemplate();
		await settle();
		expect(gateway.upsertMessage).toHaveBeenCalledWith({
			key: 'staff_note',
			name: 'Note',
			category: 'transactional',
			sms: { status: 'draft', dltHeaderId: null, dltTemplateId: null, msg91SmsTemplateId: null },
			email: null,
			whatsappTemplateId: null,
			expectedUpdatedAt: null,
		});
		page.templateForm.patchValue({ key: 'staff_note', name: 'Note', smsStatus: '', emailStatus: 'draft' });
		page.submitTemplate();
		await settle();
		expect(gateway.upsertMessage).toHaveBeenLastCalledWith(
			expect.objectContaining({ sms: null, email: { status: 'draft', emailTemplateId: null } }),
		);
	});
});

/** Both pages offer the customers through a search on the server: a page of the directory is never all of it. */
const looksForCustomers = (page: Pick<CustomerLedger, 'searchCustomers' | 'customersClosed'>) => {
	vi.useFakeTimers();
	try {
		const asked = () => (customerSearches.at(-1) as () => unknown)();
		page.searchCustomers({ search: 'asha' } as never);
		vi.advanceTimersByTime(300);
		expect(asked()).toEqual({ page: 1, pageSize: 100, q: 'asha' });
		expect(document.body.classList.contains('loader-none')).toBe(true);
		page.customersClosed({} as never);
		vi.advanceTimersByTime(300);
		expect(asked()).toMatchObject({ q: 'asha' });
		page.customersClosed({ innerSearchText: 'asha' } as never);
		vi.advanceTimersByTime(300);
		expect(asked()).toEqual({ page: 1, pageSize: 100 });
	} finally {
		vi.useRealTimers();
	}
};

describe('CustomerLedger', () => {
	const setup = () => render(CustomerLedger, [{ provide: SettingStore, useValue: { setting: signal(null) } }]);

	it('lists the customers, falling back through the names', async () => {
		const { page } = setup();
		expect(await firstValueFrom(page.customers$)).toEqual([]);
		q.customers.set({ items: [{ id: 'c1', displayName: 'A' }, { id: 'c2', email: 'b' }, { id: 'c3' }] });
		TestBed.tick();
		expect((await firstValueFrom(page.customers$)).map((row) => (row as { label: string }).label)).toEqual([
			'A',
			'b',
			'c3',
		]);
	});

	it('looks for a customer on the server, and starts again from the whole list once closed', () => {
		looksForCustomers(setup().page);
	});

	it('loads orders for the chosen customer, and clears without one', () => {
		const { page } = setup();
		page.form.patchValue({ consumer_id: 'c1' });
		q.orders.set({ items: [{ id: 'o1' }], meta: { total: 1 } });
		TestBed.tick();
		expect(page.tableConfig.data).toEqual([{ id: 'o1', no: 'o1' }]);
		expect(document.body.classList.contains('loader-none')).toBe(true);
		page.form.patchValue({ balance: 5 });
		page.form.patchValue({ consumer_id: '' });
		expect(page.tableConfig.total).toBe(0);
		expect(page.form.value.balance).toBeNull();
	});

	it('turns the table state into order parameters', () => {
		const { page } = setup();
		page.onTableChange();
		page.onTableChange({});
		// The table writes a day as 2026-1-1; both days count whole on India's clock.
		page.onTableChange({ page: 2, paginate: 5, search: 'x', start_date: '2026-1-1', end_date: '2026-1-2' });
		expect((page as unknown as { orderParams: () => unknown }).orderParams()).toEqual({
			page: 2,
			pageSize: 5,
			q: 'x',
			startDate: new Date('2025-12-31T18:30:00.000Z'),
			endDate: new Date('2026-01-02T18:30:00.000Z'),
		});
		page.onTableChange({ pageSize: 7 });
		expect((page as unknown as { orderParams: () => unknown }).orderParams()).toMatchObject({
			page: 1,
			pageSize: 7,
			startDate: undefined,
			endDate: undefined,
		});
		expect(page.tableConfig.data).toEqual([]);
	});

	it('resets the balance on a valid submit only', () => {
		const { page } = setup();
		page.form.patchValue({ balance: 5 });
		page.submit('credit');
		expect(page.form.value.balance).toBe(5);
		page.form.patchValue({ consumer_id: 'c1' });
		page.submit('credit');
		expect(page.form.value.balance).toBeNull();
	});

	it('removes the body class when leaving', () => {
		const { fixture } = setup();
		document.body.classList.add('loader-none');
		fixture.destroy();
		expect(document.body.classList.contains('loader-none')).toBe(false);
	});
});

describe('Point', () => {
	const answer = {
		balance: 50,
		transactions: { data: [{ type: 'credit_note' }, {}], total: 2 },
	};
	const setup = (result: unknown = answer) => {
		const service = { getUserTransaction: vi.fn(() => of(result)) };
		const parts = render(Point, [{ provide: PointService, useValue: service }]);
		return { ...parts, service };
	};

	it('lists the customers', async () => {
		const { page } = setup();
		expect(await firstValueFrom(page.users$)).toEqual([]);
		q.customers.set({ items: [{ id: 'c1', displayName: 'A' }, { id: 'c2', email: 'b' }, { id: 'c3' }] });
		TestBed.tick();
		expect(await firstValueFrom(page.users$)).toHaveLength(3);
	});

	it('looks for a customer on the server, and starts again from the whole list once closed', () => {
		looksForCustomers(setup().page);
	});

	it('loads the transactions for the chosen customer', () => {
		const { page, service } = setup();
		page.onTableChange({ page: 1 });
		expect(service.getUserTransaction).not.toHaveBeenCalled();
		page.form.patchValue({ consumer_id: 'c1' });
		expect(page.balance).toBe(50);
		expect(page.tableConfig.total).toBe(2);
		expect(page.tableConfig.data[0]).toMatchObject({
			type_status: '<div class="status-credit_note"><span>credit note</span></div>',
		});
		expect(page.tableConfig.data[1]).toMatchObject({ type_status: '-' });
		page.onTableChange({ page: 2 });
		expect(service.getUserTransaction).toHaveBeenCalledTimes(2);
	});

	it('copes with an empty answer', () => {
		const { page } = setup(null);
		page.onTableChange({ page: 1 });
		page.form.patchValue({ consumer_id: 'c1' });
		expect(page.balance).toBe(0);
		expect(page.tableConfig.data).toEqual([]);
	});

	it('clears without a customer', () => {
		const { page } = setup();
		page.onTableChange({ page: 1 });
		page.form.patchValue({ consumer_id: 'c1' });
		page.form.patchValue({ consumer_id: '' });
		expect(page.balance).toBe(0);
		expect(page.tableConfig.total).toBe(0);
	});

	it('resets the balance on a valid submit only, and cleans up', () => {
		const { fixture, page } = setup();
		page.onTableChange({ page: 1 });
		page.form.patchValue({ balance: 5 });
		page.submit('credit');
		expect(page.form.value.balance).toBe(5);
		page.form.patchValue({ consumer_id: 'c1' });
		page.submit('credit');
		expect(page.form.value.balance).toBeNull();
		document.body.classList.add('loader-none');
		fixture.destroy();
		expect(document.body.classList.contains('loader-none')).toBe(false);
	});
});
