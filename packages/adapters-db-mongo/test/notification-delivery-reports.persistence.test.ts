import { randomUUID } from 'node:crypto';

import type { MessageOutboxEntry } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { MessageOutboxModel } from '../src/models/index';
import { MongoMessageOutboxRepository } from '../src/repositories/governance.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Delivery reports on several API copies at once, and the same report sent again: each report changes its message's
 * outbox row once, a later delivery outranks an earlier failure, and a row the provider never accepted never moves.
 * Each caller is its own repository, as each copy has its own.
 */
describe.runIf(hasMongoEnv())('delivery reports written on the outbox (rs0)', () => {
	const P = runPrefix('dlr');
	const copies = (): [MongoMessageOutboxRepository, MongoMessageOutboxRepository] => [
		new MongoMessageOutboxRepository(),
		new MongoMessageOutboxRepository(),
	];
	const row = async (status: MessageOutboxEntry['status'], providerMessageId: string | null) => {
		const entry: MessageOutboxEntry = {
			id: `${P}${randomUUID().slice(0, 8)}`,
			channel: 'sms',
			category: 'transactional',
			templateKey: 'order_confirmed',
			destinationHash: 'hash',
			userId: null,
			status,
			providerMessageId,
			errorMessage: null,
			attempts: 1,
			createdAt: new Date().toISOString(),
			sentAt: status === 'sent' ? new Date().toISOString() : null,
		};
		await new MongoMessageOutboxRepository().append(entry);
		return entry.id;
	};
	const stored = (id: string) =>
		MessageOutboxModel.findById(id)
			.lean<{ status: string; errorMessage: string | null; attempts: number; deliveryReportedAt: Date | null }>()
			.exec();

	beforeAll(async () => {
		await connectMongo();
		await MessageOutboxModel.syncIndexes();
	});

	afterAll(async () => {
		await MessageOutboxModel.deleteMany({ _id: new RegExp(`^${P}`) }).exec();
		await disconnectMongo();
	});

	it('records a report sent by two copies at once once; the other finds it recorded', async () => {
		const providerMessageId = `${P}msg_once`;
		const id = await row('sent', providerMessageId);
		const [a, b] = copies();
		const report = { channel: 'sms' as const, providerMessageId, outcome: 'delivered' as const, reason: null };
		const { results } = await expectOneWinner(2, (index) => (index === 0 ? a : b).recordDelivery(report), {
			won: (outcome) => outcome === 'recorded',
		});
		expect(results.map((one) => (one.ok ? one.value : 'threw')).sort()).toEqual(['recorded', 'unchanged']);
		const after = await stored(id);
		expect(after).toMatchObject({ status: 'delivered', errorMessage: null, attempts: 1 });
		expect(after?.deliveryReportedAt).toBeInstanceOf(Date);
		// The same report again, later: nothing changes, not even the time.
		expect(await a.recordDelivery(report)).toBe('unchanged');
		expect((await stored(id))?.deliveryReportedAt).toEqual(after?.deliveryReportedAt);
	});

	it('ends delivered whichever order a failure and a delivery arrive in, both at once included', async () => {
		const failedFirst = `${P}msg_failed_first`;
		const failedFirstId = await row('sent', failedFirst);
		const [a, b] = copies();
		expect(
			await a.recordDelivery({
				channel: 'sms',
				providerMessageId: failedFirst,
				outcome: 'undelivered',
				reason: 'Rejected',
			}),
		).toBe('recorded');
		expect(await stored(failedFirstId)).toMatchObject({ status: 'undelivered', errorMessage: 'Rejected' });
		expect(
			await b.recordDelivery({
				channel: 'sms',
				providerMessageId: failedFirst,
				outcome: 'delivered',
				reason: null,
			}),
		).toBe('recorded');
		expect(await stored(failedFirstId)).toMatchObject({ status: 'delivered', errorMessage: null });
		expect(
			await a.recordDelivery({
				channel: 'sms',
				providerMessageId: failedFirst,
				outcome: 'undelivered',
				reason: 'Late',
			}),
		).toBe('unchanged');

		const atOnce = `${P}msg_at_once`;
		const atOnceId = await row('sent', atOnce);
		await Promise.all([
			a.recordDelivery({ channel: 'sms', providerMessageId: atOnce, outcome: 'undelivered', reason: 'Failed' }),
			b.recordDelivery({ channel: 'sms', providerMessageId: atOnce, outcome: 'delivered', reason: null }),
		]);
		expect(await stored(atOnceId)).toMatchObject({ status: 'delivered', errorMessage: null, attempts: 1 });
	});

	it('never moves a row the provider did not accept, and knows no message on another channel or id', async () => {
		const [a] = copies();
		for (const status of ['failed', 'queued', 'suppressed_plan_limit'] as const) {
			const providerMessageId = `${P}msg_${status}`;
			const id = await row(status, providerMessageId);
			expect(
				await a.recordDelivery({ channel: 'sms', providerMessageId, outcome: 'delivered', reason: null }),
			).toBe('unchanged');
			expect(await stored(id)).toMatchObject({ status, deliveryReportedAt: null });
		}
		const providerMessageId = `${P}msg_sms_only`;
		await row('sent', providerMessageId);
		expect(
			await a.recordDelivery({ channel: 'email', providerMessageId, outcome: 'delivered', reason: null }),
		).toBe('unknown');
		expect(
			await a.recordDelivery({
				channel: 'sms',
				providerMessageId: `${P}nobody`,
				outcome: 'delivered',
				reason: null,
			}),
		).toBe('unknown');
	});
});
