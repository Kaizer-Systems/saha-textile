import { inject } from '@angular/core';

import { injectQuery } from '@tanstack/angular-query-experimental';
import { lastValueFrom } from 'rxjs';

import { AdminUsersGateway, type AdminUserListResponse } from '@core/admin-users/admin-users.gateway';
import { everyRow } from '@core/lists/every-row';

/** A page of the users, or all of them (`every`) for a screen that looks one up or offers them to choose from. */
export function injectAdminUsersQuery(params: () => { page?: number; pageSize?: number; every?: true }) {
	const gateway = inject(AdminUsersGateway);

	return injectQuery(() => ({
		queryKey: ['admin-users', params()],
		queryFn: () => (params().every ? everyUser(gateway) : lastValueFrom(gateway.list(params()))),
	}));
}

async function everyUser(gateway: AdminUsersGateway): Promise<AdminUserListResponse> {
	const items = await everyRow(
		async (page) => {
			const { items: rows, meta } = await lastValueFrom(gateway.list({ page, pageSize: 100 }));
			return { rows, total: meta.total };
		},
		(user) => user.id,
	);
	return { items, meta: { page: 1, pageSize: items.length, total: items.length } };
}

export function injectAdminUserAuthorityQuery(userId: () => string | null) {
	const gateway = inject(AdminUsersGateway);

	return injectQuery(() => ({
		queryKey: ['admin-user-authority', userId()],
		queryFn: () => {
			const id = userId();
			if (!id) throw new Error('userId is required');
			return lastValueFrom(gateway.authority(id));
		},
		enabled: !!userId(),
	}));
}

export function injectRolesForInviteQuery() {
	const gateway = inject(AdminUsersGateway);

	return injectQuery(() => ({
		queryKey: ['admin-roles'],
		queryFn: () => lastValueFrom(gateway.listRoles()),
	}));
}
