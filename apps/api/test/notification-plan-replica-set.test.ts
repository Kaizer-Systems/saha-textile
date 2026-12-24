import {
	AuditLogModel,
	MongoAuditLogRepository,
	MongoNotificationSettingsRepository,
	MongoTransactionManager,
	NotificationChannelSettingsModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import { NotificationChannelSettings } from '@saha-textile/contracts';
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
});
