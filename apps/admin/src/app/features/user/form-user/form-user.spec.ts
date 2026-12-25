import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { AdminAuthGateway } from '@core/auth/auth-gateway';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';

import { FormAdminUser } from './form-user';

/** Inviting a person, and one person's switch and role, with a role chosen from the ones the reader may give. */

const read = {
	authority: signal<unknown>(undefined),
	users: signal<unknown>(undefined),
	roles: signal<unknown>(undefined),
};
vi.mock('@data-access/queries/admin-users.queries', () => ({
	injectAdminUserAuthorityQuery: (id: () => unknown) => (id(), { data: read.authority }),
	injectAdminUsersQuery: (params: () => unknown) => (params(), { data: read.users }),
	injectRolesForInviteQuery: () => ({ data: read.roles }),
}));

const ROLES = {
	items: [
		{ id: 'role_1', label: 'Manager' },
		{ id: 'role_2', label: 'Counter' },
	],
};

async function open(type: string, id?: string) {
	const users = {
		setStatus: vi.fn((_id: string, _write: unknown) => of(undefined)),
		assignRole: vi.fn((_id: string, _role: string) => of({}) as never),
		revokeRole: vi.fn((_id: string, _role: string) => of({})),
	};
	const auth = { createInvite: vi.fn((_write: unknown) => of(undefined)) };
	const notifier = { showError: vi.fn() };
	const router = { navigateByUrl: vi.fn(async () => true) };
	const client = new QueryClient();
	const reread = vi.spyOn(client, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: Router, useValue: router },
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap(id ? { id } : {}) } } },
			{ provide: AdminUsersGateway, useValue: users },
			{ provide: AdminAuthGateway, useValue: auth },
			{ provide: NotificationService, useValue: notifier },
			{ provide: ErrorService, useValue: { getClientErrorMessage: () => 'As the API said.' } },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
		],
	});
	TestBed.overrideComponent(FormAdminUser, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(FormAdminUser);
	fixture.componentRef.setInput('type', type);
	const settle = async () => {
		for (let i = 0; i < 3; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 0));
		}
	};
	await settle();
	return { c: fixture.componentInstance, users, auth, notifier, router, reread, settle };
}
const PERSON = { email: 'person@example.test', firstName: ' Test ', surname: ' Person ', role: 'role_1' };

beforeEach(() => {
	read.authority.set(undefined);
	read.users.set(undefined);
	read.roles.set(undefined);
});

describe('inviting a person', () => {
	it('offers the roles the reader may give, once they are read', async () => {
		const { c } = await open('create');
		expect([c.roleOptions(), c.assignableRoleOptions(), c.assignedRoles()]).toEqual([[], [], []]);
		read.roles.set(ROLES);
		expect(c.roleOptions()).toEqual([
			{ label: 'Manager', value: 'role_1' },
			{ label: 'Counter', value: 'role_2' },
		]);
	});

	it('sends the email, both names without spaces around them and the role, then goes back to the list', async () => {
		const { c, auth, router, reread, settle } = await open('create');
		c.submit();
		expect(c.form.touched).toBe(true);
		c.form.patchValue({ ...PERSON, surname: '' });
		c.submit();
		await settle();
		expect(auth.createInvite).not.toHaveBeenCalled();
		c.form.patchValue(PERSON);
		c.submit();
		await settle();
		expect(auth.createInvite).toHaveBeenCalledExactlyOnceWith({
			email: 'person@example.test',
			firstName: 'Test',
			surname: 'Person',
			roleId: 'role_1',
		});
		expect(reread).toHaveBeenCalledWith({ queryKey: ['admin-users'] });
		expect(router.navigateByUrl).toHaveBeenCalledWith('/admin-user');
	});
});

describe('editing a person', () => {
	const known = () => {
		read.authority.set({ roles: [{ roleId: 'role_1', label: 'Manager' }] });
		read.users.set({ items: [{ id: 'u1', email: 'person@example.test', status: 'disabled' }] });
		read.roles.set(ROLES);
	};

	it('shows their email and switch once both reads answer, and leaves out the names and the role', async () => {
		known();
		read.users.set({ items: [] });
		const { c, settle } = await open('edit', 'u1');
		expect(c.form.get('email')?.disabled).toBe(false);
		known();
		await settle();
		expect(c.form.getRawValue()).toMatchObject({ email: 'person@example.test', status: false });
		expect(['email', 'firstName', 'surname', 'role'].map((name) => c.form.get(name)?.disabled)).toEqual([
			true,
			true,
			true,
			true,
		]);
		// The role they hold is not offered again.
		expect(c.assignableRoleOptions()).toEqual([{ label: 'Counter', value: 'role_2' }]);
	});

	it('switches them off and on', async () => {
		known();
		const { c, users, auth, reread, settle } = await open('edit', 'u1');
		c.submit();
		await settle();
		expect(users.setStatus).toHaveBeenLastCalledWith('u1', { status: 'disabled' });
		expect(reread).toHaveBeenCalledWith({ queryKey: ['admin-user-authority', 'u1'] });
		c.form.patchValue({ status: true });
		c.submit();
		await settle();
		expect(users.setStatus).toHaveBeenLastCalledWith('u1', { status: 'active' });
		expect(auth.createInvite).not.toHaveBeenCalled();
	});

	it('gives another role and takes one away', async () => {
		known();
		const { c, users, reread, settle } = await open('edit', 'u1');
		c.assignRole();
		expect(users.assignRole).not.toHaveBeenCalled();
		c.roleAssignForm.patchValue({ roleId: 'role_2' });
		c.assignRole();
		await settle();
		expect(users.assignRole).toHaveBeenCalledWith('u1', 'role_2');
		expect(c.roleAssignForm.value).toEqual({ roleId: null });
		reread.mockClear();
		c.revokeRole('role_1');
		await settle();
		expect(users.revokeRole).toHaveBeenCalledWith('u1', 'role_1');
		expect(reread).toHaveBeenCalledWith({ queryKey: ['admin-user-authority', 'u1'] });
	});

	it('says in words why a role was refused, and anything else as it came', async () => {
		known();
		const { c, users, notifier, settle } = await open('edit', 'u1');
		for (const error of [{ error: { error: { issues: [{ code: 'last_administrator' }] } } }, new Error('down')]) {
			users.assignRole.mockReturnValueOnce(throwError(() => error) as never);
			c.roleAssignForm.patchValue({ roleId: 'role_2' });
			c.assignRole();
			await settle();
		}
		expect(notifier.showError.mock.calls).toEqual([['ur_refused_last_administrator'], ['As the API said.']]);
	});

	it('does nothing without a person in the address, or on another page', async () => {
		const { c, users, auth, settle } = await open('edit');
		c.form.patchValue(PERSON);
		c.roleAssignForm.patchValue({ roleId: 'role_2' });
		c.submit();
		c.assignRole();
		c.revokeRole('role_1');
		const other = await open('view', 'u1');
		other.c.form.patchValue(PERSON);
		other.c.submit();
		await settle();
		const calls = [users.setStatus, users.assignRole, users.revokeRole, auth.createInvite, other.users.setStatus];
		expect(calls.map((call) => call.mock.calls.length)).toEqual([0, 0, 0, 0, 0]);
	});
});
