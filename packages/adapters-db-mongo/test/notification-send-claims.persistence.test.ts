import { randomUUID } from 'node:crypto';

import type { MessageOutboxEntry } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { MessageOutboxModel, NotificationChannelSettingsModel } from '../src/models/index';
import {
	MongoMessageOutboxRepository,
	MongoNotificationSettingsRepository,
} from '../src/repositories/governance.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Sends on several API copies at once: the outbox row under an idempotency key is the claim (one caller sends, a
 * failed send or one left past its time is taken over), and the plan's place is taken in one conditional write. The
 * settings rows are WhatsApp's, which no other suite writes; they are removed afterwards.
 */
describe.runIf(hasMongoEnv())('notification send claims and plan reservations (rs0)', () => {
	const P = runPrefix('sendclaim');
	const outbox = new MongoMessageOutboxRepository();
	const settings = new MongoNotificationSettingsRepository();
	const entry = (key: string): MessageOutboxEntry => ({
		id: `${P}${key}_${randomUUID().slice(0, 8)}`,
		channel: 'email',
		category: 'transactional',
		templateKey: 'order_paid',
		destinationHash: 'hash',
		userId: null,
		status: 'queued',
		providerMessageId: null,
		errorMessage: null,
		attempts: 1,
		createdAt: new Date().toISOString(),
		sentAt: null,
	});
	const plan = async (category: 'transactional' | 'marketing', planLimit: number | null, usedThisPeriod = 0) => {
		await NotificationChannelSettingsModel.deleteMany({ channel: 'whatsapp', category }).exec();
		await settings.upsertSettings({
			id: `${P}plan_${category}`,
			channel: 'whatsapp',
			category,
			enabled: true,
			planLimit,
			usedThisPeriod,
			warnThresholdPct: 80,
			autoDisableAtLimit: false,
			planPeriod: 'month' as const,
			periodResetAt: null,
			stoppedAtLimitAt: null,
		});
	};
	const used = async (category: 'transactional' | 'marketing') =>
		(await settings.findSettings('whatsapp', category))?.usedThisPeriod;

	beforeAll(async () => {
		await connectMongo();
		await MessageOutboxModel.syncIndexes();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await MessageOutboxModel.deleteMany({ _id: new RegExp(`^${P}`) }).exec();
		await NotificationChannelSettingsModel.deleteMany({ channel: 'whatsapp' }).exec();
		await disconnectMongo();
	});

	it('lets one of two callers at once claim a send under its key; the other gets that row', async () => {
		const key = `${P}key_one`;
		const [a, b] = await Promise.all([
			outbox.claimSend(entry('a'), key, 60_000),
			outbox.claimSend(entry('b'), key, 60_000),
		]);
		const claimed = [a, b].flatMap((claim) => ('claimed' in claim ? [claim.claimed] : []));
		const existing = [a, b].flatMap((claim) => ('existing' in claim ? [claim.existing] : []));
		expect(claimed).toHaveLength(1);
		expect(existing.map((row) => [row.id, row.status])).toEqual([[claimed[0]?.id, 'queued']]);
		const stored = await MessageOutboxModel.findById(claimed[0]?.id)
			.lean<{ idempotencyKey: string; claimedAt: Date }>()
			.exec();
		expect(stored?.idempotencyKey).toBe(key);
		expect(stored?.claimedAt).toBeInstanceOf(Date);
	});

	it('takes a failed send back for a retry on the same row, and answers with a sent one', async () => {
		const key = `${P}key_retry`;
		const first = await outbox.claimSend(entry('first'), key, 60_000);
		const id = 'claimed' in first ? first.claimed.id : '';
		await outbox.updateStatus({ entryId: id, status: 'failed', errorMessage: 'MSG91 HTTP 402' });
		const retry = await outbox.claimSend(entry('retry'), key, 60_000);
		expect(retry).toEqual({ claimed: expect.objectContaining({ id, status: 'queued', errorMessage: null }) });
		await outbox.updateStatus({ entryId: id, status: 'sent', providerMessageId: 'req_1' });
		const again = await outbox.claimSend(entry('again'), key, 60_000);
		expect(again).toEqual({
			existing: expect.objectContaining({ id, status: 'sent', providerMessageId: 'req_1' }),
		});
	});

	it('answers what became of the sends under these keys, and leaves out a key nothing was sent under', async () => {
		const [going, gone] = [`${P}key_going`, `${P}key_gone`];
		await outbox.claimSend(entry('going'), going, 60_000);
		const sent = entry('gone');
		await outbox.claimSend(sent, gone, 60_000);
		await outbox.updateStatus({ entryId: sent.id, status: 'sent' });
		expect(await outbox.statusesOf([going, gone, `${P}key_never`])).toEqual({ [going]: 'queued', [gone]: 'sent' });
	});

	it('takes over a send still queued past its time on the database’s clock, and not before', async () => {
		const key = `${P}key_stale`;
		const first = await outbox.claimSend(entry('dead'), key, 60_000);
		const id = 'claimed' in first ? first.claimed.id : '';
		expect(await outbox.claimSend(entry('early'), key, 60_000)).toEqual({
			existing: expect.objectContaining({ id, status: 'queued' }),
		});
		// A time already over by the database's clock stands for a copy that stopped long ago.
		expect(await outbox.claimSend(entry('late'), key, -1)).toEqual({ claimed: expect.objectContaining({ id }) });
	});

	it('passes on a failure that is not the key’s unique index', async () => {
		vi.spyOn(MessageOutboxModel, 'findOneAndUpdate').mockImplementationOnce(() => {
			throw new Error('connection lost');
		});
		await expect(outbox.claimSend(entry('x'), `${P}key_error`, 60_000)).rejects.toThrow('connection lost');
	});

	it('reserves only what the plan has left, even when asked at once, and gives back what was not sent', async () => {
		await plan('transactional', 3, 1);
		const answers = await Promise.all(
			Array.from({ length: 5 }, () =>
				settings.reserveUsage({ channel: 'whatsapp', category: 'transactional', by: 1 }),
			),
		);
		expect(answers.filter(Boolean)).toHaveLength(2);
		expect(await used('transactional')).toBe(3);
		await settings.releaseUsage({ channel: 'whatsapp', category: 'transactional', by: 1 });
		expect(await used('transactional')).toBe(2);
		// Never below zero, as after a period reset while a send was out.
		await plan('transactional', 3, 0);
		await settings.releaseUsage({ channel: 'whatsapp', category: 'transactional', by: 1 });
		expect(await used('transactional')).toBe(0);
	});

	it('counts every send without a limit, and nothing without a settings row', async () => {
		await plan('marketing', null, 7);
		expect(await settings.reserveUsage({ channel: 'whatsapp', category: 'marketing', by: 1 })).toBe(true);
		expect(await used('marketing')).toBe(8);
		await NotificationChannelSettingsModel.deleteMany({ channel: 'whatsapp', category: 'marketing' }).exec();
		expect(await settings.reserveUsage({ channel: 'whatsapp', category: 'marketing', by: 1 })).toBe(true);
		expect(await settings.findSettings('whatsapp', 'marketing')).toBeNull();
	});
});
