import {
	AuditLogModel,
	MessageOutboxModel,
	MongoAuditLogRepository,
	MongoMessageOutboxRepository,
	MongoNotificationSettingsRepository,
	MongoTransactionManager,
	NotificationChannelSettingsModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { Msg91NotificationAdapter } from '@saha-textile/adapters-notifications-msg91';
import { NotificationChannelSettings, NotificationTemplate } from '@saha-textile/contracts';
import { planPeriodAfter } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { NotificationPlanRound } from '../src/admin/notification-plan-round';

/**
 * A message plan's period on the real replica set, with two API copies' rounds at the same moment: the count starts
 * again once per period and never loses a send counted after it, and a used-up plan is turned off once, with one audit
 * row.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s26_test -- pnpm --filter @saha-textile/api exec vitest run test/notification-plan-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_s26_test';
const hasMongoEnv = (): boolean => {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
};

describe('when a plan’s count starts again (India’s calendar)', () => {
	it.each([
		// 24 December 2026 is a Thursday; 18:29 UTC is still the 24th in India, 18:30 the 25th.
		['day', '2026-12-24T18:29:00.000Z', '2026-12-24T18:30:00.000Z'],
		['day', '2026-12-24T18:30:00.000Z', '2026-12-25T18:30:00.000Z'],
		['week', '2026-12-24T06:00:00.000Z', '2026-12-27T18:30:00.000Z'],
		['week', '2026-12-27T18:30:00.000Z', '2027-01-03T18:30:00.000Z'],
		['month', '2026-12-24T06:00:00.000Z', '2026-12-31T18:30:00.000Z'],
		['month', '2026-12-31T18:30:00.000Z', '2027-01-31T18:30:00.000Z'],
	] as const)('%s, after %s: %s', (period, after, next) => {
		expect(planPeriodAfter(period, new Date(after)).toISOString()).toBe(next);
	});
});

describe.runIf(hasMongoEnv())('two rounds at once', () => {
	const settings = new MongoNotificationSettingsRepository();
	/** One API copy's round, with its own repositories. */
	const copy = () =>
		new NotificationPlanRound(
			new MongoNotificationSettingsRepository(),
			new MongoAuditLogRepository(),
			new MongoTransactionManager(),
		);
	const due = '2026-12-31T18:30:00.000Z';
	const now = new Date('2026-12-31T18:30:20.000Z');
	const plan = (over: Partial<NotificationChannelSettings> = {}) =>
		NotificationChannelSettings.parse({
			id: 'ncs_sms_marketing',
			channel: 'sms',
			category: 'marketing',
			planLimit: 100,
			usedThisPeriod: 100,
			periodResetAt: due,
			...over,
		});
	const read = () => settings.findSettings('sms', 'marketing');

	beforeAll(async () => {
		await connectMongo();
		await NotificationChannelSettingsModel.syncIndexes();
	}, 60_000);
	beforeEach(async () => {
		if (getMongoose().connection.name !== 'saha_textile_s26_test') throw new Error('not this test’s database');
		await NotificationChannelSettingsModel.deleteMany({});
		await AuditLogModel.deleteMany({});
	});
	afterAll(() => disconnectMongo());

	it('starts the period once and keeps a send counted after it', async () => {
		await settings.upsertSettings(plan());
		const runs = await raceAtOnce(2, () => copy().run(now));
		expect(runs.every((run) => run.ok)).toBe(true);
		expect(runs.filter((run) => run.ok && run.value).length).toBe(1);
		expect(await read()).toMatchObject({ usedThisPeriod: 0, periodResetAt: '2027-01-31T18:30:00.000Z' });
		// A send in the new period, then a round of a copy whose clock is behind: the count stays.
		expect(await settings.reserveUsage({ channel: 'sms', category: 'marketing', by: 1 })).toBe(true);
		await copy().run(new Date('2026-12-31T18:29:50.000Z'));
		await copy().run(now);
		expect(await read()).toMatchObject({ usedThisPeriod: 1, periodResetAt: '2027-01-31T18:30:00.000Z' });
	});

	it('turns a used-up plan off once when it is set to, with one audit row, and leaves the others on', async () => {
		await settings.upsertSettings(plan({ periodResetAt: '2027-01-31T18:30:00.000Z', autoDisableAtLimit: true }));
		await settings.upsertSettings(
			plan({ id: 'ncs_email_marketing', channel: 'email', periodResetAt: '2027-01-31T18:30:00.000Z' }),
		);
		const runs = await raceAtOnce(2, () => copy().run(now));
		expect(runs.every((run) => run.ok)).toBe(true);
		expect(runs.filter((run) => run.ok && run.value).length).toBe(1);
		expect(await read()).toMatchObject({ enabled: false, stoppedAtLimitAt: now.toISOString() });
		expect((await settings.findSettings('email', 'marketing'))?.enabled).toBe(true);
		expect(await AuditLogModel.countDocuments({ action: 'notification.channel.stopped_at_limit' })).toBe(1);
		// The new period starts the count again; a person turns the channel on.
		await copy().run(new Date('2027-01-31T18:31:00.000Z'));
		expect(await read()).toMatchObject({ enabled: false, usedThisPeriod: 0 });
	});

	it('gives a plan from before periods its first start and keeps its count until then', async () => {
		await settings.upsertSettings(plan({ usedThisPeriod: 40, periodResetAt: null }));
		await raceAtOnce(2, () => copy().run(new Date('2026-12-24T06:00:00.000Z')));
		expect(await read()).toMatchObject({ usedThisPeriod: 40, periodResetAt: due });
	});

	describe('a sign-in code at a used-up limit', () => {
		const reachedMsg91: string[] = [];
		/** One API copy's sender: the real plan and outbox, MSG91's answer in place of the network. */
		const sender = () =>
			new Msg91NotificationAdapter({
				config: { authKey: 'test-key', emailFromFor: () => 'no-reply@example.test' },
				settings: new MongoNotificationSettingsRepository(),
				templates: {
					findByKey: async (key, channel) =>
						NotificationTemplate.parse({
							id: `ntpl_${key}`,
							key,
							channel,
							category: 'transactional',
							name: key,
							msg91SmsTemplateId: `sms_${key}`,
							status: 'approved',
							createdAt: due,
							updatedAt: due,
						}),
					list: async () => [],
					upsert: async (template) => template,
					// Sending a message changes nothing of it.
					saveChanges: () => Promise.reject(new Error('a send changed a message')),
				},
				outbox: new MongoMessageOutboxRepository(),
				offers: { findByCustomer: async () => null, findByGuestEmail: async () => null },
				fetchImpl: async (_url, init) => {
					reachedMsg91.push(String(init?.body));
					return new Response(JSON.stringify({ type: 'success', message: 'msg91-id' }), { status: 200 });
				},
			});
		const send = (templateKey: string, to: string) =>
			sender().send({
				channel: 'sms',
				category: 'transactional',
				templateKey,
				destination: to,
				variables: { code: '000000' },
				idempotencyKey: `${templateKey}:${to}`,
			});
		const transactional = () => settings.findSettings('sms', 'transactional');
		const usedUp = (over: Partial<NotificationChannelSettings> = {}) =>
			plan({
				id: 'ncs_sms_transactional',
				category: 'transactional',
				planLimit: 5,
				usedThisPeriod: 5,
				periodResetAt: '2027-01-31T18:30:00.000Z',
				autoDisableAtLimit: true,
				...over,
			});

		beforeEach(async () => {
			reachedMsg91.length = 0;
			await MessageOutboxModel.deleteMany({});
			await settings.upsertSettings(usedUp());
		});

		it('goes out from both copies, before and after the limit turns the channel off, and is counted', async () => {
			const statuses = async (templateKey: string, people: string[]) => {
				const sent = await raceAtOnce(people.length, (n) => send(templateKey, people[n] as string));
				return sent.map((one) => (one.ok ? one.value.status : 'threw'));
			};
			expect(await statuses('otp_login', ['919000000001', '919000000002'])).toEqual(['sent', 'sent']);
			expect((await send('order_shipped', '919000000003')).status).toBe('suppressed_plan_limit');

			await raceAtOnce(2, () => copy().run(now));
			expect(await transactional()).toMatchObject({ enabled: false, stoppedAtLimitAt: now.toISOString() });
			for (const templateKey of ['otp_login', 'otp_step_up', 'password_reset', 'admin_invite'])
				expect(await statuses(templateKey, ['919000000004', '919000000005'])).toEqual(['sent', 'sent']);
			expect((await send('order_shipped', '919000000006')).status).toBe('suppressed_channel_disabled');

			// Ten security messages reached MSG91 and all ten are counted on top of the five; no order message did.
			expect(reachedMsg91).toHaveLength(10);
			expect(await transactional()).toMatchObject({ usedThisPeriod: 15, enabled: false });
		});

		it('is sent once when both copies send the same one', async () => {
			const both = await raceAtOnce(2, () => send('otp_login', '919000000007'));
			expect(both.every((one) => one.ok)).toBe(true);
			expect(reachedMsg91).toHaveLength(1);
			expect(await transactional()).toMatchObject({ usedThisPeriod: 6 });
		});

		it('stops only when a person turns the channel off, also one its limit had turned off already', async () => {
			await copy().run(now);
			await settings.saveChoices(
				{ channel: 'sms', category: 'transactional' },
				{ enabled: false, stoppedAtLimitAt: null },
			);
			expect((await send('otp_login', '919000000008')).status).toBe('suppressed_channel_disabled');
			expect(reachedMsg91).toHaveLength(0);
		});
	});
});
