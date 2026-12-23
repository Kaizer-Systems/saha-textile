import { Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterModule } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { byModule, moduleNameKey, permissionNameKey } from '@core/admin-roles/permission-modules';
import { AdminUsersGateway } from '@core/admin-users/admin-users.gateway';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';

/** The steps no role or extra gives: the server asks for the Administrator role itself. Words: `perm_admin_only_<n>`. */
export const ADMINISTRATOR_ONLY_STEPS = 11;

/**
 * Everything one person can do (Users and Roles brief, picture 5): read only, and worked out by the server from the
 * role, the extras and the locations, so it is what the person really has. Each module lists what they can do and
 * whether an extra is behind it; the cards beside it say where, what else limits them, and what only an
 * Administrator can do whatever a role says.
 */
@Component({
	selector: 'app-person-access',
	templateUrl: './person-access.html',
	imports: [RouterModule, TranslocoModule],
})
export class PersonAccess {
	private readonly gateway = inject(AdminUsersGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly auth = inject(AuthStore);

	readonly userId = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), {
		initialValue: '',
	});
	readonly canSeeLocations = computed(() => this.auth.permissions().includes('setting.index'));
	readonly canOpenEdit = computed(() =>
		['admin_user.update', 'admin_user_role.assign', 'admin_user_role.revoke', 'location.edit'].some((code) =>
			this.auth.permissions().includes(code),
		),
	);

	readonly personQuery = injectQuery(() => ({
		queryKey: ['admin-user-authority', this.userId()],
		queryFn: () => firstValueFrom(this.gateway.person(this.userId())),
		enabled: !!this.userId(),
	}));
	readonly locationsQuery = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
		enabled: this.canSeeLocations(),
	}));

	readonly person = computed(() => this.personQuery.data() ?? null);
	readonly name = computed(() => {
		const p = this.person();
		if (!p) return '';
		return [p.firstName, p.surname].filter(Boolean).join(' ') || p.displayName || p.email || '';
	});
	readonly first = computed(() => this.person()?.firstName || this.name());
	readonly role = computed(() => (this.person()?.roles ?? []).map((role) => role.label).join(', '));
	readonly level = computed(() => (this.person()?.role === 'admin' ? 'ur_level_admin' : 'ur_level_staff'));
	readonly steps = Array.from({ length: ADMINISTRATOR_ONLY_STEPS }, (_, at) => `perm_admin_only_${at + 1}`);

	/** Module by module: what they can do, and the extras among it. */
	readonly modules = computed(() => {
		const p = this.person();
		if (!p) return [];
		const extras = new Set<string>(p.extras.map((extra) => extra.code));
		return byModule(p.effectivePermissions).map((module) => ({
			nameKey: moduleNameKey(module.key),
			can: module.codes.map(permissionNameKey),
			extras: module.codes.filter((code) => extras.has(code)).map(permissionNameKey),
		}));
	});

	private names(ids: readonly string[]): string[] {
		const list = this.locationsQuery.data() ?? [];
		return ids.map((id) => list.find((l) => l.id === id)?.name).filter((name): name is string => !!name);
	}

	readonly where = computed(() => {
		const p = this.person();
		const places = p?.places;
		const works = places?.worksAt ?? [];
		const looks = places?.looksAt ?? [];
		return {
			every: p?.administrator ? 'work' : (places?.everyPlace ?? 'none'),
			works: this.names(works),
			home: this.names(places?.homeLocationId ? [places.homeLocationId] : [])[0] ?? null,
			looks: this.names(looks),
			unnamedWorks: works.length - this.names(works).length,
			unnamedLooks: looks.length - this.names(looks).length,
		};
	});

	/** Limits read from the ticks themselves: their own cash sheet or everyone's, their own days or their locations', cost shown or hidden. */
	readonly limits = computed(() => {
		const held = new Set<string>(this.person()?.effectivePermissions ?? []);
		return [
			{
				label: 'ur_sum_cash',
				value: held.has('cash.manage')
					? 'ur_sum_cash_all'
					: held.has('cash.count')
						? 'ur_sum_cash_own'
						: 'ur_sum_cash_none',
			},
			{
				label: 'ur_limit_attendance',
				value: held.has('attendance.index')
					? 'ur_limit_attendance_locations'
					: held.has('attendance.use')
						? 'ur_limit_attendance_own'
						: 'ur_limit_attendance_none',
			},
			{ label: 'ur_limit_cost', value: held.has('stock.cost') ? 'ur_limit_cost_shown' : 'ur_limit_cost_hidden' },
		];
	});
}
