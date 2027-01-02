import { ContactMessage, Mailbox } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import {
	CONTACT_MESSAGE_RETENTION_SECONDS,
	ContactMessageModel,
	MailboxAccessModel,
	MailboxModel,
} from '../src/models/index';
import {
	MongoContactMessageRepository,
	MongoMailboxAccessRepository,
	MongoMailboxRepository,
	MongoMailboxTokenStore,
} from '../src/repositories/mailbox.repository';
import { hasMongoEnv, runPrefix } from './mongo-test-env';

describe('MongoMailboxTokenStore key', () => {
	it('refuses a key that is not 32 bytes', () => {
		expect(() => new MongoMailboxTokenStore(new Uint8Array(16))).toThrow('32 bytes');
		expect(() => new MongoMailboxTokenStore(new Uint8Array(32), new Uint8Array(8))).toThrow(
			'MAILBOX_TOKEN_KEY_PREVIOUS must be 32 bytes',
		);
	});
});

/**
 * Mailboxes, access lists, encrypted tokens and Contact Us messages against the replica set.
 *
 *   MONGODB_PORT=27018 MONGODB_DB_NAME=saha_textile_test RUN_DB_IT=1 pnpm --filter @saha-textile/adapters-db-mongo test
 */
describe.runIf(hasMongoEnv())('mailbox persistence (rs0)', () => {
	const mailboxes = new MongoMailboxRepository();
	const access = new MongoMailboxAccessRepository();
	const messages = new MongoContactMessageRepository();
	const key = new Uint8Array(32).fill(7);
	const tokens = new MongoMailboxTokenStore(key);
	const prefix = runPrefix('mbx');

	const mailbox = (name: string) =>
		Mailbox.parse({
			id: `${prefix}${name}`,
			address: `${prefix}${name}@Shop.test`,
			status: 'connected',
			connectedBy: 'admin_1',
			connectedAt: '2026-11-09T10:00:00.000Z',
			sendAs: [{ address: `${prefix}${name}@shop.test`, displayName: 'Care', isPrimary: true }],
		});

	beforeAll(async () => {
		await connectMongo();
		await Promise.all([
			MailboxModel.syncIndexes(),
			MailboxAccessModel.syncIndexes(),
			ContactMessageModel.syncIndexes(),
		]);
	});

	afterAll(async () => {
		await MailboxModel.deleteMany({ _id: { $regex: `^${prefix}` } });
		await MailboxAccessModel.deleteMany({ mailboxId: { $regex: `^${prefix}` } });
		await ContactMessageModel.deleteMany({ _id: { $regex: `^${prefix}` } });
		await disconnectMongo();
	});

	it('saves a mailbox with its address in lower case, and finds it by id or address', async () => {
		const saved = await mailboxes.save(mailbox('care'));
		expect(saved.address).toBe(`${prefix}care@shop.test`);
		expect(saved.connectedAt).toBe('2026-11-09T10:00:00.000Z');
		expect(saved.lastSyncAt).toBeNull();
		expect(saved.sendAs).toEqual([
			{ address: `${prefix}care@shop.test`, displayName: 'Care', signature: '', isPrimary: true },
		]);
		expect((await mailboxes.findByAddress(`${prefix}CARE@shop.test`))?.id).toBe(saved.id);
		expect(await mailboxes.findById(`${prefix}none`)).toBeNull();
		expect(await mailboxes.findByAddress('none@shop.test')).toBeNull();
		await mailboxes.save({ ...saved, status: 'needs_reconnect', lastSyncAt: '2026-11-09T11:00:00.000Z' });
		const mine = (await mailboxes.list()).filter((row) => row.id.startsWith(prefix));
		expect(mine.map((row) => row.status)).toEqual(['needs_reconnect']);
	});

	it('changes only what Google said of a mailbox, and only while it is connected as it was read', async () => {
		const read = await mailboxes.save(mailbox('news'));
		const sendAs = [
			{ address: `${prefix}news@shop.test`, displayName: 'News', signature: '<p>x</p>', isPrimary: true },
		];
		expect(await mailboxes.change(read, { sendAs })).toMatchObject({
			status: 'connected',
			lastSyncAt: null,
			sendAs,
		});
		const checked = '2026-11-09T11:00:00.000Z';
		expect(await mailboxes.change(read, { lastSyncAt: checked })).toMatchObject({ lastSyncAt: checked, sendAs });
		expect(await mailboxes.change(read, { status: 'needs_reconnect' })).toMatchObject({ lastSyncAt: checked });
		// Another state, or another sign-in, than the one it was read with: it stays as it is.
		expect(await mailboxes.change(read, { sendAs: [] })).toBeNull();
		const again = await mailboxes.save({ ...read, sendAs, connectedAt: '2026-11-10T10:00:00.000Z' });
		expect(await mailboxes.change(read, { status: 'needs_reconnect' })).toBeNull();
		expect(await mailboxes.findById(read.id)).toMatchObject({
			status: 'connected',
			connectedAt: again.connectedAt,
		});
	});

	it('keeps the refresh token encrypted, out of ordinary reads, and readable with the key only', async () => {
		await mailboxes.save(mailbox('tokens'));
		const id = `${prefix}tokens`;
		expect(await tokens.get(id)).toBeNull();
		await tokens.put(id, '1//refresh-token');
		const raw = await MailboxModel.findById(id).select('+token').lean().exec();
		expect(JSON.stringify(raw)).not.toContain('refresh-token');
		expect(JSON.stringify(await MailboxModel.findById(id).lean().exec())).not.toContain('"token"');
		expect(await tokens.get(id)).toBe('1//refresh-token');
		// Another key, or a hand-edited row, reads as no token: the mailbox needs reconnecting.
		expect(await new MongoMailboxTokenStore(new Uint8Array(32).fill(8)).get(id)).toBeNull();
		await tokens.remove(id);
		expect(await tokens.get(id)).toBeNull();
		expect(await tokens.get(`${prefix}missing`)).toBeNull();
	});

	it('opens a token locked with the previous key and locks it again with the new one (grace key)', async () => {
		await mailboxes.save(mailbox('grace'));
		const id = `${prefix}grace`;
		await tokens.put(id, '1//grace-token');
		const newKey = new Uint8Array(32).fill(9);
		const rotated = new MongoMailboxTokenStore(newKey, key);
		expect(await rotated.get(id)).toBe('1//grace-token');
		// Stored again under the new key: the new key alone now opens it, the old one no longer does.
		expect(await new MongoMailboxTokenStore(newKey).get(id)).toBe('1//grace-token');
		expect(await tokens.get(id)).toBeNull();
		// Forgotten while it was being read: it does not come back under the new key.
		await tokens.put(id, '1//grace-token');
		const real = MailboxModel.updateOne.bind(MailboxModel);
		const late = vi.spyOn(MailboxModel, 'updateOne').mockImplementationOnce(((...args: unknown[]) => ({
			exec: async () => {
				await real({ _id: id }, { $set: { token: null } }).exec();
				return (real as (...given: unknown[]) => { exec: () => Promise<unknown> })(...args).exec();
			},
		})) as never);
		expect(await rotated.get(id)).toBe('1//grace-token');
		late.mockRestore();
		expect(await rotated.get(id)).toBeNull();
	});

	it("replaces a mailbox's access list as a whole, only from the version it was read at", async () => {
		const id = `${prefix}access`;
		await mailboxes.save(Mailbox.parse({ id, address: `${id}@shop.test`, status: 'connected' }));
		expect(await access.version(id)).toBe(0);
		expect(
			await access.replaceForMailbox(
				id,
				[
					{ mailboxId: id, adminUserId: 'u1', rights: ['send'] },
					{ mailboxId: id, adminUserId: 'u2', rights: ['read'] },
				],
				0,
			),
		).toBe(1);
		expect(
			await access.replaceForMailbox(
				id,
				[
					{ mailboxId: id, adminUserId: 'u2', rights: ['delete_forever'] },
					{ mailboxId: id, adminUserId: 'u3', rights: ['read'] },
				],
				1,
			),
		).toBe(2);
		// A save made from an older version writes nothing.
		expect(await access.replaceForMailbox(id, [], 1)).toBeNull();
		const rows = await access.listForMailbox(id);
		expect(rows.map((row) => `${row.adminUserId}:${row.rights.join('+')}`).sort()).toEqual([
			'u2:read+bin+delete_forever',
			'u3:read',
		]);
		expect((await access.listForAdminUser('u3')).some((row) => row.mailboxId === id)).toBe(true);
		expect(await access.replaceForMailbox(id, [], 2)).toBe(3);
		expect(await access.listForMailbox(id)).toEqual([]);
	});

	it('reads a row saved before rights existed as what it allowed then', async () => {
		const id = `${prefix}legacy`;
		await MailboxAccessModel.create({ _id: `${id}:u9`, mailboxId: id, adminUserId: 'u9', canSend: true });
		expect((await access.listForMailbox(id))[0]?.rights).toEqual(['read', 'send', 'organise', 'bin']);
	});

	it('stores Contact Us messages, finds a recent repeat and lists those still to deliver', async () => {
		const message = (name: string, createdAt: string, status: ContactMessage['status']) =>
			ContactMessage.parse({
				id: `${prefix}${name}`,
				name: 'Rina',
				email: 'rina@x.test',
				phone: null,
				subject: 'Blouse',
				message: 'Hello there',
				locale: 'bn',
				status,
				ipHash: 'h1',
				contentHash: `${prefix}hash-${name}`,
				createdAt,
			});
		const queued = await messages.save(message('q', '2026-11-09T09:00:00.000Z', 'queued'));
		expect(queued.deliveredAt).toBeNull();
		await messages.save(message('f', '2026-11-09T09:30:00.000Z', 'failed'));
		const delivered = await messages.save({
			...message('d', '2026-11-09T08:00:00.000Z', 'delivered'),
			deliveredAt: '2026-11-09T08:01:00.000Z',
			gmailMessageId: 'g1',
		});
		expect(delivered.deliveredAt).toBe('2026-11-09T08:01:00.000Z');
		expect(await messages.findById(`${prefix}none`)).toBeNull();
		expect((await messages.findRecentByHash(`${prefix}hash-q`, '2026-11-09T00:00:00.000Z'))?.id).toBe(queued.id);
		expect(await messages.findRecentByHash(`${prefix}hash-q`, '2026-11-09T10:00:00.000Z')).toBeNull();
		// One Gmail refuses is listed until its time is over; one that only waits for a mailbox always is, the oldest first.
		const refused = await messages.save({
			...message('r', '2026-11-01T09:00:00.000Z', 'failed'),
			refusedSince: '2026-11-09T10:00:00.000Z',
		});
		expect(refused.refusedSince).toBe('2026-11-09T10:00:00.000Z');
		const triedSince = async (at: string) =>
			(await messages.listPending(at, 500)).map((row) => row.id).filter((id) => id.startsWith(prefix));
		const waiting = [`${prefix}q`, `${prefix}f`];
		expect(await triedSince('2026-11-09T10:00:00.000Z')).toEqual([refused.id, ...waiting]);
		expect(await triedSince('2026-11-09T10:00:00.001Z')).toEqual(waiting);
		// One kept before the day was written down.
		await ContactMessageModel.collection.updateOne(
			{ _id: `${prefix}q` as never },
			{ $unset: { refusedSince: '' } },
		);
		expect(await messages.findById(`${prefix}q`)).toMatchObject({ refusedSince: null });
		expect(await triedSince('2026-11-09T10:00:00.001Z')).toEqual(waiting);
		expect(await messages.listPending('2026-11-09T09:00:00.000Z', 1)).toHaveLength(1);
	});

	describe('delivery claims (any number of API copies)', () => {
		const queued = (name: string) =>
			messages.save(
				ContactMessage.parse({
					id: `${prefix}${name}`,
					name: 'Rina',
					email: 'rina@x.test',
					subject: 'Blouse',
					message: 'Hello there',
					locale: 'en',
					status: 'queued',
					contentHash: `${prefix}claim-${name}`,
					createdAt: '2026-11-09T09:00:00.000Z',
				}),
			);

		const due = async (id: string) =>
			(await messages.listPending('2026-11-09T00:00:00.000Z', 500)).some((row) => row.id === id);

		it('gives a message to exactly one of two copies claiming it at once', async () => {
			const message = await queued('race');
			const results = await Promise.all([
				messages.claim(message.id, 'copy-a', 120_000),
				messages.claim(message.id, 'copy-b', 120_000),
			]);
			const won = results.filter((result) => result !== null);
			expect(won).toHaveLength(1);
			expect(won[0]?.previous).toBe('queued');
			expect(won[0]?.message.status).toBe('sending');
			const stored = await messages.findById(message.id);
			expect(stored?.claimedBy).toBe(won[0]?.message.claimedBy);
			// The hold runs on the database's clock, about two minutes from now.
			const until = new Date(stored?.claimUntil ?? 0).getTime();
			expect(until).toBeGreaterThan(Date.now() + 60_000);
			expect(until).toBeLessThan(Date.now() + 180_000);
			expect(await due(message.id)).toBe(false);
		});

		it('lets only the holder settle, and lets another copy take over once the hold runs out', async () => {
			const message = await queued('takeover');
			const claimed = await messages.claim(message.id, 'copy-a', 120_000);
			expect(await messages.claim(message.id, 'copy-b', 120_000)).toBeNull();
			expect(
				await messages.settle({ ...(claimed?.message as ContactMessage), status: 'failed' }, 'copy-b'),
			).toBeNull();
			await ContactMessageModel.updateOne(
				{ _id: message.id },
				{ $set: { claimUntil: new Date(Date.now() - 1_000) } },
			);
			expect(await due(message.id)).toBe(true);
			const taken = await messages.claim(message.id, 'copy-b', 120_000);
			expect(taken?.previous).toBe('sending');
			expect(taken?.message.claimedBy).toBe('copy-b');
			// The first holder's late answer no longer counts.
			expect(
				await messages.settle({ ...(claimed?.message as ContactMessage), status: 'delivered' }, 'copy-a'),
			).toBeNull();
			const settled = await messages.settle(
				{ ...(taken?.message as ContactMessage), status: 'delivered', gmailMessageId: `${prefix}g-1` },
				'copy-b',
			);
			expect(settled).toMatchObject({ status: 'delivered', claimedBy: null, claimUntil: null });
			expect(await messages.claim(message.id, 'copy-a', 120_000)).toBeNull();
			expect(await messages.claim(`${prefix}none`, 'copy-a', 120_000)).toBeNull();
		});

		it('keeps one stored message per Gmail message', async () => {
			await messages.save({ ...(await queued('first')), status: 'delivered', gmailMessageId: `${prefix}g-2` });
			const other = await queued('second');
			await expect(messages.save({ ...other, gmailMessageId: `${prefix}g-2` })).rejects.toMatchObject({
				code: 11000,
			});
			// Messages not placed yet share the empty id freely.
			await queued('third');
			const indexes = await ContactMessageModel.collection.indexes();
			expect(indexes.find((index) => index.name === 'gmailMessageId_1')).toMatchObject({
				unique: true,
				partialFilterExpression: { gmailMessageId: { $gte: '' } },
			});
		});
	});

	it('lets the database delete a message twelve months after it arrived', async () => {
		const indexes = await ContactMessageModel.collection.indexes();
		const ttl = indexes.find((index) => index.expireAfterSeconds !== undefined);
		expect(ttl?.key).toEqual({ createdAt: 1 });
		expect(ttl?.expireAfterSeconds).toBe(CONTACT_MESSAGE_RETENTION_SECONDS);
	});
});
