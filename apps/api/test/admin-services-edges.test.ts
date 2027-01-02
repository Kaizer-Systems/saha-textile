import { ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import { DuplicateIdentifierError } from '@saha-textile/core-domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminCustomersService } from '../src/admin/admin-customers.service';
import { activationLinksInMemory } from './activation-links-copy';
import { AdminNotificationsService } from '../src/admin/admin-notifications.service';
import { plainSteps } from './plain-steps';

const customer = (overrides: Record<string, unknown> = {}) => ({
	id: 'cus_1',
	email: 'a@example.test',
	phone: '+91',
	displayName: 'A',
	status: 'pending',
	addresses: [{ id: 'addr_1' }],
	...overrides,
});

const order = (overrides: Record<string, unknown> = {}) => ({
	id: 'o1',
	orderNumber: 'ORD-1',
	status: 'paid',
	totalPaid: 100,
	totalINR: 100,
	currency: 'INR',
	createdAt: '2026-11-01T00:00:00.000Z',
	...overrides,
});

const customersHarness = () => {
	const customers = {
		list: vi.fn(async () => 'page'),
		findById: vi.fn(async () => customer() as unknown),
		hold: vi.fn((id: string): Promise<unknown> => (customers.findById as (id: string) => Promise<unknown>)(id)),
		findByEmail: vi.fn(async () => null as unknown),
		create: vi.fn(async (row: unknown) => row),
		update: vi.fn(async () => customer() as unknown),
		addAddress: vi.fn(async () => customer() as unknown),
		updateAddress: vi.fn(async () => customer() as unknown),
		deleteAddress: vi.fn(async () => customer() as unknown),
	};
	const notifications = {
		send: vi.fn(async () => ({ status: 'sent' as const, providerMessageId: null, outboxEntryId: 'o1' })),
	};
	// No shop address (a computer without SHOP_ORIGIN): the activation link keeps its path alone.
	const { links } = activationLinksInMemory({ notifications, customers: customers as never });
	const orders = { listByUser: vi.fn(async () => ({ items: [order()] as unknown[], total: 1 })) };
	const service = new AdminCustomersService(
		customers as never,
		links,
		orders as never,
		plainSteps,
		new LibphonenumberPhoneCodes(),
	);
	return { service, customers, notifications, orders };
};

describe('AdminCustomersService', () => {
	let h: ReturnType<typeof customersHarness>;

	beforeEach(() => {
		h = customersHarness();
	});

	it('lists and reads, hiding a deleted customer', async () => {
		expect(await h.service.list({} as never)).toBe('page');
		expect((await h.service.get('cus_1')).id).toBe('cus_1');
		h.customers.findById.mockResolvedValue(customer({ status: 'deleted' }));
		await expect(h.service.get('cus_1')).rejects.toBeInstanceOf(NotFoundException);
		h.customers.findById.mockResolvedValue(null);
		await expect(h.service.get('cus_1')).rejects.toBeInstanceOf(NotFoundException);
	});

	describe('orders', () => {
		const query = (overrides: Record<string, unknown> = {}) => ({ page: 1, pageSize: 10, ...overrides }) as never;

		it('asks the database for the search and the days, and nothing more when none is given', async () => {
			await h.service.listOrders('cus_1', query());
			expect(h.orders.listByUser).toHaveBeenLastCalledWith('cus_1', { page: 1, pageSize: 10 });
			const startDate = new Date('2026-10-31T18:30:00.000Z');
			const endDate = new Date('2026-11-30T18:29:59.999Z');
			await h.service.listOrders('cus_1', query({ page: 2, q: 'ord-', startDate, endDate }));
			expect(h.orders.listByUser).toHaveBeenLastCalledWith('cus_1', {
				page: 2,
				pageSize: 10,
				search: 'ord-',
				from: '2026-10-31T18:30:00.000Z',
				to: '2026-11-30T18:29:59.999Z',
			});
		});

		it('counts every order found, not the ones on the page', async () => {
			// 41 orders, ten a page: the page says 41 and there is a next one, where it used to say 10 and stop.
			h.orders.listByUser.mockResolvedValue({
				items: Array.from({ length: 10 }, (_, n) => order({ id: `o${n}` })),
				total: 41,
			});
			const page = await h.service.listOrders('cus_1', query());
			expect(page.items).toHaveLength(10);
			expect(page.meta).toEqual({
				page: 1,
				pageSize: 10,
				total: 41,
				totalPages: 5,
				hasNext: true,
				hasPrev: false,
			});
		});

		it('pages, and dates an undated order when no filter applies', async () => {
			h.orders.listByUser.mockResolvedValue({
				items: [order({ createdAt: undefined }), order({ id: 'o2', orderedOn: '2026-11-01' })],
				total: 2,
			});
			const page = await h.service.listOrders('cus_1', query({ page: 2, pageSize: 1 }));
			expect(page.meta).toMatchObject({ total: 2, totalPages: 2, hasNext: false, hasPrev: true });
			expect(page.items[0]?.createdAt).toEqual(expect.any(String));
			// One keyed later says so, for its day is shown without a time.
			expect(page.items.map((row) => row.orderedOn)).toEqual([undefined, '2026-11-01']);
			expect((await h.service.listOrders('cus_1', query({ page: 1, pageSize: 1 }))).meta.hasNext).toBe(true);
		});
	});

	describe('creating', () => {
		const body = (overrides: Record<string, unknown> = {}) =>
			({
				email: ' A@Example.test ',
				phone: ' +919876543210 ',
				displayName: ' A ',
				activationChannels: ['email', 'sms'],
				...overrides,
			}) as never;

		it('saves the mobile as the number read from it, and refuses one that can’t be read', async () => {
			expect(await h.service.create(body({ phone: '+44 07700 900123' }))).toMatchObject({
				phone: '+447700900123',
			});
			h.customers.create.mockClear();
			await expect(h.service.create(body({ phone: '+12' }))).rejects.toMatchObject({
				response: { issues: [{ code: 'phone_number_is_invalid', path: 'phone' }] },
			});
			expect(h.customers.create).not.toHaveBeenCalled();
		});

		it('creates pending and sends on each channel', async () => {
			h.customers.findById.mockResolvedValue(customer({ phone: '+919876543210' }));
			const created = await h.service.create(body());
			expect(created).toMatchObject({
				email: 'a@example.test',
				phone: '+919876543210',
				displayName: 'A',
				status: 'pending',
			});
			expect(h.notifications.send).toHaveBeenCalledTimes(2);
			expect((h.notifications.send.mock.calls[0] as unknown as [{ destination: string }])[0].destination).toBe(
				'a@example.test',
			);
			expect((h.notifications.send.mock.calls[1] as unknown as [{ destination: string }])[0].destination).toBe(
				'+919876543210',
			);
		});

		it('always starts waiting for activation, and stores an empty phone as none', async () => {
			const created = await h.service.create(
				body({ phone: ' ', status: 'active', activationChannels: ['email'] }),
			);
			expect(created).toMatchObject({ phone: null, status: 'pending' });
		});

		it('sends a blank name when there is none', async () => {
			h.customers.create.mockResolvedValue(customer({ displayName: undefined }));
			h.customers.findById.mockResolvedValue(customer({ displayName: undefined }));
			await h.service.create(body({ activationChannels: ['email'] }));
			expect(
				(h.notifications.send.mock.calls[0] as unknown as [{ variables: { name: string } }])[0].variables.name,
			).toBe('');
		});

		it('refuses a channel with no destination', async () => {
			await expect(h.service.create(body({ email: ' ', activationChannels: ['email'] }))).rejects.toMatchObject({
				response: { issues: [{ code: 'activation_email_needed' }] },
			});
			await expect(h.service.create(body({ phone: '', activationChannels: ['sms'] }))).rejects.toMatchObject({
				response: { issues: [{ code: 'activation_phone_needed' }] },
			});
			await expect(h.service.create(body({ phone: '', activationChannels: ['whatsapp'] }))).rejects.toMatchObject(
				{ response: { issues: [{ code: 'activation_phone_needed' }] } },
			);
		});

		it('refuses a taken email, a lost race, and passes on anything else', async () => {
			h.customers.findByEmail.mockResolvedValue(customer());
			await expect(h.service.create(body())).rejects.toBeInstanceOf(ConflictException);
			h.customers.findByEmail.mockResolvedValue(null);
			h.customers.create.mockRejectedValue(new DuplicateIdentifierError('phone'));
			await expect(h.service.create(body())).rejects.toBeInstanceOf(HttpException);
			h.customers.create.mockRejectedValue(new Error('disk full'));
			await expect(h.service.create(body())).rejects.toThrow('disk full');
		});
	});

	describe('updating', () => {
		it('sends only what changed', async () => {
			h.customers.findById.mockResolvedValue(
				customer({ status: 'disabled', activatedAt: '2026-11-01T00:00:00.000Z' }),
			);
			await h.service.update('cus_1', {} as never, 'adm_1');
			expect(h.customers.update).toHaveBeenLastCalledWith('cus_1', {});
			await h.service.update(
				'cus_1',
				{
					displayName: ' B ',
					status: 'active',
				} as never,
				'adm_1',
			);
			expect(h.customers.update).toHaveBeenLastCalledWith('cus_1', {
				displayName: 'B',
				status: 'active',
			});
		});

		it('never writes a sign-in email or mobile, which are an audited step of their own', async () => {
			await h.service.update(
				'cus_1',
				{ displayName: 'B', email: 'b@example.test', phone: '1' } as never,
				'adm_1',
			);
			expect(h.customers.update).toHaveBeenLastCalledWith('cus_1', { displayName: 'B' });
		});

		it('refuses when the row vanished', async () => {
			h.customers.update.mockResolvedValue(null);
			await expect(h.service.update('cus_1', {} as never, 'adm_1')).rejects.toBeInstanceOf(NotFoundException);
		});

		it('resends activation unless already active', async () => {
			const asked = { activationChannels: ['email' as const], expectedUpdatedAt: null };
			await h.service.resendActivation('cus_1', asked, 'adm_1');
			expect(h.notifications.send).toHaveBeenCalledTimes(1);
			const sent = (h.notifications.send.mock.calls[0] as unknown as [{ variables: Record<string, string> }])[0];
			expect(sent.variables.activate_url).toBe(`/auth/activate?token=${sent.variables.token}`);
			h.customers.findById.mockResolvedValue(customer({ status: 'active' }));
			await expect(h.service.resendActivation('cus_1', asked, 'adm_1')).rejects.toMatchObject({
				response: { issues: [{ code: 'customer_already_active' }] },
			});
		});
	});

	describe('addresses', () => {
		it('adds one, or says the customer vanished', async () => {
			expect(await h.service.addAddress('cus_1', {} as never)).toBeDefined();
			h.customers.addAddress.mockResolvedValue(null);
			await expect(h.service.addAddress('cus_1', {} as never)).rejects.toBeInstanceOf(NotFoundException);
		});

		it('updates one, refusing a stranger', async () => {
			expect(await h.service.updateAddress('cus_1', 'addr_1', {} as never)).toBeDefined();
			await expect(h.service.updateAddress('cus_1', 'other', {} as never)).rejects.toBeInstanceOf(
				NotFoundException,
			);
			h.customers.updateAddress.mockResolvedValue(null);
			await expect(h.service.updateAddress('cus_1', 'addr_1', {} as never)).rejects.toBeInstanceOf(
				NotFoundException,
			);
		});

		it('deletes one, refusing a stranger', async () => {
			expect(await h.service.deleteAddress('cus_1', 'addr_1', 'adm_1')).toBeDefined();
			await expect(h.service.deleteAddress('cus_1', 'other', 'adm_1')).rejects.toMatchObject({
				response: { issues: [{ code: 'address_not_found' }] },
			});
			h.customers.deleteAddress.mockResolvedValue(null);
			await expect(h.service.deleteAddress('cus_1', 'addr_1', 'adm_1')).rejects.toMatchObject({
				response: { issues: [{ code: 'customer_not_found' }] },
			});
		});
	});
});

describe('AdminNotificationsService', () => {
	const row = (overrides: Record<string, unknown> = {}) => ({
		id: 'ncs_email_transactional',
		channel: 'email',
		category: 'transactional',
		enabled: true,
		planLimit: null,
		usedThisPeriod: 0,
		warnThresholdPct: 80,
		autoDisableAtLimit: false,
		planPeriod: 'month',
		periodResetAt: null,
		stoppedAtLimitAt: null,
		...overrides,
	});
	const harness = (
		notifications: Record<string, unknown> = { provider: 'console', msg91EmailFrom: { account: 'a@example.test' } },
	) => {
		const stored: unknown[] = [];
		const settings = {
			listSettings: vi.fn(async () => stored),
			addMissingSettings: vi.fn(async (entry: unknown) => void stored.push(entry)),
			saveChoices: vi.fn(async (_row: unknown, choices: object) => row(choices as Record<string, unknown>)),
			findSettings: vi.fn(async () => row() as unknown),
		};
		const templates = {
			list: vi.fn(async () => ['template']),
			findByKey: vi.fn(async (_key: string, _channel: string, _context?: unknown) => null as unknown),
			// As the store does it: the row as stored, or a new one's defaults, with the changes over it.
			saveChanges: vi.fn(
				async (
					at: { key: string; channel: string },
					changes: object,
					_context?: unknown,
				): Promise<unknown> => ({
					status: 'draft',
					dltHeaderId: null,
					dltTemplateId: null,
					msg91SmsTemplateId: null,
					whatsappTemplateId: null,
					emailTemplateId: null,
					...((await templates.findByKey.getMockImplementation()?.(at.key, at.channel)) as object | null),
					...at,
					...changes,
				}),
			),
		};
		const audit = { append: vi.fn(async () => {}) };
		const context = { session: 'tx' };
		const transactions = {
			withTransaction: vi.fn(async (work: (c: unknown) => Promise<unknown>) => work(context)),
		};
		const service = new AdminNotificationsService(
			{ notifications } as never,
			settings as never,
			templates as never,
			audit as never,
			transactions as never,
		);
		return { service, settings, templates, audit, stored, transactions, context };
	};

	it('reports the provider without the key', () => {
		expect(harness().service.providerStatus()).toMatchObject({ provider: 'console', configured: false });
		const status = harness({
			provider: 'msg91',
			msg91AuthKey: 'key',
			msg91SenderId: 'SAHAT',
			msg91EmailFrom: { account: 'a@example.test', orders: 'o@example.test' },
			msg91EmailDomain: 'mail',
			msg91WhatsappNumber: '91',
		}).service.providerStatus();
		expect(status).toEqual({
			provider: 'msg91',
			configured: true,
			senderIdConfigured: true,
			emailFrom: 'a@example.test',
			emailDomainConfigured: true,
			whatsappNumberConfigured: true,
		});
		expect(
			harness({ provider: 'msg91', msg91EmailFrom: { account: 'a@example.test' } }).service.providerStatus()
				.configured,
		).toBe(false);
	});

	it('creates missing channels once', async () => {
		const { service, settings } = harness();
		expect(await service.listChannels()).toHaveLength(6);
		await service.listChannels();
		expect(settings.addMissingSettings).toHaveBeenCalledTimes(6);
	});

	it('marks usage near the limit', async () => {
		const { service, stored } = harness();
		await service.listChannels();
		stored.length = 0;
		for (const channel of ['email', 'sms', 'whatsapp']) {
			stored.push(row({ channel, category: 'transactional' }), row({ channel, category: 'marketing' }));
		}
		stored[0] = row({ planLimit: 10, usedThisPeriod: 9 });
		stored[1] = row({ category: 'marketing', planLimit: 10, usedThisPeriod: 1 });
		stored[2] = row({ channel: 'sms', planLimit: 0, usedThisPeriod: 1 });
		const usage = await service.usage();
		expect(usage.slice(0, 3).map((entry) => entry.nearLimit)).toEqual([true, false, false]);
	});

	it('toggles, writing only what was sent, and audits', async () => {
		const { service, settings, audit, context } = harness();
		await service.toggle('a1', { channel: 'email', category: 'transactional' } as never, 'r1');
		const place = { channel: 'email', category: 'transactional' };
		expect(settings.saveChoices).toHaveBeenLastCalledWith(place, {}, context);
		await service.toggle(
			'a1',
			{
				channel: 'email',
				category: 'transactional',
				enabled: false,
				planLimit: 5,
				warnThresholdPct: 50,
				autoDisableAtLimit: true,
			} as never,
			null,
		);
		// The count is never among them: a send may be adding to it.
		expect(settings.saveChoices).toHaveBeenLastCalledWith(
			place,
			{
				enabled: false,
				planLimit: 5,
				warnThresholdPct: 50,
				autoDisableAtLimit: true,
				// A person's own choice of on or off, so the limit no longer holds the channel off.
				stoppedAtLimitAt: null,
			},
			context,
		);
		expect(audit.append).toHaveBeenCalledTimes(2);
	});

	it('refuses a channel that cannot be found', async () => {
		const { service, settings } = harness();
		settings.findSettings.mockResolvedValue(null);
		await expect(
			service.toggle('a1', { channel: 'email', category: 'transactional' } as never, null),
		).rejects.toBeInstanceOf(NotFoundException);
	});

	it('lists templates', async () => {
		expect(await harness().service.listTemplates()).toEqual(['template']);
	});

	const body = { key: 'k', channel: 'email', category: 'transactional', name: 'N', expectedUpdatedAt: null };

	it('creates a template with defaults', async () => {
		const saved = await harness().service.upsertTemplate('a1', body as never, null);
		expect(saved).toMatchObject({
			status: 'draft',
			dltHeaderId: null,
			dltTemplateId: null,
			whatsappTemplateId: null,
			emailTemplateId: null,
		});
		expect(saved.id).toMatch(/^ntpl_/);
	});

	it('writes only the fields the form carries, so the others stay as stored', async () => {
		const { service, templates, audit, context } = harness();
		const existing = {
			id: 'ntpl_1',
			description: 'D',
			dltHeaderId: 'h',
			dltTemplateId: 't',
			whatsappTemplateId: 'w',
			emailTemplateId: 'email_k',
			emailSubject: 'S',
			emailBody: 'B',
			status: 'approved',
			createdAt: '2026-01-01T00:00:00.000Z',
		};
		templates.findByKey.mockResolvedValue(existing);
		expect(await service.upsertTemplate('a1', body as never, 'r1')).toMatchObject(existing);
		expect(templates.findByKey).toHaveBeenCalledWith('k', 'email', context);
		expect(templates.saveChanges).toHaveBeenLastCalledWith(
			{ id: 'ntpl_1', key: 'k', channel: 'email' },
			{ category: 'transactional', name: 'N' },
			context,
		);
		expect(audit.append).toHaveBeenLastCalledWith(
			expect.objectContaining({ action: 'notification.template.upsert', entityId: 'ntpl_1' }),
			context,
		);
		const replaced = await service.upsertTemplate(
			'a1',
			{
				...body,
				description: 'D2',
				dltHeaderId: null,
				dltTemplateId: 'x',
				whatsappTemplateId: null,
				emailTemplateId: 'email_k_renamed',
				emailSubject: 'S2',
				emailBody: 'B2',
				status: 'disabled',
			} as never,
			'r1',
		);
		expect(replaced).toMatchObject({
			description: 'D2',
			dltHeaderId: null,
			dltTemplateId: 'x',
			whatsappTemplateId: null,
			emailTemplateId: 'email_k_renamed',
			status: 'disabled',
		});
	});

	it('keeps or replaces the MSG91 SMS template ID of one row', async () => {
		const { service, templates, context } = harness();
		templates.findByKey.mockResolvedValue({ id: 'ntpl_s', msg91SmsTemplateId: 'm_old' });
		const sms = { ...body, channel: 'sms' };
		expect(await service.upsertTemplate('a1', sms as never, null)).toMatchObject({ msg91SmsTemplateId: 'm_old' });
		expect(
			await service.upsertTemplate('a1', { ...sms, msg91SmsTemplateId: 'm_new' } as never, null),
		).toMatchObject({ msg91SmsTemplateId: 'm_new' });
		expect(templates.findByKey).toHaveBeenCalledWith('k', 'sms', context);
	});

	it('refuses a row made from an older copy, and takes the one it was saved last with', async () => {
		const { service, templates, audit } = harness();
		const updatedAt = '2026-12-01T00:00:00.000Z';
		templates.findByKey.mockResolvedValue({ id: 'ntpl_1', updatedAt });
		const older = { status: 409, response: { issues: [{ code: 'stale_revision' }] } };
		await expect(service.upsertTemplate('a1', body as never, null)).rejects.toMatchObject(older);
		expect(templates.saveChanges).not.toHaveBeenCalled();
		expect(audit.append).not.toHaveBeenCalled();
		await service.upsertTemplate('a1', { ...body, expectedUpdatedAt: updatedAt } as never, null);
		expect(templates.saveChanges).toHaveBeenCalledTimes(1);
	});

	describe('saving one message (Settings › Notifications edit form)', () => {
		const message = (overrides: Record<string, unknown> = {}) =>
			({
				key: 'order_shipped',
				name: 'Shipped',
				category: 'transactional',
				sms: {
					status: 'pending_approval',
					dltHeaderId: ' SAHAT ',
					dltTemplateId: '1777179795511148022',
					msg91SmsTemplateId: '  ',
				},
				email: { status: 'approved', emailTemplateId: 'saha_textile_email_order_shipped' },
				whatsappTemplateId: '',
				expectedUpdatedAt: null,
				...overrides,
			}) as never;

		it('adds the SMS and email rows of a new message in one transaction, with an audit row each', async () => {
			const { service, templates, audit, transactions, context } = harness();
			const saved = await service.upsertMessage('a1', message(), 'r1');
			expect(transactions.withTransaction).toHaveBeenCalledTimes(1);
			expect(saved.map((row) => row.channel)).toEqual(['email', 'sms']);
			expect(saved[0]).toMatchObject({
				key: 'order_shipped',
				name: 'Shipped',
				status: 'approved',
				emailTemplateId: 'saha_textile_email_order_shipped',
				dltTemplateId: null,
			});
			expect(saved[0]?.id).toMatch(/^ntpl_/);
			expect(saved[1]).toMatchObject({
				status: 'pending_approval',
				dltHeaderId: 'SAHAT',
				dltTemplateId: '1777179795511148022',
				msg91SmsTemplateId: null,
				emailTemplateId: null,
				whatsappTemplateId: null,
			});
			expect(templates.findByKey).toHaveBeenCalledWith('order_shipped', 'sms', context);
			expect(templates.saveChanges).toHaveBeenCalledWith(
				{ id: saved[1]?.id, key: 'order_shipped', channel: 'sms' },
				{
					category: 'transactional',
					name: 'Shipped',
					status: 'pending_approval',
					dltHeaderId: 'SAHAT',
					dltTemplateId: '1777179795511148022',
					msg91SmsTemplateId: null,
				},
				context,
			);
			expect(audit.append).toHaveBeenCalledTimes(2);
			expect(audit.append).toHaveBeenLastCalledWith(
				expect.objectContaining({
					action: 'notification.template.upsert',
					diffs: expect.arrayContaining([
						{ field: 'msg91SmsTemplateId', before: undefined, after: null },
						{ field: 'status', before: undefined, after: 'pending_approval' },
					]),
				}),
				context,
			);
		});

		it('copies name and category onto every stored row; a box left Not used keeps its row as it is', async () => {
			const { service, templates, context } = harness();
			const stored = {
				email: { id: 'tpl_e', status: 'approved', emailTemplateId: 'saha_textile_email_x', createdAt: 'c1' },
				sms: {
					id: 'tpl_s',
					status: 'disabled',
					dltHeaderId: 'SAHAT',
					dltTemplateId: '17',
					msg91SmsTemplateId: 'm1',
					description: 'D',
				},
				whatsapp: { id: 'tpl_w', status: 'draft', whatsappTemplateId: 'wa_old' },
			} as Record<string, unknown>;
			templates.findByKey.mockImplementation(
				async (_key: unknown, channel: unknown) => stored[String(channel)] ?? null,
			);
			const saved = await service.upsertMessage(
				'a1',
				message({ name: 'Sent', category: 'marketing', sms: null, email: null, whatsappTemplateId: null }),
				null,
			);
			expect(saved.map((row) => [row.channel, row.name, row.category])).toEqual([
				['email', 'Sent', 'marketing'],
				['sms', 'Sent', 'marketing'],
				['whatsapp', 'Sent', 'marketing'],
			]);
			expect(saved[0]).toMatchObject({
				id: 'tpl_e',
				status: 'approved',
				emailTemplateId: 'saha_textile_email_x',
				createdAt: 'c1',
			});
			expect(saved[1]).toMatchObject({
				id: 'tpl_s',
				status: 'disabled',
				dltTemplateId: '17',
				msg91SmsTemplateId: 'm1',
				description: 'D',
			});
			// Nothing of those two boxes is written, so what somebody else saves in them meanwhile stays.
			for (const [id, channel] of [
				['tpl_e', 'email'],
				['tpl_s', 'sms'],
			])
				expect(templates.saveChanges).toHaveBeenCalledWith(
					{ id, key: 'order_shipped', channel },
					{ category: 'marketing', name: 'Sent' },
					context,
				);
			// The WhatsApp field emptied: its row stays, without an ID.
			expect(saved[2]).toMatchObject({ id: 'tpl_w', status: 'draft', whatsappTemplateId: null });
		});

		it('refuses a form made before any of its rows was saved again, and takes the newest copy', async () => {
			const { service, templates, audit } = harness();
			const [first, last] = ['2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z'];
			const rows: Record<string, unknown> = {
				email: { id: 'e', updatedAt: last },
				sms: { id: 's', updatedAt: first },
			};
			templates.findByKey.mockImplementation(
				async (_key: unknown, channel: unknown) => rows[String(channel)] ?? null,
			);
			for (const expectedUpdatedAt of [null, first])
				await expect(service.upsertMessage('a1', message({ expectedUpdatedAt }), null)).rejects.toMatchObject({
					status: 409,
					response: { issues: [{ code: 'stale_revision' }] },
				});
			expect(templates.saveChanges).not.toHaveBeenCalled();
			expect(audit.append).not.toHaveBeenCalled();
			await service.upsertMessage('a1', message({ expectedUpdatedAt: last }), null);
			expect(templates.saveChanges).toHaveBeenCalledTimes(2);
		});

		it('adds a WhatsApp row, as a draft, only when an ID is given', async () => {
			const { service } = harness();
			const saved = await service.upsertMessage(
				'a1',
				message({ sms: null, email: null, whatsappTemplateId: ' wa_1 ' }),
				null,
			);
			expect(saved).toEqual([
				expect.objectContaining({ channel: 'whatsapp', status: 'draft', whatsappTemplateId: 'wa_1' }),
			]);
		});

		it('writes nothing for a new message with every channel Not used', async () => {
			const { service, templates, audit } = harness();
			expect(
				await service.upsertMessage('a1', message({ sms: null, email: null, whatsappTemplateId: null }), null),
			).toEqual([]);
			expect(templates.saveChanges).not.toHaveBeenCalled();
			expect(audit.append).not.toHaveBeenCalled();
		});
	});
});
