import type { MessageOutboxEntry, NotificationChannelSettings } from '@saha-textile/contracts';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { MessageOutboxModel, NotificationChannelSettingsModel } from '../src/models/governance.model';
import {
	MongoMessageOutboxRepository,
	MongoNotificationSettingsRepository,
} from '../src/repositories/governance.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';
import { allStored, meanwhile, ownDatabase, put, stored } from './own-database';

/** Message plans: one row per channel and kind of message, its count, its limit and the period it counts in. */
const AT = '2026-12-01T06:00:00.000Z';
const JAN = '2027-01-01T18:30:00.000Z';
const SMS = { channel: 'sms', category: 'transactional' } as const;
const OFFERS = { channel: 'sms', category: 'marketing' } as const;

const plan = (over: Partial<NotificationChannelSettings> = {}): NotificationChannelSettings => ({
	id: 'plan1',
	...SMS,
	enabled: true,
	planLimit: 100,
	usedThisPeriod: 0,
	warnThresholdPct: 80,
	autoDisableAtLimit: true,
	planPeriod: 'month',
	periodResetAt: AT,
	stoppedAtLimitAt: null,
	...over,
});

describe.skipIf(!hasMongoEnv())('message plans (integration, rs0)', () => {
	ownDatabase('plans');
	const plans = new MongoNotificationSettingsRepository();
	const row = (id: string) => stored(NotificationChannelSettingsModel, id);
	beforeAll(() => NotificationChannelSettingsModel.createIndexes());
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('adds a plan only where there is none, and saves a plan’s own choices without its count', async () => {
		await plans.addMissingSettings(plan({ usedThisPeriod: 40 }));
		await plans.addMissingSettings(plan({ id: 'plan2', planLimit: 5, usedThisPeriod: 0, enabled: false }));
		const { id: _id, ...kept } = plan({ usedThisPeriod: 40 });
		expect(await allStored(NotificationChannelSettingsModel)).toEqual([
			{ ...kept, _id: 'plan1', __v: 0, periodResetAt: new Date(AT), updatedAt: expect.any(Date) },
		]);
		expect(await plans.saveChoices(SMS, { planLimit: 250, warnThresholdPct: 90 } as never)).toEqual({
			...plan({ usedThisPeriod: 40, planLimit: 250, warnThresholdPct: 90 }),
			updatedAt: expect.any(String),
		});
		// Switched on again by hand: the time it stopped goes; a time that is not named stays.
		await NotificationChannelSettingsModel.updateOne({ _id: 'plan1' }, { $set: { stoppedAtLimitAt: AT } }).exec();
		expect(await plans.saveChoices(SMS, { enabled: true } as never)).toMatchObject({
			stoppedAtLimitAt: AT,
			periodResetAt: AT,
		});
		expect(await plans.saveChoices(SMS, { enabled: true, stoppedAtLimitAt: null } as never)).toMatchObject({
			stoppedAtLimitAt: null,
			periodResetAt: AT,
		});
		expect(await plans.saveChoices(OFFERS, { planLimit: 1 } as never)).toBeNull();
	});

	it('saves a plan whole under its channel and kind, keeping the first row’s id', async () => {
		await plans.upsertSettings(plan({ periodResetAt: null }));
		const saved = await plans.upsertSettings(
			plan({ id: 'another', planLimit: null, enabled: false, stoppedAtLimitAt: AT, periodResetAt: JAN }),
		);
		expect(saved).toEqual({
			...plan({ planLimit: null, enabled: false, stoppedAtLimitAt: AT, periodResetAt: JAN }),
			updatedAt: expect.any(String),
		});
		expect(await plans.listSettings()).toEqual([saved]);
		// An older row from before a time was kept says nothing about it, and the save leaves it so.
		const { periodResetAt: _reset, stoppedAtLimitAt: _stopped, ...timeless } = plan({ enabled: true });
		await plans.upsertSettings(timeless as NotificationChannelSettings);
		expect(await plans.findSettings('sms', 'transactional')).toMatchObject({
			enabled: true,
			periodResetAt: JAN,
			stoppedAtLimitAt: AT,
		});
		// Taken away by somebody else right after the save: what was saved is the answer.
		meanwhile(NotificationChannelSettingsModel, 'findOneAndUpdate', {
			after: () => NotificationChannelSettingsModel.deleteMany({}).exec(),
		});
		expect(await plans.upsertSettings(plan())).toEqual(plan());
		expect(await plans.findSettings('sms', 'transactional')).toBeNull();
	});

	it('starts a period once, from the end that was read, with the count begun again only when asked', async () => {
		await plans.upsertSettings(plan({ usedThisPeriod: 70 }));
		await plans.upsertSettings(plan({ id: 'plan2', ...OFFERS, usedThisPeriod: 9, periodResetAt: null }));
		expect(await plans.startPeriod({ ...SMS, periodResetAt: AT }, JAN, true)).toBe(true);
		expect(await plans.startPeriod({ ...SMS, periodResetAt: AT }, JAN, true)).toBe(false);
		expect(await plans.startPeriod({ ...OFFERS, periodResetAt: AT }, JAN, false)).toBe(false);
		expect(await plans.startPeriod({ ...OFFERS, periodResetAt: null }, JAN, false)).toBe(true);
		expect(await row('plan1')).toMatchObject({ periodResetAt: new Date(JAN), usedThisPeriod: 0 });
		expect(await row('plan2')).toMatchObject({ periodResetAt: new Date(JAN), usedThisPeriod: 9 });
	});

	it('stops a plan once, when its count reaches its limit and it asks to be stopped', async () => {
		const transactions = new MongoTransactionManager();
		await plans.upsertSettings(plan({ usedThisPeriod: 99 }));
		await plans.upsertSettings(plan({ id: 'p2', ...OFFERS, usedThisPeriod: 500, autoDisableAtLimit: false }));
		await plans.upsertSettings(
			plan({ id: 'p3', channel: 'email', category: 'marketing', usedThisPeriod: 500, planLimit: null }),
		);
		expect(await plans.stopAtLimit(SMS, AT)).toBe(false);
		expect(await plans.stopAtLimit(OFFERS, AT)).toBe(false);
		expect(await plans.stopAtLimit({ channel: 'email', category: 'marketing' }, AT)).toBe(false);
		expect(await plans.incrementUsage({ ...SMS, by: 1 })).toBe(100);
		await expect(
			transactions.withTransaction(async (context) => {
				expect(await plans.stopAtLimit(SMS, AT, context)).toBe(true);
				throw new Error('the notice was not written');
			}),
		).rejects.toThrow('the notice was not written');
		expect(await row('plan1')).toMatchObject({ enabled: true, stoppedAtLimitAt: null });
		expect(await plans.stopAtLimit(SMS, AT)).toBe(true);
		expect(await plans.stopAtLimit(SMS, JAN)).toBe(false);
		expect(await row('plan1')).toMatchObject({ enabled: false, stoppedAtLimitAt: new Date(AT) });
		expect((await allStored(NotificationChannelSettingsModel, { enabled: true })).map((each) => each._id)).toEqual([
			'p2',
			'p3',
		]);
	});

	it('says when a message was reported delivered, for the ones that were', async () => {
		const sent = (id: string): MessageOutboxEntry => ({
			id,
			...SMS,
			templateKey: 'order_placed',
			destinationHash: `hash-${id}`,
			userId: null,
			status: 'sent',
			providerMessageId: `msg-${id}`,
			errorMessage: null,
			attempts: 1,
			createdAt: AT,
			sentAt: AT,
		});
		const { id: _one, ...first } = sent('m1');
		const { id: _two, ...second } = sent('m2');
		await put(
			MessageOutboxModel,
			{
				...first,
				_id: 'm1',
				idempotencyKey: 'k1',
				createdAt: new Date(AT),
				sentAt: new Date(AT),
				deliveryReportedAt: new Date(JAN),
			},
			{ ...second, _id: 'm2', idempotencyKey: 'k2', createdAt: new Date(AT), sentAt: new Date(AT) },
		);
		const outbox = new MongoMessageOutboxRepository();
		expect(await outbox.findByIdempotencyKey('k1')).toEqual({ ...sent('m1'), deliveryReportedAt: JAN });
		expect(await outbox.findByIdempotencyKey('k2')).toEqual(sent('m2'));
	});
});
