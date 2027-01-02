import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import { DuplicateIdentifierError } from '@saha-textile/core-domain';
import { ConflictException } from '@nestjs/common';
import { type CountryNotOfferedRecord, CreateCustomerRequest, type Customer } from '@saha-textile/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminCustomersService } from '../src/admin/admin-customers.service';
import { CountryOffer } from '../src/countries/country-offer';
import type { SavedSetting, SettingsLine, SettingsSteps } from '../src/infra/settings-log';
import { activationLinksInMemory } from './activation-links-copy';
import { plainSteps } from './plain-steps';

const customerFixture = (overrides: Partial<Customer> = {}): Customer => ({
	id: 'cus_test_1',
	email: 'shopper@example.test',
	emailVerified: false,
	phone: '+919876543210',
	phoneVerified: false,
	displayName: 'Shopper',
	status: 'pending',
	identities: [{ provider: 'password', email: 'shopper@example.test' }],
	addresses: [],
	contacts: [],
	savedSizes: [],
	measurementProfiles: [],
	guestCartId: null,
	createdAt: '2026-08-13T00:00:00.000Z',
	updatedAt: '2026-08-13T00:00:00.000Z',
	...overrides,
});

describe('AdminCustomersService', () => {
	const customers = {
		list: vi.fn(),
		findById: vi.fn(),
		hold: vi.fn(),
		findByEmail: vi.fn(),
		create: vi.fn(),
		update: vi.fn(),
		setStatus: vi.fn(),
		addAddress: vi.fn(),
		updateAddress: vi.fn(),
		deleteAddress: vi.fn(),
	};
	const notifications = {
		send: vi.fn(async () => ({ status: 'sent' as const, providerMessageId: null, outboxEntryId: 'o1' })),
	};
	const { links, resets, waiting } = activationLinksInMemory({ notifications, customers }, 'https://shop.example');
	const orders = { listByUser: vi.fn() };

	const service = (log?: SettingsSteps) =>
		new AdminCustomersService(
			customers as never,
			links,
			orders as never,
			plainSteps,
			new LibphonenumberPhoneCodes(),
			null,
			null,
			null,
			log,
		);

	beforeEach(() => {
		vi.clearAllMocks();
		customers.findByEmail.mockResolvedValue(null);
		customers.findById.mockResolvedValue(customerFixture());
		customers.hold.mockImplementation((id: string) => customers.findById(id));
		customers.create.mockImplementation(async (row: Customer) => {
			customers.findById.mockResolvedValue(row);
			return row;
		});
		customers.list.mockResolvedValue({
			items: [],
			meta: { page: 1, pageSize: 24, total: 0, totalPages: 0, hasNext: false, hasPrev: false },
		});
	});

	describe('list', () => {
		it('forwards the query including search filter to the repository', async () => {
			const query = { page: 2, pageSize: 10, q: 'shop', status: 'pending' as const };
			await service().list(query);
			expect(customers.list).toHaveBeenCalledWith(query);
		});

		it('forwards a bare page query when no search filter is set', async () => {
			const query = { page: 1, pageSize: 24 };
			await service().list(query);
			expect(customers.list).toHaveBeenCalledWith(query);
		});
	});

	describe('create', () => {
		it('refuses a phone another customer holds with a readable refusal, not a 500', async () => {
			customers.create.mockRejectedValueOnce(new DuplicateIdentifierError('phone'));
			await expect(
				service().create({
					displayName: 'Dup',
					email: 'dup@example.test',
					phone: '+919876543210',
					activationChannels: ['email'],
				}),
			).rejects.toMatchObject({
				status: 400,
				response: { issues: [expect.objectContaining({ code: 'customer_identifier_taken', path: 'phone' })] },
			});
			expect(notifications.send).not.toHaveBeenCalled();
		});

		it('saves the addresses typed with the customer, with the line in the edit log that one added later leaves', async () => {
			const lines: [SettingsLine, SavedSetting<unknown>][] = [];
			const step: SettingsSteps['step'] = async (line, work) => {
				const saved = await work();
				lines.push([line, saved]);
				return saved.result;
			};
			const address = (id: string, isDefault: boolean) =>
				({ id, label: id, fullName: 'Asha', line1: '1', city: 'Kolkata', country: 'IN', isDefault }) as never;
			const asha = {
				...{ displayName: 'Asha Roy', email: 'asha@example.test', phone: '+919876543210' },
				...{ activationChannels: ['email' as const] },
			};
			const addresses = [address('adr_1', false), address('adr_2', true)];
			const created = await service({ step }).create(asha, { addresses, staff: 'adm_1' });
			expect(created.addresses).toEqual(addresses);
			expect(customers.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ addresses }));
			expect(lines.map(([line]) => line)).toEqual(
				addresses.map(() => ({
					action: 'customer.address.add',
					entityType: 'customer',
					by: 'adm_1',
					about: created.id,
					retentionTier: 'financial_security',
				})),
			);
			expect(lines.map(([, { entityId, diffs }]) => [entityId, diffs])).toEqual(
				addresses.map((added) => [
					created.id,
					[{ field: `addresses.${(added as { id: string }).id}`, before: null, after: added }],
				]),
			);
			// A customer typed without one leaves no such line.
			await service({ step }).create({ ...asha, email: 'rina@example.test' });
			expect(lines).toHaveLength(2);
			expect(customers.create).toHaveBeenLastCalledWith(expect.objectContaining({ addresses: [] }));
		});

		it('creates without a password, mints a reset token, and notifies each channel', async () => {
			const created = await service().create({
				displayName: 'New Shopper',
				email: 'New.Shopper@Example.TEST',
				phone: '+919876543210',
				activationChannels: ['email', 'sms'],
			});

			expect(created.email).toBe('new.shopper@example.test');
			expect(created.status).toBe('pending');
			expect(customers.create).toHaveBeenCalledWith(
				expect.objectContaining({
					email: 'new.shopper@example.test',
					displayName: 'New Shopper',
					status: 'pending',
					phone: '+919876543210',
				}),
			);
			// One link per channel (consent brief, 23 Dec 2026): the link used proves only its own address. Older links end.
			expect(resets.endActivations).toHaveBeenCalledWith(created.id, expect.any(String), 'expired');
			expect(resets.create).toHaveBeenCalledTimes(2);
			expect(resets.create).toHaveBeenCalledWith(
				expect.objectContaining({
					userId: created.id,
					audience: 'storefront',
					consumedAt: null,
					purpose: 'activation',
					channel: 'email',
					sentTo: 'new.shopper@example.test',
				}),
			);
			expect(resets.create).toHaveBeenCalledWith(
				expect.objectContaining({ purpose: 'activation', channel: 'sms', sentTo: '+919876543210' }),
			);
			const [[row]] = resets.create.mock.calls as unknown as [
				[{ usableUntil: string; expiresAt: string; createdAt: string }],
			];
			// Usable for 48 hours; the row stays 30 days more, so a late tap reads "expired".
			expect(Date.parse(row.usableUntil) - Date.parse(row.createdAt)).toBe(48 * 3_600_000);
			expect(Date.parse(row.expiresAt) - Date.parse(row.usableUntil)).toBe(30 * 86_400_000);
			expect(notifications.send).toHaveBeenCalledTimes(2);
			expect(notifications.send).toHaveBeenCalledWith(
				expect.objectContaining({
					channel: 'email',
					templateKey: 'customer_activation',
					destination: 'new.shopper@example.test',
				}),
			);
			expect(notifications.send).toHaveBeenCalledWith(
				expect.objectContaining({
					channel: 'sms',
					templateKey: 'customer_activation',
					destination: '+919876543210',
				}),
			);
			// Every channel gets the shop's activation page on this deployment (owner, 23 Dec 2026) and its own token.
			type Sent = [{ variables: Record<string, string> }];
			const [[first], [second]] = notifications.send.mock.calls as unknown as [Sent, Sent];
			expect(first.variables.activate_url).toBe(
				`https://shop.example/auth/activate?token=${first.variables.token}`,
			);
			// The email's greeting reads {{name}} ("Welcome, {{name}}"): the first name, as the template's note asks.
			expect(first.variables.name).toBe('New');
			expect(first.variables).not.toHaveProperty('displayName');
			expect(second.variables.token).not.toBe(first.variables.token);
			expect(second.variables.name).toBe('New');
			// Both are off the list again.
			expect(waiting.rows.size).toBe(0);
		});

		it('always starts waiting for activation, whatever status is sent', async () => {
			const sent = CreateCustomerRequest.parse({
				displayName: 'Active Already',
				email: 'a@example.test',
				phone: '+919876543210',
				status: 'active',
				activationChannels: ['email'],
			});
			expect(sent).not.toHaveProperty('status');
			expect(await service().create(sent)).toMatchObject({ status: 'pending' });
		});

		it('sends the activation SMS to a mobile abroad too (owner, 24 Dec 2026)', async () => {
			await service().create({
				displayName: 'Abroad',
				email: 'abroad@example.test',
				phone: '+447700900123',
				activationChannels: ['email', 'sms'],
			});
			expect(notifications.send).toHaveBeenCalledTimes(2);
			expect(notifications.send).toHaveBeenCalledWith(expect.objectContaining({ channel: 'email' }));
			expect(notifications.send).toHaveBeenCalledWith(
				expect.objectContaining({ channel: 'sms', destination: '+447700900123' }),
			);
		});

		it('refuses a duplicate live email', async () => {
			customers.findByEmail.mockResolvedValue(customerFixture());
			await expect(
				service().create({
					displayName: 'Dup',
					email: 'shopper@example.test',
					phone: '+919876543210',
					activationChannels: ['email'],
				}),
			).rejects.toBeInstanceOf(ConflictException);
			expect(customers.create).not.toHaveBeenCalled();
		});

		it('refuses SMS activation without a phone', async () => {
			await expect(
				service().create({
					displayName: 'No Phone',
					email: 'nophone@example.test',
					phone: '',
					activationChannels: ['sms'],
				}),
			).rejects.toMatchObject({ response: { issues: [{ code: 'activation_phone_needed' }] } });
			expect(customers.create).not.toHaveBeenCalled();
		});

		it('keeps no phone for a box of spaces, also while a country is not offered', async () => {
			const listed = async () => [
				{ code: 'SM', name: 'San Marino', callingCode: '378' } as CountryNotOfferedRecord,
			];
			const phones = new LibphonenumberPhoneCodes();
			const withCountries = new AdminCustomersService(
				customers as never,
				links,
				orders as never,
				plainSteps,
				phones,
				null,
				null,
				new CountryOffer({ listed }, phones),
			);
			const shopper = {
				displayName: 'No Phone',
				email: 'nophone@example.test',
				activationChannels: ['email' as const],
			};
			expect((await withCountries.create({ ...shopper, phone: '  ' })).phone).toBeNull();
			await expect(withCountries.create({ ...shopper, phone: '+37866661212' })).rejects.toMatchObject({
				response: { issues: [{ path: 'phone' }] },
			});
		});
	});

	describe('update follows offers and activation (consent brief)', () => {
		const consents = { contactChanged: vi.fn(async () => {}), accountClosed: vi.fn(async () => {}) };
		const withConsents = () =>
			new AdminCustomersService(
				customers as never,
				links,
				orders as never,
				plainSteps,
				new LibphonenumberPhoneCodes(),
				null,
				consents as never,
			);

		it('stops both offers when staff block the account, and never writes the sign-in address', async () => {
			customers.findById.mockResolvedValue(customerFixture({ status: 'active' }));
			customers.update.mockImplementation(async (_id: string, patch: Partial<Customer>) =>
				customerFixture(patch),
			);
			await withConsents().update('cus_test_1', { status: 'disabled' }, 'adm_1');
			await withConsents().update('cus_test_1', { status: 'locked' }, 'adm_1');
			await withConsents().update('cus_test_1', { status: 'active', displayName: 'Shopper' }, 'adm_1');
			expect(consents.accountClosed).toHaveBeenCalledTimes(2);
			// The sign-in email and mobile are `CustomerLifecycleService.changeSignInAddress`'s to write.
			expect(consents.contactChanged).not.toHaveBeenCalled();
			for (const [, patch] of customers.update.mock.calls) {
				expect(patch).not.toHaveProperty('email');
				expect(patch).not.toHaveProperty('phone');
			}
		});

		const saved = () =>
			customers.update.mockImplementation(async (_id: string, patch: Partial<Customer>) =>
				customerFixture(patch),
			);

		it('never turns on an account its customer didn’t finish, whatever it stands at', async () => {
			for (const status of ['pending', 'disabled', 'locked'] as const) {
				customers.findById.mockResolvedValue(customerFixture({ status }));
				await expect(withConsents().update('cus_test_1', { status: 'active' }, 'adm_1')).rejects.toMatchObject({
					response: { issues: [expect.objectContaining({ code: 'customer_activation_needed' })] },
				});
			}
			expect(customers.update).not.toHaveBeenCalled();
			saved();
			for (const status of ['pending', 'disabled', 'locked'] as const) {
				customers.findById.mockResolvedValue(
					customerFixture({ status, activatedAt: '2026-08-14T00:00:00.000Z' }),
				);
				await withConsents().update('cus_test_1', { status: 'active' }, 'adm_1');
			}
			expect(customers.update).toHaveBeenCalledTimes(3);
		});

		it('ends every link the customer holds when staff disable or lock the account, and only then', async () => {
			saved();
			for (const status of ['disabled', 'locked'] as const) {
				await withConsents().update('cus_test_1', { status }, 'adm_1');
				expect(resets.expireAllForUser).toHaveBeenLastCalledWith('cus_test_1', expect.any(String));
			}
			await withConsents().update('cus_test_1', { status: 'pending' }, 'adm_1');
			await withConsents().update('cus_test_1', { displayName: 'Shopper' }, 'adm_1');
			expect(resets.expireAllForUser).toHaveBeenCalledTimes(2);
		});

		it('lets an account active from before the moment was kept be turned on again', async () => {
			saved();
			customers.findById.mockResolvedValue(customerFixture({ status: 'active' }));
			await withConsents().update('cus_test_1', { status: 'disabled' }, 'adm_1');
			expect(customers.update).toHaveBeenLastCalledWith('cus_test_1', {
				status: 'disabled',
				activatedAt: '2026-08-13T00:00:00.000Z',
			});
			customers.findById.mockResolvedValue(customerFixture({ status: 'active', createdAt: undefined }));
			await withConsents().update('cus_test_1', { status: 'disabled' }, 'adm_1');
			expect(customers.update).toHaveBeenLastCalledWith('cus_test_1', {
				status: 'disabled',
				activatedAt: expect.stringMatching(/^20\d\d-.*Z$/),
			});
			// One that has the moment keeps it.
			customers.findById.mockResolvedValue(
				customerFixture({ status: 'active', activatedAt: '2026-08-14T00:00:00.000Z' }),
			);
			await withConsents().update('cus_test_1', { status: 'disabled' }, 'adm_1');
			expect(customers.update).toHaveBeenLastCalledWith('cus_test_1', { status: 'disabled' });
		});
	});

	describe('a new link for a customer who never finished', () => {
		const SEEN = '2027-01-02T05:00:00.000Z';
		const resend = (log?: SettingsSteps, expectedUpdatedAt: string | null = SEEN) =>
			service(log).resendActivation('cus_test_1', { activationChannels: ['email'], expectedUpdatedAt }, 'adm_1');

		it('puts an account staff disabled or locked back to waiting, with its line in the edit log', async () => {
			const lines: [SettingsLine, SavedSetting<unknown>][] = [];
			const step: SettingsSteps['step'] = async (line, work) => {
				const saved = await work();
				lines.push([line, saved]);
				return saved.result;
			};
			for (const status of ['disabled', 'locked'] as const) {
				customers.findById.mockResolvedValue(customerFixture({ status, updatedAt: SEEN }));
				customers.update.mockImplementation(async (_id: string, patch: Partial<Customer>) => {
					customers.findById.mockResolvedValue(customerFixture(patch));
					return customerFixture(patch);
				});
				expect(await resend({ step })).toMatchObject({ id: 'cus_test_1', status: 'pending' });
				expect(customers.update).toHaveBeenLastCalledWith('cus_test_1', { status: 'pending' });
				expect(lines.pop()).toMatchObject([
					{ action: 'customer.update', by: 'adm_1', about: 'cus_test_1' },
					{ diffs: [{ field: 'status', before: status, after: 'pending' }] },
				]);
			}
			expect(notifications.send).toHaveBeenCalledTimes(2);
			// One that waits already is not written again.
			expect(await resend({ step })).toMatchObject({ status: 'pending' });
			expect([customers.update.mock.calls.length, lines]).toEqual([2, []]);
		});

		it('leaves an account that somebody else disabled since staff saw it, and minds nothing else they saved', async () => {
			const OLDER = { response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] } };
			customers.findById.mockResolvedValue(customerFixture({ status: 'disabled', updatedAt: SEEN }));
			await expect(resend(undefined, '2027-01-02T04:00:00.000Z')).rejects.toMatchObject(OLDER);
			customers.findById.mockResolvedValue(customerFixture({ status: 'locked', updatedAt: undefined }));
			await expect(resend()).rejects.toMatchObject(OLDER);
			expect([customers.update.mock.calls, notifications.send.mock.calls]).toEqual([[], []]);
			customers.findById.mockResolvedValue(customerFixture({ status: 'pending', updatedAt: SEEN }));
			expect(await resend(undefined, null)).toMatchObject({ status: 'pending' });
		});

		it('is refused for a customer who finished, whatever the account stands at, and for one who is gone', async () => {
			const activatedAt = '2026-08-14T00:00:00.000Z';
			const refused = async (row: Customer | null, code: string) => {
				customers.findById.mockResolvedValue(row);
				await expect(resend()).rejects.toMatchObject({ response: { issues: [{ code }] } });
			};
			await refused(customerFixture({ status: 'active' }), 'customer_already_active');
			await refused(customerFixture({ status: 'active', activatedAt }), 'customer_already_active');
			for (const status of ['pending', 'disabled', 'locked'] as const)
				await refused(customerFixture({ status, activatedAt }), 'customer_signed_up_before');
			await refused(null, 'customer_not_found');
			expect([customers.update.mock.calls, notifications.send.mock.calls]).toEqual([[], []]);
		});
	});

	describe('search filter', () => {
		it('passes q through unchanged so the adapter can apply S1 prefix match', async () => {
			await service().list({ page: 1, pageSize: 24, q: 'MoU' });
			expect(customers.list).toHaveBeenCalledWith(expect.objectContaining({ q: 'MoU' }));
		});
	});
});
