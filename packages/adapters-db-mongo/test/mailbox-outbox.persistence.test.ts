import type { TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { MailboxModel, MailboxOutboxModel, SavedReplyModel } from '../src/models/index';
import {
	MongoMailboxAccessRepository,
	MongoMailboxOutboxRepository,
	MongoMailboxRepository,
	MongoMailboxTokenStore,
	MongoSavedReplyRepository,
} from '../src/repositories/mailbox.repository';
import { MongoTransactionManager } from '../src/transaction-manager';
import { hasMongoEnv, insertRaw, runPrefix } from './mongo-test-env';

/**
 * Undo Send rows, saved replies, an older mailbox row and a token under the wrong key, against the replica set.
 *
 *   MONGODB_DB_NAME=saha_textile_test RUN_DB_IT=1 pnpm --filter @saha-textile/adapters-db-mongo test
 */
describe.runIf(hasMongoEnv())('mailbox outbox, saved replies and tokens (rs0)', () => {
	const P = runPrefix('mbo');
	const outbox = new MongoMailboxOutboxRepository();
	const replies = new MongoSavedReplyRepository();
	const at = '2001-01-01T00:00:00.000Z';

	beforeAll(async () => {
		await connectMongo();
	});

	afterAll(async () => {
		const ours = { $regex: `^${P}` };
		await MailboxOutboxModel.deleteMany({ _id: ours });
		await SavedReplyModel.deleteMany({ _id: ours });
		await MailboxModel.deleteMany({ _id: ours });
		await disconnectMongo();
	});

	it('queues, claims, cancels, marks sent and lists Undo Send rows', async () => {
		const item = (key: string, over: Record<string, unknown> = {}) =>
			({
				id: `${P}${key}`,
				mailboxId: `${P}box`,
				draftId: `${P}draft_${key}`,
				adminUserId: `${P}staff`,
				messageId: `<${key}@shop.test>`,
				sendAt: at,
				status: 'queued',
				attempts: 0,
				createdAt: at,
				claimedAt: null,
				sentMessageId: null,
				threadId: null,
				meta: {},
				...over,
			}) as never;
		await outbox.create(item('due'));
		await outbox.create(item('later', { sendAt: '2099-01-01T00:00:00.000Z', claimedAt: at }));
		await insertRaw(MailboxOutboxModel as never, {
			_id: `${P}bare`,
			mailboxId: `${P}box`,
			draftId: 'd',
			status: 'failed',
			sendAt: new Date(at),
			createdAt: new Date(at),
		});
		expect((await outbox.findById(`${P}later`))?.claimedAt).toBe(at);
		expect(await outbox.findById(`${P}none`)).toBeNull();
		expect(await outbox.findById(`${P}bare`)).toMatchObject({
			attempts: 0,
			claimedAt: null,
			sentMessageId: null,
			threadId: null,
		});
		const claimed = await outbox.claimDue('2001-01-01T00:00:01.000Z', 5);
		expect(claimed.map((row) => row.id)).toEqual([`${P}due`]);
		expect((await outbox.findActiveForDraft(`${P}box`, `${P}draft_due`))?.status).toBe('sending');
		expect(await outbox.findActiveForDraft(`${P}box`, `${P}draft_none`)).toBeNull();
		expect(await outbox.markSent(`${P}due`, { id: 'gm_1', threadId: 'th_1' })).toBe(true);
		// Looked up by another copy too: it went once, and nothing moves it back.
		expect(await outbox.markSent(`${P}due`, { id: 'gm_2', threadId: 'th_2' })).toBe(false);
		expect(await outbox.setStatus(claimed[0]!, 'failed', 1)).toBe(false);
		expect(await outbox.findById(`${P}due`)).toMatchObject({
			status: 'sent',
			attempts: 0,
			sentMessageId: 'gm_1',
			threadId: 'th_1',
		});
		expect((await outbox.cancel(`${P}later`))?.status).toBe('cancelled');
		expect(await outbox.cancel(`${P}later`)).toBeNull();
		const stored = async () => (await outbox.findById(`${P}later`))!;
		const cancelled = await stored();
		expect(await outbox.setStatus(cancelled, 'failed')).toBe(true);
		await outbox.setStatus(await stored(), 'queued', 1);
		expect((await stored()).attempts).toBe(1);
		// From where it stood before, or taken by another sender since: it stays as it is.
		await outbox.setStatus(cancelled, 'gone');
		await outbox.setStatus({ ...(await stored()), claimedAt: null }, 'gone');
		expect((await stored()).status).toBe('queued');
		expect((await outbox.listByStatus('failed', 1000)).map((row) => row.id)).toContain(`${P}bare`);
	});

	it('keeps, marks and stops a row in the step it is given, or not at all', async () => {
		const order = { id: 'po_1', version: 4, before: null };
		const meta = { from: 'care@shop.test', recipients: 1, reply: false, order };
		const row = (key: string) =>
			({
				id: `${P}${key}`,
				mailboxId: `${P}box`,
				draftId: `${P}draft_${key}`,
				adminUserId: `${P}staff`,
				messageId: `<${key}@shop.test>`,
				sendAt: at,
				status: 'queued',
				attempts: 0,
				createdAt: at,
				claimedAt: null,
				sentMessageId: null,
				threadId: null,
				meta,
			}) as never;
		const steps = new MongoTransactionManager();
		const undone = async (work: (context: TransactionContext) => Promise<unknown>) =>
			expect(
				steps.withTransaction(async (context) => {
					await work(context);
					throw new Error('the rest failed');
				}),
			).rejects.toThrow('the rest failed');
		await undone((context) => outbox.create(row('step'), context));
		expect(await outbox.findById(`${P}step`)).toBeNull();
		await steps.withTransaction((context) => outbox.create(row('step'), context));
		expect((await outbox.findById(`${P}step`))?.meta).toEqual(meta);
		await undone((context) => outbox.cancel(`${P}step`, context));
		await undone((context) => outbox.markSent(`${P}step`, { id: 'gm_2', threadId: 'th_2' }, context));
		const waiting = (await outbox.findById(`${P}step`))!;
		await undone((context) => outbox.setStatus(waiting, 'failed', 1, context));
		expect(await outbox.findById(`${P}step`)).toMatchObject({ status: 'queued', attempts: 0, sentMessageId: null });
	});

	it('creates, lists, updates and deletes shared and personal saved replies', async () => {
		const reply = (key: string, scope: 'shared' | 'personal') =>
			({
				id: `${P}${key}`,
				scope,
				mailboxId: scope === 'shared' ? `${P}box` : null,
				ownerAdminUserId: scope === 'personal' ? `${P}staff` : null,
				title: `Title ${key}`,
				body: 'Thank you for writing to us.',
				createdBy: `${P}staff`,
				updatedBy: `${P}staff`,
				createdAt: at,
				updatedAt: at,
			}) as never;
		await replies.create(reply('shared', 'shared'));
		await replies.create(reply('mine', 'personal'));
		await insertRaw(SavedReplyModel as never, {
			_id: `${P}bare`,
			title: 'Bare',
			body: 'b',
			createdAt: new Date(at),
			updatedAt: new Date(at),
		});
		expect((await replies.listShared(`${P}box`)).map((row) => row.id)).toEqual([`${P}shared`]);
		expect((await replies.listPersonal(`${P}staff`)).map((row) => row.id)).toEqual([`${P}mine`]);
		expect(await replies.findById(`${P}bare`)).toMatchObject({
			scope: 'shared',
			mailboxId: null,
			ownerAdminUserId: null,
		});
		expect(await replies.findById(`${P}none`)).toBeNull();
		expect(
			(await replies.update(`${P}mine`, { title: 'Renamed', body: 'x', updatedBy: `${P}staff`, updatedAt: at }))
				?.title,
		).toBe('Renamed');
		expect(
			await replies.update(`${P}none`, { title: 'x', body: 'x', updatedBy: null, updatedAt: at } as never),
		).toBeNull();
		expect(await replies.delete(`${P}mine`)).toBe(true);
		expect(await replies.delete(`${P}mine`)).toBe(false);
	});

	it('joins the step that is running: an undo, a send and a saved reply are there with it, or not at all', async () => {
		const row = { mailboxId: `${P}box`, draftId: 'd', adminUserId: `${P}staff`, messageId: '<x@shop.test>' };
		const base = { ...row, sendAt: at, attempts: 0, createdAt: at, claimedAt: null, sentMessageId: null };
		for (const [key, status] of [
			['undo', 'queued'],
			['going', 'sending'],
		] as const)
			await outbox.create({ ...base, id: `${P}${key}`, status, threadId: null, meta: {} } as never);
		const reply = { scope: 'personal', mailboxId: null, ownerAdminUserId: `${P}one`, title: 'T', body: 'b' };
		const by = { createdBy: 'a', updatedBy: 'a', createdAt: at, updatedAt: at };
		await replies.create({ ...reply, ...by, id: `${P}r1` } as never);
		await replies.create({ ...reply, ...by, id: `${P}r2` } as never);
		const stopped = new MongoTransactionManager().withTransaction(async () => {
			expect((await outbox.cancel(`${P}undo`))?.status).toBe('cancelled');
			expect(await outbox.markSent(`${P}going`, { id: 'g', threadId: 't' })).toBe(true);
			await replies.update(`${P}r1`, { title: 'New', body: 'b', updatedBy: 'b', updatedAt: at });
			expect((await replies.findById(`${P}r1`))?.title).toBe('New');
			expect(await replies.delete(`${P}r2`)).toBe(true);
			throw new Error('the step did not finish');
		});
		await expect(stopped).rejects.toThrow('the step did not finish');
		expect((await outbox.findById(`${P}undo`))?.status).toBe('queued');
		expect((await outbox.findById(`${P}going`))?.status).toBe('sending');
		expect((await replies.listPersonal(`${P}one`)).map(({ title }) => title)).toEqual(['T', 'T']);
	});

	it('reads an older mailbox row without scopes, a missing mailbox’s access version, and a token no key opens', async () => {
		await insertRaw(MailboxModel as never, {
			_id: `${P}old`,
			address: `${P}old@shop.test`,
			status: 'connected',
			connectedBy: 'admin_1',
			connectedAt: new Date(at),
			sendAs: [{ address: `${P}old@shop.test`, displayName: 'Care', signature: '', isPrimary: true }],
		});
		expect((await new MongoMailboxRepository().findById(`${P}old`))?.grantedScopes).toEqual([]);
		expect(await new MongoMailboxAccessRepository().version(`${P}none`)).toBe(0);
		await new MongoMailboxTokenStore(new Uint8Array(32).fill(1)).put(`${P}old`, 'refresh-token');
		const withOtherKeys = new MongoMailboxTokenStore(new Uint8Array(32).fill(2), new Uint8Array(32).fill(3));
		expect(await withOtherKeys.get(`${P}old`)).toBeNull();
	});
});
