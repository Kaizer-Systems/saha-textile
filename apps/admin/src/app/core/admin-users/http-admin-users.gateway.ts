import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/global-error-handler.interceptor';

import {
	AdminUsersGateway,
	type AdminUserAuthority,
	type Givable,
	type InviteToSend,
	type PendingInvite,
	type PeoplePage,
	type PeopleQuery,
	type PersonAuthority,
	type RoleWithPermissions,
	type AdminUserListResponse,
	type AdminUserStatusInput,
	type RoleListItem,
	type RoleListResponse,
} from './admin-users.gateway';

const ROUTES = {
	list: '/admin/users',
	authority: (userId: string) => `/admin/users/${userId}/authority`,
	status: (userId: string) => `/admin/users/${userId}/status`,
	assignRole: (userId: string) => `/admin/users/${userId}/roles`,
	revokeRole: (userId: string, roleId: string) => `/admin/users/${userId}/roles/${roleId}`,
	roles: '/admin/roles',
	givable: '/admin/users/givable',
	role: (userId: string) => `/admin/users/${userId}/role`,
	extras: (userId: string) => `/admin/users/${userId}/extras`,
	extra: (userId: string, code: string) => `/admin/users/${userId}/extras/${encodeURIComponent(code)}`,
	name: (userId: string) => `/admin/users/${userId}/name`,
	invites: '/auth/admin/invites',
	invite: (inviteId: string) => `/auth/admin/invites/${encodeURIComponent(inviteId)}`,
	inviteResend: (inviteId: string) => `/auth/admin/invites/${encodeURIComponent(inviteId)}/resend`,
} as const;

/** The screens of the Users and Roles build word each refusal themselves, so the shared toast stays out of it. */
const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

@Injectable({ providedIn: 'root' })
export class HttpAdminUsersGateway extends AdminUsersGateway {
	private readonly http = inject(HttpClient);

	private url(path: string): string {
		return `${runtimeConfig.apiUrl}${path}`;
	}

	override list(params: { page?: number; pageSize?: number }): Observable<AdminUserListResponse> {
		const queryParams: Record<string, string> = {};
		if (params.page !== undefined) queryParams['page'] = String(params.page);
		if (params.pageSize !== undefined) queryParams['pageSize'] = String(params.pageSize);

		const query = new URLSearchParams(queryParams).toString();
		const path = query ? `${ROUTES.list}?${query}` : ROUTES.list;

		return this.http.get<AdminUserListResponse>(this.url(path));
	}

	override authority(userId: string): Observable<AdminUserAuthority> {
		return this.http.get<AdminUserAuthority>(this.url(ROUTES.authority(userId))).pipe(
			map((body) => ({
				...body,
				permissions: body.effectivePermissions ?? body.permissions ?? [],
			})),
		);
	}

	override setStatus(userId: string, input: AdminUserStatusInput): Observable<void> {
		return this.http.patch<void>(this.url(ROUTES.status(userId)), input);
	}

	override listRoles(): Observable<RoleListResponse> {
		return this.http.get<{ items: RoleListItem[] }>(this.url(ROUTES.roles)).pipe(
			map((body) => ({
				items: (body.items ?? []).map((role) => ({
					id: role.id,
					key: role.key,
					label: role.label,
					description: role.description ?? null,
					baseRole: role.baseRole,
				})),
			})),
		);
	}

	override assignRole(userId: string, roleId: string): Observable<AdminUserAuthority> {
		// Audit F-02: the user form words a refusal itself (a role above the person's tier), so no second toast.
		const quiet = { context: new HttpContext().set(QUIET_ERRORS, true) };
		return this.http.post<AdminUserAuthority>(this.url(ROUTES.assignRole(userId)), { roleId }, quiet).pipe(
			map((body) => ({
				...body,
				permissions: body.effectivePermissions ?? body.permissions ?? [],
			})),
		);
	}

	override revokeRole(userId: string, roleId: string): Observable<AdminUserAuthority> {
		return this.http.delete<AdminUserAuthority>(this.url(ROUTES.revokeRole(userId, roleId))).pipe(
			map((body) => ({
				...body,
				permissions: body.effectivePermissions ?? body.permissions ?? [],
			})),
		);
	}

	override people(query: PeopleQuery): Observable<PeoplePage> {
		const params: Record<string, string> = {};
		for (const [key, value] of Object.entries(query))
			if (value !== undefined && value !== null && value !== '') params[key] = String(value);
		return this.http.get<PeoplePage>(this.url(ROUTES.list), { params, ...QUIET });
	}

	override person(userId: string): Observable<PersonAuthority> {
		return this.http.get<PersonAuthority>(this.url(ROUTES.authority(userId)), QUIET);
	}

	override setRole(userId: string, roleId: string): Observable<PersonAuthority> {
		return this.http.put<PersonAuthority>(this.url(ROUTES.role(userId)), { roleId }, QUIET);
	}

	override giveExtras(userId: string, codes: string[]): Observable<PersonAuthority> {
		return this.http.post<PersonAuthority>(this.url(ROUTES.extras(userId)), { codes }, QUIET);
	}

	override takeExtraAway(userId: string, code: string): Observable<PersonAuthority> {
		return this.http.delete<PersonAuthority>(this.url(ROUTES.extra(userId, code)), QUIET);
	}

	override setName(userId: string, name: { firstName: string; surname: string }): Observable<PersonAuthority> {
		return this.http.patch<PersonAuthority>(this.url(ROUTES.name(userId)), name, QUIET);
	}

	override switchPerson(userId: string, status: 'active' | 'disabled'): Observable<PersonAuthority> {
		return this.http.patch<PersonAuthority>(this.url(ROUTES.status(userId)), { status }, QUIET);
	}

	override roles(): Observable<RoleWithPermissions[]> {
		return this.http
			.get<{ items: RoleWithPermissions[] }>(this.url(ROUTES.roles), QUIET)
			.pipe(map((body) => body.items ?? []));
	}

	override givable(): Observable<Givable> {
		return this.http.get<Givable>(this.url(ROUTES.givable), QUIET);
	}

	override invites(): Observable<PendingInvite[]> {
		return this.http
			.get<{ items: PendingInvite[] }>(this.url(ROUTES.invites), QUIET)
			.pipe(map((body) => body.items ?? []));
	}

	override invite(body: InviteToSend): Observable<{ id: string; staffId: string | null; expiresAt: string }> {
		return this.http.post<{ id: string; staffId: string | null; expiresAt: string }>(
			this.url(ROUTES.invites),
			body,
			QUIET,
		);
	}

	override resendInvite(inviteId: string): Observable<{ sent: boolean }> {
		return this.http.post<{ sent: boolean }>(this.url(ROUTES.inviteResend(inviteId)), {}, QUIET);
	}

	override withdrawInvite(inviteId: string): Observable<void> {
		return this.http.delete<void>(this.url(ROUTES.invite(inviteId)), QUIET);
	}
}
