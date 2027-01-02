import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel, MongoAuditLogRepository, MongoShopEventRepository } from '@saha-textile/adapters-db-mongo';
import { ShopEvent } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { EventClock } from '../src/events/event-clock';
import { EventMessageJob } from '../src/events/event-message.job';
import { EventsAdminService } from '../src/events/events-admin.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';

/**
 * A sale or a launch published, taken back, ended, cancelled and deleted, and its message noted as sent: each is saved
 * together with its line in the edit log, on the whole API and the replica set (`oneWithItsLine`).
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/event-lines-replica-set.test.ts
 */
const DATABASE = 'saha_textile_event_lines_test';
const DAY_MS = 86_400_000;

describe.skipIf(!canRun())('a step of an event and its line in the edit log', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	beforeAll(async () => {
		app = await bootOn(DATABASE);
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	const events = new MongoShopEventRepository();
	const admin = () => service(app, EventsAdminService);
	const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();
	const made = (id: string, over: object = {}) =>
		events.create(
			ShopEvent.parse({
				id,
				type: 'sale',
				name: id,
				title: { en: id, bn: id },
				status: 'draft',
				startsAt: inDays(1),
				endsAt: inDays(3),
				sale: { categories: [], tags: [], products: [], includeSets: false },
				...over,
			}),
		);
	const running = { status: 'live', startsAt: inDays(-1) };
	const statusOf = async (id: string) => (await events.findById(id))?.status;

	it('is published, taken back to a draft and deleted', async () => {
		await made('evt_whole');
		// Whether it may be published (its prices, words and days) is another test's; here it may.
		const checks = admin() as unknown as { publishProblems: () => Promise<readonly unknown[]> };
		vi.spyOn(checks, 'publishProblems').mockResolvedValue([]);
		const published = await oneWithItsLine('event.sale.publish', () => admin().publish('evt_whole', OWNER_ID));
		expect(published.done).toMatchObject({ published: true, event: { status: 'scheduled' } });
		expect(published.line).toMatchObject({ actorUserId: OWNER_ID, entityId: 'evt_whole' });
		const back = await oneWithItsLine('event.sale.unpublish', () => admin().unpublish('evt_whole', OWNER_ID));
		expect(back.done).toMatchObject({ status: 'draft', publishedAt: null });
		const gone = await oneWithItsLine('event.sale.delete', () => admin().remove('evt_whole', OWNER_ID));
		expect(gone.line).toMatchObject({ entityId: 'evt_whole', metadata: { name: 'evt_whole' } });
		expect(await events.findById('evt_whole')).toBeNull();
	});

	it('is ended now, and the clock ends it with the record of what it sold', async () => {
		await made('evt_now', running);
		const { line } = await oneWithItsLine('event.sale.end-now', () => admin().endNow('evt_now', OWNER_ID));
		expect(line).toMatchObject({ actorUserId: OWNER_ID, entityId: 'evt_now' });
		expect(await events.findById('evt_now')).toMatchObject({ status: 'ended', saleRecord: expect.anything() });
		const due = await made('evt_due', running);
		const ended = await oneWithItsLine('event.sale.end', () => service(app, EventClock).end(due));
		expect(ended).toMatchObject({ done: true, line: { actorUserId: null, audience: 'system' } });
		expect(await statusOf('evt_due')).toBe('ended');
	});

	it('is ended by the clock when the server stopped after its new end was saved', async () => {
		await made('evt_stopped', running);
		const end = vi.spyOn(service(app, EventClock), 'end').mockRejectedValueOnce(new Error('the server stops'));
		await expect(admin().endNow('evt_stopped', OWNER_ID)).rejects.toThrow('the server stops');
		end.mockRestore();
		expect(await statusOf('evt_stopped')).toBe('live');
		await service(app, EventClock).sweep(new Date(Date.now() + 1_000));
		expect(await statusOf('evt_stopped')).toBe('ended');
	});

	it('is cancelled: a launch with one line, a sale with the clock’s and the person’s', async () => {
		await made('evt_launch', { type: 'launch', status: 'scheduled', endsAt: null });
		const launch = await oneWithItsLine('event.launch.cancel', () => admin().cancel('evt_launch', OWNER_ID));
		expect(launch.done).toMatchObject({ status: 'cancelled' });
		expect(launch.line).toMatchObject({ metadata: { from: 'scheduled' } });

		await made('evt_sale', running);
		const append = MongoAuditLogRepository.prototype.append;
		const refused = vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockImplementation(function (
			this: MongoAuditLogRepository,
			entry,
			context,
		) {
			if (entry.actorUserId) throw new Error('the person’s line is refused');
			return append.call(this, entry, context);
		});
		await expect(admin().cancel('evt_sale', OWNER_ID)).rejects.toThrow('the person’s line is refused');
		refused.mockRestore();
		const lines = () => AuditLogModel.find({ action: 'event.sale.cancel' }).sort({ audience: 1 }).lean();
		expect([await statusOf('evt_sale'), await lines()]).toEqual(['live', []]);
		await admin().cancel('evt_sale', OWNER_ID);
		expect(await statusOf('evt_sale')).toBe('cancelled');
		expect((await lines()).map(({ actorUserId, audience }) => [actorUserId, audience])).toEqual([
			[OWNER_ID, 'admin'],
			[null, 'system'],
		]);
	});

	it('notes that its message went, once', async () => {
		await made('evt_told', { status: 'scheduled', messageQueuedAt: inDays(-1) });
		// Nobody has agreed to offers here: the list is empty, and done all the same.
		const told = () => service(app, EventMessageJob).send(new AbortController().signal);
		const waits = async () => (await events.findById('evt_told'))?.messageSentAt;
		vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockRejectedValueOnce(new Error('the line is refused'));
		expect(await told()).toBe('evt_told: stopped by a fault, goes on in the next run');
		expect(await waits()).toBeNull();
		expect(await told()).toBe('evt_told: 0 messages');
		expect(await waits()).not.toBeNull();
		expect(await told()).toBeUndefined();
		const lines = await AuditLogModel.find({ entityId: 'evt_told' }).lean();
		expect(lines).toMatchObject([{ action: 'event.sale.message', metadata: { messages: 0, finished: true } }]);
	});

	it('leaves no line when it is refused', async () => {
		await made('evt_over', { status: 'ended' });
		const had = await AuditLogModel.countDocuments({ entityId: 'evt_over' });
		for (const refused of [
			() => admin().remove('evt_over', OWNER_ID),
			() => admin().unpublish('evt_over', OWNER_ID),
			() => admin().endNow('evt_over', OWNER_ID),
			() => admin().cancel('evt_over', OWNER_ID),
		])
			await expect(refused()).rejects.toMatchObject({ status: 400 });
		expect(await AuditLogModel.countDocuments({ entityId: 'evt_over' })).toBe(had);
	});
});
