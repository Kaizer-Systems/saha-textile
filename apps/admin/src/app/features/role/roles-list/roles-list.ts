import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { PERMISSION_CODES } from '@saha-textile/contracts/values';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, forkJoin, map, of } from 'rxjs';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { AdminUsersGateway, type RoleWithPermissions } from '@core/admin-users/admin-users.gateway';
import { refusalKey } from '@core/admin-users/refusals';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { DeleteModal } from '@shared/ui/modal/delete-modal/delete-modal';

import type { ITableClickedAction } from '@data-access/interfaces/table.interface';

interface RoleLine {
	role: RoleWithPermissions;
	/** How many people hold it; null when the reader may not see users. */
	people: number | null;
}

/**
 * Roles (Users and Roles brief, picture 6): each role with what it is, its level, how many people hold it, how many
 * of the permissions it gives and when it last changed. A built-in role can be looked at and copied, never changed
 * or deleted. Delete waits until nobody holds the role: the server refuses it otherwise, and the list greys it with
 * the reason. The People number opens Users on that role.
 */
@Component({
	selector: 'app-roles-list',
	templateUrl: './roles-list.html',
	imports: [RouterModule, TranslocoModule, AdminDatePipe, DeleteModal, NgTemplateOutlet],
})
export class RolesList {
	private readonly users = inject(AdminUsersGateway);
	private readonly rolesGateway = inject(AdminRolesGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly errors = inject(ErrorService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	private readonly deleteModal = viewChild(DeleteModal);

	/** How many permissions there are in all. */
	readonly total = PERMISSION_CODES.length;
	readonly search = signal('');
	private readonly has = (code: string) => computed(() => this.auth.permissions().includes(code));
	readonly canCreate = this.has('role.create');
	readonly canUpdate = this.has('role.update');
	readonly canDelete = this.has('role.destroy');
	readonly canSeePeople = this.has('admin_user.index');

	readonly rolesQuery = injectQuery(() => ({
		queryKey: ['admin-roles', 'with-permissions'],
		queryFn: () => firstValueFrom(this.users.roles()),
	}));
	/** People per role: the Users list's own count for that role, asked once per role. */
	readonly peopleQuery = injectQuery(() => {
		const ids = (this.rolesQuery.data() ?? []).map((role) => role.id);
		return {
			queryKey: ['admin-users', 'per-role', ids],
			queryFn: () =>
				firstValueFrom(
					ids.length
						? forkJoin(
								ids.map((roleId) =>
									this.users
										.people({ roleId, page: 1, pageSize: 1 })
										.pipe(map((page) => [roleId, page.meta.total] as const)),
								),
							).pipe(map((pairs) => Object.fromEntries(pairs) as Record<string, number>))
						: of({} as Record<string, number>),
				),
			enabled: this.canSeePeople() && ids.length > 0,
		};
	});

	readonly lines = computed<RoleLine[]>(() => {
		const words = this.search().trim().toLowerCase();
		const counts = this.canSeePeople() ? this.peopleQuery.data() : undefined;
		return (this.rolesQuery.data() ?? [])
			.filter(
				(role) =>
					!words ||
					role.label.toLowerCase().includes(words) ||
					(role.description ?? '').toLowerCase().includes(words),
			)
			.map((role) => ({ role, people: counts ? (counts[role.id] ?? 0) : null }));
	});

	/** Why a role cannot be deleted from here, as the hover says; null when it can. */
	deleteBlock(line: RoleLine): string | null {
		if (line.role.isSystem) return this.transloco.translate('ur_role_system_no_delete');
		if (line.people) return this.transloco.translate('ur_role_move_people_first', { n: line.people });
		return null;
	}

	askDelete(line: RoleLine): void {
		if (!this.canDelete() || this.deleteBlock(line)) return;
		void this.deleteModal()?.openModal('delete', line.role);
	}

	async remove(action: ITableClickedAction): Promise<void> {
		const role = action.data as RoleWithPermissions | undefined;
		if (!role?.id) return;
		try {
			await firstValueFrom(this.rolesGateway.remove(role.id));
			this.notifier.showSuccess(this.transloco.translate('ur_role_deleted', { role: role.label }));
		} catch (error) {
			// The server's own answer when someone was given the role meanwhile: "People still hold this role".
			const key = refusalKey(error);
			this.notifier.showError(key ? this.transloco.translate(key) : this.errors.getClientErrorMessage(error));
		} finally {
			await this.queryClient.invalidateQueries({ queryKey: ['admin-roles'] });
			await this.queryClient.invalidateQueries({ queryKey: ['admin-users', 'per-role'] });
		}
	}
}
