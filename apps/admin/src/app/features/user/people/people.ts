import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { AdminUsersGateway, type PendingInvite, type PersonRow } from '@core/admin-users/admin-users.gateway';
import { refusalKey } from '@core/admin-users/refusals';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { sayInvited } from '@core/messages/email-went';
import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { Pagination } from '@shared/ui/pagination/pagination';

/** The list's status box: everyone, the active, the switched off, or the invited who have not joined yet. */
type StatusFilter = '' | 'active' | 'disabled' | 'invited';

/** Where a person works, as one cell shows it. */
interface PlacesCell {
	/** "All locations", for an Administrator and anyone who works at every location. */
	all: boolean;
	/** Looks at every location and works at the ones named. */
	looksEverywhere: boolean;
	works: string;
	looks: string;
}

/** One line of the list: a person who has joined, or an invitation still waiting. */
interface PeopleLine {
	id: string;
	invite: PendingInvite | null;
	name: string;
	email: string;
	staffId: string | null;
	role: string;
	/** The level, which comes from the role: `staff` or `admin`; null without a role. */
	level: 'staff' | 'admin' | null;
	extras: number;
	places: PlacesCell;
	lastLoginAt: string | null;
	status: string;
	/** An invitation's dates. */
	sentAt: string | null;
	endsAt: string | null;
}

const PAGE_SIZES = [30, 50, 100];

/**
 * Users (Users and Roles brief, picture 1; approved 22 Dec 2026): everyone who may sign in to the admin, with their
 * staff ID, their role by its name (the level, which comes from the role, under it), a mark when they hold extra
 * permissions, where they work and can only look, and when they last signed in. People invited and not joined yet
 * are listed after them, with Send again and Withdraw.
 *
 * The role, location and status boxes and the search are the server's own filters (`GET /admin/users`). Rows are a
 * table on a desktop and small cards below it, as the admin's other lists are.
 */
@Component({
	selector: 'app-people',
	templateUrl: './people.html',
	imports: [RouterModule, TranslocoModule, Pagination, AdminDatePipe, NgTemplateOutlet],
})
export class People {
	private readonly gateway = inject(AdminUsersGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly errors = inject(ErrorService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly pageSizes = PAGE_SIZES;
	readonly page = signal(1);
	readonly pageSize = signal(PAGE_SIZES[0]);
	readonly search = signal('');
	readonly roleId = signal('');
	readonly locationId = signal('');
	readonly status = signal<StatusFilter>('');
	readonly busy = signal<string | null>(null);

	private readonly has = (code: string) => computed(() => this.auth.permissions().includes(code));
	readonly canInvite = this.has('admin_user.create');
	readonly canGive = this.has('admin_user_role.assign');
	readonly canEdit = this.has('admin_user.update');
	/** Edit user opens for anyone who may change something about a person; its route asks the same. */
	readonly canOpenEdit = computed(() =>
		['admin_user.update', 'admin_user_role.assign', 'admin_user_role.revoke', 'location.edit'].some((code) =>
			this.auth.permissions().includes(code),
		),
	);
	readonly canSeeRoles = this.has('role.index');
	readonly canSeeLocations = this.has('setting.index');
	readonly ownId = computed(() => this.auth.user()?.id ?? '');

	/** The Roles list's People number opens this list on that role: `/admin-user?role=<id>`. */
	private readonly asked = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q.get('role') ?? '')), {
		initialValue: '',
	});

	readonly peopleQuery = injectQuery(() => ({
		queryKey: [
			'admin-users',
			'people',
			this.page(),
			this.pageSize(),
			this.search(),
			this.roleId(),
			this.locationId(),
			this.status(),
		],
		queryFn: () =>
			firstValueFrom(
				this.gateway.people({
					page: this.page(),
					pageSize: this.pageSize(),
					search: this.search().trim() || undefined,
					roleId: this.roleId() || undefined,
					locationId: this.locationId() || undefined,
					status: this.joinedStatus(),
				}),
			),
		enabled: this.status() !== 'invited',
	}));
	readonly invitesQuery = injectQuery(() => ({
		queryKey: ['admin-users', 'invites'],
		queryFn: () => firstValueFrom(this.gateway.invites()),
		enabled: this.canInvite(),
	}));
	readonly rolesQuery = injectQuery(() => ({
		queryKey: ['admin-roles', 'with-permissions'],
		queryFn: () => firstValueFrom(this.gateway.roles()),
		enabled: this.canSeeRoles(),
	}));
	readonly locationsQuery = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
		enabled: this.canSeeLocations(),
	}));

	/** The status the server filters people by; "Everyone" and "Invited" send none. */
	private readonly joinedStatus = computed<'active' | 'disabled' | undefined>(() => {
		const status = this.status();
		return status === 'active' || status === 'disabled' ? status : undefined;
	});

	readonly roles = computed(() => this.rolesQuery.data() ?? []);
	readonly locations = computed(() => (this.locationsQuery.data() ?? []).filter((l) => l.active));
	readonly total = computed(() => (this.status() === 'invited' ? 0 : (this.peopleQuery.data()?.meta.total ?? 0)));
	readonly loading = computed(() => this.status() !== 'invited' && this.peopleQuery.isPending());
	readonly failed = computed(() => this.status() !== 'invited' && this.peopleQuery.isError());

	/** The invitations shown: with "Everyone" (after the last person, on the first page) and with "Invited". */
	private readonly invitesShown = computed(() => {
		if (!this.canInvite()) return [];
		if (this.status() !== '' && this.status() !== 'invited') return [];
		if (this.status() === '' && this.page() !== 1) return [];
		const words = this.search().trim().toLowerCase();
		return (this.invitesQuery.data() ?? []).filter((invite) => {
			if (this.roleId() && invite.roleId !== this.roleId()) return false;
			const at = this.locationId();
			if (at && !invite.places?.worksAt.includes(at) && !invite.places?.looksAt.includes(at)) return false;
			if (!words) return true;
			return [invite.firstName, invite.surname, invite.emailNormalized, invite.staffId]
				.filter((part): part is string => !!part)
				.some((part) => part.toLowerCase().includes(words));
		});
	});

	readonly lines = computed<PeopleLine[]>(() => {
		const people = this.status() === 'invited' ? [] : (this.peopleQuery.data()?.items ?? []);
		return [...people.map((row) => this.personLine(row)), ...this.invitesShown().map((i) => this.inviteLine(i))];
	});

	constructor() {
		effect(() => {
			const role = this.asked();
			untracked(() => {
				if (role) this.roleId.set(role);
			});
		});
	}

	private placesCell(
		places: { everyPlace: string; worksAt: string[]; looksAt: string[] } | null | undefined,
		administrator = false,
	): PlacesCell {
		const names = (ids: readonly string[]) => {
			const known = ids
				.map((id) => this.locations().find((l) => l.id === id)?.name)
				.filter((name): name is string => !!name);
			const others = ids.length - known.length;
			if (others > 0) known.push(this.transloco.translate('ur_n_other_locations', { n: others }));
			return known.join(', ');
		};
		return {
			all: administrator || places?.everyPlace === 'work',
			looksEverywhere: places?.everyPlace === 'look',
			works: names(places?.worksAt ?? []),
			looks: places?.everyPlace === 'none' ? names(places.looksAt) : '',
		};
	}

	private personLine(row: PersonRow): PeopleLine {
		const roles = row.roles ?? [];
		const name = [row.firstName, row.surname].filter(Boolean).join(' ');
		return {
			id: row.id,
			invite: null,
			name: name || row.displayName || row.username || row.email || row.id,
			email: row.email ?? '',
			staffId: row.staffId ?? null,
			// A person holds one role; an older account may still hold several until its page is next saved.
			role: roles.map((role) => role.label).join(', '),
			level: roles.length ? (roles.some((role) => role.baseRole === 'admin') ? 'admin' : 'staff') : null,
			extras: row.extras ?? 0,
			places: this.placesCell(
				row.places,
				roles.some((role) => role.key === 'administrator'),
			),
			lastLoginAt: row.lastLoginAt ?? null,
			status: row.status,
			sentAt: null,
			endsAt: null,
		};
	}

	private inviteLine(invite: PendingInvite): PeopleLine {
		return {
			id: `invite:${invite.id}`,
			invite,
			name: [invite.firstName, invite.surname].filter(Boolean).join(' ') || invite.emailNormalized,
			email: invite.emailNormalized,
			staffId: invite.staffId,
			role: invite.roleLabel ?? '',
			level: invite.roleLabel ? invite.role : null,
			extras: invite.extras.length,
			places: this.placesCell(invite.places),
			lastLoginAt: null,
			status: 'invited',
			sentAt: invite.createdAt,
			endsAt: invite.expiresAt,
		};
	}

	// ---- the bar ----

	setFilter(which: 'role' | 'location' | 'status' | 'size' | 'search', value: string): void {
		if (which === 'role') this.roleId.set(value);
		else if (which === 'location') this.locationId.set(value);
		else if (which === 'status') this.status.set(value as StatusFilter);
		else if (which === 'size') this.pageSize.set(Number(value) || PAGE_SIZES[0]);
		else this.search.set(value);
		this.page.set(1);
	}

	// ---- actions ----

	/**
	 * Switches a person on or off from the list. The server refuses one's own account and the last active
	 * Administrator; its reason is shown in words and the switch goes back.
	 */
	async switchPerson(line: PeopleLine, on: boolean): Promise<void> {
		if (!this.canEdit() || line.invite || this.busy()) return;
		this.busy.set(line.id);
		try {
			await firstValueFrom(this.gateway.switchPerson(line.id, on ? 'active' : 'disabled'));
			this.notifier.showSuccess(this.transloco.translate(on ? 'ur_switched_on_done' : 'ur_switched_off_done'));
		} catch (error) {
			this.refused(error);
		} finally {
			await this.queryClient.invalidateQueries({ queryKey: ['admin-users'] });
			this.busy.set(null);
		}
	}

	async resend(line: PeopleLine): Promise<void> {
		if (!line.invite || this.busy()) return;
		this.busy.set(line.id);
		try {
			const answer = await firstValueFrom(this.gateway.resendInvite(line.invite.id));
			if (answer.sent)
				sayInvited(this.notifier, this.transloco, {
					email: line.email,
					went: answer.emailStatus,
					sent: this.transloco.translate('ur_invite_sent_again', { email: line.email }),
				});
			else this.notifier.showError(this.transloco.translate('ur_invite_gone'));
		} catch (error) {
			this.refused(error);
		} finally {
			await this.queryClient.invalidateQueries({ queryKey: ['admin-users', 'invites'] });
			this.busy.set(null);
		}
	}

	async withdraw(line: PeopleLine): Promise<void> {
		if (!line.invite || this.busy()) return;
		this.busy.set(line.id);
		try {
			await firstValueFrom(this.gateway.withdrawInvite(line.invite.id));
			this.notifier.showSuccess(this.transloco.translate('ur_invite_withdrawn', { email: line.email }));
		} catch (error) {
			this.refused(error);
		} finally {
			await this.queryClient.invalidateQueries({ queryKey: ['admin-users', 'invites'] });
			this.busy.set(null);
		}
	}

	private refused(error: unknown): void {
		const key = refusalKey(error);
		this.notifier.showError(key ? this.transloco.translate(key) : this.errors.getClientErrorMessage(error));
	}
}
