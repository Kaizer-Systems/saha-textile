import { AsyncPipe, isPlatformBrowser } from '@angular/common';
import { HttpContext } from '@angular/common/http';
import {
	Component,
	Injector,
	PLATFORM_ID,
	afterNextRender,
	computed,
	effect,
	inject,
	input,
	signal,
	TemplateRef,
	untracked,
	viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import {
	AbstractControl,
	FormArray,
	FormBuilder,
	FormControl,
	FormGroup,
	ReactiveFormsModule,
	ValidationErrors,
	Validators,
} from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { finishedSigningUp } from '@saha-textile/core-domain/access';
import { phoneCodesFor, splitPhone as readPhone } from '@saha-textile/core-domain/countries';
import { injectMutation, injectQueryClient } from '@tanstack/angular-query-experimental';
import { Select2Data, Select2, Select2UpdateEvent } from 'ng-select2-component';
import { Observable, lastValueFrom } from 'rxjs';

import {
	AdminCustomersGateway,
	type AdminCustomer,
	type CreateCustomerInput,
	type CustomerAddress,
	type NotificationChannel,
} from '@core/admin-customers/admin-customers.gateway';
import { injectCountryList } from '@core/geo/geo.gateway';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { ORDER_STATUS_PILL, orderMoment } from '@core/orders/order-format';
import { escapeHtml, pill, rupees } from '@core/purchasing/purchasing-format';
import { tablePage } from '@core/purchasing/purchasing.gateway';
import { shippingProblemText, staleSave } from '@core/shipping/shipping.gateway';
import { openedByQuery } from '@core/state/opened-record';
import { Params } from '@data-access/interfaces/core.interface';
import { ITableClickedAction, ITableConfig } from '@data-access/interfaces/table.interface';
import { injectAdminCustomerOrdersQuery, injectAdminCustomerQuery } from '@data-access/queries/admin-customers.queries';
import { injectCountriesQuery } from '@data-access/queries/country.queries';
import { injectStatesQuery } from '@data-access/queries/state.queries';
import { ErrorService } from '@data-access/services/error.service';
import { NotificationService } from '@data-access/services/notification.service';
import { askChoices } from '@features/purchasing/shared/popups';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { Button } from '@shared/ui/button/button';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { DeleteModal } from '@shared/ui/modal/delete-modal/delete-modal';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';
import { translatedOptions } from '@shared/ui/select/translated-options';
import { Table } from '@shared/ui/table/table';
import { type AddressCardLine, refusedOnLine, type RefusedBox } from '@shared/util/address-refusal';
import { MadeFrom } from '@shared/util/made-from';
import { numberedCountries } from '@shared/util/numbered-countries';
import { phoneCodeOptions } from '@shared/util/phone-code-options';
import { typedPhone } from '@shared/util/typed-phone';
import { phoneDigits } from '@shared/validators/phone-digits';

import {
	addressCardLine,
	CustomerAddressPopup,
	type CustomerAddressRow,
	phoneTextOf,
	postalLabelKeyOf,
} from './customer-address-popup';
import { CustomerOffers } from './customer-offers';
import { type NewCustomerRefusal, newCustomerRefusal } from './new-customer-refusal';

import type { OrderStatus, SavedAddressWrite } from '@saha-textile/contracts';

export type CustomerTab = 'details' | 'addresses' | 'orders' | 'offers' | 'security';

/** One row of the customer's Orders tab. Values are escaped: they are drawn as HTML. */
export interface CustomerOrderRow {
	id: string;
	number: string;
	date: string;
	status: string;
	total: string;
}

function atLeastOneChannel(group: AbstractControl): ValidationErrors | null {
	const email = group.get('channelEmail')?.value;
	const sms = group.get('channelSms')?.value;
	const whatsapp = group.get('channelWhatsapp')?.value;
	return email || sms || whatsapp ? null : { channelsRequired: true };
}

function channelsMatchContact(group: AbstractControl): ValidationErrors | null {
	const email = String(group.get('email')?.value ?? '').trim();
	const phone = String(group.get('phone')?.value ?? '').trim();
	const channelEmail = !!group.get('channelEmail')?.value;
	const channelSms = !!group.get('channelSms')?.value;
	const channelWhatsapp = !!group.get('channelWhatsapp')?.value;

	if (channelEmail && !email) return { emailRequiredForChannel: true };
	if ((channelSms || channelWhatsapp) && !phone) return { phoneRequiredForChannel: true };
	return null;
}

@Component({
	selector: 'app-form-customer',
	templateUrl: './form-customer.html',
	styleUrls: ['./form-customer.scss'],
	imports: [
		HasPermissionDirective,
		ReactiveFormsModule,
		FormFields,
		ReadFailed,
		RecordMissing,
		Select2,
		Button,
		TranslocoModule,
		DeleteModal,
		AsyncPipe,
		Table,
		TitleCaseDirective,
		CustomerOffers,
	],
})
export class FormCustomer {
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly formBuilder = inject(FormBuilder);
	private readonly gateway = inject(AdminCustomersGateway);
	private readonly queryClient = injectQueryClient();
	private readonly modalService = inject(NgbModal);
	private readonly notificationService = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly errors = inject(ErrorService);
	private readonly countriesQuery = injectCountriesQuery();
	private readonly statesQuery = injectStatesQuery();
	private readonly injector = inject(Injector);

	readonly type = input<string>(undefined);

	readonly customerId = signal<string | null>(null);
	readonly customerQuery = injectAdminCustomerQuery(() => this.customerId());
	readonly opened = openedByQuery(() => this.type() === 'edit', this.customerQuery);
	/** Country id for the Add Address modal state filter. */
	private readonly modalCountryId = signal<number | null>(null);

	readonly statusOptions = translatedOptions(() => [
		{ value: 'pending', key: 'cust_status_pending' },
		{ value: 'active', key: 'active' },
		{ value: 'disabled', key: 'product_status_disabled' },
		{ value: 'locked', key: 'ur_status_locked' },
	]);

	private readonly countries = injectCountryList();
	/** The saved customer's own phone code: always in the list, also of a country we don't offer. */
	private readonly savedCode = signal('91');
	/** The phone codes of the countries we offer (Settings, Countries we don't offer). */
	readonly codes = computed(() => phoneCodeOptions(phoneCodesFor(this.countries(), [this.savedCode()])));
	readonly isBrowser: boolean;

	public form: FormGroup;
	public activationForm: FormGroup;
	public addressForm: FormGroup;
	public readonly addressForms: FormArray<FormGroup>;

	readonly AddAddressModal = viewChild<TemplateRef<string>>('addAddressModal');
	readonly DeleteModal = viewChild<DeleteModal>('deleteModal');

	private readonly draftAddresses = signal<CustomerAddress[]>([]);

	/** Brief ad04: a saved customer's page is in tabs; a new customer is one page. */
	readonly tab = signal<CustomerTab>('details');
	readonly tabs = computed(() => [
		{ key: 'details' as const, label: 'cust_tab_details' },
		{ key: 'addresses' as const, label: 'cust_tab_addresses' },
		{ key: 'orders' as const, label: 'cust_tab_orders' },
		// Consent brief (23 Dec 2026): offers by email and SMS, between Orders and Login and security.
		{ key: 'offers' as const, label: 'cust_tab_offers' },
		...(this.canResendActivation() ? [{ key: 'security' as const, label: 'cust_tab_security' }] : []),
	]);
	private readonly ordersParams = signal<Params>({});
	readonly ordersQuery = injectAdminCustomerOrdersQuery(
		() => (this.type() === 'edit' && this.tab() === 'orders' ? this.customerId() : null),
		() => {
			const page = tablePage(this.ordersParams());
			return { page: page.page, pageSize: page.pageSize, ...(page.q ? { q: page.q } : {}) };
		},
	);
	readonly ordersTable = computed<ITableConfig<CustomerOrderRow>>(() => {
		const data = this.ordersQuery.data();
		return {
			columns: [
				{ title: 'ord_col_order', dataField: 'number', holds: 'number', html: true },
				{ title: 'ord_col_date', dataField: 'date', holds: 'date', html: true },
				{ title: 'ord_col_status', dataField: 'status', holds: 'pill', html: true },
				{ title: 'ord_col_total', dataField: 'total', holds: 'money', align: 'end', html: true },
			],
			data: (data?.items ?? []).map((order) => this.orderRow(order)),
			total: data?.meta.total ?? 0,
		};
	});
	/**
	 * Addresses added through the address popup before the customer is saved: kept as typed, and sent with
	 * the customer in the one save (brief ad04–ad05).
	 */
	private readonly draftWrites = new Map<string, SavedAddressWrite>();
	private syncSignature = '';
	/** Why a new customer was refused, and the addresses as they were then. */
	private readonly refusal = signal<(NewCustomerRefusal & { rows: CustomerAddress[] }) | null>(null);
	/** What is said at each box and address it names, until something on the page is changed. */
	readonly refused = computed<Pick<NewCustomerRefusal, 'at' | 'addresses'>>(() => {
		const refusal = this.refusal();
		return refusal?.rows === this.draftAddresses() ? refusal : { at: {}, addresses: {} };
	});

	readonly customer = computed(() => this.customerQuery.data() ?? null);
	/** Details is filled again only while nothing was typed there: an address saved in its tab reads the customer anew. */
	private readonly madeFrom = new MadeFrom<Record<string, unknown>>();
	readonly addresses = computed<CustomerAddress[]>(() => {
		if (this.type() === 'create') return this.draftAddresses();
		return this.customer()?.addresses ?? [];
	});
	/** A new link only for a customer who never finished signing up: nobody else's would open anything. */
	readonly canResendActivation = computed(() => {
		const customer = this.customer();
		return !!customer && customer.status !== 'deleted' && !finishedSigningUp(customer);
	});
	/** What the Status box held before Active was chosen in it. */
	private heldStatus = '';

	countries$: Observable<Select2Data> = toObservable(
		computed(() =>
			numberedCountries(this.countries(), this.countriesQuery.data() ?? []).map((country) => ({
				label: country.name,
				value: country.id,
			})),
		),
	);
	modalStates$: Observable<Select2Data> = toObservable(computed(() => this.filterStates(this.modalCountryId())));

	private readonly createMutation = injectMutation(() => ({
		// The page says a refusal itself, at the box or the address it names.
		mutationFn: ({ input }: { input: CreateCustomerInput; rows: CustomerAddress[] }) =>
			lastValueFrom(this.gateway.create(input, new HttpContext().set(QUIET_ERRORS, true))),
		onError: (error, { rows }) => {
			const said = this.errors.getClientErrorMessage(error);
			const refusal = newCustomerRefusal(error, rows, this.transloco, said);
			this.refusal.set({ ...refusal, rows });
			this.notificationService.showError(refusal.notice);
		},
		onSuccess: (customer) => {
			this.draftAddresses.set([]);
			void this.queryClient.invalidateQueries({ queryKey: ['admin-customers'] });
			void this.router.navigateByUrl(`/customer/edit/${customer.id}`);
		},
	}));

	/** That somebody saved this customer after the form was opened, in words; what was typed stays in the form. */
	readonly savedFirst = signal<string | null>(null);

	private readonly updateMutation = injectMutation(() => ({
		mutationFn: (vars: {
			customerId: string;
			displayName: string;
			email: string;
			phone: string;
			status: 'pending' | 'active' | 'disabled' | 'locked';
			shown: Record<string, unknown>;
		}) =>
			lastValueFrom(
				this.gateway.update(vars.customerId, {
					expectedUpdatedAt: this.madeFrom.expectedUpdatedAt,
					displayName: vars.displayName,
					email: vars.email,
					phone: vars.phone,
					status: vars.status,
				}),
			),
		onSuccess: ({ updatedAt }, { customerId, shown }) => {
			this.madeFrom.saved({ id: customerId, updatedAt }, shown);
			void this.queryClient.invalidateQueries({ queryKey: ['admin-customers'] });
			void this.queryClient.invalidateQueries({ queryKey: ['admin-customer', this.customerId()] });
		},
		onMutate: () => this.savedFirst.set(null),
		onError: (error) => {
			if (staleSave(error)) this.savedFirst.set(shippingProblemText(error, this.transloco));
		},
	}));

	private readonly resendMutation = injectMutation(() => ({
		mutationFn: (vars: {
			customerId: string;
			activationChannels: NotificationChannel[];
			expectedUpdatedAt: string | null;
		}) =>
			lastValueFrom(
				this.gateway.resendActivation(vars.customerId, {
					activationChannels: vars.activationChannels,
					expectedUpdatedAt: vars.expectedUpdatedAt,
				}),
			),
		onSuccess: (customer) => {
			// The account waits for its customer now, also one that was disabled or locked; what was typed in Details stays.
			const values = this.detailsOf(customer);
			this.madeFrom.savedPart(customer, values, { status: values.status });
			this.holdStatus(values.status);
			this.notificationService.showSuccess(
				this.transloco.translate('cust_new_link_sent', { name: this.nameOf(customer) }),
			);
			void this.queryClient.invalidateQueries({ queryKey: ['admin-customers'] });
			void this.queryClient.invalidateQueries({ queryKey: ['admin-customer', customer.id] });
		},
	}));

	private readonly addAddressMutation = injectMutation(() => ({
		mutationFn: (vars: {
			customerId: string;
			label?: string;
			fullName: string;
			line1: string;
			line2?: string;
			city: string;
			state: string;
			postalCode: string;
			country: string;
			phone: string;
			isDefault: boolean;
		}) => {
			const { customerId, ...input } = vars;
			return lastValueFrom(this.gateway.addAddress(customerId, input));
		},
		onSuccess: () => {
			void this.queryClient.invalidateQueries({ queryKey: ['admin-customer', this.customerId()] });
			this.resetAddressForm();
			this.modalService.dismissAll();
		},
	}));

	private readonly updateAddressMutation = injectMutation(() => ({
		mutationFn: (vars: {
			customerId: string;
			addressId: string;
			label?: string;
			fullName: string;
			line1: string;
			line2?: string;
			city: string;
			state: string;
			postalCode: string;
			country: string;
			phone: string;
			isDefault: boolean;
		}) => {
			const { customerId, addressId, ...input } = vars;
			return lastValueFrom(this.gateway.updateAddress(customerId, addressId, input));
		},
		onSuccess: () => {
			void this.queryClient.invalidateQueries({ queryKey: ['admin-customer', this.customerId()] });
		},
	}));

	private readonly deleteAddressMutation = injectMutation(() => ({
		mutationFn: (vars: { customerId: string; addressId: string }) =>
			lastValueFrom(this.gateway.deleteAddress(vars.customerId, vars.addressId)),
		onSuccess: () => {
			void this.queryClient.invalidateQueries({ queryKey: ['admin-customer', this.customerId()] });
			this.notificationService.showSuccess(this.transloco.translate('address_deleted_successfully'));
		},
	}));

	constructor() {
		const platformId = inject(PLATFORM_ID);
		this.isBrowser = isPlatformBrowser(platformId);
		this.addressForms = this.formBuilder.array<FormGroup>([]);

		this.form = this.formBuilder.group(
			{
				displayName: new FormControl('', [Validators.required]),
				email: new FormControl('', [Validators.required, Validators.email]),
				country_code: new FormControl('91', [Validators.required]),
				phone: new FormControl('', [Validators.required, phoneDigits]),
				status: new FormControl('pending', [Validators.required]),
				channelEmail: new FormControl(true),
				channelSms: new FormControl(false),
				channelWhatsapp: new FormControl(false),
			},
			{ validators: [atLeastOneChannel, channelsMatchContact] },
		);

		this.activationForm = this.formBuilder.group(
			{
				channelEmail: new FormControl(true),
				channelSms: new FormControl(false),
				channelWhatsapp: new FormControl(false),
			},
			{ validators: [atLeastOneChannel] },
		);

		this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => this.refusal.set(null));
		this.addressForm = this.buildAddressGroup();

		effect(
			() => {
				const id = this.route.snapshot.paramMap.get('id');
				if (id) this.customerId.set(id);
			},
			{ allowSignalWrites: true },
		);

		effect(() => {
			if (this.type() !== 'edit') return;
			const customer = this.customer();
			if (!customer) return;

			const details = this.detailsOf(customer);
			this.savedCode.set(details.country_code);
			if (!this.madeFrom.fillsWith(customer, details, this.details())) return;
			this.form.patchValue(details);
			this.heldStatus = details.status;
			// A dropdown empties a value its list doesn't hold: the code goes in again once its list is drawn with it.
			afterNextRender(() => this.form.get('country_code')?.setValue(details.country_code), {
				injector: this.injector,
			});
			this.form.get('channelEmail')?.clearValidators();
			this.form.get('channelSms')?.clearValidators();
			this.form.get('channelWhatsapp')?.clearValidators();
			this.form.setValidators(null);
			this.form.updateValueAndValidity({ emitEvent: false });
		});

		effect(() => {
			const rows = this.addresses();
			// Wait for country catalogue so ISO → id hydration works.
			if (!this.countriesQuery.data()?.length && rows.some((row) => row.country)) return;
			const signature = rows
				.map(
					(row) =>
						`${row.id}|${row.isDefault}|${row.label ?? ''}|${row.fullName}|${row.line1}|${row.line2 ?? ''}|${row.city}|${row.state ?? ''}|${row.postalCode}|${row.country}|${row.phone ?? ''}`,
				)
				.join(';;');
			if (signature === this.syncSignature) return;
			this.syncSignature = signature;
			this.rebuildAddressForms(rows);
		});
	}

	addressGroupAt(index: number): FormGroup {
		return this.addressForms.at(index);
	}

	statesForGroup(group: FormGroup): Select2Data {
		const countryId = group.get('country_id')?.value;
		return this.filterStates(countryId ? Number(countryId) : null);
	}

	private filterStates(countryId?: number | null): Select2Data {
		const states = this.statesQuery.data() ?? [];
		const filtered = countryId ? states.filter((element) => Number(element.country_id) === countryId) : states;
		return filtered.map((st) => ({ label: st.name, value: st.id, country_id: st.country_id })) as Select2Data;
	}

	private resolveCountryId(isoOrName: string | undefined): number | null {
		if (!isoOrName) return null;
		const countries = this.countriesQuery.data() ?? [];
		const needle = isoOrName.trim().toUpperCase();
		const byIso = countries.find((c) => c.iso_3166_2?.toUpperCase() === needle);
		if (byIso) return byIso.id;
		const byName = countries.find((c) => c.name.toLowerCase() === isoOrName.trim().toLowerCase());
		return byName?.id ?? null;
	}

	private resolveStateId(countryId: number | null, stateName: string | undefined): number | null {
		if (!countryId || !stateName) return null;
		const states = this.statesQuery.data() ?? [];
		const match = states.find(
			(st) => Number(st.country_id) === countryId && st.name.toLowerCase() === stateName.trim().toLowerCase(),
		);
		return match?.id ?? null;
	}

	private isoForCountryId(countryId: unknown): string {
		const id = Number(countryId);
		const country = (this.countriesQuery.data() ?? []).find((c) => c.id === id);
		return country?.iso_3166_2?.trim() || 'IN';
	}

	private nameForStateId(stateId: unknown): string | undefined {
		if (stateId === '' || stateId === null || stateId === undefined) return undefined;
		const id = Number(stateId);
		const state = (this.statesQuery.data() ?? []).find((st) => st.id === id);
		return state?.name;
	}

	private buildAddressGroup(seed?: CustomerAddress): FormGroup {
		const parsed = this.splitPhone(seed?.phone ?? '');
		const countryId = this.resolveCountryId(seed?.country) ?? this.resolveCountryId('IN');
		const stateId = this.resolveStateId(countryId, seed?.state);
		return this.formBuilder.group({
			id: new FormControl(seed?.id ?? ''),
			label: new FormControl(seed?.label ?? ''),
			fullName: new FormControl(seed?.fullName ?? '', [Validators.required]),
			line1: new FormControl(seed?.line1 ?? '', [Validators.required]),
			line2: new FormControl(seed?.line2 ?? ''),
			city: new FormControl(seed?.city ?? '', [Validators.required]),
			country_id: new FormControl(countryId ?? '', [Validators.required]),
			state_id: new FormControl(stateId ?? '', [Validators.required]),
			postalCode: new FormControl(seed?.postalCode ?? '', [Validators.required]),
			country_code: new FormControl(parsed.countryCode, [Validators.required]),
			phone: new FormControl(parsed.localPhone, [Validators.required, Validators.pattern(/^[0-9]*$/)]),
			isDefault: new FormControl(seed?.isDefault ?? false),
		});
	}

	private rebuildAddressForms(rows: CustomerAddress[]) {
		this.addressForms.clear();
		for (const row of rows) {
			this.addressForms.push(this.buildAddressGroup(row));
		}
	}

	private splitPhone(phone: string): { countryCode: string; localPhone: string } {
		// What a form is filled with is read once: a list that comes later must not write over what is being typed.
		const split = phone.startsWith('+') ? readPhone(phone, untracked(this.countries)) : null;
		return split
			? { countryCode: split.phoneCode, localPhone: split.number }
			: { countryCode: '91', localPhone: phone.replace(/\D/g, '') };
	}

	private selectedChannels(source: FormGroup): NotificationChannel[] {
		const channels: NotificationChannel[] = [];
		if (source.get('channelEmail')?.value) channels.push('email');
		if (source.get('channelSms')?.value) channels.push('sms');
		if (source.get('channelWhatsapp')?.value) channels.push('whatsapp');
		return channels;
	}

	private composePhone(countryCode: string, phone: string): string | undefined {
		const digits = phone.trim();
		if (!digits) return undefined;
		return `+${countryCode}${digits}`;
	}

	private payloadFromAddressGroup(group: FormGroup) {
		const phone = this.composePhone(
			String(group.get('country_code')?.value ?? '91'),
			String(group.get('phone')?.value ?? ''),
		);
		const label = String(group.get('label')?.value ?? '').trim();
		const line2 = String(group.get('line2')?.value ?? '').trim();
		const stateName = this.nameForStateId(group.get('state_id')?.value);
		return {
			label: label || undefined,
			fullName: String(group.get('fullName')?.value ?? '').trim(),
			line1: String(group.get('line1')?.value ?? '').trim(),
			line2: line2 || undefined,
			city: String(group.get('city')?.value ?? '').trim(),
			state: stateName ?? '',
			postalCode: String(group.get('postalCode')?.value ?? '').trim(),
			country: this.isoForCountryId(group.get('country_id')?.value),
			phone: phone ?? '',
			isDefault: !!group.get('isDefault')?.value,
		};
	}

	/** What Details shows for a customer as they are saved. */
	private detailsOf(customer: AdminCustomer) {
		const { countryCode, localPhone } = this.splitPhone(customer.phone ?? '');
		return {
			displayName: customer.displayName ?? '',
			email: customer.email ?? '',
			country_code: countryCode,
			phone: localPhone,
			status: customer.status === 'deleted' ? 'disabled' : customer.status,
		};
	}

	private nameOf(customer: AdminCustomer): string {
		return customer.displayName || (customer.email ?? '');
	}

	private holdStatus(status: string): void {
		this.heldStatus = status;
		this.form.get('status')?.setValue(status);
	}

	/**
	 * Active is for a customer who finished signing up themselves. For anybody else the box goes back to what it was, and a
	 * new link is offered instead. The customer is read again first: they may have opened their link since the page did.
	 */
	async chooseStatus({ value }: Select2UpdateEvent): Promise<void> {
		if (value === 'active') {
			await this.customerQuery.refetch();
			const customer = this.customer();
			if (customer && !finishedSigningUp(customer)) {
				this.holdStatus(this.heldStatus);
				return this.offerNewLink(customer);
			}
		}
		this.heldStatus = String(value);
	}

	/** To the saved email and phone, whatever is typed in the boxes and not saved yet. */
	private async offerNewLink(customer: AdminCustomer): Promise<void> {
		const to = [
			{ key: 'email' as const, address: customer.email },
			{ key: 'sms' as const, address: customer.phone },
		].filter(({ address }) => address);
		const activationChannels = await askChoices<NotificationChannel>(this.modalService, {
			icon: 'ri-mail-send-line',
			title: 'cust_unfinished_title',
			body: 'cust_unfinished_body',
			params: { name: this.nameOf(customer) },
			yes: 'cust_send_new_link',
			choices: {
				of: to.map(({ key, address }) => ({ key, label: `${this.transloco.translate(key)}: ${address}` })),
				on: to.slice(0, 1).map(({ key }) => key),
				none: 'at_least_one_channel_required',
			},
		});
		if (activationChannels) this.sendNewLink(customer, activationChannels);
	}

	private sendNewLink(
		{ id: customerId, updatedAt }: Pick<AdminCustomer, 'id' | 'updatedAt'>,
		activationChannels: NotificationChannel[],
	): void {
		this.resendMutation.mutate({ customerId, activationChannels, expectedUpdatedAt: updatedAt ?? null });
	}

	/** What Details shows now, in the order it is filled in. */
	private details(): Record<string, unknown> {
		const { displayName, email, country_code, phone, status } = this.form.getRawValue();
		return { displayName, email, country_code, phone, status };
	}

	submit() {
		if (this.opened.waiting()) return;
		this.form.markAllAsTouched();
		if (!this.form.valid) return;

		const displayName = String(this.form.get('displayName')?.value ?? '').trim();
		const email = String(this.form.get('email')?.value ?? '').trim();
		const phone = typedPhone(
			String(this.form.get('country_code')?.value ?? '91'),
			String(this.form.get('phone')?.value ?? ''),
		);
		if (!phone) return;

		if (this.type() === 'create') {
			const rows = this.draftAddresses();
			const addresses = rows.map((row) => this.addressToSend(row));
			const activationChannels = this.selectedChannels(this.form);
			this.createMutation.mutate({
				input: { displayName, email, phone, activationChannels, addresses },
				rows,
			});
			return;
		}

		const id = this.customerId();
		if (!id) return;
		this.updateMutation.mutate({
			customerId: id,
			displayName,
			email,
			phone,
			status: this.form.get('status')?.value,
			shown: this.details(),
		});
	}

	/**
	 * An address of a new customer as the server takes one: what the popup gave back, or what the theme's own fields hold.
	 * Which one is the default is read from the cards, where it can change after the popup has closed.
	 */
	private addressToSend(row: CustomerAddress): SavedAddressWrite {
		const { label = '', fullName, line1, line2, city, state, postalCode, country: countryCode, isDefault } = row;
		const { countryCode: countryCallingCode, localPhone: number } = this.splitPhone(row.phone ?? '');
		const mobile = { countryCallingCode, number };
		const typed = { label, fullName, line1, line2, city, state, postalCode, countryCode, mobile };
		return { ...(this.draftWrites.get(row.id) ?? typed), isDefault };
	}

	resendActivation() {
		this.activationForm.markAllAsTouched();
		if (!this.activationForm.valid) return;
		const id = this.customerId();
		if (!id) return;

		const channels = this.selectedChannels(this.activationForm);
		const email = String(this.form.get('email')?.value ?? '').trim();
		const phone = String(this.form.get('phone')?.value ?? '').trim();
		if (channels.includes('email') && !email) {
			this.activationForm.setErrors({ emailRequiredForChannel: true });
			return;
		}
		if ((channels.includes('sms') || channels.includes('whatsapp')) && !phone) {
			this.activationForm.setErrors({ phoneRequiredForChannel: true });
			return;
		}

		this.sendNewLink({ id, updatedAt: this.customer()?.updatedAt }, channels);
	}

	/**
	 * Add or edit a named address in the address popup (brief ad04–ad05), with the country rules.
	 * The theme's own add-address modal below stays in the template, unused (cleanup list).
	 */
	openAddressModal(row?: CustomerAddressRow) {
		const ref = this.modalService.open(CustomerAddressPopup, {
			ariaLabelledBy: 'customer_address_popup_title',
			centered: true,
			size: 'lg',
			windowClass: 'theme-modal',
		});
		(ref.componentInstance as CustomerAddressPopup).start({
			customerId: this.type() === 'create' ? null : this.customerId(),
			customerName: String(this.form.get('displayName')?.value ?? '').trim(),
			customerUpdatedAt: this.customer()?.updatedAt,
			...(row ? { row } : {}),
			firstAddress: this.addresses().length === 0,
			refused: this.refusedBoxesOf(row),
		});
		ref.result.then(
			(body: SavedAddressWrite) => this.addressPopupSaved(body, row),
			() => undefined,
		);
	}

	private addressPopupSaved(body: SavedAddressWrite, row?: CustomerAddressRow) {
		if (this.type() !== 'create') {
			this.notificationService.showSuccess(this.transloco.translate('cust_address_saved'));
			void this.queryClient.invalidateQueries({ queryKey: ['admin-customer', this.customerId()] });
			return;
		}
		const id = row?.id ?? `draft_${crypto.randomUUID()}`;
		const shown: CustomerAddress = {
			id,
			label: body.label,
			fullName: body.fullName,
			line1: body.line1,
			...(body.line2 ? { line2: body.line2 } : {}),
			city: body.city,
			state: body.state ?? '',
			postalCode: body.postalCode,
			country: body.countryCode,
			phone: `+${body.mobile.countryCallingCode} ${body.mobile.number}`,
			isDefault: body.isDefault || this.draftAddresses().length === 0,
		};
		this.draftWrites.set(id, { ...body, isDefault: shown.isDefault });
		this.draftAddresses.update((rows) => {
			const others = rows
				.filter((existing) => existing.id !== id)
				.map((existing) => (shown.isDefault ? { ...existing, isDefault: false } : existing));
			const at = rows.findIndex((existing) => existing.id === id);
			if (at < 0) return [...others, shown];
			others.splice(at, 0, shown);
			return others;
		});
	}

	/** The theme's add-address modal, kept for the end-of-project cleanup; nothing opens it now. */
	openThemeAddressModal() {
		const tpl = this.AddAddressModal();
		if (!tpl) return;
		this.modalCountryId.set(
			this.addressForm.get('country_id')?.value ? Number(this.addressForm.get('country_id')?.value) : null,
		);
		this.modalService.open(tpl, {
			ariaLabelledBy: 'address-add-Modal',
			centered: true,
			windowClass: 'theme-modal modal-lg',
		});
	}

	modalCountryChange(event: Select2UpdateEvent) {
		if (event?.value) {
			this.modalCountryId.set(Number(event.value));
			this.addressForm.controls['state_id'].setValue('');
		}
	}

	addressCountryChange(index: number, event: Select2UpdateEvent) {
		const group = this.addressGroupAt(index);
		if (event?.value) {
			group.patchValue({ country_id: event.value, state_id: '' });
		}
	}

	private resetAddressForm() {
		const indiaId = this.resolveCountryId('IN');
		this.modalCountryId.set(indiaId);
		this.addressForm.reset({
			id: '',
			label: '',
			fullName: '',
			line1: '',
			line2: '',
			city: '',
			country_id: indiaId ?? '',
			state_id: '',
			postalCode: '',
			country_code: '91',
			phone: '',
			isDefault: false,
		});
	}

	submitAddress() {
		this.addressForm.markAllAsTouched();
		if (!this.addressForm.valid) return;

		const payload = this.payloadFromAddressGroup(this.addressForm);

		if (this.type() === 'create') {
			const draftId = `draft_${crypto.randomUUID()}`;
			this.draftAddresses.update((rows) => {
				const next = [...rows];
				if (payload.isDefault) {
					for (let i = 0; i < next.length; i++) {
						next[i] = { ...next[i]!, isDefault: false };
					}
				}
				next.push({
					id: draftId,
					...payload,
					isDefault: payload.isDefault || next.length === 0,
				});
				return next;
			});
			this.resetAddressForm();
			this.modalService.dismissAll();
			return;
		}

		const id = this.customerId();
		if (!id) return;

		this.addAddressMutation.mutate({
			customerId: id,
			...payload,
		});
	}

	saveAddressAt(index: number) {
		const group = this.addressGroupAt(index);
		group.markAllAsTouched();
		if (!group.valid) return;

		const payload = this.payloadFromAddressGroup(group);
		const addressId = String(group.get('id')?.value ?? '');

		if (this.type() === 'create') {
			// Edited in the inline fields: the popup's checked copy no longer matches what is shown.
			this.draftWrites.delete(addressId);
			this.draftAddresses.update((rows) =>
				rows.map((row) => {
					if (row.id !== addressId) {
						return payload.isDefault ? { ...row, isDefault: false } : row;
					}
					return { ...row, ...payload, id: addressId };
				}),
			);
			return;
		}

		const customerId = this.customerId();
		if (!customerId || !addressId) return;
		this.updateAddressMutation.mutate({
			customerId,
			addressId,
			...payload,
		});
	}

	onDefaultToggle(index: number, event: Event) {
		const checked = (event.target as HTMLInputElement).checked;
		for (let i = 0; i < this.addressForms.length; i++) {
			this.addressForms
				.at(i)
				.get('isDefault')
				?.setValue(checked && i === index, { emitEvent: false });
		}
		// Persist the toggled row (and exclusive clearing of siblings via isDefault flags).
		this.saveAddressAt(index);
	}

	/** The address as one line on its card (brief ad04): street, area, landmark, city, State, country. */
	addressLine(row: CustomerAddressRow): string {
		return addressCardLine(row, this.transloco.getActiveLang());
	}

	/** What the country calls its postal code: PIN code in India, Postcode in the UK, ZIP code in the US. */
	postalLabelKey(row: CustomerAddressRow): string {
		return postalLabelKeyOf(row);
	}

	private refusedBoxesOf(row?: CustomerAddressRow): readonly RefusedBox[] {
		return this.refused().addresses[row?.id ?? ''] ?? [];
	}

	/** Why an address's card was refused, at each of its lines. */
	refusedOn(row: CustomerAddressRow, line: AddressCardLine): string[] {
		return refusedOnLine(this.refusedBoxesOf(row), line, row, this.transloco);
	}

	phoneText(row: CustomerAddressRow): string {
		return phoneTextOf(row);
	}

	/** The card's radio: this address becomes the default delivery address. */
	makeDefaultAddress(row: CustomerAddressRow) {
		if (row.isDefault) return;
		if (this.type() === 'create') {
			this.draftAddresses.update((rows) =>
				rows.map((existing) => ({ ...existing, isDefault: existing.id === row.id })),
			);
			for (const [id, write] of this.draftWrites)
				this.draftWrites.set(id, { ...write, isDefault: id === row.id });
			return;
		}
		const customerId = this.customerId();
		if (!customerId) return;
		void lastValueFrom(this.gateway.updateAddress(customerId, row.id, { isDefault: true })).then(
			() => {
				this.notificationService.showSuccess(this.transloco.translate('cust_address_saved'));
				void this.queryClient.invalidateQueries({ queryKey: ['admin-customer', customerId] });
			},
			() => this.notificationService.showError(this.transloco.translate('cust_address_not_saved')),
		);
	}

	confirmDeleteRow(row: CustomerAddressRow) {
		void this.DeleteModal()?.openModal('delete', { id: row.id });
	}

	private orderRow(order: {
		id: string;
		orderNumber: string;
		status: string;
		totalAmount: number;
		createdAt: string;
		orderedOn?: string;
	}) {
		const status = order.status as OrderStatus;
		const known = status in ORDER_STATUS_PILL;
		return {
			id: order.id,
			number: `<b>${escapeHtml(order.orderNumber)}</b>`,
			date: escapeHtml(orderMoment(order)),
			status: known
				? pill(ORDER_STATUS_PILL[status], this.transloco.translate(`ord_status_${status}`))
				: escapeHtml(order.status),
			total: escapeHtml(rupees(order.totalAmount)),
		};
	}

	onOrdersTableChange(data?: Params) {
		this.ordersParams.set({ ...data });
	}

	openOrder(row: CustomerOrderRow) {
		void this.router.navigateByUrl(`/order/details/${encodeURIComponent(row.id)}`);
	}

	confirmDeleteAddress(index: number) {
		const group = this.addressGroupAt(index);
		const addressId = String(group.get('id')?.value ?? '');
		if (!addressId) return;
		void this.DeleteModal()?.openModal('delete', { id: addressId, index });
	}

	onDeleteConfirmed(action: ITableClickedAction) {
		if (action.actionToPerform !== 'delete') return;
		const data = action.data as { id?: string; index?: number } | undefined;
		const addressId = String(data?.id ?? '');
		if (!addressId) return;

		if (this.type() === 'create') {
			this.draftWrites.delete(addressId);
			this.draftAddresses.update((rows) => rows.filter((row) => row.id !== addressId));
			this.notificationService.showSuccess(this.transloco.translate('address_deleted_successfully'));
			return;
		}

		const customerId = this.customerId();
		if (!customerId) return;
		this.deleteAddressMutation.mutate({ customerId, addressId });
	}
}
