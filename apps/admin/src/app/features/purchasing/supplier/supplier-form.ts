import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { countriesFor } from '@saha-textile/core-domain/countries';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { Subject, catchError, debounceTime, distinctUntilChanged, firstValueFrom, map, of, switchMap, tap } from 'rxjs';

import { injectCountryList } from '@core/geo/geo.gateway';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { issueRefusal, purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { apiIssues } from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { injectInventorySettingsQuery, injectShopDetailsQuery } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { OpenedRecord } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DetailChanges } from '@shared/components/detail-change/detail-changes';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';
import { countryName } from '@shared/util/country-names';

import { askToSend } from '../purchase-order/order-send';

import type { Supplier, SupplierGstinCheck, SupplierKind, SupplierMsme, SupplierWrite } from '@saha-textile/contracts';

/** "In India" on the Where they are list (brief 26 revision 10, H1); anything else is a country outside India. */
export const IN_INDIA = 'IN';

/**
 * GST's code for a place outside India (contracts' OUTSIDE_INDIA_STATE), kept here because the admin imports only types
 * from the contracts package: the browser can't load its CommonJS build.
 */
export const OUTSIDE_INDIA_STATE = '96';

/** The currencies a supplier abroad may bill in: the browser's ISO 4217 list, named in English. */
export function billingCurrencies(): { code: string; name: string }[] {
	const names = new Intl.DisplayNames(['en'], { type: 'currency' });
	return Intl.supportedValuesOf('currency').map((code) => ({ code, name: String(names.of(code)) }));
}

/** An Udyam number as the certificate prints it (contracts' UdyamNumber, which the API checks again). */
const UDYAM = /^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/;

const PIN_IN_INDIA = [Validators.required, Validators.pattern(/^\d{6}$/)];
const POSTAL_CODE_ABROAD = [Validators.pattern(/^[A-Za-z0-9 -]{0,12}$/)];

/** A GSTIN as typed, made comparable: capitals, no spaces. */
export const cleanGstin = (value: string) => value.replace(/\s+/g, '').toUpperCase();

/** What the GSTIN line under the box says (s02 green line, s02b red line). */
export type GstinVerdict =
	| { kind: 'empty' }
	| { kind: 'typing' }
	| { kind: 'checking' }
	/** The check itself failed (network): nothing is blocked, the API checks again on save. */
	| { kind: 'unchecked' }
	| { kind: 'problem'; key: string; params: Record<string, string> }
	| { kind: 'taken'; id: string; name: string }
	/** `taxType` is null while the shop has no GSTIN, so no home State to judge by (audit MC-05). */
	| { kind: 'ok'; stateCode: string; pan: string; taxType: 'intra_state' | 'inter_state' | null };

export function gstinVerdict(value: string, check: SupplierGstinCheck | 'failed' | null): GstinVerdict {
	if (!value) return { kind: 'empty' };
	if (value.length < 15) return { kind: 'typing' };
	if (check === 'failed') return { kind: 'unchecked' };
	if (!check) return { kind: 'checking' };
	if (check.problem === 'check_digit')
		return {
			kind: 'problem',
			key: 'gstin_check_digit_wrong',
			params: { expected: check.expectedLastCharacter ?? '' },
		};
	if (check.problem === 'state') return { kind: 'problem', key: 'gstin_state_unknown', params: {} };
	if (check.problem === 'shape') return { kind: 'problem', key: 'gstin_shape_wrong', params: {} };
	if (check.sameGstin) return { kind: 'taken', id: check.sameGstin.id, name: check.sameGstin.name };
	return {
		kind: 'ok',
		stateCode: check.stateCode ?? value.slice(0, 2),
		pan: check.pan ?? value.slice(2, 12),
		taxType: check.taxType === null ? null : check.taxType === 'intra_state' ? 'intra_state' : 'inter_state',
	};
}

/**
 * Add or edit a supplier (s02, s02b). The GSTIN is checked as it is typed (format, State code,
 * check digit, a supplier already using it); State and PAN are then read from it and locked. The
 * API checks everything again on save.
 */
@Component({
	selector: 'app-supplier-form',
	templateUrl: './supplier-form.html',
	imports: [
		NumberDirective,
		FormFields,
		PageWrapper,
		ReactiveFormsModule,
		RouterModule,
		TranslocoModule,
		TitleCaseDirective,
		ReadFailed,
		RecordMissing,
	],
})
export class SupplierForm {
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly gateway = inject(PurchasingGateway);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	private readonly destroyRef = inject(DestroyRef);
	private readonly auth = inject(AuthStore);
	private readonly modals = inject(NgbModal);
	private readonly changes = inject(DetailChanges);

	readonly id = signal<string | null>(this.route.snapshot.paramMap.get('id'));
	readonly states = toSignal(this.gateway.states(), { initialValue: [] as Array<{ code: string; name: string }> });
	private readonly settings = injectInventorySettingsQuery(() => this.auth.permissions().includes('setting.index'));
	/** MC-05: the company's home State (the shop GSTIN's) a new supplier starts in; none until that is saved. */
	private readonly shop = injectShopDetailsQuery(() => this.auth.permissions().includes('setting.index'));

	/** H1: countries outside India for Where they are, and the currencies a supplier there may bill in. */
	private readonly lists = injectCountryList();
	/** The saved supplier's own country: stays in the list when it is no longer one we offer. */
	private readonly savedCountry = signal<string | null>(null);
	readonly countries = computed(() => {
		const saved = this.savedCountry();
		const rows = countriesFor(this.lists(), [saved]).filter((row) => row.code !== IN_INDIA);
		// Before the server's list has come, the saved country has its line all the same.
		return !saved || rows.some((row) => row.code === saved)
			? rows
			: [{ code: saved, name: countryName(saved, 'en') }, ...rows];
	});
	readonly currencies = billingCurrencies();
	readonly sizes: readonly SupplierMsme['size'][] = ['micro', 'small', 'medium'];
	readonly activities: readonly SupplierMsme['activity'][] = ['manufacturer', 'service', 'trader'];

	private readonly fb = inject(FormBuilder).nonNullable;
	readonly form = this.fb.group({
		where: [IN_INDIA],
		currency: [''],
		gstin: [''],
		kind: ['regular' as SupplierKind, Validators.required],
		legalName: ['', [Validators.required, Validators.maxLength(200)]],
		shortName: ['', Validators.maxLength(80)],
		line: ['', [Validators.required, Validators.maxLength(300)]],
		city: ['', Validators.maxLength(80)],
		stateCode: ['', Validators.required],
		pin: ['', [Validators.required, Validators.pattern(/^\d{6}$/)]],
		pan: [''],
		contactName: ['', Validators.maxLength(120)],
		phone: ['', Validators.maxLength(30)],
		email: ['', [Validators.email, Validators.maxLength(200)]],
		paymentTermsDays: [30, [Validators.required, Validators.min(0), Validators.max(365)]],
		usesItemCodes: [false],
		deliversParcels: [false],
		notes: ['', Validators.maxLength(1000)],
		active: [true],
		/** Revision 10 (H1, H3): '' neither, 'advance' or 'prepaid'; for prepaid, the expense its use moves to. */
		rechargeStyle: [''],
		usedUpLedgerId: [''],
		/** Udyam registration: '' while nobody has asked them, 'none', or 'udyam' with what the certificate says. */
		registration: [''],
		udyam: ['', Validators.maxLength(25)],
		msmeSize: [''],
		msmeActivity: [''],
		/** Days to pay agreed in writing; empty for no agreement. */
		agreedDays: ['', [Validators.min(1), Validators.max(365)]],
	});
	/** "Not asked yet" is offered only until they have answered. */
	readonly asked = signal(false);
	/** H3: the expense ledgers "Used this month" can move a prepaid recharge to (the expense bill form's list). */
	private readonly bills = inject(ExpenseBillsGateway);
	readonly expenseLedgers = signal<{ id: string; name: string }[]>([]);
	/** They could not be read: said under the empty list. */
	readonly ledgersUnread = signal(false);

	readonly gstinValue = signal('');
	readonly check = signal<SupplierGstinCheck | 'failed' | null>(null);
	readonly verdict = computed(() => gstinVerdict(this.gstinValue(), this.check()));
	/** Same PAN under another GSTIN: allowed (a branch in another State), shown with a link. */
	readonly samePan = computed(() => {
		const check = this.check();
		return this.verdict().kind === 'ok' && check && check !== 'failed' ? check.samePan : [];
	});
	readonly stateName = computed(() => {
		const verdict = this.verdict();
		if (verdict.kind !== 'ok') return '';
		return this.states().find((state) => state.code === verdict.stateCode)?.name ?? verdict.stateCode;
	});
	readonly gstinState = computed(() => {
		const verdict = this.verdict();
		return verdict.kind === 'ok' ? verdict.stateCode : '';
	});
	/**
	 * CGST + SGST from suppliers in the shop's State, IGST from the rest; null while the shop has no GSTIN, when the
	 * GSTIN line names the State without a tax (MC-05).
	 */
	readonly taxKey = computed(() => {
		const verdict = this.verdict();
		if (verdict.kind !== 'ok' || verdict.taxType === null) return null;
		return verdict.taxType === 'intra_state' ? 'tax_cgst_sgst' : 'tax_igst';
	});
	/** Field errors the API sent back on save, by field. */
	readonly serverErrors = signal<Record<string, string>>({});
	readonly saving = signal(false);
	private readonly gstinTyped = new Subject<string>();
	private loaded: Supplier | null = null;
	/** The supplier in the address: an empty form saved over it would take everything it has. */
	readonly opened = new OpenedRecord();

	constructor() {
		this.gstinTyped
			.pipe(
				map(cleanGstin),
				debounceTime(300),
				distinctUntilChanged(),
				switchMap((gstin) =>
					gstin.length < 15
						? of(null)
						: this.gateway.checkGstin(gstin, this.id()).pipe(
								// A failed check (network) is not a verdict: the API checks again on save.
								catchError(() => of('failed' as const)),
							),
				),
				takeUntilDestroyed(this.destroyRef),
			)
			.subscribe((result) => this.applyCheck(result));

		// MC-05: a new supplier starts in the company's home State, never a State of its own; empty until one is known.
		effect(() => {
			const home = this.shop.data()?.homeStateCode;
			const { stateCode } = this.form.controls;
			if (home && !this.id() && !stateCode.value) stateCode.setValue(home);
		});

		// New suppliers start with the shop's default terms (x02); edits keep their own.
		effect(() => {
			const days = this.settings.data()?.defaultPaymentTermsDays;
			if (days !== undefined && !this.id() && !this.form.controls.paymentTermsDays.dirty) {
				this.form.controls.paymentTermsDays.setValue(days);
			}
		});

		void this.load();
	}

	async load(): Promise<void> {
		const id = this.id();
		if (!id) return;
		const read = this.gateway
			.supplier(id)
			.pipe(tap({ error: (error) => this.notifier.showError(purchaseRefusal(error, this.transloco)) }));
		const supplier = await firstValueFrom(this.opened.read(read), { defaultValue: null });
		if (supplier) this.fill(supplier);
	}

	private fill(supplier: Supplier): void {
		this.savedCountry.set(supplier.abroad?.countryCode ?? null);
		this.form.reset({
			where: supplier.abroad?.countryCode ?? IN_INDIA,
			currency: supplier.abroad?.currency ?? '',
			gstin: supplier.gstin ?? '',
			kind: supplier.kind,
			legalName: supplier.legalName,
			shortName: supplier.shortName === supplier.legalName ? '' : supplier.shortName,
			line: supplier.address.line,
			city: supplier.address.city,
			stateCode: supplier.stateCode,
			pin: supplier.address.pin,
			pan: supplier.pan ?? '',
			contactName: supplier.contactName ?? '',
			phone: supplier.phone ?? '',
			email: supplier.email ?? '',
			paymentTermsDays: supplier.paymentTermsDays,
			usesItemCodes: supplier.usesItemCodes,
			deliversParcels: supplier.deliversParcels,
			notes: supplier.notes ?? '',
			active: supplier.active,
			rechargeStyle: supplier.rechargeStyle ?? '',
			usedUpLedgerId: supplier.usedUpLedgerId ?? '',
			registration: supplier.msme === undefined ? '' : supplier.msme ? 'udyam' : 'none',
			udyam: supplier.msme?.udyam ?? '',
			msmeSize: supplier.msme?.size ?? '',
			msmeActivity: supplier.msme?.activity ?? '',
			agreedDays: supplier.msme?.agreedDays?.toString() ?? '',
		});
		this.asked.set(supplier.msme !== undefined);
		this.loaded = supplier;
		void this.onRechargeChange();
		this.onGstinInput(supplier.gstin ?? '');
		this.placeRules();
	}

	/** H1: outside India, a supplier has no GSTIN or State and its bills carry no GST from it. */
	isAbroad(): boolean {
		return this.form.controls.where.value !== IN_INDIA;
	}

	/** Where they are changed: abroad means unregistered with no GSTIN, and a postal code of the country's shape. */
	onWhereChange(): void {
		if (this.isAbroad()) {
			this.form.controls.kind.setValue('unregistered');
			this.onGstinInput('');
		}
		this.placeRules();
	}

	private placeRules(): void {
		const { pin } = this.form.controls;
		pin.setValidators(this.isAbroad() ? POSTAL_CODE_ABROAD : PIN_IN_INDIA);
		pin.updateValueAndValidity({ emitEvent: false });
	}

	onGstinInput(raw: string): void {
		const gstin = cleanGstin(raw);
		this.gstinValue.set(gstin);
		this.check.set(null);
		this.serverErrors.update(({ gstin: _gstin, ...rest }) => rest);
		this.unlockFromGstin(gstin);
		this.gstinTyped.next(gstin);
	}

	/** A good GSTIN sets State and PAN and locks them; anything else unlocks them again. */
	private applyCheck(result: SupplierGstinCheck | 'failed' | null): void {
		this.check.set(result);
		const verdict = this.verdict();
		const { stateCode, pan } = this.form.controls;
		if (verdict.kind === 'ok' || verdict.kind === 'taken') {
			const code = verdict.kind === 'ok' ? verdict.stateCode : this.gstinValue().slice(0, 2);
			stateCode.setValue(code);
			pan.setValue(verdict.kind === 'ok' ? verdict.pan : this.gstinValue().slice(2, 12));
			stateCode.disable({ emitEvent: false });
			pan.disable({ emitEvent: false });
		}
	}

	private unlockFromGstin(gstin: string): void {
		if (gstin.length === 15) return;
		this.form.controls.stateCode.enable({ emitEvent: false });
		this.form.controls.pan.enable({ emitEvent: false });
	}

	/** Save is off while the GSTIN is wrong, checking, already used, or needed and missing. */
	readonly gstinBlocks = computed(() => {
		const verdict = this.verdict();
		return (
			verdict.kind === 'problem' ||
			verdict.kind === 'taken' ||
			verdict.kind === 'checking' ||
			verdict.kind === 'typing'
		);
	});

	gstinRequired(): boolean {
		return !this.isAbroad() && this.form.controls.kind.value !== 'unregistered';
	}

	/** What a registered supplier's certificate says, once all of it is filled in rightly; null until then. */
	private registered(): SupplierMsme | null {
		const { udyam, msmeSize, msmeActivity, agreedDays } = this.form.getRawValue();
		const number = udyam.trim().toUpperCase();
		if (!UDYAM.test(number) || !msmeSize || !msmeActivity) return null;
		return {
			udyam: number,
			size: msmeSize as SupplierMsme['size'],
			activity: msmeActivity as SupplierMsme['activity'],
			agreedDays: agreedDays ? Number(agreedDays) : null,
		};
	}

	/** The number typed is not in the certificate's shape. */
	udyamWrong(): boolean {
		const typed = this.form.controls.udyam.value.trim();
		return !!typed && !UDYAM.test(typed.toUpperCase());
	}

	/** Their answer: left out while nobody has asked, null for a supplier with no registration. */
	private msme(): Pick<SupplierWrite, 'msme'> {
		const answer = this.form.controls.registration.value;
		if (this.isAbroad() || !answer) return {};
		return { msme: answer === 'udyam' ? this.registered() : null };
	}

	canSave(): boolean {
		if (this.opened.waiting() || this.saving() || this.gstinBlocks()) return false;
		if (this.gstinRequired() && !this.gstinValue()) return false;
		if (this.isAbroad() && !this.form.controls.currency.value) return false;
		const { rechargeStyle, usedUpLedgerId } = this.form.controls;
		if (rechargeStyle.value === 'prepaid' && !usedUpLedgerId.value) return false;
		if (!this.isAbroad() && this.form.controls.registration.value === 'udyam' && !this.registered()) return false;
		return this.form.valid || this.form.disabled;
	}

	body(): SupplierWrite {
		const value = this.form.getRawValue();
		const text = (input: string) => input.trim() || null;
		const abroad = this.isAbroad() ? { countryCode: value.where, currency: value.currency } : null;
		const gstin = abroad ? null : this.gstinValue() || null;
		return {
			legalName: value.legalName.trim(),
			shortName: value.shortName.trim(),
			kind: abroad ? 'unregistered' : value.kind,
			gstin,
			pan: gstin ? gstin.slice(2, 12) : text(value.pan.toUpperCase()),
			stateCode: abroad ? OUTSIDE_INDIA_STATE : gstin ? gstin.slice(0, 2) : value.stateCode,
			address: { line: value.line.trim(), city: value.city.trim(), pin: value.pin.trim() },
			abroad,
			contactName: text(value.contactName),
			phone: text(value.phone),
			email: text(value.email),
			paymentTermsDays: Number(value.paymentTermsDays),
			usesItemCodes: value.usesItemCodes,
			deliversParcels: value.deliversParcels,
			notes: text(value.notes),
			active: value.active,
			rechargeStyle:
				value.rechargeStyle === 'advance' || value.rechargeStyle === 'prepaid' ? value.rechargeStyle : null,
			// canSave() holds: a prepaid supplier always names its ledger.
			usedUpLedgerId: value.rechargeStyle === 'prepaid' ? value.usedUpLedgerId : null,
			...this.msme(),
		};
	}

	/** H3: the ledgers are read once, when "billed at each recharge" is chosen. */
	async onRechargeChange(): Promise<void> {
		if (this.form.controls.rechargeStyle.value !== 'prepaid' || this.expenseLedgers().length) return;
		const form = await firstValueFrom(this.bills.form()).catch(() => null);
		this.ledgersUnread.set(!form);
		this.expenseLedgers.set(form?.ledgers ?? []);
	}

	async save(): Promise<void> {
		this.form.markAllAsTouched();
		if (!this.canSave()) return;
		this.saving.set(true);
		this.serverErrors.set({});
		try {
			const [id, body, before] = [this.id(), this.body(), this.loaded];
			const done =
				id && before
					? await this.changes.save(
							{
								subject: { kind: 'supplier', id },
								was: this.partsOf(before),
								is: this.partsOf(body),
								stateCode: body.stateCode,
							},
							(change) =>
								firstValueFrom(
									this.gateway.saveSupplier(id, {
										...body,
										revision: before.revision ?? 0,
										...(change ? { change } : {}),
									}),
								),
						)
					: { saved: await firstValueFrom(this.gateway.saveSupplier(id, body)), change: null };
			// The window was left: the form stands as it was typed.
			if (!done) return;
			const { saved, change } = done;
			void this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.suppliers });
			this.notifier.showSuccess(this.transloco.translate(this.id() ? 'supplier_updated' : 'supplier_created'));
			await this.sendAgain(change?.sendAgain ?? [], saved.email);
			void this.router.navigate(['/suppliers', saved.id]);
		} catch (error) {
			const errors: Record<string, string> = {};
			for (const issue of apiIssues(error)) {
				const field = issue.code.startsWith('gstin') ? 'gstin' : (issue.target ?? issue.code);
				errors[field] = issueRefusal(issue, this.transloco);
			}
			this.serverErrors.set(errors);
			this.notifier.showError(purchaseRefusal(error, this.transloco));
		} finally {
			this.saving.set(false);
		}
	}

	/** Orders ticked to go out again with the new details: each in the window every order is sent from, one after the other. */
	private async sendAgain(ids: readonly string[], email: string | null): Promise<void> {
		for (const id of ids) {
			const order = await firstValueFrom(this.gateway.order(id)).catch((error: unknown) => {
				// The supplier is saved all the same, and the order can be sent from its own page.
				this.notifier.showError(purchaseRefusal(error, this.transloco));
				return null;
			});
			if (order) await askToSend(this.modals, order, email);
		}
		if (ids.length) void this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.orders });
	}

	/** What papers carry of a supplier. */
	private partsOf(supplier: Pick<Supplier | SupplierWrite, 'legalName' | 'gstin' | 'pan' | 'stateCode' | 'address'>) {
		const { line, city, pin } = supplier.address;
		return {
			name: supplier.legalName,
			gstin: supplier.gstin,
			pan: supplier.pan,
			address: `${line}, ${city} ${pin}`,
			state: this.states().find(({ code }) => code === supplier.stateCode)?.name ?? supplier.stateCode,
		};
	}

	cancel(): void {
		const id = this.id();
		void this.router.navigate(id && this.loaded ? ['/suppliers', id] : ['/suppliers']);
	}
}
