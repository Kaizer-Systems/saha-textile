import { Component, TemplateRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { PERMISSION_CODES, PERMISSIONS_NOT_IN_USE } from '@saha-textile/contracts/values';
import { extrasNeedingSee, extrasWithSee, staffIdLetters } from '@saha-textile/core-domain/access';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import {
	PERMISSIONS_NEEDING_CARE,
	PERMISSION_MODULES,
	byModule,
	moduleNameKey,
	moduleOf,
	notInUse,
	permissionCoversKey,
	permissionNameKey,
} from '@core/admin-roles/permission-modules';
import {
	AdminUsersGateway,
	type PersonAuthority,
	type RoleWithPermissions,
} from '@core/admin-users/admin-users.gateway';
import { injectGiver } from '@core/admin-users/giver';
import { refusalKey } from '@core/admin-users/refusals';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { sayInvited } from '@core/messages/email-went';
import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { MadeFrom } from '@shared/util/made-from';
import { refusedField } from '@shared/util/said-refusals';

import { PersonPlaces, type PlacesDraft } from '../person-places/person-places';

import type { AdminUserUpdate } from '@saha-textile/contracts';

/** One tick of the extra-permissions popup, with why it can or cannot be ticked. */
interface ExtraTick {
	code: string;
	nameKey: string;
	coversKey: string | null;
	care: boolean;
	/** The role already gives it: shown ticked and greyed, marked "In <role>". */
	inRole: boolean;
	/** Already an extra of this person. */
	held: boolean;
	notInUse: boolean;
	/** The giver does not hold it, so may not give it. */
	notYours: boolean;
}

/** What Edit user's own boxes hold; the locations are their card's. */
interface PersonBoxes {
	firstName: string;
	surname: string;
	roleId: string | null;
	active: boolean;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Add user and Edit user (Users and Roles brief, pictures 2, 3 and 4; approved 22 Dec 2026): the person's names and
 * staff ID, their one role with what it gives, a few extra permissions just for them, and their locations.
 *
 * - **One role.** The level comes from the role, so there is no Staff / Admin box. The list holds only the roles the
 *   signed-in person may give, as the server itself lists them (`GET /admin/users/givable`, worked out by core's
 *   grant rules); the role a person already holds stays listed. The same read says which extras may be ticked.
 * - **A one-word name.** The surname may be left empty; the staff ID is then made from the one name, filled with
 *   "x" when it has fewer than four English letters.
 * - **Extras only add.** They are picked module by module in a popup. What the role gives is ticked and greyed;
 *   a permission not in use yet, or one the giver does not hold, cannot be ticked.
 * - **Add user** sends one invitation carrying everything; nothing exists until the person accepts.
 * - **Edit user** saves what was changed (names, role, locations, on or off) in one request and one step on the
 *   server: all of it, or none of it. A refusal is shown at the part it is about, in words, and what was typed
 *   stays: the last active Administrator can never be switched off or lose the role. Extras are given and taken
 *   away at once.
 */
@Component({
	selector: 'app-person-page',
	templateUrl: './person-page.html',
	imports: [RouterModule, TranslocoModule, Select2, PersonPlaces, AdminDatePipe, TitleCaseDirective],
})
export class PersonPage {
	private readonly gateway = inject(AdminUsersGateway);
	private readonly router = inject(Router);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly errors = inject(ErrorService);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);
	private readonly auth = inject(AuthStore);
	private readonly payroll = inject(PayrollGateway);

	readonly mode = input<'add' | 'edit'>('add');
	readonly userId = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), {
		initialValue: '',
	});
	readonly giver = injectGiver();

	private readonly places = viewChild(PersonPlaces);
	private readonly extrasPopup = viewChild<TemplateRef<unknown>>('extrasPopup');
	private popup: NgbModalRef | null = null;

	private readonly can = (code: string) => computed(() => this.auth.permissions().includes(code));
	readonly canSeeRoles = this.can('role.index');
	readonly canName = this.can('admin_user.update');
	readonly canGive = this.can('admin_user_role.assign');
	readonly canTakeAway = this.can('admin_user_role.revoke');
	readonly canEditEmployees = this.can('payroll.edit');
	readonly canInvite = computed(() => this.auth.permissions().includes('admin_user.create') && this.canGive());

	/**
	 * What the signed-in person may give, as the server's grant rules work it out (`GET /admin/users/givable`): the
	 * role list and the extras the pop-up lets them tick. It asks for "Give roles and extras" alone, so an inviter
	 * needs no right to see the Roles pages.
	 */
	readonly givableQuery = injectQuery(() => ({
		queryKey: ['admin-users', 'givable'],
		queryFn: () => firstValueFrom(this.gateway.givable()),
		enabled: this.canGive(),
	}));
	/** Every role, for the name and permissions of a role the person already holds and the reader may not give. */
	readonly rolesQuery = injectQuery(() => ({
		queryKey: ['admin-roles', 'with-permissions'],
		queryFn: () => firstValueFrom(this.gateway.roles()),
		enabled: this.canSeeRoles(),
	}));
	readonly personQuery = injectQuery(() => ({
		queryKey: ['admin-user-authority', this.userId()],
		queryFn: () => firstValueFrom(this.gateway.person(this.userId())),
		enabled: this.mode() === 'edit' && !!this.userId(),
	}));
	readonly person = computed(() => (this.mode() === 'edit' ? (this.personQuery.data() ?? null) : null));
	/** IB-6: the employee this login is linked to, for a reader who may change employees; the link itself is theirs. */
	readonly loginsQuery = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.logins,
		queryFn: () => firstValueFrom(this.payroll.employeeLogins()),
		enabled: this.mode() === 'edit' && this.canEditEmployees(),
	}));
	readonly employeeOf = computed(() =>
		this.mode() === 'edit' ? (this.loginsQuery.data()?.find((l) => l.userId === this.userId()) ?? null) : null,
	);

	readonly email = signal('');
	readonly firstName = signal('');
	readonly surname = signal('');
	readonly roleId = signal<string | null>(null);
	readonly active = signal(true);
	/** Add user: the extras chosen for the invitation. Edit user reads them from the person. */
	readonly draftExtras = signal<string[]>([]);
	readonly placesDraft = signal<PlacesDraft | null>(null);
	readonly touched = signal(false);
	readonly busy = signal(false);

	private readonly boxes = computed<PersonBoxes>(() => ({
		firstName: this.firstName(),
		surname: this.surname(),
		roleId: this.roleId(),
		active: this.active(),
	}));
	/** The person's account the boxes were filled from: the save names that copy. */
	private readonly madeFrom = new MadeFrom<PersonBoxes>();
	/** Everything the Save would send, as it stands. */
	private readonly form = computed(() => JSON.stringify([this.boxes(), this.placesDraft()]));
	private readonly refusal = signal<{ part: string; words: string; form: string } | null>(null);
	/** Why the last save was refused, by the part it is about, until something on the page is changed. */
	readonly refusedAt = computed<Record<string, string>>(() => {
		const refusal = this.refusal();
		return refusal?.form === this.form() ? { [refusal.part]: refusal.words } : {};
	});

	// ---- the popup's own state ----
	readonly find = signal('');
	readonly hideGiven = signal(false);
	readonly picked = signal<string[]>([]);
	readonly opened = signal<string[]>([]);

	readonly ownAccount = computed(() => !!this.userId() && this.userId() === this.giver().userId);
	/** The roles the reader may give, then any other role they may read (a held role's name and permissions). */
	readonly roles = computed<RoleWithPermissions[]>(() => {
		const givable = this.givableQuery.data()?.roles ?? [];
		const known = new Set(givable.map((role) => role.id));
		return [...givable, ...(this.rolesQuery.data() ?? []).filter((role) => !known.has(role.id))];
	});
	/** The role the person holds on the server now (Edit user). */
	readonly heldRoleId = computed(() => this.person()?.roles[0]?.roleId ?? null);
	/** The roles the signed-in person may give (the server's own list), and the one already held. */
	readonly roleOptions = computed(() => {
		const options = (this.givableQuery.data()?.roles ?? []).map((role) => ({ label: role.label, value: role.id }));
		const held = this.person()?.roles[0];
		if (held && !options.some((option) => option.value === held.roleId))
			options.push({ label: held.label, value: held.roleId });
		return options;
	});
	/** The extras the reader may give: the permissions they hold that are in use (every one, for an Administrator). */
	private readonly givableExtras = computed(() => new Set<string>(this.givableQuery.data()?.extras ?? []));
	readonly role = computed(() => this.roles().find((role) => role.id === this.roleId()) ?? null);
	readonly roleGives = computed(() => byModule(this.role()?.permissions ?? []));
	readonly roleCodes = computed(() => new Set<string>(this.role()?.permissions ?? []));

	/** The person's extras, with who gave each and when where the server says. */
	readonly extras = computed(() => {
		const person = this.person();
		const rows = person
			? person.extras.map((extra) => ({ code: extra.code as string, by: extra.givenByName, at: extra.givenAt }))
			: this.draftExtras().map((code) => ({ code, by: null as string | null, at: null as string | null }));
		return rows.map((row) => ({
			...row,
			moduleKey: moduleNameKey(moduleOf(row.code) ?? 'settings'),
			nameKey: permissionNameKey(row.code),
			care: PERMISSIONS_NEEDING_CARE.has(row.code),
			// An extra the role now gives too adds nothing; it stays listed so it can be taken away.
			inRole: this.roleCodes().has(row.code),
		}));
	});
	readonly extraCodes = computed(() => new Set(this.extras().map((extra) => extra.code)));

	/** Everything the person will hold: role plus extras. */
	readonly all = computed(() => new Set<string>([...this.roleCodes(), ...this.extraCodes()]));
	readonly counts = computed(() => ({ permissions: this.all().size, modules: byModule(this.all()).length }));
	readonly newExtras = computed(() => [...this.extraCodes()].filter((code) => !this.roleCodes().has(code)).length);

	/** The four letters of the staff ID as the names are typed; null when they hold no English letter. */
	readonly idLetters = computed(() => staffIdLetters(this.firstName(), this.surname()));
	readonly staffId = computed(() => this.person()?.staffId ?? null);

	readonly emailBad = computed(() => !EMAIL.test(this.email().trim()));
	readonly firstBad = computed(() => !this.firstName().trim());
	readonly roleBad = computed(() => !this.roleId());

	/** Cash, in the summary: everyone's sheets, their own only, or none, read from the ticks. */
	readonly cashLine = computed(() =>
		this.all().has('cash.manage')
			? 'ur_sum_cash_all'
			: this.all().has('cash.count')
				? 'ur_sum_cash_own'
				: 'ur_sum_cash_none',
	);

	/** The popup's modules: every permission once, with why each can or cannot be ticked. */
	readonly popupModules = computed(() => {
		const mayGive = this.givableExtras();
		const words = this.find().trim().toLowerCase();
		const inRole = this.roleCodes();
		const held = this.person() ? this.extraCodes() : new Set<string>(this.draftExtras());
		return PERMISSION_MODULES.map((module) => {
			const ticks: ExtraTick[] = module.codes
				.map((code) => ({
					code: code as string,
					nameKey: permissionNameKey(code),
					coversKey: permissionCoversKey(code),
					care: PERMISSIONS_NEEDING_CARE.has(code),
					inRole: inRole.has(code),
					held: held.has(code) && !inRole.has(code),
					notInUse: notInUse(code),
					notYours: !notInUse(code) && !mayGive.has(code),
				}))
				.filter((tick) => !(this.hideGiven() && tick.inRole))
				.filter((tick) => {
					if (!words) return true;
					const text = [tick.nameKey, tick.coversKey ?? '']
						.map((key) => (key ? this.transloco.translate(key) : ''))
						.join(' ')
						.toLowerCase();
					return text.includes(words);
				});
			return {
				key: module.key,
				nameKey: moduleNameKey(module.key),
				ticks,
				total: module.codes.length,
				inRole: module.codes.filter((code) => inRole.has(code)).length,
				more: module.codes.filter((code) => !inRole.has(code)).length,
				// A search opens every module it finds something in.
				open: !!words || this.opened().includes(module.key),
			};
		}).filter((module) => module.ticks.length > 0);
	});

	constructor() {
		// Edit user: the boxes follow what the server holds, until something is typed.
		effect(() => {
			const person = this.person();
			if (person) untracked(() => this.fill(person));
		});
	}

	/** Puts what the server holds into the boxes, unless something typed there waits to be saved. */
	private fill(person: PersonAuthority): void {
		const values: PersonBoxes = {
			firstName: person.firstName ?? '',
			surname: person.surname ?? '',
			roleId: person.roles[0]?.roleId ?? null,
			active: person.status === 'active',
		};
		this.email.set(person.email ?? '');
		if (!this.madeFrom.fillsWith({ id: person.userId, updatedAt: person.updatedAt }, values, this.boxes())) return;
		this.firstName.set(values.firstName);
		this.surname.set(values.surname);
		this.roleId.set(values.roleId);
		this.active.set(values.active);
	}

	pickRole(event: Select2UpdateEvent): void {
		const id = event.value === null || event.value === undefined ? '' : String(event.value);
		this.roleId.set(id || null);
	}

	// ---- extras ----

	openExtras(): void {
		const template = this.extrasPopup();
		if (!template || !this.canGive()) return;
		this.find.set('');
		this.picked.set([]);
		// The modules the role touches open first, as the picture draws them; the rest open on a press.
		this.opened.set(this.roleGives().map((module) => module.key));
		this.popup = this.modals.open(template, { size: 'lg', centered: true, scrollable: true });
	}

	toggleModule(key: string): void {
		this.opened.update((list) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]));
	}

	tickable(tick: ExtraTick): boolean {
		return !tick.inRole && !tick.held && !tick.notInUse && !tick.notYours;
	}

	tick(tick: ExtraTick, on: boolean): void {
		if (!this.tickable(tick)) return;
		this.picked.update((list) => (on ? [...new Set([...list, tick.code])] : list.filter((c) => c !== tick.code)));
	}

	/**
	 * What will be given: the ticks, and with each the See of its module when the person does not hold it yet (an
	 * extra comes with its module's See, by the server's own rule, core `extrasWithSee`).
	 */
	readonly pickedWithSee = computed(() =>
		extrasWithSee(this.picked(), this.allCodesHeld(), PERMISSION_CODES, PERMISSIONS_NOT_IN_USE),
	);
	/** The Sees that come along with the ticks: shown ticked, marked, and not for unticking by themselves. */
	readonly seeComing = computed(() => new Set(this.pickedWithSee().filter((code) => !this.picked().includes(code))));
	/** Everything the person holds before this pop-up's ticks: the role's codes and the extras. */
	private readonly allCodesHeld = computed(
		() => new Set<string>([...this.roleCodes(), ...(this.person() ? this.extraCodes() : this.draftExtras())]),
	);

	async addPicked(): Promise<void> {
		const codes = this.pickedWithSee();
		if (!codes.length || this.busy()) return;
		if (this.mode() === 'add') {
			this.draftExtras.update((list) => [...new Set([...list, ...codes])]);
			this.popup?.close();
			return;
		}
		this.busy.set(true);
		try {
			const person = await firstValueFrom(this.gateway.giveExtras(this.userId(), codes));
			this.took(person);
			this.popup?.close();
			this.notifier.showSuccess(this.transloco.translate('ur_extras_given', { count: codes.length }));
		} catch (error) {
			this.refused(error);
		} finally {
			this.busy.set(false);
		}
	}

	async takeAway(code: string): Promise<void> {
		if (this.mode() === 'add') {
			// A See stays while another extra chosen needs it, as the server refuses on Edit user.
			const needing = extrasNeedingSee(
				code,
				this.draftExtras(),
				[...this.roleCodes()],
				PERMISSION_CODES,
				PERMISSIONS_NOT_IN_USE,
			);
			if (needing.length) {
				this.notifier.showError(this.transloco.translate('ur_refused_see_needed_by_extra'));
				return;
			}
			this.draftExtras.update((list) => list.filter((c) => c !== code));
			return;
		}
		if (!this.canTakeAway() || this.busy()) return;
		this.busy.set(true);
		try {
			this.took(await firstValueFrom(this.gateway.takeExtraAway(this.userId(), code)));
			this.notifier.showSuccess(this.transloco.translate('ur_extra_taken_away'));
		} catch (error) {
			this.refused(error);
		} finally {
			this.busy.set(false);
		}
	}

	// ---- sending and saving ----

	async send(): Promise<void> {
		this.touched.set(true);
		if (this.emailBad() || this.firstBad() || this.roleBad() || !this.canInvite()) return;
		if (this.busy()) return;
		this.busy.set(true);
		try {
			const places = this.places();
			const draft = places?.canEdit() ? places.write() : null;
			const hasPlaces =
				!!draft && (draft.worksAt.length > 0 || !!draft.looksAt?.length || draft.everyPlace !== 'none');
			const sent = await firstValueFrom(
				this.gateway.invite({
					email: this.email().trim(),
					firstName: this.firstName().trim(),
					surname: this.surname().trim(),
					roleId: this.roleId() as string,
					...(this.draftExtras().length ? { extras: this.draftExtras() } : {}),
					...(hasPlaces && draft ? { places: draft } : {}),
				}),
			);
			await this.queryClient.invalidateQueries({ queryKey: ['admin-users'] });
			const email = this.email().trim();
			sayInvited(this.notifier, this.transloco, {
				email,
				went: sent.emailStatus,
				sent: this.transloco.translate(sent.staffId ? 'ur_invite_sent_id' : 'ur_invite_sent', {
					email,
					staffId: sent.staffId ?? '',
				}),
			});
			void this.router.navigateByUrl('/admin-user');
		} catch (error) {
			this.refused(error);
		} finally {
			this.busy.set(false);
		}
	}

	/**
	 * Edit user. What was changed goes in one request, and the server saves it in one step with a row in its audit trail
	 * for each part, or refuses it whole. What was typed stays after a refusal, and after a save nobody answered: the same
	 * press again then finds it saved.
	 */
	async save(): Promise<void> {
		const person = this.person();
		if (!person || this.busy()) return;
		this.touched.set(true);
		const sent = this.boxes();
		const name = { firstName: sent.firstName.trim(), surname: sent.surname.trim() };
		const nameChanged = name.firstName !== (person.firstName ?? '') || name.surname !== (person.surname ?? '');
		// A one-word name is a name: the surname may be empty (the staff ID is then made from the one name).
		if (nameChanged && !name.firstName) return;
		const status = sent.active ? 'active' : 'disabled';
		const joined = person.status === 'active' || person.status === 'disabled';
		const places = this.places()?.toSave();
		const parts: Omit<AdminUserUpdate, 'expectedUpdatedAt'> = {
			...(nameChanged && this.canName() ? { name } : {}),
			...(sent.roleId && sent.roleId !== this.heldRoleId() && this.canGive() ? { roleId: sent.roleId } : {}),
			...(places ? { places: places.change } : {}),
			...(joined && status !== person.status && this.canName() ? { status } : {}),
		};
		if (!Object.keys(parts).length) {
			this.notifier.showSuccess(this.transloco.translate('ur_nothing_to_save'));
			return;
		}
		const form = this.form();
		this.busy.set(true);
		try {
			const now = await firstValueFrom(
				this.gateway.savePerson(person.userId, {
					...parts,
					expectedUpdatedAt: this.madeFrom.expectedUpdatedAt,
				}),
			);
			// Told before the boxes are filled again, so that the next save names the copy this one made.
			if (this.userId() === now.userId) {
				this.madeFrom.saved({ id: now.userId, updatedAt: now.updatedAt }, sent);
				await places?.saved(now.places?.updatedAt ?? null);
			}
			this.took(now);
			this.notifier.showSuccess(this.transloco.translate('ur_saved'));
		} catch (error) {
			this.refusal.set({ part: refusedField(error), words: this.refused(error), form });
		} finally {
			await this.queryClient.invalidateQueries({ queryKey: ['admin-users'] });
			this.busy.set(false);
		}
	}

	private took(person: PersonAuthority): void {
		this.queryClient.setQueryData(['admin-user-authority', person.userId], person);
	}

	/** Says a refusal in the reader's language where it has words of its own, otherwise as the server said it. */
	private refused(error: unknown): string {
		const key = refusalKey(error);
		const words = key ? this.transloco.translate(key) : this.errors.getClientErrorMessage(error);
		this.notifier.showError(words);
		return words;
	}
}
