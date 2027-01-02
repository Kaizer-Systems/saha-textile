import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { closesTooEarly, GST_STATES, gstStateName } from '@saha-textile/core-domain/company';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { injectShopDetailsQuery } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { openedByQuery } from '@core/state/opened-record';
import { DocumentFormatService } from '@data-access/services/document-format.service';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DetailChanges } from '@shared/components/detail-change/detail-changes';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';
import { TimeBox } from '@shared/ui/time-box/time-box';
import { revealOpened } from '@shared/utils/reveal-opened';

import { locationProblemText } from './location-problems';

import type { Location, LocationHours, LocationWrite } from '@saha-textile/contracts';

/** Brief 26 N4: the hours a location starts from: Monday to Saturday 10:00–20:00, Sunday closed. */
export const DEFAULT_HOURS: LocationHours[] = [0, 1, 2, 3, 4, 5, 6].map((day) => ({
	day,
	open: day !== 0,
	from: '10:00',
	to: '20:00',
}));

const blank = (): LocationWrite => ({
	name: '',
	shortCode: '',
	warehouse: true,
	store: false,
	office: false,
	courierPickup: false,
	shipsOnline: false,
	showOnStoresPage: false,
	storeLocationId: null,
	address: '',
	pin: '',
	city: '',
	// MC-05: no State of its own; a new location takes the company's home State once it is read.
	stateCode: '',
	phone: '',
	openingHours: '',
	shopsEstablishmentNo: '',
	gstRegistrationId: null,
	invoiceIdentity: 'location',
	counterCashBox: false,
	pettyCashFloatINR: 0,
	active: true,
	expectedUpdatedAt: null,
});

/**
 * Add or edit a location (accounts brief K2, as drawn; owner-approved 2026-11-23): what it is, address and
 * contact, billing and books. A store is always a warehouse; only registrations in its State can be picked.
 */

@Component({
	selector: 'app-location-form',
	imports: [
		PageWrapper,
		TranslocoModule,
		FormsModule,
		ReadFailed,
		RecordMissing,
		RouterLink,
		TitleCaseDirective,
		TimeBox,
	],
	templateUrl: './location-form.html',
})
export class LocationFormPage {
	private readonly gateway = inject(LocationsGateway);
	private readonly company = inject(CompanyGateway);
	private readonly changes = inject(DetailChanges);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);
	private readonly auth = inject(AuthStore);
	private readonly banksGateway = inject(BanksGateway);
	private readonly formats = inject(DocumentFormatService);

	readonly states = GST_STATES.filter((s) => !s.retired);
	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id'))), { initialValue: null });
	readonly isNew = computed(() => !this.id() || this.id() === 'new');
	readonly canEdit = computed(() => this.auth.permissions().includes('location.edit'));
	/** MC-05: the company's home State (the shop GSTIN's) a new location starts in; none until that is saved. */
	private readonly shop = injectShopDetailsQuery(() => this.auth.permissions().includes('setting.index'));
	readonly list = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.gateway.list()),
	}));
	readonly registrations = injectQuery(() => ({
		queryKey: COMPANY_KEYS.registrations,
		queryFn: () => firstValueFrom(this.company.registrations()),
	}));
	/** Locations brief §9b: the company's name for "The company's name (K.R. Marketing)". */
	private readonly profile = injectQuery(() => ({
		queryKey: COMPANY_KEYS.profile,
		queryFn: () => firstValueFrom(this.company.profile()),
	}));
	readonly companyName = computed(() => this.profile.data()?.tradeName || this.profile.data()?.legalName || '');
	/** §9b: the saved signatures (Settings › Document formats) a location's documents may stamp. */
	private readonly signatureList = injectQuery(() => ({
		queryKey: ['document-formats', 'signatures'] as const,
		queryFn: () => firstValueFrom(this.formats.signatures()),
	}));
	readonly signatures = computed(() =>
		(this.signatureList.data()?.signatures ?? []).map((one) => ({
			id: one.id,
			label: [one.name, one.title].filter(Boolean).join(' · ') || one.id,
		})),
	);
	readonly form = signal<LocationWrite>(blank());
	readonly saving = signal(false);
	readonly current = computed(() =>
		this.isNew() ? null : (this.list.data()?.find((l) => l.id === this.id()) ?? null),
	);
	/** The location in the address: an empty form saved over it would take its address, hours and shifts. */
	readonly opened = openedByQuery(() => !this.isNew(), {
		data: () => this.list.data() && this.current(),
		error: () => this.list.error(),
	});
	/** Brief 26 B7: who may link bank accounts here, the accounts to choose from, and those ticked. */
	readonly canLinkBanks = computed(() => this.auth.permissions().includes('accounts.edit'));
	readonly banks = injectQuery(() => ({
		queryKey: BANK_KEYS.list,
		queryFn: () => firstValueFrom(this.banksGateway.list()),
		enabled: this.canLinkBanks(),
	}));
	readonly bankChoices = computed(() => (this.banks.data()?.items ?? []).filter((b) => b.active));
	/** The ticks changed here and not saved yet; the other accounts show what is saved. */
	readonly bankTicks = signal<Readonly<Record<string, boolean>>>({});
	readonly ticked = computed(() => {
		const changed = this.bankTicks();
		return this.bankChoices()
			.filter((b) => changed[b.id] ?? (!!this.id() && b.locationIds.includes(this.id() as string)))
			.map((b) => b.id);
	});

	tickBank(id: string, on: boolean): void {
		this.bankTicks.update((changed) => ({ ...changed, [id]: on }));
	}

	/** Only registrations in this location's State (J2): another State needs its own. */
	readonly registrationChoices = computed(() =>
		(this.registrations.data() ?? []).filter((r) => r.stateCode === this.form().stateCode),
	);

	constructor() {
		effect(() => {
			const current = this.current();
			if (!current) return;
			untracked(() => {
				const { id, createdAt, updatedAt, updatedBy, ...rest } = current as typeof current & {
					people?: number;
				};
				void id;
				void createdAt;
				void updatedBy;
				const { people, needsBank, ...write } = rest as typeof rest & { people?: number; needsBank?: boolean };
				void people;
				void needsBank;
				this.form.set({ ...write, expectedUpdatedAt: updatedAt });
			});
		});
		// MC-05: a new location starts in the company's home State, never a State of its own; empty until one is known.
		effect(() => {
			const home = this.shop.data()?.homeStateCode;
			if (home && this.isNew() && !untracked(this.form).stateCode) untracked(() => this.set('stateCode', home));
		});
	}

	set<K extends keyof LocationWrite>(key: K, value: LocationWrite[K]): void {
		this.form.update((f) => {
			const next = { ...f, [key]: value };
			// A store is always a warehouse; an office holds no stock (K2 rules).
			if (key === 'store' && value) Object.assign(next, { warehouse: true, office: false });
			if (key === 'warehouse' && !value) Object.assign(next, { store: false });
			if (key === 'office' && value) Object.assign(next, { warehouse: false, store: false });
			if (key === 'warehouse' && value) Object.assign(next, { office: false });
			if (key === 'stateCode' && f.gstRegistrationId) Object.assign(next, { gstRegistrationId: null });
			return next;
		});
	}

	/** Brief 26 B4: the cash limit typed; empty means none. */
	setCashLimit(typed: unknown): void {
		const value = typed === null || typed === '' ? null : Math.max(0, Number(typed) || 0);
		this.set('cashLimitINR', value);
	}

	/* ------------------------------------------------------------------ brief 26 N4: days, hours and shifts */

	/** N4: the details, or the days and hours with the shifts. */
	readonly tab = signal<'details' | 'hours'>('details');
	readonly hours = computed(() => this.form().hours ?? DEFAULT_HOURS);
	/** A day it is open on must close after it opens, once its row is changed: the API refuses it too. */
	readonly hoursWrong = computed(() => closesTooEarly(this.form().hours ?? [], this.current()?.hours).length > 0);
	/** A shift without a name can't be saved. */
	readonly unnamedShift = computed(() => (this.form().shifts ?? []).some((sh) => !sh.name.trim()));

	setHour(day: number, fields: Partial<Pick<LocationHours, 'open' | 'from' | 'to'>>): void {
		const hours = this.hours().map((h) => (h.day === day ? { ...h, ...fields } : h));
		this.form.update((f) => ({ ...f, hours }));
	}

	addShift(): void {
		const shifts = this.form().shifts ?? [];
		let n = shifts.length + 1;
		while (shifts.some((sh) => sh.key === `S${n}`)) n += 1;
		this.form.update((f) => ({
			...f,
			shifts: [
				...shifts,
				{ key: `S${n}`, name: '', start: '10:00', end: '19:00', fullDayHours: 8, graceMinutes: 10 },
			],
		}));
		// The new row goes to the end of the table, below the button: in view with the cursor in its name (ib-off).
		revealOpened(document, `location_shift_name_${shifts.length}`);
	}

	setShift(
		index: number,
		fields: { name?: string; start?: string; end?: string; fullDayHours?: unknown; graceMinutes?: unknown },
	): void {
		this.form.update((f) => ({
			...f,
			shifts: (f.shifts ?? []).map((sh, i) =>
				i !== index
					? sh
					: {
							...sh,
							...(fields.name === undefined ? {} : { name: fields.name }),
							...(fields.start ? { start: fields.start } : {}),
							...(fields.end ? { end: fields.end } : {}),
							...(fields.fullDayHours === undefined
								? {}
								: { fullDayHours: Math.min(24, Math.max(0.5, Number(fields.fullDayHours) || 0)) }),
							...(fields.graceMinutes === undefined
								? {}
								: {
										graceMinutes: Math.min(
											240,
											Math.max(0, Math.round(Number(fields.graceMinutes) || 0)),
										),
									}),
						},
			),
		}));
	}

	removeShift(index: number): void {
		this.form.update((f) => ({ ...f, shifts: (f.shifts ?? []).filter((_, i) => i !== index) }));
	}

	/** Save pressed again after the bank accounts failed goes on from the location as this answer has it. */
	private async saveOver(id: string, body: LocationWrite): Promise<Location> {
		const saved = await firstValueFrom(this.gateway.save(id, body));
		this.set('expectedUpdatedAt', saved.updatedAt);
		return saved;
	}

	async save(): Promise<void> {
		if (!this.canEdit() || this.opened.waiting()) return;
		this.saving.set(true);
		try {
			const body = { ...this.form(), pettyCashFloatINR: Math.max(0, Number(this.form().pettyCashFloatINR) || 0) };
			const before = this.current();
			const done = before
				? await this.changes.save(
						{
							subject: { kind: 'location', id: before.id },
							was: this.partsOf(before),
							is: this.partsOf(body),
						},
						(change) => this.saveOver(before.id, { ...body, ...(change ? { change } : {}) }),
					)
				: { saved: await firstValueFrom(this.gateway.create(body)) };
			// The window was left: the form stands as it was typed.
			if (!done) return;
			const { saved } = done;
			// B7: the bank accounts ticked or unticked, once the location exists.
			const ticks = Object.entries(this.bankTicks());
			if (ticks.length && this.canLinkBanks()) {
				const turned = (to: boolean) => ticks.filter(([, on]) => on === to).map(([id]) => id);
				await firstValueFrom(
					this.banksGateway.linkLocation(saved.id, { ticked: turned(true), unticked: turned(false) }),
				);
				await this.queryClient.invalidateQueries({ queryKey: BANK_KEYS.all });
			}
			await this.queryClient.invalidateQueries({ queryKey: ['locations'] });
			this.notifier.showSuccess(this.transloco.translate('location_saved'));
			await this.router.navigate(['/setting/locations']);
		} catch (error) {
			this.notifier.showError(this.problemText(error, 'location_save_failed'));
		} finally {
			this.saving.set(false);
		}
	}

	/** What papers carry of a location: its name, its address and the registration it bills under. */
	private partsOf(
		place: Pick<LocationWrite, 'name' | 'address' | 'city' | 'pin' | 'stateCode' | 'gstRegistrationId'>,
	) {
		const registration = this.registrations.data()?.find(({ id }) => id === place.gstRegistrationId);
		return {
			name: place.name,
			address: `${place.address}, ${place.city} ${place.pin}`,
			state: gstStateName(place.stateCode),
			registration: registration?.gstin ?? null,
		};
	}

	/** A refusal in words (shared with the location's page, K3). */
	problemText(error: unknown, fallback: string): string {
		return locationProblemText(this.transloco, error, fallback);
	}

	async toggleActive(): Promise<void> {
		const current = this.current();
		if (!current || !this.canEdit()) return;
		try {
			await firstValueFrom(this.gateway.setActive(current.id, !current.active));
			await this.queryClient.invalidateQueries({ queryKey: ['locations'] });
		} catch (error) {
			this.notifier.showError(this.problemText(error, 'location_save_failed'));
		}
	}
}
