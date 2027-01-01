import { DuplicateIdentifierError } from '@saha-textile/core-domain';
import { ConflictException } from '@nestjs/common';
import type { Customer } from '@saha-textile/contracts';
import type { PasswordResetToken } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminCustomersService } from '../src/admin/admin-customers.service';
import { plainSteps } from './plain-steps';
import { waitingMessagesInMemory, wholeRound } from './waiting-messages-copy';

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
	const config = {
		cookies: { csrfSecret: 'test-csrf-secret' },
		jwt: { refreshSecret: 'test-refresh-secret' },
		media: { shopOrigin: 'https://shop.example' },
	};
	const customers = {
		list: vi.fn(),
		findById: vi.fn(),
		findByEmail: vi.fn(),
		create: vi.fn(),
		update: vi.fn(),
		setStatus: vi.fn(),
		addAddress: vi.fn(),
		updateAddress: vi.fn(),
		deleteAddress: vi.fn(),
	};
	let links: PasswordResetToken[] = [];
	const resets = {
		create: vi.fn(async (token: PasswordResetToken) => void links.push(token)),
		endActivations: vi.fn(async (_userId: string, at: string) => {
			for (const link of links) link.usableUntil = at;
			return links.length;
		}),
		findByHash: vi.fn(async (hash: string) => links.find((link) => link.tokenHash === hash) ?? null),
	};
	const notifications = {
		send: vi.fn(async () => ({ status: 'sent', providerMessageId: null, outboxEntryId: 'o1' })),
	};
	const orders = { listByUser: vi.fn() };

	const service = () =>
		new AdminCustomersService(
			config as never,
			customers as never,
			resets as never,
			notifications as never,
			orders as never,
			plainSteps,
		);

	beforeEach(() => {
		vi.clearAllMocks();
		customers.findByEmail.mockResolvedValue(null);
		customers.findById.mockResolvedValue(customerFixture());
		customers.create.mockImplementation(async (row: Customer) => {
			customers.findById.mockResolvedValue(row);
			return row;
		});
		links = [];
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
				response: { issues: [expect.objectContaining({ code: 'customer_identifier_taken' })] },
			});
			expect(notifications.send).not.toHaveBeenCalled();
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
		});

		it('always starts waiting for activation, whatever status staff send', async () => {
			const created = await service().create({
				displayName: 'Active Already',
				email: 'a@example.test',
				phone: '+919876543210',
				status: 'active',
				activationChannels: ['email'],
			});
			expect(created.status).toBe('pending');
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
	});

	describe('the activation links of one press', () => {
		let waiting: ReturnType<typeof waitingMessagesInMemory>;
		const copy = (keys: object = config.cookies) =>
			new AdminCustomersService(
				{ ...config, cookies: keys } as never,
				customers as never,
				resets as never,
				notifications as never,
				orders as never,
				plainSteps,
				null,
				null,
				undefined,
				undefined,
				waiting.service,
			);
		const sent = () =>
			(
				notifications.send.mock.calls as unknown as [
					{ channel: string; destination: string; idempotencyKey: string; variables: { token: string } },
				][]
			).map(([message]) => message);
		const resend = (by = copy()) => by.resendActivation('cus_test_1', { activationChannels: ['email', 'sms'] });
		/** The server stops right after the step; a minute later another copy's round looks. */
		const stopped = async () => {
			vi.spyOn(waiting.service, 'send').mockResolvedValueOnce(undefined);
			await resend();
			for (const row of waiting.rows.values()) row.heldUntil = 0;
		};
		const round = (by: () => unknown = copy) => {
			by();
			return waiting.service.round(wholeRound);
		};

		beforeEach(() => {
			waiting = waitingMessagesInMemory();
		});

		it('end the older ones, go to the address each was made for, and wait for nothing once sent', async () => {
			await resend();
			const first = sent();
			expect(first.map(({ channel, destination }) => [channel, destination])).toEqual([
				['email', 'shopper@example.test'],
				['sms', '+919876543210'],
			]);
			expect(waiting.rows.size).toBe(0);
			await resend();
			expect(new Set(sent().map(({ idempotencyKey }) => idempotencyKey)).size).toBe(4);
			expect(links.map(({ usableUntil }) => Date.parse(String(usableUntil)) > Date.now())).toEqual([
				false,
				false,
				true,
				true,
			]);
		});

		it('go from another copy when the server stopped after saving them, and say so in no row', async () => {
			await stopped();
			expect(sent()).toEqual([]);
			expect([...waiting.rows.values()]).toMatchObject([
				{ kind: 'customer_activation', recordId: 'cus_test_1', about: { channels: 'email,sms' } },
			]);
			expect(await round()).toBe('finished 1');
			const [email] = sent();
			// The token is made from the message's id each time it is needed, and kept nowhere.
			expect(JSON.stringify([...links, ...waiting.rows.values()])).not.toContain(email?.variables.token);
			expect([sent().length, waiting.rows.size]).toEqual([2, 0]);
		});

		it('are made again with the key before a planned key change', async () => {
			await stopped();
			await round(() => copy({ csrfSecret: 'a-new-secret', csrfSecretPrevious: config.cookies.csrfSecret }));
			expect(sent().map(({ channel }) => channel)).toEqual(['email', 'sms']);
		});

		it('send nothing late for a link that was used, ended or ran out, or whose customer is gone', async () => {
			await stopped();
			const [email, sms] = links as [PasswordResetToken, PasswordResetToken];
			email.consumedAt = new Date().toISOString();
			sms.usableUntil = new Date().toISOString();
			await round();
			expect([sent(), waiting.rows.size]).toEqual([[], 0]);
			await stopped();
			customers.findById.mockResolvedValue(null);
			await round();
			expect([sent(), waiting.rows.size]).toEqual([[], 0]);
		});

		it('wait for the next round while another copy is sending them', async () => {
			notifications.send.mockResolvedValueOnce({
				status: 'queued',
				providerMessageId: null,
				outboxEntryId: 'o1',
			});
			await resend();
			expect(waiting.rows.size).toBe(1);
		});
	});

	describe('update follows offers and activation (consent brief)', () => {
		const consents = { contactChanged: vi.fn(async () => {}), accountClosed: vi.fn(async () => {}) };
		const withConsents = () =>
			new AdminCustomersService(
				config as never,
				customers as never,
				resets as never,
				notifications as never,
				orders as never,
				plainSteps,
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

		it('never turns a waiting account on: only the customer’s own link does', async () => {
			customers.findById.mockResolvedValue(customerFixture({ status: 'pending' }));
			await expect(withConsents().update('cus_test_1', { status: 'active' }, 'adm_1')).rejects.toMatchObject({
				response: { issues: [expect.objectContaining({ code: 'customer_activation_needed' })] },
			});
			customers.update.mockImplementation(async (_id: string, patch: Partial<Customer>) =>
				customerFixture(patch),
			);
			await withConsents().update('cus_test_1', { status: 'disabled' }, 'adm_1');
			expect(customers.update).toHaveBeenCalledWith('cus_test_1', { status: 'disabled' });
		});
	});

	describe('search filter', () => {
		it('passes q through unchanged so the adapter can apply S1 prefix match', async () => {
			await service().list({ page: 1, pageSize: 24, q: 'MoU' });
			expect(customers.list).toHaveBeenCalledWith(expect.objectContaining({ q: 'MoU' }));
		});
	});
});
