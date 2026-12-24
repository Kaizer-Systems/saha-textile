import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/global-error-handler.interceptor';

import {
	AdminRolesGateway,
	type AdminRole,
	type AdminRoleCreateInput,
	type AdminRoleListResponse,
	type AdminRoleUpdateInput,
	type PermissionListResponse,
} from './admin-roles.gateway';

const ROUTES = {
	roles: '/admin/roles',
	role: (roleId: string) => `/admin/roles/${roleId}`,
	seeKept: (roleId: string) => `/admin/roles/${roleId}/see-kept`,
	permissions: '/admin/permissions',
} as const;

/**
 * Saving and deleting a role are quiet: the Roles screens word a refusal themselves (only what you hold, a built-in
 * role, a role people still hold), so the shared toast does not say it a second time in the server's English.
 */
const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

@Injectable({ providedIn: 'root' })
export class HttpAdminRolesGateway extends AdminRolesGateway {
	private readonly http = inject(HttpClient);

	private url(path: string): string {
		return `${runtimeConfig.apiUrl}${path}`;
	}

	override list(): Observable<AdminRoleListResponse> {
		return this.http.get<AdminRoleListResponse>(this.url(ROUTES.roles)).pipe(
			map((body) => ({
				items: (body.items ?? []).map((role) => this.normalizeRole(role)),
			})),
		);
	}

	override get(roleId: string): Observable<AdminRole> {
		return this.http.get<AdminRole>(this.url(ROUTES.role(roleId))).pipe(map((role) => this.normalizeRole(role)));
	}

	override create(input: AdminRoleCreateInput): Observable<AdminRole> {
		return this.http
			.post<AdminRole>(this.url(ROUTES.roles), input, QUIET)
			.pipe(map((role) => this.normalizeRole(role)));
	}

	override update(roleId: string, input: AdminRoleUpdateInput): Observable<AdminRole> {
		return this.http
			.patch<AdminRole>(this.url(ROUTES.role(roleId)), input, QUIET)
			.pipe(map((role) => this.normalizeRole(role)));
	}

	override seeKept(roleId: string, without: readonly string[]): Observable<{ people: number }> {
		return this.http.get<{ people: number }>(this.url(ROUTES.seeKept(roleId)), {
			params: { without: without.join(',') },
		});
	}

	override remove(roleId: string): Observable<void> {
		return this.http.delete<void>(this.url(ROUTES.role(roleId)), QUIET);
	}

	override listPermissions(): Observable<PermissionListResponse> {
		return this.http.get<PermissionListResponse>(this.url(ROUTES.permissions)).pipe(
			map((body) => ({
				items: body.items ?? [],
			})),
		);
	}

	private normalizeRole(role: AdminRole): AdminRole {
		return {
			id: role.id,
			key: role.key,
			label: role.label,
			description: role.description ?? null,
			baseRole: role.baseRole,
			permissions: role.permissions ?? [],
			isSystem: Boolean(role.isSystem),
			createdAt: role.createdAt,
			updatedAt: role.updatedAt,
		};
	}
}
