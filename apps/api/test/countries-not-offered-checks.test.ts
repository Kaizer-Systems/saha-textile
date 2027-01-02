import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import type { BusinessWrite, CountryNotOfferedRecord, SupplierWrite } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AddressBookService } from '../src/addresses/address-book.service';
import { BusinessAddressesService } from '../src/admin-orders/business-addresses.service';
import { AdminCustomersService } from '../src/admin/admin-customers.service';
import { CustomerLifecycleService } from '../src/admin/customer-lifecycle.service';
import { phoneToSave } from '../src/auth/account-phone';
import { SignupService } from '../src/auth/signup.service';
import { CountryOffer } from '../src/countries/country-offer';
import { GiftCardCatalogueService } from '../src/gift-cards/gift-card-catalogue.service';
import { ConsoleNotificationAdapter } from '../src/infra/console-notification.adapter';
import { BusinessesService } from '../src/orders-setup/businesses.service';
import { SuppliersService } from '../src/purchasing/suppliers.service';
import { SandboxNotificationOutbox } from '../src/sandbox/sandbox-outbox.adapters';
import { ContactChangeService } from '../src/storefront/contact-change.service';
import { NOW, checkoutCopy, request, shopper } from './checkout-copy';
import { refusalsInWords } from './refusals-in-words';
import { plainSteps } from './plain-steps';

refusalsInWords('ord_problem_', 'ord_request_problem_', 'ord_close_problem_', 'ord_rupees_problem_', 'undo_problem_');

/**
 * Every place a country or a mobile is taken, with San Marino on Settings › Countries we don't offer (owner, 24 Dec
 * 2026): the save is refused by the country's name before anything is written. A saved address there stays as it is and
 * is saved again only with an offered country; any other record saved there earlier can still be changed.
 */
const SAN_MARINO = {
	code: 'SM',
	name: 'San Marino',
	callingCode: '378',
} as CountryNotOfferedRecord;
const offer = new CountryOffer({ listed: async () => [SAN_MARINO] }, new LibphonenumberPhoneCodes());
const MOBILE = { countryCallingCode: '378', number: '66661212' };

const refused = (path: string) => ({
	response: {
		issues: [
			{
				path,
				message: 'We don’t offer San Marino.',
				code: 'country_not_offered',
				params: { country: 'San Marino', countryCode: 'SM' },
			},
		],
	},
});
const none = {} as never;
/** Reached only when the country check let the request through. */
const reached = (what: string) => () => {
	throw new Error(what);
};

const typed = (countryCode: string) => ({
	label: 'Home',
	isDefault: false,
	fullName: 'Maria Rossi',
	line1: '1 Contrada Omagnano',
	city: 'San Marino',
	postalCode: '47890',
	countryCode,
	mobile: { countryCallingCode: '39', number: '3123456789' },
});
const book = (addresses: object[] = []) => {
	const written = vi.fn();
	const service = new AddressBookService(
		{
			country: async (code: string) => ({
				code,
				name: 'A country',
				callingCode: '39',
				subdivisionLabel: 'state',
				postalCodeLabel: 'postcode',
				postalCodeRequired: false,
				postalCodePattern: null,
				mobileLengths: [10],
				hasSubdivisions: false,
				subdivisions: [],
			}),
			mobileLengths: async () => null,
		} as never,
		{
			findById: async () => ({ id: 'cus_1', status: 'active', addresses }),
			addAddress: written,
			replaceAddress: async (_id: string, row: { id: string }) => (written(row), { addresses: [row] }),
		} as never,
		offer,
		plainSteps,
	);
	return { service, written };
};

describe('addresses', () => {
	it('refuses a new address there, and an edited one until an offered country is picked', async () => {
		const empty = book();
		await expect(empty.service.add('cus_1', typed('SM') as never)).rejects.toMatchObject(refused('countryCode'));
		expect(empty.written).not.toHaveBeenCalled();

		const saved = { ...typed('SM'), id: 'adr_1', country: 'SM' };
		const { service, written } = book([saved]);
		const street = { ...typed('SM'), line1: '2 Via Piana' };
		await expect(service.replace('cus_1', 'adr_1', street as never)).rejects.toMatchObject(refused('countryCode'));
		for (const change of [{ city: 'Serravalle' }, { isDefault: true }])
			await expect(service.patch('cus_1', 'adr_1', change)).rejects.toMatchObject(refused('countryCode'));
		expect(written).not.toHaveBeenCalled();
		await service.replace('cus_1', 'adr_1', { ...street, countryCode: 'IT' } as never);
		expect(written.mock.calls.map(([row]) => [row.countryCode, row.line1])).toEqual([['IT', '2 Via Piana']]);
		// A number of a listed country is refused the same way, on its own box.
		const number = book([{ ...typed('IT'), id: 'adr_3', country: 'IT', altMobile: MOBILE }]);
		await expect(number.service.patch('cus_1', 'adr_3', { line1: '2 Via Piana' })).rejects.toMatchObject(
			refused('altMobile'),
		);
		expect(number.written).not.toHaveBeenCalled();
		// Moving another address there is new.
		const home = book([{ ...typed('IT'), id: 'adr_2', country: 'IT' }]);
		await expect(home.service.patch('cus_1', 'adr_2', { countryCode: 'SM' })).rejects.toMatchObject(
			refused('countryCode'),
		);
	});

	it('treats a business’s delivery addresses the same', async () => {
		const saved = { ...typed('SM'), id: 'adr_1', country: 'SM' };
		const business = { id: 'biz_1', revision: 1, addresses: [saved] };
		const save = vi.fn(async (next: object) => next);
		const service = new BusinessAddressesService(
			{ findById: async () => business, save } as never,
			book().service,
			plainSteps,
		);
		await expect(service.add('biz_1', typed('SM') as never)).rejects.toMatchObject(refused('countryCode'));
		await expect(
			service.replace('biz_1', 'adr_1', { ...typed('SM'), line1: '2 Via Piana', revision: 1 } as never),
		).rejects.toMatchObject(refused('countryCode'));
		expect(save).not.toHaveBeenCalled();
		await service.replace('biz_1', 'adr_1', { ...typed('IT'), revision: 1 } as never);
		expect(save).toHaveBeenCalledTimes(1);
	});

	it('refuses the shop’s checkout with an address saved there, by the country’s name', async () => {
		const customer = { id: 'cus_1', status: 'active', addresses: [{ ...typed('SM'), id: 'adr_1', country: 'SM' }] };
		const checkout = checkoutCopy(() => ({ quantity: 1, deliveryINR: 0 }) as never, {
			onStart: () => undefined,
			addressBook: book().service,
			customers: { findById: async () => customer as never },
		});
		await expect(
			checkout.quote(request({ delivery: { kind: 'saved', savedAddressId: 'adr_1' } }), shopper('cus_1'), NOW),
		).rejects.toMatchObject(refused('countryCode'));
	});
});

describe('sign-up', () => {
	const later = () => new Date(Date.now() + 600_000).toISOString();
	const field = (value: string | null, verified = false) => ({
		value,
		verified,
		locked: false,
		sends: 0,
		lastSentAt: null,
	});
	const record = (phone: string | null, verified = false) =>
		({
			id: 'psu_1',
			sessionKey: 'psk_1',
			origin: 'password',
			email: field('maria@example.test'),
			phone: field(phone, verified),
			expiresAt: later(),
			absoluteExpiresAt: later(),
		}) as never;
	const signUp = () => {
		const pending = {
			start: vi.fn(async (row: object) => row),
			open: vi.fn(async (row: object) => row),
			setFieldValue: vi.fn(async (_id: string, name: string, value: string) => ({ [name]: field(value) })),
			claimSend: vi.fn(async () => record('+393123456789')),
		};
		const auth = {
			normalizeEmail: (email: string) => email,
			phoneToSave: (typed: string, path: string) => phoneToSave(new LibphonenumberPhoneCodes(), typed, path),
			reserveCodeSend: vi.fn(async () => ({ decision: { allowed: true }, giveBack: async () => undefined })),
			issueOtp: vi.fn(async () => 'sent'),
		};
		const service = new SignupService(none, pending as never, none, none, auth as never, offer);
		return { service, pending, auth };
	};
	const form = (phone?: string) => ({
		sessionKey: 'psk_1',
		origin: 'password' as const,
		email: 'maria@example.test',
		phone,
		marketingOptIn: false,
	});

	it('does not begin with a mobile there, and begins with any other, or with none yet', async () => {
		const { service, pending } = signUp();
		await expect(service.start(form(' +37866661212 '))).rejects.toMatchObject(refused('phone'));
		expect(pending.open).not.toHaveBeenCalled();
		await service.start(form('+393123456789'));
		await service.start(form());
		expect(pending.open).toHaveBeenCalledTimes(2);
	});

	it('does not take a mobile there when the number is changed', async () => {
		const { service, pending } = signUp();
		await expect(service.setField(record(null), 'phone', '+37866661212')).rejects.toMatchObject(refused('phone'));
		expect(pending.setFieldValue).not.toHaveBeenCalled();
		await service.setField(record(null), 'phone', '+393123456789');
		// An email names no country, whatever it reads like.
		await service.setField(record(null), 'email', '+37866661212@example.test');
		expect(pending.setFieldValue).toHaveBeenCalledTimes(2);
	});

	it('sends no code to a mobile whose country was listed after it was typed, and counts nothing', async () => {
		const { service, pending, auth } = signUp();
		await expect(service.requestOtp(record('+37866661212'), 'phone', '1.2.3.4')).rejects.toMatchObject(
			refused('phone'),
		);
		for (const untouched of [pending.claimSend, auth.reserveCodeSend, auth.issueOtp])
			expect(untouched).not.toHaveBeenCalled();
		// The email's code still goes, and so does the code to any other mobile.
		await service.requestOtp(record('+37866661212'), 'email', '1.2.3.4');
		await service.requestOtp(record('+393123456789'), 'phone', '1.2.3.4');
		expect(auth.issueOtp).toHaveBeenCalledTimes(2);
		// A number proved before its country was listed asks for no code: there is nothing left to refuse.
		const proved = record('+37866661212', true);
		expect(await service.requestOtp(proved, 'phone', '1.2.3.4')).toBe(proved);
	});
});

describe('customers and businesses', () => {
	it('refuses Add customer with a mobile there', async () => {
		const service = new AdminCustomersService(
			none,
			none,
			none,
			none,
			new LibphonenumberPhoneCodes(),
			null,
			null,
			offer,
		);
		const add = (phone: string) =>
			service.create({
				email: 'maria@example.test',
				phone,
				displayName: 'Maria',
				activationChannels: ['email'],
			} as never);
		await expect(add('+37866661212')).rejects.toMatchObject(refused('phone'));
		// Any other mobile goes on to the next step.
		await expect(add('+393123456789')).rejects.toThrow(TypeError);
	});

	it('refuses staff moving a customer to a mobile there, unless theirs is there already', async () => {
		const service = (phone: string | null) =>
			new CustomerLifecycleService(
				{ withTransaction: reached('past the check') } as never,
				{
					findById: async () => ({ id: 'cus_1', status: 'active', email: 'maria@example.test', phone }),
					findByEmail: async () => null,
				} as never,
				none,
				{ revokeAllForUser: async () => 0 } as never,
				{ revokeAllForUser: async () => 0 } as never,
				{ revokeAllForUser: async () => 0 } as never,
				{ revokeOpenFor: async () => 0 } as never,
				{ findByCustomerId: async () => null, deleteByCustomerId: async () => true } as never,
				none,
				new LibphonenumberPhoneCodes(),
				null,
				{ send: vi.fn() } as never,
				offer,
			);
		const actor = { userId: 'adm_1', requestId: null } as never;
		const move = (from: string | null) =>
			service(from).changeSignInAddress('cus_1', { phone: '+37866661212' }, actor);
		await expect(move('+919830012345')).rejects.toMatchObject(refused('phone'));
		await expect(move(null)).rejects.toMatchObject(refused('phone'));
		await expect(move('+37866660000')).rejects.toThrow('past the check');
		// A new email names no country.
		await expect(
			service(null).changeSignInAddress('cus_1', { email: 'maria.r@example.test' }, actor),
		).rejects.toThrow('past the check');
	});

	it('refuses a profile mobile there for anybody: its code goes by SMS, which is never sent', async () => {
		const start = vi.fn();
		const service = new ContactChangeService(
			{ start } as never,
			none,
			none,
			none,
			none,
			none,
			{
				assertStepUp: async () => undefined,
				publicCustomer: async () => ({ email: 'maria@example.test', phone: '+37866660000' }),
				phoneToSave: (typed: string) => typed,
			} as never,
			null,
			offer,
		);
		await expect(
			service.start({ customerId: 'cus_1', field: 'phone', rawValue: '+37866661212', proof: {}, ip: '1.2.3.4' }),
		).rejects.toMatchObject(refused('newPhone'));
		expect(start).not.toHaveBeenCalled();
	});

	it('refuses a gift card’s recipient there', async () => {
		const service = new GiftCardCatalogueService(none, none, { mobileLengths: async () => null }, offer, none);
		await expect(
			service.orderCard('line_1', {
				designId: 'gd_1',
				amount: 1_000,
				currency: 'INR',
				delivery: 'send',
				recipientName: 'Maria',
				recipientContact: 'maria@example.test',
				recipientMobile: MOBILE,
			} as never),
		).rejects.toMatchObject(refused('recipientMobile'));
	});

	it('refuses a new supplier there, and keeps one saved there earlier', async () => {
		const supplier = (countryCode?: string) =>
			({
				legalName: 'Tessuti',
				revision: 0,
				...(countryCode ? { abroad: { countryCode } } : {}),
			}) as SupplierWrite;
		const service = (saved: object | null) =>
			new SuppliersService(
				{ findById: async () => saved } as never,
				none,
				none,
				none,
				none,
				{ nameOf: reached('past the check') } as never,
				none,
				none,
				none,
				none,
				none,
				none,
				null,
				offer,
			);
		await expect(service(null).create(supplier('SM'), null)).rejects.toMatchObject(refused('abroad.countryCode'));
		await expect(service(null).create(supplier(), null)).rejects.toThrow('past the check');
		await expect(
			service({ id: 'sup_1', abroad: { countryCode: 'SM' } }).update('sup_1', supplier('SM'), null),
		).rejects.toThrow('past the check');
		await expect(service({ id: 'sup_1' }).update('sup_1', supplier('SM'), null)).rejects.toMatchObject(
			refused('abroad.countryCode'),
		);
	});

	it('refuses a new business there, and keeps one saved there earlier', async () => {
		const business = {
			legalName: 'Tessuti',
			revision: 1,
			customer: null,
			sellsToUs: false,
			abroad: { countryCode: 'SM' },
		} as unknown as BusinessWrite;
		const service = (saved: object | null) =>
			new BusinessesService(
				{ findById: async () => saved } as never,
				none,
				{ findById: reached('past the check') } as never,
				none,
				none,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				offer,
			);
		await expect(service(null).create(business, null, true, true)).rejects.toMatchObject(
			refused('abroad.countryCode'),
		);
		await expect(
			service({ id: 'biz_1', roles: { supplier: false, customer: null }, revision: 1 }).update(
				'biz_1',
				business,
				null,
				true,
				true,
			),
		).rejects.toMatchObject(refused('abroad.countryCode'));
		const zoned = { ...business, customer: { zoneId: 'zone_w' } } as unknown as BusinessWrite;
		const roles = { supplier: false, customer: null };
		const there = { id: 'biz_1', roles, abroad: { countryCode: 'SM' }, revision: 1 };
		await expect(service(there).update('biz_1', zoned, null, true, true)).rejects.toThrow('past the check');
	});
});

describe('the senders without MSG91', () => {
	const sms = { channel: 'sms', category: 'transactional', templateKey: 'order_confirmed' } as const;

	it('send no SMS there, on this computer and in the sandbox, and leave the email alone', async () => {
		const store = { recordOutbox: vi.fn(async () => ({ id: 'sbx_1' })) };
		for (const sender of [
			new ConsoleNotificationAdapter(null, offer),
			new SandboxNotificationOutbox(store as never, null, offer),
		]) {
			expect((await sender.send({ ...sms, destination: '+37866661212' })).status).toBe(
				'suppressed_country_not_offered',
			);
			expect(store.recordOutbox).not.toHaveBeenCalled();
			expect((await sender.send({ ...sms, destination: '+919830012345' })).status).toBe('sent');
			expect((await sender.send({ ...sms, channel: 'email', destination: 'maria@example.test' })).status).toBe(
				'sent',
			);
		}
		expect(store.recordOutbox).toHaveBeenCalledTimes(2);
	});
});
