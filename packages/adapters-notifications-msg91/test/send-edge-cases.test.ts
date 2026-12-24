import { createHash } from 'node:crypto';

import type { NotificationTemplate } from '@saha-textile/contracts';
import type {
	MessageOutboxRepository,
	NotificationMessage,
	NotificationSettingsRepository,
	NotificationTemplateRepository,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { Msg91HttpClient } from '../src/client.js';
import { Msg91NotificationAdapter } from '../src/msg91-notification.adapter.js';
import { claimsFrom, planFrom } from './plan-and-claims.js';

/** A customer's consent record with email offers in a state, for the address the tests send to. */
const offerRecord = (customerId: string, state: 'on' | 'off') => ({
	id: `mc_${customerId}`,
	customerId,
	guestEmail: null,
	email: { state, since: null, address: 'buyer@example.test', eventId: null },
	sms: { state: 'off' as const, since: null, address: null, eventId: null },
	expireAt: null,
	createdAt: '2026-12-23T00:00:00.000Z',
	updatedAt: '2026-12-23T00:00:00.000Z',
});

const template = (overrides: Record<string, unknown> = {}) =>
	({
		key: 'order_paid',
		channel: 'email',
		status: 'approved',
		dltTemplateId: null,
		whatsappTemplateId: null,
		emailTemplateId: 'email_order_paid',
		...overrides,
	}) as unknown as NotificationTemplate;

const message = (overrides: Partial<NotificationMessage> = {}): NotificationMessage =>
	({
		channel: 'email',
		category: 'transactional',
		templateKey: 'order_paid',
		destination: 'buyer@example.test',
		...overrides,
	}) as NotificationMessage;

type SettingsRow = { enabled: boolean; planLimit: number | null; usedThisPeriod: number } | null;

const build = (options: {
	found?: NotificationTemplate | null;
	settingsFor?: (channel: string, category: string) => SettingsRow;
	consent?: { categories: { marketing: boolean } } | null;
	prior?: Record<string, unknown> | null;
	reply?: () => Promise<Response>;
	senderId?: string;
}) => {
	const updates: Record<string, unknown>[] = [];
	const appended: Record<string, unknown>[] = [];
	const outbox = {
		append: vi.fn(async (entry: Record<string, unknown>) => {
			appended.push(entry);
			return entry;
		}),
		findByIdempotencyKey: vi.fn(async () => options.prior ?? null),
		claimSend: claimsFrom(() => options.prior ?? null, appended),
		updateStatus: vi.fn(async (input: Record<string, unknown>) => {
			updates.push(input);
		}),
	} as unknown as MessageOutboxRepository;
	const settings = {
		findSettings: vi.fn(async (channel: string, category: string) =>
			options.settingsFor ? options.settingsFor(channel, category) : null,
		),
		incrementUsage: vi.fn(async () => 1),
		...planFrom((channel, category) => (options.settingsFor ? options.settingsFor(channel, category) : null)),
	} as unknown as NotificationSettingsRepository;
	const templates = {
		findByKey: vi.fn(async () => (options.found === undefined ? template() : options.found)),
	} as unknown as NotificationTemplateRepository;
	const offers = {
		findByCustomer: vi.fn(async (customerId: string) =>
			options.consent === undefined || options.consent === null
				? null
				: offerRecord(customerId, options.consent.categories.marketing ? 'on' : 'off'),
		),
		findByGuestEmail: vi.fn(async () => null),
	};
	const fetchImpl = vi.fn(options.reply ?? (async () => new Response('{"request_id":"r1"}', { status: 200 })));
	const adapter = new Msg91NotificationAdapter({
		config: {
			authKey: 'test-key',
			senderId: options.senderId,
			emailFromFor: () => 'no-reply@sahatextile.com',
		},
		settings,
		templates,
		outbox,
		offers,
		fetchImpl,
		now: () => new Date('2026-12-19T00:00:00.000Z'),
		idFactory: () => 'outbox_fixed',
	});
	return { adapter, updates, appended, fetchImpl, settings };
};

const sentBody = (fetchImpl: ReturnType<typeof vi.fn>) => {
	const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
	return JSON.parse(String(init.body)) as Record<string, unknown>;
};

describe('kill switches keep transactional and marketing apart', () => {
	it('a switched-off marketing channel never stops an order message on the same channel', async () => {
		const { adapter, fetchImpl } = build({
			settingsFor: (_channel, category) =>
				category === 'marketing'
					? { enabled: false, planLimit: null, usedThisPeriod: 0 }
					: { enabled: true, planLimit: null, usedThisPeriod: 0 },
		});
		expect((await adapter.send(message())).status).toBe('sent');
		expect((await adapter.send(message({ category: 'marketing', userId: 'u1' }))).status).toBe(
			'suppressed_channel_disabled',
		);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('a switched-off transactional channel never silences marketing that has consent', async () => {
		const { adapter, fetchImpl } = build({
			settingsFor: (_channel, category) =>
				category === 'transactional'
					? { enabled: false, planLimit: null, usedThisPeriod: 0 }
					: { enabled: true, planLimit: null, usedThisPeriod: 0 },
			consent: { categories: { marketing: true } },
		});
		expect((await adapter.send(message())).status).toBe('suppressed_channel_disabled');
		expect((await adapter.send(message({ category: 'marketing', userId: 'u1' }))).status).toBe('sent');
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('asks for the switch of the message channel, not another channel', async () => {
		const { adapter, settings } = build({
			settingsFor: (channel) =>
				channel === 'sms' ? { enabled: false, planLimit: null, usedThisPeriod: 0 } : null,
		});
		expect((await adapter.send(message())).status).toBe('sent');
		expect(settings.findSettings).toHaveBeenCalledWith('email', 'transactional');
		expect(await adapter.isChannelEnabled('sms', 'transactional')).toBe(false);
	});
});

describe('plan limits and usage', () => {
	it('stops when the period is already over its limit, and at a limit of zero', async () => {
		const over = build({ settingsFor: () => ({ enabled: true, planLimit: 3, usedThisPeriod: 9 }) });
		expect((await over.adapter.send(message())).status).toBe('suppressed_plan_limit');
		const zero = build({ settingsFor: () => ({ enabled: true, planLimit: 0, usedThisPeriod: 0 }) });
		expect((await zero.adapter.send(message())).status).toBe('suppressed_plan_limit');
		expect(over.fetchImpl).not.toHaveBeenCalled();
		expect(zero.fetchImpl).not.toHaveBeenCalled();
	});

	it('sends the last message the plan allows', async () => {
		const { adapter, settings } = build({
			settingsFor: () => ({ enabled: true, planLimit: 3, usedThisPeriod: 2 }),
		});
		expect((await adapter.send(message())).status).toBe('sent');
		expect(settings.reserveUsage).toHaveBeenCalledTimes(1);
		expect(settings.releaseUsage).not.toHaveBeenCalled();
	});

	it('never counts usage for a send MSG91 refused', async () => {
		const { adapter, settings, updates } = build({
			reply: async () => new Response('{"message":"low balance","request_id":"rq9"}', { status: 402 }),
		});
		const result = await adapter.send(message());
		expect(result).toEqual({
			status: 'failed',
			providerAsked: true,
			providerMessageId: 'rq9',
			outboxEntryId: 'outbox_fixed',
		});
		expect(updates.at(-1)).toMatchObject({ errorMessage: 'MSG91 HTTP 402: low balance', sentAt: null });
		expect(settings.releaseUsage).toHaveBeenCalledWith({ channel: 'email', category: 'transactional', by: 1 });
	});

	it('marks a network failure failed with the error and no usage', async () => {
		const { adapter, settings, updates } = build({
			reply: async () => {
				throw new Error('socket hang up');
			},
		});
		expect((await adapter.send(message())).status).toBe('failed');
		expect(updates.at(-1)).toMatchObject({ status: 'failed', errorMessage: 'socket hang up' });
		expect(settings.releaseUsage).toHaveBeenCalledWith({ channel: 'email', category: 'transactional', by: 1 });
	});
});

describe('marketing consent and template status', () => {
	it('a marketing message without a user is never sent, even with a consent row', async () => {
		const { adapter, fetchImpl } = build({ consent: { categories: { marketing: true } } });
		expect((await adapter.send(message({ category: 'marketing' }))).status).toBe('suppressed_no_consent');
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('a marketing message on a pending template is held back even with consent', async () => {
		const { adapter, fetchImpl, updates } = build({
			consent: { categories: { marketing: true } },
			found: template({ status: 'pending' }),
		});
		expect((await adapter.send(message({ category: 'marketing', userId: 'u1' }))).status).toBe(
			'suppressed_no_consent',
		);
		expect(updates.at(-1)).toMatchObject({ errorMessage: 'Marketing template is not approved' });
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('an order message on a pending template still goes out', async () => {
		const { adapter } = build({ found: template({ status: 'pending' }) });
		expect((await adapter.send(message())).status).toBe('sent');
	});

	it('a template stored for another channel fails without a send', async () => {
		const { adapter, fetchImpl, updates } = build({
			found: template({ channel: 'sms', msg91SmsTemplateId: 'f1' }),
		});
		expect((await adapter.send(message())).status).toBe('failed');
		expect(updates.at(-1)).toMatchObject({ errorMessage: 'Notification template missing or channel mismatch' });
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('an SMS template with no Flow id fails and names the template', async () => {
		const { adapter, fetchImpl, updates } = build({
			found: template({ key: 'otp_login', channel: 'sms', msg91SmsTemplateId: null }),
		});
		const result = await adapter.send(
			message({ channel: 'sms', templateKey: 'otp_login', destination: '+91 98300 00000' }),
		);
		expect(result.status).toBe('failed');
		expect(updates.at(-1)).toMatchObject({ errorMessage: 'Provider template id missing for sms/otp_login' });
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});

describe('outbox and idempotency', () => {
	it('stores only a hash of the destination, never the address itself', async () => {
		const { adapter, appended } = build({});
		await adapter.send(message({ destination: 'buyer@example.test', userId: 'u7', idempotencyKey: 'k1' }));
		const expected = createHash('sha256').update('buyer@example.test').digest('hex');
		expect(appended[0]).toMatchObject({
			id: 'outbox_fixed',
			destinationHash: expected,
			userId: 'u7',
			idempotencyKey: 'k1',
			status: 'queued',
			attempts: 1,
			createdAt: '2026-12-19T00:00:00.000Z',
		});
		expect(JSON.stringify(appended[0])).not.toContain('buyer@example.test');
	});

	it('a repeated idempotency key returns the earlier result and sends nothing new', async () => {
		const { adapter, appended, fetchImpl } = build({
			prior: { id: 'outbox_old', status: 'suppressed_plan_limit', providerMessageId: null },
		});
		const result = await adapter.send(message({ idempotencyKey: 'k1' }));
		expect(result).toEqual({
			status: 'suppressed_plan_limit',
			providerMessageId: null,
			outboxEntryId: 'outbox_old',
		});
		expect(appended).toHaveLength(0);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('records the send time of a sent message', async () => {
		const { adapter, updates } = build({});
		await adapter.send(message());
		expect(updates.at(-1)).toMatchObject({
			status: 'sent',
			sentAt: '2026-12-19T00:00:00.000Z',
			errorMessage: null,
		});
	});
});

describe('SMS template variables', () => {
	it('sends only text and numbers as Flow variables, with digits-only mobiles', async () => {
		const { adapter, fetchImpl } = build({
			found: template({ key: 'order_shipped', channel: 'sms', msg91SmsTemplateId: 'flow_1' }),
			senderId: 'SAHAT',
		});
		await adapter.send(
			message({
				channel: 'sms',
				templateKey: 'order_shipped',
				destination: '+91 (983) 000-0000',
				variables: { name: 'Rina', total: 1250, gift: true, lines: [{ sku: 'S1', qty: 1 }] },
			}),
		);
		const body = sentBody(fetchImpl);
		expect(body).toEqual({
			template_id: 'flow_1',
			flow_id: 'flow_1',
			short_url: '0',
			sender: 'SAHAT',
			recipients: [{ mobiles: '919830000000', name: 'Rina', total: '1250' }],
		});
	});

	it('leaves out the sender when none is configured', async () => {
		const { adapter, fetchImpl } = build({
			found: template({ key: 'order_shipped', channel: 'sms', msg91SmsTemplateId: 'flow_1' }),
		});
		await adapter.send(message({ channel: 'sms', templateKey: 'order_shipped', destination: '919830000000' }));
		expect(sentBody(fetchImpl)).not.toHaveProperty('sender');
	});

	it('sends a foreign number the same body as an Indian one: the template id, no route or country (24 Dec 2026)', async () => {
		const { adapter, fetchImpl } = build({
			found: template({ key: 'order_shipped', channel: 'sms', msg91SmsTemplateId: 'flow_1' }),
			senderId: 'SAHAT',
		});
		await adapter.send(message({ channel: 'sms', templateKey: 'order_shipped', destination: '+447700900123' }));
		await adapter.send(message({ channel: 'sms', templateKey: 'order_shipped', destination: '+919830000000' }));
		const bodies = (fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>).map(
			([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>,
		);
		// MSG91 works out the country from the number. Which sender it uses abroad waits on MSG91's answer.
		expect(bodies.map((body) => body['sender'])).toEqual(['SAHAT', 'SAHAT']);
		expect(bodies.map((body) => body['template_id'])).toEqual(['flow_1', 'flow_1']);
		expect(bodies.every((body) => !('route' in body) && !('country' in body))).toBe(true);
		expect(bodies.map((body) => (body['recipients'] as Array<{ mobiles: string }>)[0]?.mobiles)).toEqual([
			'447700900123',
			'919830000000',
		]);
	});

	it('decides per send: the SMS with a link asks for a short link, the next one without a link does not', async () => {
		const { adapter, fetchImpl } = build({
			found: template({ key: 'order_shipped', channel: 'sms', msg91SmsTemplateId: 'flow_1' }),
			senderId: 'SAHAT',
		});
		await adapter.send(
			message({
				channel: 'sms',
				templateKey: 'order_shipped',
				destination: '+919830000000',
				variables: { order_number: 'ST2611482190', order_url: 'https://sahatextile.com/en/account/orders/1' },
			}),
		);
		await adapter.send(
			message({
				channel: 'sms',
				templateKey: 'order_shipped',
				destination: '+919830000000',
				variables: { order_number: 'ST2611482190' },
			}),
		);
		const bodies = (fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>).map(
			([, init]) => JSON.parse(String(init.body)) as Record<string, unknown>,
		);
		expect(bodies.map((body) => body['short_url'])).toEqual(['1', '0']);
		expect(bodies.map((body) => body['sender'])).toEqual(['SAHAT', 'SAHAT']);
	});
});

describe('Msg91HttpClient limits', () => {
	it('gives up after its time limit and reports a failed send', async () => {
		const client = new Msg91HttpClient({
			authKey: 'test-key',
			timeoutMs: 5,
			fetchImpl: (_url, init) =>
				new Promise<Response>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => reject(new Error('aborted by time limit')));
				}),
		});
		const result = await client.postJson('https://control.msg91.com/api/v5/flow', {});
		expect(result).toEqual({
			ok: false,
			providerMessageId: null,
			errorMessage: 'aborted by time limit',
			httpStatus: 0,
		});
	});

	it('cuts a long provider error to 200 characters', async () => {
		const long = 'x'.repeat(500);
		const client = new Msg91HttpClient({
			authKey: 'test-key',
			fetchImpl: async () => new Response(JSON.stringify({ message: long }), { status: 500 }),
		});
		const result = await client.postJson('https://control.msg91.com/api/v5/flow', {});
		expect(result.errorMessage).toBe(`MSG91 HTTP 500: ${'x'.repeat(200)}`);
	});

	it('reports a thrown value that is not an Error with a plain message', async () => {
		const client = new Msg91HttpClient({
			authKey: 'test-key',
			fetchImpl: async () => {
				throw 'offline';
			},
		});
		expect((await client.postJson('https://control.msg91.com/api/v5/flow', {})).errorMessage).toBe(
			'MSG91 request failed',
		);
	});

	it('keeps a refusal id when the provider sends one', async () => {
		const client = new Msg91HttpClient({
			authKey: 'test-key',
			fetchImpl: async () => new Response('{"error":"bad number","data":{"request_id":"rq2"}}', { status: 400 }),
		});
		expect(await client.postJson('https://control.msg91.com/api/v5/flow', {})).toEqual({
			ok: false,
			providerMessageId: 'rq2',
			errorMessage: 'MSG91 HTTP 400: bad number',
			httpStatus: 400,
		});
	});
});

describe('WhatsApp and email through the adapter', () => {
	it('a WhatsApp send without a configured number fails, sends nothing and counts nothing', async () => {
		const { adapter, fetchImpl, settings, updates } = build({
			found: template({ key: 'order_paid', channel: 'whatsapp', whatsappTemplateId: 'wa_order_paid' }),
		});
		const result = await adapter.send(message({ channel: 'whatsapp', destination: '+91 98300 00000' }));
		expect(result.status).toBe('failed');
		expect(updates.at(-1)).toMatchObject({ errorMessage: 'MSG91_WHATSAPP_NUMBER is not configured' });
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(settings.releaseUsage).toHaveBeenCalledWith({ channel: 'whatsapp', category: 'transactional', by: 1 });
	});

	it('an email goes to its stored MSG91 email template id, with the address untouched', async () => {
		const { adapter, fetchImpl } = build({});
		await adapter.send(message({ destination: 'Buyer+Order@Example.test', variables: { total: 0 } }));
		const body = sentBody(fetchImpl);
		expect(body['template_id']).toBe('email_order_paid');
		expect(body['recipients']).toEqual([
			{ to: [{ email: 'Buyer+Order@Example.test' }], variables: { total: '0' } },
		]);
	});
});
