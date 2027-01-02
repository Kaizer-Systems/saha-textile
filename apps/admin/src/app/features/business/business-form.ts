import { NgTemplateOutlet } from '@angular/common';
import {
	Component,
	DestroyRef,
	computed,
	effect,
	inject,
	input,
	output,
	signal,
	untracked,
	viewChildren,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormArray, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import {
	type Observable,
	Subject,
	catchError,
	debounceTime,
	distinctUntilChanged,
	firstValueFrom,
	map,
	of,
	switchMap,
	tap,
} from 'rxjs';

import { refusalCode } from '@core/accounts/books-refusal';
import { SETUP_PAGES, pageProblem } from '@core/accounts/page-refusals';
import {
	BUSINESSES_KEY,
	BusinessesGateway,
	injectSetOffSwitchQuery,
	injectZoneChoicesQuery,
} from '@core/business/businesses.gateway';
import { orderProblem } from '@core/orders/order-refusal';
import { apiIssues } from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { injectShopDetailsQuery } from '@core/purchasing/stock.gateway';
import { staleSave } from '@core/shipping/shipping.gateway';
import { AuthStore } from '@core/state/auth.store';
import { OpenedRecord } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import {
	CustomerAddressPopup,
	addressCardLine,
	phoneTextOf,
	postalLabelKeyOf,
	type CustomerAddressRow,
} from '@features/customer/form-customer/customer-address-popup';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { OrderSending } from '@features/purchasing/purchase-order/order-sending';
import { askConfirm, askReason } from '@features/purchasing/shared/popups';
import { cleanGstin, gstinVerdict } from '@features/purchasing/supplier/supplier-form';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DetailChanges } from '@shared/components/detail-change/detail-changes';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';
import { translatedOptions } from '@shared/ui/select/translated-options';
import { type AddressCardLine, refusedOnLine, type RefusedBox, refusedRows } from '@shared/util/address-refusal';
import { refusedParts } from '@shared/util/said-refusals';

import { setOffProblem } from './business-setoff-words';

import type {
	SavedAddressWrite,
	SetOffSetting,
	Business,
	BusinessStanding,
	BusinessCreate,
	BusinessType,
	BusinessWrite,
	SupplierAbroad,
	SupplierGstinCheck,
	SupplierKind,
} from '@saha-textile/contracts';

export const BUSINESS_TYPES: readonly BusinessType[] = [
	'proprietorship',
	'partnership',
	'llp',
	'privateLimited',
	'publicLimited',
	'huf',
	'trustOrSociety',
	'government',
	'other',
];
const RETAIL_ZONE = 'zone_retail';

/** A delivery address typed before the business exists: what is saved, and a name of its own while the form is open. */
interface DraftAddress {
	readonly id: string;
	readonly body: SavedAddressWrite;
}

/**
 * Add or edit a business (bz02): the supplier form's fields and GSTIN check, plus the customer side
 * (credit limit, credit days, zone and standing) and contacts, the accounts contact getting payment
 * links and statements. Zone and credit save only for staff with their permissions; a standing
 * change asks for a reason. Save sends everything the form holds in one request, saved whole or not at all.
 *
 * The same form adds a business in a pop-up (`inPopup`, `BusinessFormPopup`; owner, 23 Dec 2026: "add a business is
 * allowed as a popup ... without leaving the order screen"): without the page around it, Save hands the new business
 * to the screen that opened it (`saved`) and Cancel closes it (`cancelled`), instead of going to its page.
 */
@Component({
	selector: 'app-business-form',
	templateUrl: './business-form.html',
	imports: [
		DateBox,
		NumberDirective,
		FormFields,
		HasPermissionDirective,
		NgTemplateOutlet,
		PageWrapper,
		ReactiveFormsModule,
		RouterModule,
		TranslocoModule,
		TitleCaseDirective,
		ReadFailed,
		RecordMissing,
		Select2,
		Select2OptionDirective,
	],
})
export class BusinessForm {
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly gateway = inject(BusinessesGateway);
	private readonly purchasing = inject(PurchasingGateway);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	private readonly destroyRef = inject(DestroyRef);
	private readonly modals = inject(NgbModal);
	private readonly changes = inject(DetailChanges);
	private readonly sending = inject(OrderSending);
	private readonly auth = inject(AuthStore);

	readonly id = signal<string | null>(this.route.snapshot.paramMap.get('id'));
	/** The form in a pop-up (Create order, the counter): no page around it, and it never leaves the screen. */
	readonly inPopup = input(false);
	/** In a pop-up: the business just saved. */
	readonly saved = output<Business>();
	/** In a pop-up: Cancel. */
	readonly cancelled = output<void>();
	readonly typeOptions = translatedOptions(() =>
		BUSINESS_TYPES.map((value) => ({ value, key: `biz_type_${value}` })),
	);
	readonly kindOptions = translatedOptions(() =>
		(['regular', 'composition', 'unregistered'] as const).map((value) => ({
			value,
			key: `supplier_kind_${value}_long`,
		})),
	);
	readonly standingOptions = translatedOptions(() =>
		(['active', 'creditOnHold', 'blocked'] as const).map((value) => ({ value, key: `ord_standing_${value}` })),
	);
	readonly states = toSignal(this.purchasing.states(), {
		initialValue: [] as Array<{ code: string; name: string }>,
	});
	/** MC-05: the company's home State (the shop GSTIN's) a new business starts in; none until that is saved. */
	private readonly shop = injectShopDetailsQuery(() => this.auth.permissions().includes('setting.index'));
	readonly mayAssignZone = computed(() => this.auth.permissions().includes('business.assign'));
	/** As the API saves them: with `business.credit` (`business.approve` lets one order over the limit, nothing more). */
	readonly maySetCredit = computed(() => this.auth.permissions().includes('business.credit'));
	readonly maySetStanding = computed(() => this.auth.permissions().includes('business.hold'));
	readonly zones = injectZoneChoicesQuery(() => this.mayAssignZone());
	readonly zoneRows = computed(() =>
		[...(this.zones.data() ?? [])].sort((a, b) => (a.system ? -1 : b.system ? 1 : a.name.localeCompare(b.name))),
	);

	/**
	 * Brief 26 revision 10, H1: a supplier outside India, as the supplier form set it. This form has no field of its
	 * own for it, so it keeps it and shows where the business is in words.
	 */
	readonly abroad = signal<{ value: SupplierAbroad; place: string } | null>(null);

	private readonly fb = inject(FormBuilder).nonNullable;
	readonly form = this.fb.group({
		legalName: ['', [Validators.required, Validators.maxLength(200)]],
		tradeName: ['', Validators.maxLength(80)],
		businessType: ['privateLimited' as BusinessType, Validators.required],
		kind: ['regular' as SupplierKind, Validators.required],
		gstin: [''],
		pan: [''],
		stateCode: ['', Validators.required],
		line: ['', [Validators.required, Validators.maxLength(300)]],
		city: ['', Validators.maxLength(80)],
		pin: ['', [Validators.required, Validators.pattern(/^\d{6}$/)]],
		contacts: this.fb.array([this.contactGroup()]),
		buysFromUs: [true],
		creditLimitINR: [0, [Validators.min(0), Validators.max(100_000_000)]],
		creditDays: [30, [Validators.min(0), Validators.max(365)]],
		zoneId: [RETAIL_ZONE],
		standing: ['active' as BusinessStanding],
		sellsToUs: [false],
		paymentTermsDays: [30, [Validators.min(0), Validators.max(365)]],
		usesItemCodes: [false],
		notes: ['', Validators.maxLength(1000)],
		active: [true],
	});

	/**
	 * What the State and zone lists show. Their rows are read from the API, and a theme dropdown bound to the form
	 * itself empties a value whose row hasn't come yet, so they show the form's value and change it when one is picked.
	 */
	readonly stateCode = toSignal(this.form.controls.stateCode.valueChanges, { initialValue: '' });
	readonly zoneId = toSignal(this.form.controls.zoneId.valueChanges, { initialValue: RETAIL_ZONE });

	readonly gstinValue = signal('');
	readonly check = signal<SupplierGstinCheck | 'failed' | null>(null);
	readonly verdict = computed(() => gstinVerdict(this.gstinValue(), this.check()));
	readonly stateName = computed(() => {
		const verdict = this.verdict();
		if (verdict.kind !== 'ok') return '';
		return this.states().find((state) => state.code === verdict.stateCode)?.name ?? verdict.stateCode;
	});
	/** Why each box was refused, by where the save keeps it (`customer.zoneId`), until something on the form is changed. */
	readonly serverErrors = signal<Record<string, string>>({});
	/** The refused boxes of each delivery address typed with a new business, by its card. */
	private readonly refusedAddresses = signal<Record<string, RefusedBox[]>>({});
	readonly saving = signal(false);
	private readonly gstinTyped = new Subject<string>();
	private loaded: Business | null = null;
	/** The business in the address: nothing is saved before it is read. */
	readonly opened = new OpenedRecord();

	get contacts(): FormArray {
		return this.form.controls.contacts;
	}

	private contactGroup(contact?: Business['contacts'][number]) {
		return this.fb.group({
			id: [contact?.id ?? ''],
			name: [contact?.name ?? '', Validators.maxLength(120)],
			email: [contact?.email ?? '', [Validators.email, Validators.maxLength(200)]],
			callingCode: [contact?.mobile?.countryCallingCode ?? '91'],
			mobile: [contact?.mobile?.number ?? '', Validators.maxLength(20)],
			isAccounts: [contact?.isAccounts ?? true],
		});
	}

	constructor() {
		this.gstinTyped
			.pipe(
				map(cleanGstin),
				debounceTime(300),
				distinctUntilChanged(),
				switchMap((gstin) =>
					gstin.length < 15
						? of(null)
						: this.purchasing.checkGstin(gstin, this.id()).pipe(catchError(() => of('failed' as const))),
				),
				takeUntilDestroyed(this.destroyRef),
			)
			.subscribe((result) => this.applyCheck(result));
		// MC-05: a new business starts in the company's home State, never a State of its own; empty until one is known.
		effect(() => {
			const home = this.shop.data()?.homeStateCode;
			const { stateCode } = this.form.controls;
			if (home && !this.id() && !stateCode.value) stateCode.setValue(home);
		});
		// The standing is greyed for who may not change it, by its control: a control opens its box again when the box is
		// greyed in the template. The zone's list isn't bound to its control, so its template greys it.
		effect(() => {
			const { standing } = this.form.controls;
			standing[this.maySetStanding() ? 'enable' : 'disable']({ emitEvent: false });
		});
		const changed = () => {
			this.serverErrors.set({});
			this.refusedAddresses.set({});
		};
		this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(changed);
		effect(() => {
			this.setOffSetting();
			this.draftAddresses();
			untracked(changed);
		});
		void this.load();
	}

	async load(): Promise<void> {
		const id = this.id();
		if (!id) return;
		const read = this.gateway
			.get(id)
			.pipe(tap({ error: (error) => this.notifier.showError(pageProblem(error, this.transloco, SETUP_PAGES)) }));
		const business = await firstValueFrom(this.opened.read(read), { defaultValue: null });
		if (business) this.fill(business);
	}

	private fill(business: Business): void {
		const customer = business.roles.customer;
		this.abroad.set(business.abroad ? { value: business.abroad, place: business.stateName } : null);
		// Abroad, the postal code is the country's own, not a six-digit PIN.
		this.form.controls.pin.setValidators(
			business.abroad
				? [Validators.pattern(/^[A-Za-z0-9 -]{0,12}$/)]
				: [Validators.required, Validators.pattern(/^\d{6}$/)],
		);
		this.contacts.clear();
		for (const contact of business.contacts) this.contacts.push(this.contactGroup(contact));
		if (!business.contacts.length) this.contacts.push(this.contactGroup());
		this.form.patchValue({
			legalName: business.legalName,
			tradeName: business.tradeName,
			businessType: business.businessType,
			gstin: business.gstin ?? '',
			pan: business.pan ?? '',
			stateCode: business.stateCode,
			line: business.registeredAddress.line,
			city: business.registeredAddress.city,
			pin: business.registeredAddress.pin,
			buysFromUs: !!customer,
			creditLimitINR: customer?.creditLimitINR ?? 0,
			creditDays: customer?.creditDays ?? 30,
			zoneId: customer?.zoneId ?? RETAIL_ZONE,
			standing: customer?.standing ?? 'active',
			sellsToUs: business.roles.supplier,
			notes: business.notes ?? '',
			active: business.active,
		});
		// The GST kind and the supplier's own fields come with the business itself. A record saved before they were
		// kept has none: the form's own starting values show, and saving writes what the person confirms.
		if (business.kind) this.form.patchValue({ kind: business.kind });
		if (business.supplier)
			this.form.patchValue({
				paymentTermsDays: business.supplier.paymentTermsDays,
				usesItemCodes: business.supplier.usesItemCodes,
			});
		this.loaded = business;
		const setOff = business.setOff;
		this.setOffMode.set(setOff.mode);
		this.setOffKept.set(setOff.mode === 'agreement');
		if (setOff.mode === 'agreement') {
			this.setOffDays.set(setOff);
			this.setOffReference.set(setOff.reference);
			this.setOffSignedOn.set(setOff.signedOn);
			this.setOffValidUntil.set(setOff.validUntil ?? '');
			this.setOffCopy.set({ assetId: setOff.mediaId, name: setOff.reference });
		}
		this.addresses.set(business.addresses as unknown as CustomerAddressRow[]);
		this.onGstinInput(business.gstin ?? '');
	}

	/* ------------------------------------------------------------------ set-off (so01) */

	readonly setOffModes = ['never', 'agreement'] as const;
	/** Settings › Features: an agreement can be saved only while the company's set-off switch is on. */
	private readonly setOffSwitch = injectSetOffSwitchQuery(() => this.auth.permissions().includes('business.settle'));
	readonly setOffOn = computed(() => this.setOffSwitch.data()?.on === true);
	/** The business has an agreement from when the switch was on: it shows, and can still be turned off. */
	readonly setOffKept = signal(false);
	readonly setOffMode = signal<'never' | 'agreement'>('never');
	readonly setOffReference = signal('');
	readonly setOffSignedOn = signal('');
	readonly setOffValidUntil = signal('');
	readonly setOffCopy = signal<{ assetId: string; name: string } | null>(null);
	/** The agreement's days as saved: they may stay, the last one only while the day it was signed does too. */
	readonly setOffDays = signal<{ signedOn: string; validUntil: string | null } | null>(null);
	readonly setOffEndSaved = computed(() => {
		const saved = this.setOffDays();
		return saved?.signedOn === this.setOffSignedOn() ? saved.validUntil : null;
	});
	private readonly dateBoxes = viewChildren(DateBox);
	/** What the agreement still lacks. Each part says so under its box once Save was pressed. */
	readonly setOffLacks = computed(() => ({
		reference: !this.setOffReference().trim(),
		signedOn: !this.setOffSignedOn(),
		copy: !this.setOffCopy(),
	}));
	readonly setOffTried = signal(false);
	/** Whether the form shows the setting: with both sides on, for whoever may record a set-off. */
	private setOffAsked(): boolean {
		const { buysFromUs, sellsToUs } = this.form.getRawValue();
		return buysFromUs && sellsToUs && this.auth.permissions().includes('business.settle');
	}

	/** The setting as it is picked, or null while an agreement is missing a part. */
	setOffSetting(): SetOffSetting | null {
		if (this.setOffMode() === 'never') return { mode: 'never' };
		const copy = this.setOffCopy();
		if (!this.setOffReference().trim() || !this.setOffSignedOn() || !copy) return null;
		return {
			mode: 'agreement',
			reference: this.setOffReference().trim(),
			signedOn: this.setOffSignedOn(),
			validUntil: this.setOffValidUntil() || null,
			mediaId: copy.assetId,
		};
	}

	/** Whether the set-off section was changed from what is saved. */
	private setOffChanged(next: SetOffSetting): boolean {
		return JSON.stringify(next) !== JSON.stringify(this.loaded?.setOff ?? { mode: 'never' });
	}

	async pickSetOffCopy(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'biz_choose_signed_copy',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.[0]) this.setOffCopy.set({ assetId: picked[0].assetId, name: picked[0].name });
	}

	/* ------------------------------------------------------------------ delivery addresses (bz02) */

	/** Saved delivery addresses; on a business not saved yet, the typed ones wait for the save. */
	readonly addresses = signal<CustomerAddressRow[]>([]);
	readonly draftAddresses = signal<DraftAddress[]>([]);
	readonly addressRows = computed<CustomerAddressRow[]>(() =>
		this.id()
			? this.addresses()
			: this.draftAddresses().map(({ id, body }) => ({ ...body, id, country: body.countryCode }) as never),
	);

	addressLine(row: CustomerAddressRow): string {
		return addressCardLine(row, this.transloco.getActiveLang());
	}

	postalLabelKey(row: CustomerAddressRow): string {
		return postalLabelKeyOf(row);
	}

	phoneText(row: CustomerAddressRow): string {
		return phoneTextOf(row);
	}

	/** Why the address's card was refused, at each of its lines. */
	refusedOn(row: CustomerAddressRow, line: AddressCardLine): string[] {
		return refusedOnLine(this.refusedAddresses()[row.id] ?? [], line, row, this.transloco);
	}

	/** Add a delivery address (bz02): the shared address popup, with the country rules. */
	async openAddress(row: CustomerAddressRow | null = null): Promise<void> {
		const id = this.id();
		// Nothing is saved before the business is read.
		if (id && !this.loaded) return;
		const popup = this.modals.open(CustomerAddressPopup, {
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
			ariaLabelledBy: 'customer_address_popup_title',
		});
		(popup.componentInstance as CustomerAddressPopup).start({
			customerId: null,
			customerName: this.form.controls.tradeName.value || this.form.controls.legalName.value,
			...(row ? { row } : {}),
			firstAddress: !this.addressRows().length,
			refused: row ? this.refusedAddresses()[row.id] : [],
			// Saved from the window itself, which stays open with what was typed when the save is refused.
			...(id
				? {
						own: {
							save: (address: SavedAddressWrite) =>
								this.keepAddress((revision) =>
									row
										? this.gateway.replaceAddress(id, row.id, { ...address, revision })
										: this.gateway.addAddress(id, { ...address, revision }),
								),
							said: (error: unknown) => this.addressProblem(error),
						},
					}
				: {}),
		});
		const body = (await popup.result.catch(() => null)) as SavedAddressWrite | null;
		if (!body) return;
		if (!id) {
			const typed: DraftAddress = { id: row?.id ?? `draft_${crypto.randomUUID()}`, body };
			this.draftAddresses.update((rows) => {
				const next = row
					? rows.map((existing) => (existing.id === typed.id ? typed : existing))
					: [...rows, typed];
				return body.isDefault
					? next.map(({ id: at, body: own }) => ({ id: at, body: { ...own, isDefault: at === typed.id } }))
					: next;
			});
			return;
		}
		this.notifier.showSuccess(this.transloco.translate('cust_address_saved'));
	}

	/**
	 * An address saved, or taken off, on the business as this form opened it; refused when somebody saved it since. The
	 * form goes on from its own save, never from a newer one: Save would write that one's old details back.
	 */
	private async keepAddress(send: (revision: number) => Observable<Business>): Promise<void> {
		const held = this.loaded as Business;
		const saved = await firstValueFrom(send(held.revision));
		this.addresses.set(saved.addresses as unknown as CustomerAddressRow[]);
		this.loaded = { ...held, revision: held.revision + 1 };
	}

	private addressProblem(error: unknown): string {
		return staleSave(error)
			? this.transloco.translate('ship_err_stale_revision')
			: orderProblem(error, this.transloco);
	}

	async removeAddress(row: CustomerAddressRow): Promise<void> {
		const id = this.id();
		if (!id) {
			this.draftAddresses.update((rows) => rows.filter((existing) => existing.id !== row.id));
			return;
		}
		const yes = await askConfirm(this.modals, {
			icon: 'ri-delete-bin-line',
			title: 'delete_address',
			body: 'biz_remove_address_body',
			params: { label: row.label ?? '' },
			yes: 'delete_address',
			danger: true,
		});
		if (!yes) return;
		try {
			await this.keepAddress((revision) => this.gateway.removeAddress(id, row.id, revision));
		} catch (error) {
			this.notifier.showError(this.addressProblem(error));
		}
	}

	addContact(): void {
		this.contacts.push(this.contactGroup());
		this.contacts.at(this.contacts.length - 1).patchValue({ isAccounts: false });
	}

	removeContact(index: number): void {
		this.contacts.removeAt(index);
	}

	pick(field: 'stateCode' | 'zoneId', value: string): void {
		this.form.controls[field].setValue(value);
	}

	/** One accounts contact: choosing one clears the others. */
	setAccounts(index: number): void {
		this.contacts.controls.forEach((group, at) => group.patchValue({ isAccounts: at === index }));
	}

	onGstinInput(raw: string): void {
		const gstin = cleanGstin(raw);
		this.gstinValue.set(gstin);
		this.check.set(null);
		this.serverErrors.update(({ gstin: _gstin, ...rest }) => rest);
		if (gstin.length !== 15) {
			this.form.controls.stateCode.enable({ emitEvent: false });
			this.form.controls.pan.enable({ emitEvent: false });
		}
		this.gstinTyped.next(gstin);
	}

	/** A good GSTIN sets State and PAN and locks them, as on the supplier form. */
	private applyCheck(result: SupplierGstinCheck | 'failed' | null): void {
		this.check.set(result);
		const verdict = this.verdict();
		// The same record (a supplier that now also buys from us) is not "already saved".
		if (verdict.kind === 'ok' || (verdict.kind === 'taken' && verdict.id === this.id())) {
			const gstin = this.gstinValue();
			this.form.controls.stateCode.setValue(gstin.slice(0, 2));
			this.form.controls.pan.setValue(gstin.slice(2, 12));
			this.form.controls.stateCode.disable({ emitEvent: false });
			this.form.controls.pan.disable({ emitEvent: false });
		}
	}

	readonly gstinBlocks = computed(() => {
		const verdict = this.verdict();
		return (
			verdict.kind === 'problem' ||
			(verdict.kind === 'taken' && verdict.id !== this.id()) ||
			verdict.kind === 'checking' ||
			verdict.kind === 'typing'
		);
	});

	gstinRequired(): boolean {
		return this.form.controls.kind.value !== 'unregistered';
	}

	canSave(): boolean {
		const value = this.form.getRawValue();
		if (this.opened.waiting() || this.saving() || this.gstinBlocks()) return false;
		if (this.gstinRequired() && !this.gstinValue()) return false;
		if (!value.buysFromUs && !value.sellsToUs) return false;
		if (this.dateBoxes().some((box) => box.invalid())) return false;
		return this.form.valid || this.form.disabled;
	}

	body(): BusinessWrite {
		const value = this.form.getRawValue();
		const text = (input: string) => input.trim() || null;
		const gstin = this.gstinValue() || null;
		return {
			legalName: value.legalName.trim(),
			tradeName: value.tradeName.trim(),
			businessType: value.businessType,
			kind: value.kind,
			gstin,
			pan: gstin ? gstin.slice(2, 12) : text(value.pan.toUpperCase()),
			stateCode: gstin ? gstin.slice(0, 2) : value.stateCode,
			registeredAddress: { line: value.line.trim(), city: value.city.trim(), pin: value.pin.trim() },
			abroad: this.abroad()?.value ?? null,
			contacts: value.contacts
				.filter((contact) => contact.name.trim())
				.map((contact) => ({
					...(contact.id ? { id: contact.id } : {}),
					name: contact.name.trim(),
					role: '',
					email: text(contact.email),
					mobile: contact.mobile.replace(/\D/g, '')
						? { countryCallingCode: contact.callingCode.replace(/\D/g, '') || '91', number: contact.mobile }
						: null,
					isAccounts: contact.isAccounts,
				})),
			sellsToUs: value.sellsToUs,
			customer: value.buysFromUs
				? {
						zoneId: value.zoneId || RETAIL_ZONE,
						creditLimitINR: Number(value.creditLimitINR) || 0,
						creditDays: Number(value.creditDays) || 0,
					}
				: null,
			supplier: value.sellsToUs
				? { paymentTermsDays: Number(value.paymentTermsDays) || 0, usesItemCodes: value.usesItemCodes }
				: null,
			notes: text(value.notes),
			active: value.active,
			...(this.loaded ? { revision: this.loaded.revision } : {}),
		};
	}

	async save(): Promise<void> {
		this.form.markAllAsTouched();
		if (!this.canSave()) return;
		const setOff = this.setOffAsked() ? this.setOffSetting() : undefined;
		this.setOffTried.set(setOff === null);
		if (setOff === null) return;
		const newSetOff = setOff && this.setOffChanged(setOff) ? setOff : null;
		const standing = this.form.controls.standing.value;
		const before = this.loaded?.roles.customer?.standing ?? 'active';
		let reason: string | null = null;
		if (this.maySetStanding() && this.form.controls.buysFromUs.value && standing !== before) {
			const answer = await askReason(this.modals, {
				title: 'biz_standing_change',
				body: 'biz_standing_change_body',
				params: { standing: this.transloco.translate(`ord_standing_${standing}`) },
				label: 'biz_reason',
				confirm: 'biz_save_business',
				act: async (typed) => typed,
			});
			if (typeof answer !== 'string') return;
			reason = answer;
		}
		this.saving.set(true);
		this.serverErrors.set({});
		try {
			const [id, held] = [this.id(), this.loaded];
			const body = {
				...this.body(),
				...(reason ? { standing: { standing, reason } } : {}),
				...(newSetOff ? { setOff: newSetOff } : {}),
			};
			const done =
				id && held
					? await this.changes.save(
							{
								subject: { kind: 'business', id },
								was: this.partsOf(held),
								is: this.partsOf(body),
								stateCode: body.stateCode,
								registered: !!body.gstin,
							},
							(change) =>
								firstValueFrom(this.gateway.save(id, { ...body, ...(change ? { change } : {}) })),
						)
					: { saved: await firstValueFrom(this.gateway.create(this.withAddresses(body))), change: null };
			// The window was left: the form stands as it was typed.
			if (!done) return;
			const { saved, change } = done;
			void this.queryClient.invalidateQueries({ queryKey: [...BUSINESSES_KEY] });
			void this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.suppliers });
			this.notifier.showSuccess(this.transloco.translate(this.id() ? 'biz_updated' : 'biz_created'));
			await this.sending.again(change?.sendAgain ?? []);
			if (this.inPopup()) this.saved.emit(saved);
			else void this.router.navigate(['/businesses', saved.id]);
		} catch (error) {
			this.refused(error);
		} finally {
			this.saving.set(false);
		}
	}

	/** A new business goes with the delivery addresses typed on its form (bz02). */
	private withAddresses(body: BusinessWrite): BusinessCreate {
		const addresses = this.draftAddresses().map((address) => address.body);
		return addresses.length ? { ...body, addresses } : body;
	}

	/** Says why nothing was saved: in the notice, and at each box or address's card the refusal names. */
	private refused(error: unknown): void {
		const addresses = refusedRows(error, this.draftAddresses());
		if (addresses) {
			this.refusedAddresses.set(addresses);
			this.notifier.showError(this.transloco.translate('cust_address_not_saved'));
			return;
		}
		// A refusal of the set-off setting has words of its own.
		const said = (one: unknown) =>
			refusalCode(one).startsWith('setoff_')
				? setOffProblem(this.transloco, one)
				: pageProblem(one, this.transloco, SETUP_PAGES);
		const issues = apiIssues(error);
		const errors: Record<string, string> = {};
		for (const [at, { path, code }] of refusedParts(error).entries()) {
			const box = code.startsWith('gstin') ? 'gstin' : path.join('.');
			errors[box] ??= said({ error: { issues: [{ ...issues[at], path }] } });
		}
		this.serverErrors.set(errors);
		this.notifier.showError(said(error));
	}

	/** What papers carry of a business. */
	private partsOf(
		business: Pick<Business | BusinessWrite, 'legalName' | 'gstin' | 'pan' | 'stateCode' | 'registeredAddress'>,
	) {
		const { line, city, pin } = business.registeredAddress;
		return {
			name: business.legalName,
			gstin: business.gstin,
			pan: business.pan,
			address: `${line}, ${city} ${pin}`,
			state: this.states().find(({ code }) => code === business.stateCode)?.name ?? business.stateCode,
		};
	}

	cancel(): void {
		if (this.inPopup()) {
			this.cancelled.emit();
			return;
		}
		const id = this.id();
		void this.router.navigate(id && this.loaded ? ['/businesses', id] : ['/businesses']);
	}
}
