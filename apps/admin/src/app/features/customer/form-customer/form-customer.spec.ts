import { HttpContext } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom, type Observable, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { refusedStep } from '@core/accounts/refused-screen.testing';
import { AdminCustomersGateway } from '@core/admin-customers/admin-customers.gateway';
import { ONCE_ITEM, ONCE_STEP, QUIET_ERRORS } from '@core/interceptors/request-flags';
import { NotificationService } from '@data-access/services/notification.service';

import { CustomerAddressPopup } from './customer-address-popup';
import { FormCustomer } from './form-customer';

const client = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
const customer = signal<unknown>(undefined);
/** What the customer's page finds when it reads them again. */
let readAgain: (() => void) | null = null;
const customerOrders = signal<unknown>(undefined);
const ordersAsked: Array<{ id: unknown; params: unknown }> = [];
const countries = signal<unknown>([
	{ id: 356, name: 'India', iso_3166_2: 'IN' },
	{ id: 840, name: 'United States', iso_3166_2: 'US' },
	{ id: 999, name: 'Nowhere' },
]);
const states = signal<unknown>([
	{ id: 1, name: 'West Bengal', country_id: 356 },
	{ id: 2, name: 'Texas', country_id: 840 },
]);

/** The server's one list (Settings, Countries we don't offer). */
const LISTS = {
	version: 'v1',
	countries: [
		{ code: 'IN', name: 'India', callingCode: '91', phoneCode: '91' },
		{ code: 'SG', name: 'Singapore', callingCode: '65', phoneCode: '65' },
		{ code: 'US', name: 'United States', callingCode: '1', phoneCode: '1' },
	],
	notOffered: [
		{ code: 'CW', name: 'Curaçao', callingCode: '599', phoneCode: '599' },
		{ code: 'SM', name: 'San Marino', callingCode: '378', phoneCode: '378' },
	],
};
const NO_LISTS = { version: '', countries: [], notOffered: [] };
const lists = signal<unknown>(LISTS);
vi.mock('@core/geo/geo.gateway', () => ({ injectCountryList: () => lists }));
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<object>()),
	injectQueryClient: () => client,
	injectMutation: (
		build: () => {
			mutationFn: (vars: unknown) => Promise<unknown>;
			onMutate?: () => void;
			onSuccess?: (result: never, vars: never) => void;
			onError?: (error: unknown) => void;
		},
	) => {
		const options = build();
		return {
			mutate: (vars: unknown) => {
				options.onMutate?.();
				void options.mutationFn(vars).then(
					(result) => options.onSuccess?.(result as never, vars as never),
					(error) => options.onError?.(error),
				);
			},
		};
	},
}));
vi.mock('@data-access/queries/country.queries', () => ({ injectCountriesQuery: () => ({ data: countries }) }));
vi.mock('@data-access/queries/state.queries', () => ({ injectStatesQuery: () => ({ data: states }) }));
vi.mock('@data-access/queries/admin-customers.queries', () => ({
	injectAdminCustomerQuery: (id: () => unknown) => {
		id();
		return { data: customer, error: () => null, refetch: async () => readAgain?.() };
	},
	injectAdminCustomerOrdersQuery: (id: () => unknown, params: () => unknown) => {
		ordersAsked.push({ id: id(), params: params() });
		return { data: customerOrders };
	},
}));

const setup = (type = 'create', id: string | null = null, template = '') => {
	const gateway = {
		create: vi.fn(() => of({ id: 'c9' })),
		update: vi.fn(() => of({})),
		resendActivation: vi.fn((): Observable<unknown> => of(saved({ status: 'pending' }))),
		addAddress: vi.fn(() => of({})),
		updateAddress: vi.fn(() => of({})),
		deleteAddress: vi.fn(() => of({})),
	};
	const router = { navigateByUrl: vi.fn() };
	const modal = { open: vi.fn(), dismissAll: vi.fn() };
	const notification = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: AdminCustomersGateway, useValue: gateway },
			{ provide: Router, useValue: router },
			{ provide: NgbModal, useValue: modal },
			{ provide: NotificationService, useValue: notification },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: { name?: string }) => (params ? `${key} ${params.name}` : key),
					getActiveLang: () => 'en',
					selectTranslation: () => of({}),
				},
			},
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => id } } } },
		],
	});
	TestBed.overrideComponent(FormCustomer, { set: { imports: [], template } });
	const fixture = TestBed.createComponent(FormCustomer);
	fixture.componentRef.setInput('type', type);
	fixture.detectChanges();
	TestBed.tick();
	return { fixture, page: fixture.componentInstance, gateway, router, modal, notification };
};
const settle = async () => {
	for (let i = 0; i < 12; i += 1) await Promise.resolve();
};
const profile = { displayName: ' Asha ', email: 'a@b.co', phone: '9000000000', status: 'active' };
const address = (overrides: Record<string, unknown> = {}) => ({
	id: 'a1',
	label: 'Home',
	fullName: 'Asha',
	line1: 'Line 1',
	line2: 'Line 2',
	city: 'Kolkata',
	state: 'West Bengal',
	postalCode: '700016',
	country: 'IN',
	phone: '+919000000000',
	isDefault: true,
	...overrides,
});
const addressValue = {
	fullName: 'Asha',
	line1: 'Line 1',
	city: 'Kolkata',
	country_id: 356,
	state_id: 1,
	postalCode: '700016',
	phone: '9000000000',
};
const saved = (overrides: Record<string, unknown> = {}) => ({
	id: 'c1',
	displayName: 'Asha',
	email: 'a@b.co',
	phone: '+919000000000',
	status: 'active',
	addresses: [address()],
	...overrides,
});

afterEach(() => {
	customer.set(undefined);
	readAgain = null;
	lists.set(LISTS);
	client.invalidateQueries.mockClear();
});

describe('FormCustomer validators', () => {
	it('needs one channel, and the contact that channel uses', () => {
		const { page } = setup();
		page.form.patchValue({ ...profile, channelEmail: false, channelSms: false, channelWhatsapp: false });
		expect(page.form.errors).toMatchObject({ channelsRequired: true });
		page.form.patchValue({ channelEmail: true, email: '' });
		expect(page.form.errors).toMatchObject({ emailRequiredForChannel: true });
		page.form.patchValue({ email: 'a@b.co', channelSms: true, phone: '' });
		expect(page.form.errors).toMatchObject({ phoneRequiredForChannel: true });
		page.form.patchValue({ channelSms: false, channelWhatsapp: true });
		expect(page.form.errors).toMatchObject({ phoneRequiredForChannel: true });
		page.form.patchValue({ phone: null, email: null });
		page.form.patchValue({ phone: '9000000000', email: 'a@b.co' });
		expect(page.form.errors).toBeNull();
	});
});

describe('FormCustomer reading', () => {
	it('fills from a saved customer and stops requiring channels', () => {
		const { page } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		expect(page.form.value).toMatchObject({ displayName: 'Asha', country_code: '91', phone: '9000000000' });
		expect(page.addressForms.length).toBe(1);
		expect(page.addressGroupAt(0).value).toMatchObject({ country_id: 356, state_id: 1, isDefault: true });
	});

	it('shows a deleted customer as disabled, and fills blanks', () => {
		const { page } = setup('edit', 'c1');
		customer.set(saved({ displayName: null, email: null, phone: null, status: 'deleted', addresses: undefined }));
		TestBed.tick();
		expect(page.form.value).toMatchObject({ displayName: '', email: '', status: 'disabled' });
		expect(page.addresses()).toEqual([]);
	});

	it('offers the phone codes of the countries we offer, and shows a saved customer their own', () => {
		const codes = (page: FormCustomer) => page.codes().map((option) => option.value);
		expect(codes(setup().page)).toEqual(['91', '65', '1']);
		const { page } = setup('edit', 'c1');
		customer.set(saved({ phone: '+37866661212' }));
		TestBed.tick();
		expect(page.form.value).toMatchObject({ country_code: '378', phone: '66661212' });
		expect(codes(page)).toEqual(['378', '91', '65', '1']);
	});

	it('keeps what is being typed when the country list comes later', () => {
		lists.set(NO_LISTS);
		const { page } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		expect(page.codes()).toHaveLength(1);
		page.form.patchValue({ displayName: 'Asha Roy' });
		lists.set(LISTS);
		TestBed.tick();
		expect(page.form.value.displayName).toBe('Asha Roy');
	});

	it('reads a phone with no plus, and an unknown code', () => {
		const { page } = setup('edit', 'c1');
		customer.set(saved({ phone: '900 000' }));
		TestBed.tick();
		expect(page.form.value).toMatchObject({ country_code: '91', phone: '900000' });
		customer.set(saved({ phone: '+0001' }));
		TestBed.tick();
		expect(page.form.value.phone).toBe('0001');
	});

	it('offers a new link only for a customer who never finished signing up', () => {
		const { page } = setup('edit', 'c1');
		expect(page.canResendActivation()).toBe(false);
		for (const status of ['pending', 'disabled', 'locked']) {
			customer.set(saved({ status }));
			expect(page.canResendActivation()).toBe(true);
			customer.set(saved({ status, activatedAt: '2027-01-02T05:00:00.000Z' }));
			expect(page.canResendActivation()).toBe(false);
		}
		for (const status of ['active', 'deleted']) {
			customer.set(saved({ status }));
			expect(page.canResendActivation()).toBe(false);
		}
	});

	it('does not rebuild the forms for the same rows', () => {
		const { page } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		const first = page.addressGroupAt(0);
		customer.set(saved({ displayName: 'Changed' }));
		TestBed.tick();
		expect(page.addressGroupAt(0)).toBe(first);
	});

	it('waits for the countries before building address rows', () => {
		const held = countries();
		countries.set(undefined);
		const { page } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		expect(page.addressForms.length).toBe(0);
		countries.set([]);
		TestBed.tick();
		expect(page.addressForms.length).toBe(0);
		countries.set(held);
		TestBed.tick();
		expect(page.addressForms.length).toBe(1);
	});

	it('builds rows that have no country, state or optional parts', () => {
		const { page } = setup('edit', 'c1');
		customer.set(
			saved({
				addresses: [
					address({
						label: undefined,
						line2: undefined,
						state: undefined,
						country: '',
						phone: undefined,
						isDefault: undefined,
					}),
					address({ id: 'a2', country: 'United States', state: 'Nope' }),
					address({ id: 'a3', country: 'Atlantis', state: 'Nope' }),
				],
			}),
		);
		TestBed.tick();
		expect(page.addressGroupAt(0).value).toMatchObject({ label: '', country_id: 356, state_id: '' });
		expect(page.addressGroupAt(1).value).toMatchObject({ country_id: 840, state_id: '' });
		expect(page.addressGroupAt(2).value).toMatchObject({ country_id: 356 });
	});

	it('leaves the state blank while the states are loading', () => {
		const held = states();
		states.set(undefined);
		const { page } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		expect(page.addressGroupAt(0).value.state_id).toBe('');
		states.set(held);
	});

	it('lists the countries and the states of a chosen country', async () => {
		const { page } = setup();
		expect(await firstValueFrom(page.countries$)).toHaveLength(2);
		expect(await firstValueFrom(page.modalStates$)).toHaveLength(2);
		page.modalCountryChange({ value: 840 } as never);
		TestBed.tick();
		expect(await firstValueFrom(page.modalStates$)).toEqual([{ label: 'Texas', value: 2, country_id: 840 }]);
		page.modalCountryChange(undefined as never);
		const group = page.addressForm;
		group.patchValue({ country_id: 356 });
		expect(page.statesForGroup(group)).toHaveLength(1);
		group.patchValue({ country_id: '' });
		expect(page.statesForGroup(group)).toHaveLength(2);
	});

	it('survives lists that have not loaded', async () => {
		const held = [countries(), states()];
		countries.set(undefined);
		states.set(undefined);
		const { page } = setup();
		expect(await firstValueFrom(page.countries$)).toEqual([]);
		expect(page.statesForGroup(page.addressForm)).toEqual([]);
		page.addressForm.patchValue({ ...addressValue });
		page.submitAddress();
		countries.set(held[0]);
		states.set(held[1]);
	});
});

describe('FormCustomer.submit', () => {
	it('stops on an invalid form', () => {
		const { page, gateway } = setup();
		page.submit();
		expect(gateway.create).not.toHaveBeenCalled();
	});

	it('stops when the phone is only spaces', () => {
		const { page, gateway } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		page.form.controls['phone']?.clearValidators();
		page.form.patchValue({ phone: '  ' });
		page.submit();
		expect(gateway.update).not.toHaveBeenCalled();
	});

	it('creates the customer with the addresses typed, in one save, then opens the new customer', async () => {
		const { page, gateway, router } = setup();
		page.form.patchValue({ ...profile, channelSms: true, channelWhatsapp: true });
		for (const label of ['Home', 'Shop']) {
			page.addressForm.patchValue({ ...addressValue, label });
			page.submitAddress();
		}
		// One without a phone goes as it is: the API names the box, and its card says so.
		page['draftAddresses'].update((rows) =>
			rows.map((row) => (row.label === 'Shop' ? { ...row, phone: undefined } : row)),
		);
		page.submit();
		await settle();
		const address = {
			...{ fullName: 'Asha', line1: 'Line 1', city: 'Kolkata', state: 'West Bengal' },
			...{ postalCode: '700016', countryCode: 'IN', mobile: { countryCallingCode: '91', number: '9000000000' } },
		};
		const [input, context] = gateway.create.mock.lastCall as unknown as [unknown, HttpContext];
		expect(input).toEqual({
			displayName: 'Asha',
			email: 'a@b.co',
			phone: '+919000000000',
			activationChannels: ['email', 'sms', 'whatsapp'],
			addresses: [
				{ ...address, label: 'Home', isDefault: true },
				{ ...address, label: 'Shop', isDefault: false, mobile: { countryCallingCode: '91', number: '' } },
			],
		});
		// One save needs no name of its own among others, and the page says a refusal itself.
		expect([ONCE_STEP, ONCE_ITEM, QUIET_ERRORS].map((mark) => context.get<unknown>(mark))).toEqual([
			false,
			null,
			true,
		]);
		expect(gateway.addAddress).not.toHaveBeenCalled();
		expect(router.navigateByUrl).toHaveBeenCalledWith('/customer/edit/c9');
	});

	it('sends the phone as it was typed or pasted, with its code, and a saved one as the account holds it', async () => {
		const { page, gateway } = setup('edit', 'c1');
		// Saved as it was typed, with the 0 dialled at home: a changed name sends the same number back.
		customer.set(saved({ phone: '+6507700900123' }));
		TestBed.tick();
		page.form.patchValue({ displayName: 'Asha Roy' });
		page.submit();
		await settle();
		expect(gateway.update.mock.lastCall).toMatchObject(['c1', { phone: '+6507700900123' }]);
		page.form.patchValue({ country_code: '91', phone: '+44 7700 900123' });
		page.submit();
		await settle();
		expect(gateway.update.mock.lastCall).toMatchObject(['c1', { phone: '+447700900123' }]);
		gateway.update.mockClear();
		page.form.patchValue({ phone: 'call me' });
		page.submit();
		expect(page.form.controls['phone']?.errors).toMatchObject({ pattern: {} });
		expect(gateway.update).not.toHaveBeenCalled();
	});

	it('updates an existing customer, and needs an id', async () => {
		const { page, gateway } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		page.submit();
		await settle();
		expect(gateway.update).toHaveBeenCalledWith('c1', {
			expectedUpdatedAt: null,
			displayName: 'Asha',
			email: 'a@b.co',
			phone: '+919000000000',
			status: 'active',
		});
		const noId = setup('edit');
		noId.page.form.patchValue(profile);
		noId.page.submit();
		expect(noId.gateway.update).not.toHaveBeenCalled();
	});

	it('keeps what is typed in Details while somebody else saves the customer, and names the copy it was made from', async () => {
		const AT = ['10:00', '10:05', '10:10'].map((time) => `2026-12-31T${time}:00.000Z`);
		const { page, gateway } = setup('edit', 'c1');
		const arrives = (over: Record<string, unknown>) => {
			customer.set({ ...saved(), ...over });
			TestBed.tick();
		};
		const named = async () => {
			page.submit();
			await settle();
			const [, sent] = gateway.update.mock.lastCall as unknown as [string, { expectedUpdatedAt: string | null }];
			return sent.expectedUpdatedAt;
		};
		arrives({ updatedAt: AT[0] });
		// Nothing typed: Details shows their save.
		arrives({ updatedAt: AT[1], displayName: 'Asha Roy' });
		expect(page.form.value.displayName).toBe('Asha Roy');
		page.form.patchValue({ displayName: 'Asha Sen' });
		// An address saved in its own tab changes nothing Details shows: the name stays, on the newest copy.
		arrives({ updatedAt: AT[2], displayName: 'Asha Roy' });
		expect(page.form.value.displayName).toBe('Asha Sen');
		gateway.update.mockReturnValueOnce(throwError(() => new Error('refused')) as never);
		expect(await named()).toBe(AT[2]);
		// Their new mobile does: the save names the copy of before, so it is refused, and what was typed stays.
		arrives({ updatedAt: AT[1], displayName: 'Asha Roy', phone: '+919111111111' });
		expect([page.form.value.displayName, page.form.value.phone]).toEqual(['Asha Sen', '9000000000']);
		gateway.update.mockReturnValueOnce(throwError(() => refusedStep('stale_revision')) as never);
		expect(await named()).toBe(AT[2]);
		// Said above the form, and gone with the next save.
		expect(page.savedFirst()).toBe('ship_err_stale_revision');
		expect(page.form.value.displayName).toBe('Asha Sen');
		gateway.update.mockReturnValueOnce(of({ updatedAt: AT[0] }) as never);
		expect(await named()).toBe(AT[2]);
		expect(page.savedFirst()).toBeNull();
		// Saved: the next save of the same page names the answer's copy.
		expect(await named()).toBe(AT[0]);
	});

	it('uses the dial code as written when the picker has no match', () => {
		const { page, gateway } = setup();
		page.form.patchValue({ ...profile, country_code: '0000' });
		page.submit();
		expect(gateway.create.mock.lastCall).toBeDefined();
		expect((gateway.create.mock.lastCall as unknown[])[0]).toMatchObject({ phone: '+00009000000000' });
	});

	it('sends empty text for controls that hold nothing', () => {
		const { page, gateway } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		page.form.controls['displayName']?.clearValidators();
		page.form.controls['email']?.clearValidators();
		page.form.controls['country_code']?.clearValidators();
		page.form.patchValue({ displayName: null, email: null, country_code: null });
		page.submit();
		expect(gateway.update).toHaveBeenCalledWith('c1', expect.objectContaining({ displayName: '', email: '' }));
		page.form.controls['phone']?.clearValidators();
		page.form.patchValue({ phone: null });
		gateway.update.mockClear();
		page.submit();
		expect(gateway.update).not.toHaveBeenCalled();
	});
});

describe('FormCustomer.resendActivation', () => {
	const ready = () => {
		const parts = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		return parts;
	};

	it('needs a channel and an id', () => {
		const { page, gateway } = ready();
		page.activationForm.patchValue({ channelEmail: false });
		page.resendActivation();
		expect(gateway.resendActivation).not.toHaveBeenCalled();
		const noId = setup('edit');
		noId.page.resendActivation();
		expect(noId.gateway.resendActivation).not.toHaveBeenCalled();
	});

	it('needs the contact the channel uses', () => {
		const { page } = ready();
		page.form.patchValue({ email: '' });
		page.resendActivation();
		expect(page.activationForm.errors).toEqual({ emailRequiredForChannel: true });
		page.form.patchValue({ email: 'a@b.co', phone: '' });
		page.activationForm.patchValue({ channelEmail: false, channelSms: true });
		page.resendActivation();
		expect(page.activationForm.errors).toEqual({ phoneRequiredForChannel: true });
		page.activationForm.patchValue({ channelSms: false, channelWhatsapp: true });
		page.resendActivation();
		expect(page.activationForm.errors).toEqual({ phoneRequiredForChannel: true });
		page.form.patchValue({ email: null, phone: null });
		page.activationForm.patchValue({ channelEmail: true, channelWhatsapp: false });
		page.resendActivation();
		expect(page.activationForm.errors).toEqual({ emailRequiredForChannel: true });
	});

	it('resends', async () => {
		const { page, gateway } = ready();
		page.resendActivation();
		await settle();
		expect(gateway.resendActivation).toHaveBeenCalledWith('c1', {
			activationChannels: ['email'],
			expectedUpdatedAt: null,
		});
	});
});

describe('Active for a customer who never finished signing up', () => {
	const FIRST = '2027-01-02T05:00:00.000Z';
	const SECOND = '2027-01-02T05:10:00.000Z';
	const waits = (over: Record<string, unknown> = {}) => saved({ status: 'disabled', updatedAt: FIRST, ...over });
	const ready = (row: unknown = waits()) => {
		const parts = setup('edit', 'c1');
		customer.set(row);
		TestBed.tick();
		const status = () => parts.page.form.value.status;
		/** As the Status box does it: it holds the choice first, then says so. */
		const choose = (value: string) => {
			parts.page.form.patchValue({ status: value });
			return parts.page.chooseStatus({ value } as never);
		};
		const start = vi.fn();
		const answers = (result: Promise<unknown>) =>
			parts.modal.open.mockReturnValue({ componentInstance: { start }, result });
		// Cancelled, unless a case answers: refused only once the pop-up is opened, or nobody would be there to take it.
		parts.modal.open.mockImplementation(() => ({
			componentInstance: { start },
			result: Promise.reject(new Error('closed')),
		}));
		return { ...parts, status, choose, start, answers };
	};

	it('goes back to what the box held, and asks whether to send a new link to the saved email or phone', async () => {
		const { page, status, choose, start, gateway, modal } = ready();
		page.form.patchValue({ email: 'typed@b.co' });
		await choose('locked');
		expect([status(), modal.open.mock.calls.length]).toEqual(['locked', 0]);
		await choose('active');
		expect(status()).toBe('locked');
		expect(start).toHaveBeenCalledExactlyOnceWith({
			icon: 'ri-mail-send-line',
			title: 'cust_unfinished_title',
			body: 'cust_unfinished_body',
			params: { name: 'Asha' },
			yes: 'cust_send_new_link',
			choices: {
				of: [
					{ key: 'email', label: 'email: a@b.co' },
					{ key: 'sms', label: 'sms: +919000000000' },
				],
				on: ['email'],
				none: 'at_least_one_channel_required',
			},
		});
		expect(gateway.resendActivation).not.toHaveBeenCalled();

		// Without a name the email stands for them; what they don't have is not offered.
		const plain = ready(waits({ displayName: undefined, phone: null }));
		await plain.choose('active');
		expect(plain.start.mock.lastCall?.[0]).toMatchObject({
			params: { name: 'a@b.co' },
			choices: { of: [{ key: 'email' }], on: ['email'] },
		});
		const bare = ready(waits({ displayName: undefined, email: null }));
		await bare.choose('active');
		expect(bare.start.mock.lastCall?.[0]).toMatchObject({
			params: { name: '' },
			choices: { of: [{ key: 'sms' }], on: ['sms'] },
		});
	});

	it('is taken for one who finished, also when they did so while the page was open', async () => {
		const finished = ready(waits({ activatedAt: FIRST }));
		await finished.choose('active');
		expect([finished.status(), finished.modal.open.mock.calls.length]).toEqual(['active', 0]);

		const { choose, status, modal } = ready(waits({ status: 'pending' }));
		readAgain = () => customer.set(saved({ activatedAt: SECOND, updatedAt: SECOND }));
		await choose('active');
		expect([status(), modal.open.mock.calls.length]).toEqual(['active', 0]);

		const unread = ready(undefined);
		await unread.choose('active');
		expect(unread.modal.open).not.toHaveBeenCalled();
	});

	it('sends the link once, says so, and keeps what was typed beside the status the account has now', async () => {
		const { page, choose, answers, gateway, notification, status } = ready();
		page.form.patchValue({ displayName: 'Asha Roy' });
		gateway.resendActivation.mockReturnValue(of(waits({ status: 'pending', updatedAt: SECOND })));
		answers(Promise.resolve(['sms']));
		await choose('active');
		await settle();
		expect(gateway.resendActivation).toHaveBeenCalledExactlyOnceWith('c1', {
			activationChannels: ['sms'],
			expectedUpdatedAt: FIRST,
		});
		expect(notification.showSuccess).toHaveBeenCalledExactlyOnceWith('cust_new_link_sent Asha');
		expect(client.invalidateQueries.mock.calls.map(([asked]) => asked.queryKey)).toEqual([
			['admin-customers'],
			['admin-customer', 'c1'],
		]);
		expect([status(), page.form.value.displayName]).toEqual(['pending', 'Asha Roy']);
		// The next save is made from the account as the link left it.
		page.submit();
		await settle();
		expect(gateway.update).toHaveBeenCalledWith(
			'c1',
			expect.objectContaining({ expectedUpdatedAt: SECOND, displayName: 'Asha Roy', status: 'pending' }),
		);
	});

	it('leaves the next save refused when somebody else changed the customer meanwhile', async () => {
		const { page, choose, answers, gateway } = ready();
		page.form.patchValue({ displayName: 'Asha Roy' });
		gateway.resendActivation.mockReturnValue(
			of(waits({ status: 'pending', displayName: 'Asha Sen', updatedAt: SECOND })),
		);
		answers(Promise.resolve(['email']));
		await choose('active');
		await settle();
		page.submit();
		await settle();
		expect(gateway.update).toHaveBeenCalledWith('c1', expect.objectContaining({ expectedUpdatedAt: FIRST }));
	});
});

const checkedAddress = {
	label: 'Home',
	fullName: 'Kavita Iyer',
	line1: '12 Rash Behari Avenue',
	city: 'Kolkata',
	state: 'West Bengal',
	subdivisionCode: 'WB',
	postalCode: '700026',
	countryCode: 'IN',
	mobile: { countryCallingCode: '91', number: '9831122334' },
	isDefault: false,
};

describe('FormCustomer status', () => {
	it('names each status in the admin’s language', () => {
		const { page } = setup();
		expect(page.statusOptions()).toEqual([
			{ value: 'pending', label: 'cust_status_pending' },
			{ value: 'active', label: 'active' },
			{ value: 'disabled', label: 'product_status_disabled' },
			{ value: 'locked', label: 'ur_status_locked' },
		]);
	});
});

describe('FormCustomer address popup (ad04–ad05)', () => {
	const opened = (modal: { open: ReturnType<typeof vi.fn> }, result: Promise<unknown>) => {
		const start = vi.fn();
		modal.open.mockReturnValue({ componentInstance: { start }, result });
		return start;
	};

	it('saves a saved customer’s address through the checked route and refreshes the page', async () => {
		const { page, modal, notification } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		const start = opened(modal, Promise.resolve(checkedAddress));
		page.form.patchValue({ displayName: 'Kavita Iyer' });
		page.openAddressModal();
		// The size on the dialog itself, which the tablet rule for large pop-ups needs.
		expect(modal.open).toHaveBeenCalledWith(
			CustomerAddressPopup,
			expect.objectContaining({ size: 'lg', windowClass: 'theme-modal' }),
		);
		expect(start).toHaveBeenCalledWith(
			expect.objectContaining({ customerId: 'c1', customerName: 'Kavita Iyer', firstAddress: false }),
		);
		await settle();
		expect(notification.showSuccess).toHaveBeenCalledWith('cust_address_saved');
	});

	it('opens a row for editing with that row', () => {
		const { page, modal } = setup('edit', 'c1');
		const customerUpdatedAt = '2026-12-31T10:00:00.000Z';
		customer.set({ ...saved(), updatedAt: customerUpdatedAt });
		TestBed.tick();
		const start = opened(modal, new Promise(() => undefined));
		page.openAddressModal(address());
		expect(start).toHaveBeenCalledWith(expect.objectContaining({ row: address(), customerUpdatedAt }));
	});

	it('keeps a new customer’s address and sends it with the customer', async () => {
		const { page, modal, gateway } = setup();
		opened(modal, Promise.resolve(checkedAddress));
		page.openAddressModal();
		await settle();
		expect(page.addresses()).toMatchObject([
			{ label: 'Home', country: 'IN', phone: '+91 9831122334', isDefault: true },
		]);
		page.form.patchValue(profile);
		page.submit();
		await settle();
		expect(gateway.create).toHaveBeenCalledWith(
			expect.objectContaining({ addresses: [{ ...checkedAddress, isDefault: true }] }),
			expect.any(HttpContext),
		);
	});

	it('a dismissed popup changes nothing', async () => {
		const { page, modal } = setup();
		opened(modal, Promise.reject(new Error('dismissed')));
		page.openAddressModal();
		await settle();
		expect(page.addresses()).toEqual([]);
	});
});

describe('FormCustomer theme address dialog (unused, cleanup list)', () => {
	it('waits for its template', () => {
		const { page, modal } = setup();
		page.openThemeAddressModal();
		expect(modal.open).not.toHaveBeenCalled();
	});

	it('opens on the chosen country', () => {
		const { page, modal } = setup('create', null, '<ng-template #addAddressModal></ng-template>');
		page.openThemeAddressModal();
		expect(modal.open).toHaveBeenCalledOnce();
		page.addressForm.patchValue({ country_id: '' });
		page.openThemeAddressModal();
		expect(modal.open).toHaveBeenCalledTimes(2);
	});

	it('clears the state when the country changes on a row', () => {
		const { page } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		page.addressCountryChange(0, { value: 840 } as never);
		expect(page.addressGroupAt(0).value).toMatchObject({ country_id: 840, state_id: '' });
		page.addressCountryChange(0, undefined as never);
		expect(page.addressGroupAt(0).value.country_id).toBe(840);
	});

	it('stops on an incomplete address', () => {
		const { page, modal } = setup();
		page.addressForm.patchValue({ country_id: 356 });
		page.submitAddress();
		expect(modal.dismissAll).not.toHaveBeenCalled();
	});

	it('keeps drafts while creating, the first as default', () => {
		const { page, modal } = setup();
		page.addressForm.patchValue(addressValue);
		page.submitAddress();
		expect(page.addresses()[0]).toMatchObject({ isDefault: true, country: 'IN', state: 'West Bengal' });
		expect(modal.dismissAll).toHaveBeenCalledOnce();
		page.addressForm.patchValue(addressValue);
		page.submitAddress();
		expect(page.addresses()[1]?.isDefault).toBe(false);
		page.addressForm.patchValue({ ...addressValue, isDefault: true, label: ' Work ', line2: ' Flat ' });
		page.submitAddress();
		expect(page.addresses().map((row) => row.isDefault)).toEqual([false, false, true]);
		expect(page.addresses()[2]).toMatchObject({ label: 'Work', line2: 'Flat' });
	});

	it('falls back to India for a country with no code, and no state name', () => {
		const { page } = setup();
		page.addressForm.patchValue({ ...addressValue, country_id: 999, state_id: 77 });
		page.submitAddress();
		expect(page.addresses()[0]).toMatchObject({ country: 'IN', state: '' });
		page.addressForm.controls['state_id']?.clearValidators();
		page.addressForm.patchValue({ ...addressValue, state_id: '' });
		page.addressForm.controls['state_id']?.updateValueAndValidity();
		page.submitAddress();
		expect(page.addresses()[1]).toMatchObject({ state: '' });
	});

	it('adds to a saved customer, and needs an id', async () => {
		const { page, gateway, modal } = setup('edit', 'c1');
		page.addressForm.patchValue(addressValue);
		page.submitAddress();
		await settle();
		expect(gateway.addAddress).toHaveBeenCalledOnce();
		expect(modal.dismissAll).toHaveBeenCalledOnce();
		const noId = setup('edit');
		noId.page.addressForm.patchValue(addressValue);
		noId.page.submitAddress();
		expect(noId.gateway.addAddress).not.toHaveBeenCalled();
	});
});

describe('FormCustomer saved rows', () => {
	const row = () => {
		const parts = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		return parts;
	};

	it('stops on an invalid row', () => {
		const { page, gateway } = row();
		page.addressGroupAt(0).patchValue({ fullName: '' });
		page.saveAddressAt(0);
		expect(gateway.updateAddress).not.toHaveBeenCalled();
	});

	it('saves a row', async () => {
		const { page, gateway } = row();
		page.saveAddressAt(0);
		await settle();
		expect(gateway.updateAddress).toHaveBeenCalledWith('c1', 'a1', expect.objectContaining({ fullName: 'Asha' }));
	});

	it('needs ids to save', () => {
		const { page, gateway } = row();
		page.addressGroupAt(0).patchValue({ id: '' });
		page.saveAddressAt(0);
		expect(gateway.updateAddress).not.toHaveBeenCalled();
		page.addressGroupAt(0).patchValue({ id: null });
		page.saveAddressAt(0);
		expect(gateway.updateAddress).not.toHaveBeenCalled();
	});

	it('sends empty text for row controls that hold nothing', () => {
		const { page, gateway } = row();
		const group = page.addressGroupAt(0);
		for (const name of ['fullName', 'line1', 'city', 'postalCode', 'country_code', 'phone']) {
			group.controls[name]?.clearValidators();
		}
		group.patchValue({
			label: null,
			line2: null,
			fullName: null,
			line1: null,
			city: null,
			postalCode: null,
			country_code: null,
			phone: null,
		});
		group.updateValueAndValidity();
		page.saveAddressAt(0);
		expect(gateway.updateAddress).toHaveBeenCalledWith(
			'c1',
			'a1',
			expect.objectContaining({ fullName: '', line1: '', phone: '', label: undefined }),
		);
	});

	it('makes one row the default', () => {
		const { page, gateway } = setup('edit', 'c1');
		customer.set(saved({ addresses: [address(), address({ id: 'a2', isDefault: false })] }));
		TestBed.tick();
		page.onDefaultToggle(1, { target: { checked: true } } as never);
		expect(page.addressGroupAt(0).value.isDefault).toBe(false);
		expect(page.addressGroupAt(1).value.isDefault).toBe(true);
		expect(gateway.updateAddress).toHaveBeenCalledOnce();
	});

	it('updates a draft row and keeps one default', () => {
		const { page } = setup();
		page.addressForm.patchValue(addressValue);
		page.submitAddress();
		page.addressForm.patchValue(addressValue);
		page.submitAddress();
		TestBed.tick();
		page.addressGroupAt(1).patchValue({ isDefault: true, city: 'Howrah' });
		page.saveAddressAt(1);
		expect(page.addresses()[0]?.isDefault).toBe(false);
		expect(page.addresses()[1]).toMatchObject({ city: 'Howrah', isDefault: true });
		TestBed.tick();
		page.addressGroupAt(0).patchValue({ city: 'Salt Lake' });
		page.saveAddressAt(0);
		expect(page.addresses()[1]?.isDefault).toBe(true);
	});

	it('asks before deleting a real row', () => {
		const { page } = row();
		const openModal = vi.fn();
		Object.defineProperty(page, 'DeleteModal', { value: () => ({ openModal }) });
		page.confirmDeleteAddress(0);
		expect(openModal).toHaveBeenCalledWith('delete', { id: 'a1', index: 0 });
		page.addressGroupAt(0).patchValue({ id: '' });
		page.confirmDeleteAddress(0);
		page.addressGroupAt(0).patchValue({ id: null });
		page.confirmDeleteAddress(0);
		expect(openModal).toHaveBeenCalledOnce();
	});

	it('copes with the delete dialog being absent', () => {
		const { page } = row();
		expect(() => page.confirmDeleteAddress(0)).not.toThrow();
	});

	it('deletes a saved row after confirmation', async () => {
		const { page, gateway, notification } = row();
		page.onDeleteConfirmed({ actionToPerform: 'other', data: {} } as never);
		page.onDeleteConfirmed({ actionToPerform: 'delete', data: {} } as never);
		page.onDeleteConfirmed({ actionToPerform: 'delete' } as never);
		expect(gateway.deleteAddress).not.toHaveBeenCalled();
		page.onDeleteConfirmed({ actionToPerform: 'delete', data: { id: 'a1' } } as never);
		await settle();
		expect(gateway.deleteAddress).toHaveBeenCalledWith('c1', 'a1');
		expect(notification.showSuccess).toHaveBeenCalledWith('address_deleted_successfully');
	});

	it('removes a draft, and needs an id for a saved row', () => {
		const { page } = setup();
		page.addressForm.patchValue(addressValue);
		page.submitAddress();
		const id = page.addresses()[0]?.id;
		page.onDeleteConfirmed({ actionToPerform: 'delete', data: { id } } as never);
		expect(page.addresses()).toEqual([]);
		const noId = setup('edit');
		noId.page.onDeleteConfirmed({ actionToPerform: 'delete', data: { id: 'a1' } } as never);
		expect(noId.gateway.deleteAddress).not.toHaveBeenCalled();
	});
});

describe('FormCustomer tabs and address cards (ad04)', () => {
	it('shows Login and security only when activation can be resent', () => {
		const { page } = setup('edit', 'c1');
		customer.set(saved({ status: 'active' }));
		TestBed.tick();
		const keys = page.tabs().map((tab) => tab.key);
		expect(keys.slice(0, 4)).toEqual(['details', 'addresses', 'orders', 'offers']);
		expect(keys.includes('security')).toBe(page.canResendActivation());
	});

	it('asks for the orders only on the Orders tab, and draws them with the list’s pills', () => {
		const { page, router } = setup('edit', 'c1');
		customer.set(saved());
		ordersAsked.length = 0;
		customerOrders.set({
			items: [
				{
					id: 'o1',
					orderNumber: 'ST-2611-482190',
					status: 'awaiting_payment',
					totalAmount: 1500,
					createdAt: '2026-11-20T10:00:00Z',
				},
			],
			meta: { total: 1, page: 1, pageSize: 30, totalPages: 1, hasNext: false, hasPrev: false },
		});
		page.tab.set('orders');
		page.onOrdersTableChange({ page: 2, paginate: 15 });
		const table = page.ordersTable();
		expect(table.total).toBe(1);
		expect(table.data[0]).toMatchObject({ id: 'o1', number: '<b>ST-2611-482190</b>' });
		expect(table.data[0]?.status).toContain('status-pending');
		page.openOrder(table.data[0]!);
		expect(router.navigateByUrl).toHaveBeenCalledWith('/order/details/o1');
	});

	it('writes the card lines: one address line, the postal label per country, the phone', () => {
		const { page } = setup('edit', 'c1');
		const row = address({ countryCode: 'IN', mobile: { countryCallingCode: '91', number: '9831122334' } });
		expect(page.addressLine(row)).toBe('Line 1, Line 2, Kolkata, West Bengal, India');
		expect(page.postalLabelKey(row)).toBe('addr_postal_pin');
		expect(page.postalLabelKey(address({ country: 'GB' }))).toBe('addr_postal_postcode');
		expect(page.postalLabelKey(address({ country: 'FR' }))).toBe('addr_postal_postal');
		expect(page.phoneText(row)).toBe('+91 9831122334');
		expect(page.phoneText(address())).toBe('+919000000000');
	});

	it('the radio makes an address the default', async () => {
		const { page, gateway, notification } = setup('edit', 'c1');
		customer.set(saved());
		TestBed.tick();
		page.makeDefaultAddress(address({ isDefault: true }));
		expect(gateway.updateAddress).not.toHaveBeenCalled();
		page.makeDefaultAddress(address({ id: 'a2', isDefault: false }));
		await settle();
		expect(gateway.updateAddress).toHaveBeenCalledWith('c1', 'a2', { isDefault: true });
		expect(notification.showSuccess).toHaveBeenCalledWith('cust_address_saved');
	});

	it('the card’s delete asks first', () => {
		const { page } = setup('edit', 'c1');
		const openModal = vi.fn();
		Object.defineProperty(page, 'DeleteModal', { value: () => ({ openModal }) });
		page.confirmDeleteRow(address({ id: 'a7' }));
		expect(openModal).toHaveBeenCalledWith('delete', { id: 'a7' });
	});
});
