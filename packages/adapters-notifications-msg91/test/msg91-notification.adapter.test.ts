import { describe, expect, it, vi } from 'vitest';
import type {
	MessageOutboxRepository,
	MobileCountryCheck,
	NotificationSettingsRepository,
	NotificationTemplateRepository,
} from '@saha-textile/core-domain';

import { Msg91NotificationAdapter } from '../src/msg91-notification.adapter.js';
import { NO_PLAN_CHANGES } from './plan-and-claims';

function memoryOutbox(): MessageOutboxRepository & {
	entries: Map<string, Record<string, unknown>>;
} {
	const entries = new Map<string, Record<string, unknown>>();
	return {
		entries,
		async append(entry) {
			entries.set(entry.id, { ...entry });
			return entry;
		},
		async findByIdempotencyKey(key) {
			for (const entry of entries.values()) {
				if (entry['idempotencyKey'] === key) {
					return entry as never;
				}
			}
			return null;
		},
		async claimSend(entry, idempotencyKey) {
			const earlier = await this.findByIdempotencyKey(idempotencyKey);
			if (earlier && earlier.status !== 'failed') return { existing: earlier };
			const row = { ...(earlier ?? entry), status: 'queued' as const, idempotencyKey };
			entries.set(row.id, row);
			return { claimed: row };
		},
		async updateStatus(input) {
			const current = entries.get(input.entryId);
			if (!current) return;
			entries.set(input.entryId, {
				...current,
				status: input.status,
				providerMessageId: input.providerMessageId ?? current['providerMessageId'],
				errorMessage: input.errorMessage ?? current['errorMessage'],
				sentAt: input.sentAt ?? current['sentAt'],
			});
		},
		async list() {
			return { items: [], total: 0, page: 1, pageSize: 20 };
		},
	};
}

describe('Msg91NotificationAdapter', () => {
	it('suppresses when the channel kill-switch is off (no provider call)', async () => {
		const fetchImpl = vi.fn();
		const outbox = memoryOutbox();
		const settings: NotificationSettingsRepository = {
			findSettings: async () =>
				({
					id: 'ncs_1',
					channel: 'email',
					category: 'transactional',
					enabled: false,
					planLimit: null,
					usedThisPeriod: 0,
					warnThresholdPct: 80,
					autoDisableAtLimit: false,
					planPeriod: 'month' as const,
					periodResetAt: null,
					stoppedAtLimitAt: null,
				}) as never,
			listSettings: async () => [],
			upsertSettings: async (s) => s,
			...NO_PLAN_CHANGES,
			incrementUsage: async () => 0,
			reserveUsage: async () => true,
			releaseUsage: async () => undefined,
		};
		const templates: NotificationTemplateRepository = {
			findByKey: async () => null,
			list: async () => [],
			upsert: async (t) => t,
			saveChanges: async (row, changes) => ({ ...row, ...changes }) as never,
		};
		const offers = { findByCustomer: async () => null, findByGuestEmail: async () => null };

		const adapter = new Msg91NotificationAdapter({
			config: {
				authKey: 'test-key',
				emailFromFor: () => 'no-reply@sahatextile.com',
			},
			settings,
			templates,
			outbox,
			offers,
			fetchImpl,
			idFactory: () => 'outbox_test_1',
		});

		const result = await adapter.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'otp_login',
			destination: 'shopper@example.com',
			variables: { code: '123456' },
		});

		expect(result.status).toBe('suppressed_channel_disabled');
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(outbox.entries.get('outbox_test_1')?.['status']).toBe('suppressed_channel_disabled');
	});

	it('dispatches email tool and records sent + usage', async () => {
		const fetchImpl = vi.fn(
			async () =>
				// MSG91's email answer, as its Send Email reference documents it: the queued message's id in data.unique_id.
				new Response(JSON.stringify({ data: { unique_id: 'req_abc' }, status: 'success', hasError: false }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				}),
		);
		const outbox = memoryOutbox();
		let usage = 0;
		const settings: NotificationSettingsRepository = {
			findSettings: async () =>
				({
					id: 'ncs_1',
					channel: 'email',
					category: 'transactional',
					enabled: true,
					planLimit: 100,
					usedThisPeriod: usage,
					warnThresholdPct: 80,
					autoDisableAtLimit: false,
					planPeriod: 'month' as const,
					periodResetAt: null,
					stoppedAtLimitAt: null,
				}) as never,
			listSettings: async () => [],
			upsertSettings: async (s) => s,
			...NO_PLAN_CHANGES,
			incrementUsage: async ({ by }) => {
				usage += by;
				return usage;
			},
			reserveUsage: async ({ by }) => {
				usage += by;
				return true;
			},
			releaseUsage: async ({ by }) => {
				usage -= by;
			},
		};
		const templates: NotificationTemplateRepository = {
			findByKey: async () =>
				({
					id: 'tpl_1',
					key: 'otp_login',
					channel: 'email',
					category: 'transactional',
					name: 'OTP login',
					dltHeaderId: null,
					dltTemplateId: null,
					whatsappTemplateId: null,
					emailTemplateId: 'saha_textile_email_otp_login',
					status: 'approved',
				}) as never,
			list: async () => [],
			upsert: async (t) => t,
			saveChanges: async (row, changes) => ({ ...row, ...changes }) as never,
		};
		const offers = { findByCustomer: async () => null, findByGuestEmail: async () => null };

		const adapter = new Msg91NotificationAdapter({
			config: {
				authKey: 'test-key',
				emailFromFor: () => 'no-reply@sahatextile.com',
				emailDomain: 'sahatextile.com',
			},
			settings,
			templates,
			outbox,
			offers,
			fetchImpl,
			idFactory: () => 'outbox_test_2',
		});

		const result = await adapter.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'otp_login',
			destination: 'shopper@example.com',
			variables: { code: '654321' },
			idempotencyKey: 'otp:cus_1:1',
		});

		expect(result.status).toBe('sent');
		expect(result.providerMessageId).toBe('req_abc');
		// Kept on the outbox row, where the delivery report finds the message.
		expect(outbox.entries.get('outbox_test_2')?.['providerMessageId']).toBe('req_abc');
		expect(usage).toBe(1);
		expect(fetchImpl).toHaveBeenCalledOnce();
		const calls = fetchImpl.mock.calls as unknown as Array<[unknown, RequestInit]>;
		const init = calls[0]![1];
		expect(init.headers).toMatchObject({ authkey: 'test-key' });
		const body = JSON.parse(String(init.body)) as {
			template_id: string;
			recipients: Array<{ variables: Record<string, string> }>;
		};
		expect(body.template_id).toBe('saha_textile_email_otp_login');
		expect(body.recipients[0]?.variables.code).toBe('654321');

		const replay = await adapter.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'otp_login',
			destination: 'shopper@example.com',
			idempotencyKey: 'otp:cus_1:1',
		});
		expect(replay.outboxEntryId).toBe('outbox_test_2');
		expect(fetchImpl).toHaveBeenCalledOnce();
	});

	it('suppresses marketing without consent', async () => {
		const fetchImpl = vi.fn();
		const outbox = memoryOutbox();
		const settings: NotificationSettingsRepository = {
			findSettings: async () =>
				({
					id: 'ncs_m',
					channel: 'sms',
					category: 'marketing',
					enabled: true,
					planLimit: null,
					usedThisPeriod: 0,
					warnThresholdPct: 80,
					autoDisableAtLimit: false,
					planPeriod: 'month' as const,
					periodResetAt: null,
					stoppedAtLimitAt: null,
				}) as never,
			listSettings: async () => [],
			upsertSettings: async (s) => s,
			...NO_PLAN_CHANGES,
			incrementUsage: async () => 0,
			reserveUsage: async () => true,
			releaseUsage: async () => undefined,
		};
		const templates: NotificationTemplateRepository = {
			findByKey: async () =>
				({
					id: 'tpl_m',
					key: 'sale_blast',
					channel: 'sms',
					category: 'marketing',
					name: 'Sale',
					dltHeaderId: null,
					dltTemplateId: '1777179795511148022',
					msg91SmsTemplateId: 'flow_1',
					whatsappTemplateId: null,
					status: 'approved',
				}) as never,
			list: async () => [],
			upsert: async (t) => t,
			saveChanges: async (row, changes) => ({ ...row, ...changes }) as never,
		};
		// The customer's SMS offers are off: the cookie box is never read for messages.
		const offers = {
			findByCustomer: async () =>
				({
					id: 'mc_1',
					customerId: 'cus_1',
					guestEmail: null,
					email: { state: 'on', since: null, address: 'a@x.in', eventId: null },
					sms: { state: 'off', since: null, address: '+919876543210', eventId: null },
					expireAt: null,
					createdAt: '2026-12-23T00:00:00.000Z',
					updatedAt: '2026-12-23T00:00:00.000Z',
				}) as never,
			findByGuestEmail: async () => null,
		};

		const adapter = new Msg91NotificationAdapter({
			config: { authKey: 'test-key', emailFromFor: () => 'no-reply@sahatextile.com', senderId: 'SAHAT' },
			settings,
			templates,
			outbox,
			offers,
			fetchImpl,
			idFactory: () => 'outbox_mkt',
		});

		const result = await adapter.send({
			channel: 'sms',
			category: 'marketing',
			templateKey: 'sale_blast',
			destination: '+919876543210',
			userId: 'cus_1',
		});

		expect(result.status).toBe('suppressed_no_consent');
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});

describe('Msg91NotificationAdapter and Settings › Communications', () => {
	const build = (
		enabled: boolean,
		allows: (templateKey: string) => Promise<boolean>,
		countries?: MobileCountryCheck,
	) => {
		const outbox = memoryOutbox();
		const fetchImpl = vi.fn();
		const settings: NotificationSettingsRepository = {
			findSettings: async () => ({ enabled, planLimit: null, usedThisPeriod: 0 }) as never,
			listSettings: async () => [],
			upsertSettings: async (s) => s,
			...NO_PLAN_CHANGES,
			incrementUsage: async () => 0,
			reserveUsage: async () => true,
			releaseUsage: async () => undefined,
		};
		const adapter = new Msg91NotificationAdapter({
			config: { authKey: 'test-key', emailFromFor: () => 'no-reply@example.test' },
			settings,
			templates: {
				findByKey: async () => null,
				list: async () => [],
				upsert: async (t) => t,
				saveChanges: async (row, changes) => ({ ...row, ...changes }) as never,
			},
			outbox,
			offers: { findByCustomer: async () => null, findByGuestEmail: async () => null },
			gate: { allows: vi.fn(async (templateKey: string) => allows(templateKey)) },
			countries,
			fetchImpl,
			idFactory: () => 'outbox_gate_1',
		});
		return { adapter, outbox, fetchImpl };
	};
	const message = {
		channel: 'sms' as const,
		category: 'transactional' as const,
		templateKey: 'password_reset',
		destination: '+919800000000',
	};

	it('records a message switched off as suppressed_use_disabled and never calls MSG91', async () => {
		const { adapter, outbox, fetchImpl } = build(true, async () => false);
		expect((await adapter.send(message)).status).toBe('suppressed_use_disabled');
		expect(outbox.entries.get('outbox_gate_1')?.['status']).toBe('suppressed_use_disabled');
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('sends no SMS to a country we don’t offer, says so in the log, and leaves the email alone', async () => {
		const sanMarino = { code: 'SM', name: 'San Marino', callingCode: '378' };
		const notOfferedCountryOf = vi.fn(async () => sanMarino);
		const { adapter, outbox, fetchImpl } = build(true, async () => true, { notOfferedCountryOf });
		const mobile = '+37866661212';
		expect((await adapter.send({ ...message, destination: mobile })).status).toBe('suppressed_country_not_offered');
		expect(notOfferedCountryOf).toHaveBeenCalledWith(mobile);
		expect(outbox.entries.get('outbox_gate_1')).toMatchObject({
			status: 'suppressed_country_not_offered',
			errorMessage: 'country not offered',
		});
		expect(fetchImpl).not.toHaveBeenCalled();

		// The email goes on to its own checks (here: no template row).
		const email = { ...message, channel: 'email' as const, destination: 'maria@example.test' };
		expect((await adapter.send(email)).status).toBe('failed');
	});

	it('lets the channel kill switch win', async () => {
		const { adapter } = build(false, async () => false);
		expect((await adapter.send(message)).status).toBe('suppressed_channel_disabled');
	});

	it('goes on to the template when the message is switched on', async () => {
		const { adapter } = build(true, async () => true);
		expect((await adapter.send(message)).status).toBe('failed');
	});
});
