import { Component, forwardRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { PERMISSION_CODES } from '@saha-textile/contracts/values';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { DeleteModal } from '@shared/ui/modal/delete-modal/delete-modal';

import { RolesList } from './roles-list';

/** Roles (Users and Roles brief, picture 6): what each is, who holds it, and when it may be deleted. */

const role = (id: string, over: object = {}) => ({
	id,
	key: id,
	label: id,
	description: null as string | null,
	baseRole: 'staff',
	isSystem: false,
	permissions: ['role.index'],
	...over,
});
const ROLES = [
	role('administrator', { label: 'Administrator', isSystem: true }),
	role('manager', { label: 'Manager', description: 'Runs one shop' }),
	role('helper', { label: 'Helper' }),
];
const ALL = ['role.index', 'role.create', 'role.update', 'role.destroy', 'admin_user.index'];

const asked = vi.fn();
@Component({
	selector: 'app-delete-modal',
	template: '',
	providers: [{ provide: DeleteModal, useExisting: forwardRef(() => DeletePopupForTests) }],
})
class DeletePopupForTests {
	openModal = asked;
}

async function open(
	options: {
		roles?: unknown[];
		people?: Record<string, number>;
		permissions?: string[];
		remove?: () => unknown;
		read?: () => unknown;
	} = {},
) {
	asked.mockClear();
	const people = options.people ?? { administrator: 1, manager: 2, helper: 0 };
	const users = {
		roles: vi.fn(() => (options.read ?? (() => of(options.roles ?? ROLES)))() as never),
		people: vi.fn((query: { roleId: string }) => of({ items: [], meta: { total: people[query.roleId] } })),
	};
	const gateway = { remove: vi.fn((_id: string) => (options.remove ?? (() => of(undefined)))() as never) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const refreshed = vi.spyOn(client, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: AdminUsersGateway, useValue: users },
			{ provide: AdminRolesGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: ErrorService, useValue: { getClientErrorMessage: () => 'could not be reached' } },
			{ provide: AuthStore, useValue: { permissions: () => options.permissions ?? ALL } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
				},
			},
		],
	});
	TestBed.overrideComponent(RolesList, {
		set: { imports: [DeletePopupForTests], template: '<app-delete-modal />' },
	});
	const fixture = TestBed.createComponent(RolesList);
	for (let i = 0; i < 6; i += 1) {
		fixture.detectChanges();
		await new Promise((done) => setTimeout(done, 5));
	}
	const line = (id: string) => {
		const found = fixture.componentInstance.lines().find((l) => l.role.id === id);
		if (!found) throw new Error(`no line for ${id}`);
		return found;
	};
	return { c: fixture.componentInstance, users, gateway, notifier, refreshed, line };
}

describe('the list of roles', () => {
	it('shows each role with how many people hold it, asking for one person of each', async () => {
		const { c, users } = await open();
		expect(c.lines().map((l) => [l.role.label, l.people])).toEqual([
			['Administrator', 1],
			['Manager', 2],
			['Helper', 0],
		]);
		expect(users.people).toHaveBeenCalledWith({ roleId: 'manager', page: 1, pageSize: 1 });
		expect(c.total).toBe(PERMISSION_CODES.length);
		expect([c.canCreate(), c.canUpdate(), c.canDelete()]).toEqual([true, true, true]);
	});

	it('counts nobody for a reader who may not see users, and asks for none when there is no role', async () => {
		const reader = await open({ permissions: ['role.index'] });
		expect(reader.c.lines().map((l) => l.people)).toEqual([null, null, null]);
		expect(reader.users.people).not.toHaveBeenCalled();
		expect([reader.c.canCreate(), reader.c.canUpdate(), reader.c.canDelete()]).toEqual([false, false, false]);
		const empty = await open({ roles: [] });
		expect(empty.c.lines()).toEqual([]);
		expect(empty.users.people).not.toHaveBeenCalled();
		const down = await open({ read: () => throwError(() => new Error('down')) });
		expect(down.c.lines()).toEqual([]);
		expect(down.users.people).not.toHaveBeenCalled();
	});

	it('finds a role by its name or by what it is for', async () => {
		const { c } = await open();
		c.search.set('  HELP ');
		expect(c.lines().map((l) => l.role.id)).toEqual(['helper']);
		c.search.set('one shop');
		expect(c.lines().map((l) => l.role.id)).toEqual(['manager']);
		c.search.set('weaver');
		expect(c.lines()).toEqual([]);
	});
});

describe('deleting a role', () => {
	it('says why it cannot be: built in, or people still hold it', async () => {
		const { c, line } = await open();
		expect(c.deleteBlock(line('administrator'))).toBe('ur_role_system_no_delete');
		expect(c.deleteBlock(line('manager'))).toBe('ur_role_move_people_first(2)');
		expect(c.deleteBlock(line('helper'))).toBeNull();
	});

	it('asks first, and never for a role that cannot go or a reader who may not delete', async () => {
		const { c, line } = await open();
		c.askDelete(line('administrator'));
		c.askDelete(line('manager'));
		expect(asked).not.toHaveBeenCalled();
		c.askDelete(line('helper'));
		expect(asked).toHaveBeenCalledExactlyOnceWith('delete', line('helper').role);
		const reader = await open({ permissions: ['role.index'] });
		reader.c.askDelete(reader.line('helper'));
		expect(asked).not.toHaveBeenCalled();
	});

	it('takes it off the server once agreed, says so, and reads the roles and their people again', async () => {
		const { c, gateway, notifier, refreshed, line } = await open();
		await c.remove({ data: line('helper').role } as never);
		expect(gateway.remove).toHaveBeenCalledExactlyOnceWith('helper');
		expect(notifier.showSuccess).toHaveBeenCalledWith('ur_role_deleted(Helper)');
		expect(refreshed.mock.calls.map(([filter]) => filter?.queryKey)).toEqual([
			['admin-roles'],
			['admin-users', 'per-role'],
		]);
		await c.remove({} as never);
		expect(gateway.remove).toHaveBeenCalledTimes(1);
	});

	it('says the server’s reason when someone was given the role meanwhile, or that it was not reached', async () => {
		const held = await open({
			remove: () => throwError(() => ({ error: { error: { issues: [{ code: 'role_in_use' }] } } })),
		});
		await held.c.remove({ data: held.line('helper').role } as never);
		expect(held.notifier.showError).toHaveBeenCalledWith('ur_refused_role_in_use');
		expect(held.notifier.showSuccess).not.toHaveBeenCalled();
		// The list may be out of date: it is read again all the same.
		expect(held.refreshed).toHaveBeenCalledWith({ queryKey: ['admin-roles'] });
		const down = await open({ remove: () => throwError(() => new Error('down')) });
		await down.c.remove({ data: down.line('helper').role } as never);
		expect(down.notifier.showError).toHaveBeenCalledWith('could not be reached');
	});
});
