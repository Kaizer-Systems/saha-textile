import {
	Component,
	DestroyRef,
	TemplateRef,
	computed,
	effect,
	inject,
	input,
	signal,
	untracked,
	viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { PERMISSION_CODES } from '@saha-textile/contracts/values';
import { isWithinTier, mayGivePermissions } from '@saha-textile/core-domain/access';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2UpdateEvent } from 'ng-select2-component';
import { type Subscription, catchError, firstValueFrom, map, of } from 'rxjs';

import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import {
	PERMISSIONS_NEEDING_CARE,
	PERMISSION_MODULES,
	byModule,
	moduleHintKey,
	moduleNameKey,
	notInUse,
	permissionCoversKey,
	permissionNameKey,
	unplaced,
} from '@core/admin-roles/permission-modules';
import { AdminUsersGateway, type RoleWithPermissions } from '@core/admin-users/admin-users.gateway';
import { injectGiver } from '@core/admin-users/giver';
import { refusalCode, refusalKey } from '@core/admin-users/refusals';
import { everyRow } from '@core/lists/every-row';
import { AuthStore } from '@core/state/auth.store';
import { openedByQuery } from '@core/state/opened-record';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';
import { MadeFrom } from '@shared/util/made-from';

import { ADMINISTRATOR_ONLY_STEPS } from '../../user/person-access/person-access';

/** One tick of the role page. */
interface RoleTick {
	code: string;
	nameKey: string;
	coversKey: string | null;
	care: boolean;
	notInUse: boolean;
	/** The editor does not hold it, so may not add it; a tick already on the role may still be taken off. */
	notYours: boolean;
}

/** The stable key a new role is made under: its name in lower case with hyphens (`Catalog Editor` → `catalog-editor`). */
export function roleKeyFromName(label: string): string {
	const slug = label
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	if (slug.length < 2) return 'role';
	return (/^[a-z]/.test(slug) ? slug : `r-${slug}`).slice(0, 60);
}

/** How many times a new role's key is tried with a number after it when the name is already a key. */
const KEY_TRIES = 6;

/** What the page shows for a role, whichever order its permissions stand in. */
const onThePage = (name: string, description: string | null, permissions: readonly string[]) => ({
	name,
	description: description ?? '',
	permissions: [...permissions].sort(),
});

/**
 * Add role and Edit role (Users and Roles brief, pictures 7, 8 and 9; approved 22 Dec 2026): a name, what the role
 * is for, its level, and every permission in plain words, module by module.
 *
 * - **Only what the editor holds can be added**, and nothing that is not in use yet, by the rule the server applies
 *   (core `mayGivePermissions`); a tick already on the role can always be taken off. A refusal that still comes
 *   back is shown in the server's words.
 * - **"See" comes along:** ticking any action of a group also ticks its See, and taking See off takes the group off.
 * - **The level is fixed once saved**, so an edit never moves people up; it is within the editor's own level.
 * - **Built-in roles are read only**: every box is off and there is no Save.
 * - Saving a role people hold first shows who it reaches and what changes (picture 8).
 * - The key box is gone: a new role's key is made from its name.
 */
@Component({
	selector: 'app-role-page',
	templateUrl: './role-page.html',
	imports: [ReadFailed, RecordMissing, RouterModule, TranslocoModule, Select2],
})
export class RolePage {
	private readonly gateway = inject(AdminRolesGateway);
	private readonly users = inject(AdminUsersGateway);
	private readonly router = inject(Router);
	private readonly route = inject(ActivatedRoute);
	private readonly queryClient = inject(QueryClient);
	private readonly destroyRef = inject(DestroyRef);
	private readonly notifier = inject(NotificationService);
	private readonly errors = inject(ErrorService);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);
	private readonly auth = inject(AuthStore);

	readonly mode = input<'add' | 'edit'>('add');
	readonly roleId = toSignal(this.route.paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	/** Add role opened from "Copy as a new role": the role to start from. */
	private readonly copyOf = toSignal(this.route.queryParamMap.pipe(map((q) => q.get('from') ?? '')), {
		initialValue: '',
	});
	readonly giver = injectGiver();

	private readonly savePopup = viewChild<TemplateRef<unknown>>('savePopup');
	private popup: NgbModalRef | null = null;

	readonly canSeePeople = computed(() => this.auth.permissions().includes('admin_user.index'));
	private readonly mayWrite = computed(() =>
		this.auth.permissions().includes(this.mode() === 'add' ? 'role.create' : 'role.update'),
	);

	readonly rolesQuery = injectQuery(() => ({
		queryKey: ['admin-roles', 'with-permissions'],
		queryFn: () => firstValueFrom(this.users.roles()),
	}));
	/** The people who hold this role (Edit role), for the summary and the question before saving. */
	private readonly holdersReading = () => ({
		queryKey: ['admin-users', 'holders', this.roleId()],
		queryFn: () =>
			everyRow(
				async (page) => {
					const people = await firstValueFrom(
						this.users.people({ roleId: this.roleId(), page, pageSize: 100 }),
					);
					return { rows: people.items, total: people.meta.total };
				},
				(person) => person.id,
			),
	});
	readonly holdersQuery = injectQuery(() => ({
		...this.holdersReading(),
		enabled: this.mode() === 'edit' && !!this.roleId() && this.canSeePeople(),
	}));

	readonly roles = computed<RoleWithPermissions[]>(() => this.rolesQuery.data() ?? []);
	/** The role as the server holds it (Edit role). */
	readonly saved = computed(() =>
		this.mode() === 'edit' ? (this.roles().find((role) => role.id === this.roleId()) ?? null) : null,
	);
	/** Edit role: a role saved before it was read would be left with no permission at all. */
	readonly savedRole = openedByQuery(() => this.mode() === 'edit', {
		data: () => this.rolesQuery.data() && this.saved(),
		error: () => this.rolesQuery.error(),
	});
	readonly missing = this.savedRole.missing;
	readonly system = computed(() => this.saved()?.isSystem === true);
	readonly readOnly = computed(() => this.system() || !this.mayWrite());

	readonly name = signal('');
	readonly description = signal('');
	readonly level = signal<'staff' | 'admin'>('staff');
	readonly startFrom = signal('');
	readonly ticked = signal<string[]>([]);
	readonly find = signal('');
	readonly onlyTicked = signal(false);
	readonly opened = signal<string[]>([]);
	readonly touched = signal(false);
	readonly busy = signal(false);
	/** How many people keep a See this save takes out, because an extra of theirs needs it (the question before saving). */
	readonly keepSee = signal(0);
	/** It could not be asked: the question says so, since a missing line reads as "nobody". */
	readonly keepSeeUnread = signal(false);
	private keepSeeAsk: Subscription | null = null;

	readonly steps = Array.from({ length: ADMINISTRATOR_ONLY_STEPS }, (_, at) => `perm_admin_only_${at + 1}`);
	readonly moduleCount = PERMISSION_MODULES.length;
	readonly startOptions = computed(() => this.roles().map((role) => ({ label: role.label, value: role.id })));
	/** An Admin-level role can be made only by someone of that level (or an Administrator). */
	readonly mayMakeAdmin = computed(() => this.giver().administrator || isWithinTier('admin', this.giver().level));

	/** The role as the boxes were filled from it, which the question before saving compares with. */
	private readonly filledFrom = signal<RoleWithPermissions | null>(null);
	private readonly madeFrom = new MadeFrom<ReturnType<typeof onThePage>>();
	private readonly before = computed(() => new Set<string>(this.filledFrom()?.permissions ?? []));
	private readonly set = computed(() => new Set(this.ticked()));

	/** Every module with its ticks, narrowed by the search box and "Only ticked". */
	readonly modules = computed(() => {
		const giver = this.giver();
		const words = this.find().trim().toLowerCase();
		const set = this.set();
		const tick = (code: string): RoleTick => ({
			code,
			nameKey: permissionNameKey(code),
			coversKey: permissionCoversKey(code),
			care: PERMISSIONS_NEEDING_CARE.has(code),
			notInUse: notInUse(code),
			notYours: !notInUse(code) && mayGivePermissions(giver, [code], []) !== null,
		});
		const groups: {
			key: string;
			nameKey: string | null;
			hintKey: string | null;
			scope: readonly string[];
			codes: readonly string[];
		}[] = PERMISSION_MODULES.map((module) => ({
			key: module.key,
			nameKey: moduleNameKey(module.key),
			hintKey: moduleHintKey(module.key),
			scope: module.scope,
			codes: module.codes,
		}));
		// A permission the registry gained after the module list was last touched is never hidden.
		const rest = unplaced(PERMISSION_CODES);
		if (rest.length) groups.push({ key: 'other', nameKey: null, hintKey: null, scope: [], codes: rest });
		return groups
			.map((group) => {
				const ticks = group.codes.map(tick).filter((t) => {
					if (!words) return true;
					const text = [t.nameKey, t.coversKey ?? '']
						.map((key) => (key ? this.transloco.translate(key) : ''))
						.join(' ')
						.toLowerCase();
					return text.includes(words) || t.code.includes(words);
				});
				const on = group.codes.filter((code) => set.has(code)).length;
				return {
					...group,
					ticks,
					on,
					total: group.codes.length,
					open: !!words || this.opened().includes(group.key),
				};
			})
			.filter((group) => group.ticks.length > 0 && (!this.onlyTicked() || group.on > 0));
	});

	readonly counts = computed(() => ({ permissions: this.ticked().length, modules: byModule(this.ticked()).length }));
	readonly careNames = computed(() =>
		this.ticked()
			.filter((code) => PERMISSIONS_NEEDING_CARE.has(code))
			.map(permissionNameKey),
	);
	readonly holders = computed(() =>
		(this.holdersQuery.data() ?? []).map((person) => ({
			id: person.id,
			name:
				[person.firstName, person.surname].filter(Boolean).join(' ') ||
				person.displayName ||
				person.email ||
				person.id,
		})),
	);
	readonly holderCount = computed(() => this.holdersQuery.data()?.length ?? 0);

	/** What saving changes for the people who hold the role: each permission added and each taken off. */
	readonly changes = computed(() => {
		const before = this.before();
		const after = this.set();
		const line = (code: string) => ({
			moduleKey: moduleNameKey(
				PERMISSION_MODULES.find((m) => m.codes.includes(code as never))?.key ?? 'settings',
			),
			nameKey: permissionNameKey(code),
		});
		return {
			added: [...after].filter((code) => !before.has(code)).map(line),
			removed: [...before].filter((code) => !after.has(code)).map(line),
		};
	});

	constructor() {
		// Edit role: the boxes follow the saved role while nobody has changed one. After that what was typed stays.
		effect(() => {
			const role = this.saved();
			if (!role) return;
			untracked(() => {
				const shown = onThePage(this.name(), this.description(), this.ticked());
				if (!this.madeFrom.fillsWith(role, onThePage(role.label, role.description, role.permissions), shown))
					return;
				this.filledFrom.set(role);
				this.name.set(role.label);
				this.description.set(role.description ?? '');
				this.level.set(role.baseRole);
				this.ticked.set([...role.permissions]);
				this.opened.set(byModule(role.permissions).map((module) => module.key));
			});
		});
		// Add role from "Copy as a new role": start from that role's ticks.
		effect(() => {
			const from = this.copyOf();
			const roles = this.roles();
			if (this.mode() !== 'add' || !from || !roles.length) return;
			untracked(() => {
				if (!this.startFrom()) this.copyFrom(from);
			});
		});
	}

	pickStart(event: Select2UpdateEvent): void {
		this.copyFrom(event.value === null || event.value === undefined ? '' : String(event.value));
	}

	/**
	 * Copies another role's ticks. Only the ones the editor may add come across: the rest could not be saved, so
	 * they are left out and the page says how many.
	 */
	private copyFrom(roleId: string): void {
		this.startFrom.set(roleId);
		const role = this.roles().find((candidate) => candidate.id === roleId);
		if (!role) return;
		const giver = this.giver();
		const kept = role.permissions.filter(
			(code) => !notInUse(code) && mayGivePermissions(giver, [code], []) === null,
		);
		this.ticked.set(kept);
		this.opened.set(byModule(kept).map((module) => module.key));
		if (!this.mayMakeAdmin() && role.baseRole === 'admin') this.level.set('staff');
		else this.level.set(role.baseRole);
		this.leftOut.set(role.permissions.length - kept.length);
	}
	readonly leftOut = signal(0);

	toggleModule(key: string): void {
		this.opened.update((list) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]));
	}

	/** Whether a tick can be changed: never on a read-only role; adding needs holding it; taking off is free. */
	mayTick(tick: RoleTick): boolean {
		if (this.readOnly()) return false;
		if (this.set().has(tick.code)) return true;
		return !tick.notInUse && !tick.notYours;
	}

	isOn(code: string): boolean {
		return this.set().has(code);
	}

	toggle(tick: RoleTick, on: boolean): void {
		if (!this.mayTick(tick)) return;
		const resource = tick.code.slice(0, tick.code.indexOf('.'));
		const see = `${resource}.index`;
		const next = new Set(this.ticked());
		if (on) {
			next.add(tick.code);
			// "See" comes along with any action of its group, when the editor may add it.
			if (tick.code !== see && this.addable(see)) next.add(see);
		} else {
			next.delete(tick.code);
			// Without "See", the group's other actions open nothing: they go with it.
			if (tick.code === see) for (const code of [...next]) if (code.startsWith(`${resource}.`)) next.delete(code);
		}
		this.ticked.set(PERMISSION_CODES.filter((code) => next.has(code)));
	}

	private addable(code: string): boolean {
		return (
			(PERMISSION_CODES as readonly string[]).includes(code) &&
			!notInUse(code) &&
			mayGivePermissions(this.giver(), [code], []) === null
		);
	}

	/** The module's switch: every tick the editor may add, or none. */
	allOf(group: { codes: readonly string[] }, on: boolean): void {
		if (this.readOnly()) return;
		const next = new Set(this.ticked());
		for (const code of group.codes) {
			if (on) {
				if (this.addable(code)) next.add(code);
			} else next.delete(code);
		}
		this.ticked.set(PERMISSION_CODES.filter((code) => next.has(code)));
	}

	allOn(group: { codes: readonly string[] }): boolean {
		const can = group.codes.filter((code) => this.set().has(code) || this.addable(code));
		return can.length > 0 && can.every((code) => this.set().has(code));
	}

	// ---- saving ----

	/** Save role: a role people hold asks first when its permissions change (picture 8). */
	submit(): void {
		this.touched.set(true);
		if (this.savedRole.waiting() || this.readOnly() || !this.name().trim() || this.busy()) return;
		const changes = this.changes();
		const reaches =
			this.mode() === 'edit' && this.canSeePeople() && changes.added.length + changes.removed.length > 0;
		const holders = reaches ? this.holdersQuery.data() : [];
		if (holders) this.askOrSave(holders.length);
		else void this.readHolders();
	}

	/** The question before a save says who it reaches: while they are unread they are asked for, else nothing is saved. */
	private async readHolders(): Promise<void> {
		this.busy.set(true);
		const holders = await this.queryClient.fetchQuery(this.holdersReading()).catch((error: unknown) => {
			this.notifier.showError(this.errors.getClientErrorMessage(error));
			return null;
		});
		this.busy.set(false);
		if (holders && !this.destroyRef.destroyed) this.askOrSave(holders.length);
	}

	private askOrSave(holders: number): void {
		const template = this.savePopup();
		if (holders && template) {
			this.askWhoKeepsSee();
			this.popup = this.modals.open(template, { centered: true });
			return;
		}
		void this.save();
	}

	/**
	 * Asks the server how many of the role's people keep a See being taken out, each time the question opens: what
	 * extras they hold may have changed since. The save works it out again; this is what the question says.
	 */
	private askWhoKeepsSee(): void {
		this.keepSeeAsk?.unsubscribe();
		this.keepSee.set(0);
		this.keepSeeUnread.set(false);
		const after = this.set();
		const sees = [...this.before()].filter((code) => code.endsWith('.index') && !after.has(code));
		if (!sees.length) return;
		this.keepSeeAsk = this.gateway
			.seeKept(this.roleId(), sees)
			.pipe(
				map((answer) => answer.people),
				catchError(() => {
					this.keepSeeUnread.set(true);
					return of(0);
				}),
			)
			.subscribe((people) => this.keepSee.set(people));
	}

	async save(): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		try {
			const label = this.name().trim();
			const description = this.description().trim() || null;
			const from = this.filledFrom();
			if (from) {
				await firstValueFrom(
					this.gateway.update(from.id, {
						label,
						description,
						permissions: this.ticked(),
						expectedUpdatedAt: this.madeFrom.expectedUpdatedAt,
					}),
				);
			} else {
				await this.create(label, description);
			}
			this.popup?.close();
			await this.queryClient.invalidateQueries({ queryKey: ['admin-roles'] });
			this.notifier.showSuccess(this.transloco.translate('ur_role_saved', { role: label }));
			void this.router.navigateByUrl('/role');
		} catch (error) {
			this.popup?.close();
			const key = refusalKey(error);
			this.notifier.showError(key ? this.transloco.translate(key) : this.errors.getClientErrorMessage(error));
		} finally {
			this.busy.set(false);
		}
	}

	/** A new role's key comes from its name; when that key is taken, a number is put after it. */
	private async create(label: string, description: string | null): Promise<void> {
		const base = roleKeyFromName(label);
		for (let attempt = 1; ; attempt++) {
			try {
				await firstValueFrom(
					this.gateway.create({
						key: attempt === 1 ? base : `${base}-${attempt}`,
						label,
						description,
						baseRole: this.level(),
						permissions: this.ticked(),
					}),
				);
				return;
			} catch (error) {
				// Only "that key is taken" is worth another key; any other refusal is shown as it came.
				if (refusalCode(error) !== 'role_key_taken' || attempt >= KEY_TRIES) throw error;
			}
		}
	}
}
