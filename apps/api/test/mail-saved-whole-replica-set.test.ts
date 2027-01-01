import {
	connectMongo,
	disconnectMongo,
	getMongoose,
	MongoAdminUserRepository,
	MongoAuditLogRepository,
	MongoContactMessageRepository,
	MongoMailboxAccessRepository,
	MongoMailboxOutboxRepository,
	MongoMailboxRepository,
	MongoMailboxTokenStore,
	MongoSavedReplyRepository,
	MongoSiteSettingsRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { ContactMessage, Mailbox } from '@saha-textile/contracts';
import { MailboxAccessRevoked, type OutboxItem } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LanguageStore } from '../src/languages/language-store';
import { ContactMessagesService } from '../src/mailboxes/contact-messages.service';
import { InboxService, OUTBOX_STALE_MS } from '../src/mailboxes/inbox.service';
import { MailboxSettingsService } from '../src/mailboxes/mailbox-settings.service';
import { MailboxBookkeeping } from '../src/mailboxes/mailbox-support';
import { MailboxesAdminService } from '../src/mailboxes/mailboxes-admin.service';
import { SavedRepliesService } from '../src/mailboxes/saved-replies.service';
import { canRun } from './accuracy/boot';
import { clusterHarness } from './cluster-harness';

/**
 * Every save of the mailboxes is saved whole with its line in the edit log, once, and a mailbox that somebody switched
 * off or connected again while Google was asked stays as they left it: the shipping services and the stores' own rows on
 * the replica set, with Google answering from here.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_mail_whole_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/mail-saved-whole-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_mail_whole_test';
const ACTOR = 'adm_1';
const CARE = 'mbx_care';
const KEY = Buffer.alloc(32, 9);
const ADDRESS = 'care@saha-textile.test';
const LONG_AGO = '2026-10-01T00:00:00.000Z';
const alias = (signature: string) => ({ address: ADDRESS, displayName: 'Care', signature, isPrimary: true });

describe.skipIf(!canRun())('a save of the mailboxes is whole, and there once', { timeout: 60_000 }, () => {
	const mailboxes = new MongoMailboxRepository();
	const access = new MongoMailboxAccessRepository();
	const tokens = new MongoMailboxTokenStore(KEY);
	const outbox = new MongoMailboxOutboxRepository();
	const replies = new MongoSavedReplyRepository();
	const contacts = new MongoContactMessageRepository();
	const settings = new MongoSiteSettingsRepository();
	const audit = new MongoAuditLogRepository();
	const transactions = new MongoTransactionManager();
	const google = {
		featuresMissing: () => [],
		unreadCount: vi.fn(async () => 3),
		listSendAs: vi.fn(async () => [alias('<p>New</p>')]),
		updateSignature: vi.fn(async () => undefined),
		revoke: vi.fn(async () => undefined),
		sendDraft: vi.fn(async (): Promise<{ id: string; threadId: string } | null> => null),
		findByMessageId: vi.fn(async (): Promise<{ id: string; threadId: string } | null> => null),
		getDraft: vi.fn(async () => null),
		importMessage: vi.fn(async () => ({ id: 'gm_9' })),
	};
	const config = { mail: { tokenKey: KEY.toString('base64'), adminUrl: 'https://admin.test' } } as never;

	const books = new MailboxBookkeeping(mailboxes, audit, new MongoAdminUserRepository(), transactions);
	/** One server's own copy of the Inbox. */
	const onServer = () => new InboxService(google as never, mailboxes, access, tokens, books, outbox, transactions);
	const inbox = onServer();
	const admin = new MailboxesAdminService(
		google as never,
		mailboxes,
		access,
		tokens,
		settings,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		config,
		books,
		transactions,
	);
	const gmailSettings = new MailboxSettingsService(google as never, mailboxes, access, tokens, books);
	const savedReplies = new SavedRepliesService(replies, access, books, transactions);
	const { jobs, draining, holder } = clusterHarness('copy-1');
	const contact = new ContactMessagesService(
		contacts,
		google as never,
		mailboxes,
		tokens,
		settings,
		config,
		LanguageStore.fixed(['en', 'bn']),
		jobs,
		draining,
		holder,
		transactions,
	);

	const line = vi.spyOn(MongoAuditLogRepository.prototype, 'append');
	const stopped = () => void line.mockRejectedValueOnce(new Error('the server stopped'));
	const lines = async (action: string) =>
		(await audit.list({ page: 1, pageSize: 200 })).items.filter((entry) => entry.action === action);
	const both = async (press: (index: number) => Promise<unknown>) =>
		(await Promise.allSettled([press(0), press(1)])).map((one) => one.status).sort();
	const care = async () => (await mailboxes.findById(CARE)) as Mailbox;
	const message = async (id: string) => (await outbox.findById(id)) as OutboxItem;

	const saved = async (): Promise<string> => {
		const db = getMongoose().connection.db;
		const names = (await db?.listCollections().toArray())?.map(({ name }) => name).sort() ?? [];
		const rows: [string, unknown[]][] = [];
		for (const name of names) {
			const found = (await db?.collection(name).find().sort({ _id: 1 }).toArray()) ?? [];
			if (found.length) rows.push([name, found]);
		}
		return JSON.stringify(rows);
	};

	const connected = (over: Partial<Mailbox> = {}) =>
		mailboxes.save(
			Mailbox.parse({
				id: CARE,
				address: ADDRESS,
				status: 'connected',
				connectedBy: ACTOR,
				connectedAt: LONG_AGO,
				lastSyncAt: LONG_AGO,
				sendAs: [alias('<p>Old</p>')],
				...over,
			}),
		);
	const waitingMessage = (id: string, over: Partial<OutboxItem> = {}) =>
		outbox.create({
			id,
			mailboxId: CARE,
			draftId: `d_${id}`,
			adminUserId: ACTOR,
			messageId: `${id}@saha-textile.test`,
			sendAt: LONG_AGO,
			status: 'queued',
			attempts: 0,
			createdAt: LONG_AGO,
			claimedAt: null,
			sentMessageId: null,
			threadId: null,
			meta: { from: ADDRESS, recipients: 1, reply: false },
			...over,
		});
	const reply = { title: 'Thanks', body: 'Thank you for writing to us.' };
	const addReply = () => savedReplies.create(ACTOR, CARE, { ...reply, scope: 'shared' });

	beforeAll(async () => {
		await connectMongo({ dbName: DATABASE, autoIndex: false });
	});
	beforeEach(async () => {
		await getMongoose().connection.dropDatabase();
		for (const call of Object.values(google)) if (vi.isMockFunction(call)) call.mockReset();
		await connected();
		await tokens.put(CARE, 'r1');
		await access.replaceForMailbox(
			CARE,
			[{ mailboxId: CARE, adminUserId: ACTOR, rights: ['read', 'send', 'settings'] }],
			0,
		);
	});
	afterAll(async () => {
		line.mockRestore();
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});

	const presses: [what: string, action: string, before: () => Promise<unknown>, press: (made: never) => unknown][] = [
		[
			'a saved reply',
			'mailbox.saved_reply_changed',
			addReply,
			({ id }: { id: string }) => savedReplies.update(ACTOR, CARE, id, { ...reply, title: 'Many thanks' }),
		],
		[
			'a saved reply deleted',
			'mailbox.saved_reply_changed',
			addReply,
			({ id }: { id: string }) => savedReplies.remove(ACTOR, CARE, id),
		],
		[
			'a signature, with the addresses read from Gmail after it',
			'mailbox.settings_changed',
			async () => undefined,
			() => gmailSettings.saveSignature(ACTOR, CARE, '<p>New</p>'),
		],
		[
			'the mailbox that Contact Us messages go to',
			'mailbox.contact_target_changed',
			async () => undefined,
			() => admin.setContactTarget(CARE, ACTOR),
		],
		[
			'a send taken back',
			'mailbox.send_undone',
			() => waitingMessage('obx_1'),
			() => inbox.cancelSend(ACTOR, CARE, 'obx_1'),
		],
	] as never;

	it.each(presses)(
		'%s: nothing is saved without its line, and sent again it is there once',
		async (_what, action, before, press) => {
			const made = (await before()) as never;
			const was = await saved();
			const told = (await lines(action)).length;
			stopped();
			await expect(press(made)).rejects.toThrow('the server stopped');
			expect(await saved()).toBe(was);
			await press(made);
			expect(await saved()).not.toBe(was);
			expect(await lines(action)).toHaveLength(told + 1);
		},
	);

	describe('two presses at the same moment', () => {
		it('choose one Contact Us mailbox with one line, and none again with another', async () => {
			expect(await both(() => admin.setContactTarget(CARE, ACTOR))).toEqual(['fulfilled', 'fulfilled']);
			expect(await settings.get('mailboxes.contact')).toEqual({ mailboxId: CARE });
			expect(await lines('mailbox.contact_target_changed')).toHaveLength(1);
			await admin.setContactTarget(null, ACTOR);
			expect(await lines('mailbox.contact_target_changed')).toHaveLength(2);
		});

		it('delete one saved reply once, and take one message back once', async () => {
			const { id } = await addReply();
			expect(await both(() => savedReplies.remove(ACTOR, CARE, id))).toEqual(['fulfilled', 'rejected']);
			expect(await lines('mailbox.saved_reply_changed')).toHaveLength(2);
			await waitingMessage('obx_1');
			expect(await both(() => inbox.cancelSend(ACTOR, CARE, 'obx_1'))).toEqual(['fulfilled', 'rejected']);
			expect(await lines('mailbox.send_undone')).toHaveLength(1);
		});

		it('switch a mailbox off once: a withdrawal that Google has done already is not called failed', async () => {
			// The later of the two asks for what is withdrawn already, and Google refuses it.
			google.revoke.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
				await vi.waitFor(async () => expect((await care()).revocation).toBe('done'), { timeout: 20_000 });
				throw new Error('already withdrawn');
			});
			await both(() => admin.disconnect(CARE, ACTOR));
			expect(await care()).toMatchObject({ status: 'disconnected', revocation: 'done', sendAs: [] });
			expect(await tokens.get(CARE)).toBeNull();
			expect(await lines('mailbox.disconnected')).toHaveLength(1);
			expect(await lines('mailbox.access_withdrawn')).toHaveLength(1);
		});
	});

	describe('a message that Gmail has sent', () => {
		it('is marked with the line that names its sender, also after a stop in between', async () => {
			await waitingMessage('obx_1');
			const went = { id: 'gm_1', threadId: 't_1' };
			google.sendDraft.mockResolvedValueOnce(went);
			stopped();
			expect(await inbox.dispatchDue()).toBe(0);
			expect(await lines('mailbox.message_sent')).toEqual([]);
			expect(await message('obx_1')).toMatchObject({ sentMessageId: null });
			// The next round finds it in Sent, and sends nothing again.
			google.findByMessageId.mockResolvedValueOnce(went);
			await inbox.dispatchDue();
			expect(google.sendDraft).toHaveBeenCalledTimes(1);
			expect(await message('obx_1')).toMatchObject({ status: 'sent', sentMessageId: 'gm_1', threadId: 't_1' });
			expect(await lines('mailbox.message_sent')).toMatchObject([
				{ actorUserId: ACTOR, metadata: { gmailMessageId: 'gm_1', undoable: true } },
			]);
		});

		it('has one line when another server looked it up while the first still waited for Gmail', async () => {
			await waitingMessage('obx_1');
			const went = { id: 'gm_1', threadId: 't_1' };
			const now = new Date();
			google.sendDraft.mockImplementationOnce(async () => {
				google.findByMessageId.mockResolvedValueOnce(went);
				await onServer().dispatchDue(new Date(now.getTime() + OUTBOX_STALE_MS + 1_000));
				expect((await message('obx_1')).status).toBe('sent');
				return went;
			});
			await inbox.dispatchDue(now);
			expect(await lines('mailbox.message_sent')).toHaveLength(1);
			// An answer that comes late and says it failed doesn't take it back either.
			await waitingMessage('obx_2');
			google.sendDraft.mockImplementationOnce(async () => {
				google.findByMessageId.mockResolvedValueOnce(went);
				await onServer().dispatchDue(new Date(now.getTime() + OUTBOX_STALE_MS + 1_000));
				throw Object.assign(new Error('Gmail refuses'), { status: 400 });
			});
			await inbox.dispatchDue(now);
			expect((await message('obx_2')).status).toBe('sent');
			expect(await lines('mailbox.message_sent')).toHaveLength(2);
		});

		it('is not taken back once it is on its way, and no line says so', async () => {
			await waitingMessage('obx_1');
			await outbox.claimDue(new Date().toISOString(), 5);
			await expect(inbox.cancelSend(ACTOR, CARE, 'obx_1')).rejects.toMatchObject({ status: 409 });
			expect(await lines('mailbox.send_undone')).toEqual([]);
		});
	});

	describe('a mailbox that changes while Google is asked', () => {
		it('stays switched off when somebody’s Inbox was just counting its unread mail', async () => {
			google.unreadCount.mockImplementationOnce(async () => {
				await admin.disconnect(CARE, ACTOR);
				return 3;
			});
			await inbox.summary(ACTOR);
			expect(await care()).toMatchObject({ status: 'disconnected', revocation: 'done', lastSyncAt: LONG_AGO });
		});

		it('stays switched off when the withdrawal makes a running call fail', async () => {
			google.unreadCount.mockImplementationOnce(async () => {
				await admin.disconnect(CARE, ACTOR);
				throw new MailboxAccessRevoked(ADDRESS);
			});
			await inbox.summary(ACTOR);
			expect(await care()).toMatchObject({ status: 'disconnected', revocation: 'done', sendAs: [] });
		});

		it('stays connected when a call made with its older key fails after it was connected again', async () => {
			const connectedAt = new Date().toISOString();
			google.unreadCount.mockImplementationOnce(async () => {
				await connected({ connectedAt });
				throw new MailboxAccessRevoked(ADDRESS);
			});
			await inbox.summary(ACTOR);
			expect(await care()).toMatchObject({ status: 'connected', connectedAt });
		});

		it('keeps the key it got while the older one was being withdrawn', async () => {
			const connectedAt = new Date().toISOString();
			google.revoke.mockImplementationOnce(async () => {
				await connected({ connectedAt });
				await tokens.put(CARE, 'r2');
			});
			expect(await admin.disconnect(CARE, ACTOR)).toMatchObject({ status: 'connected', connectedAt });
			expect(await tokens.get(CARE)).toBe('r2');
			expect(await lines('mailbox.access_withdrawn')).toEqual([]);
		});
	});

	it('a Contact Us message that Google refuses waits again in one step with what that says of the mailbox', async () => {
		await settings.set('mailboxes.contact', { mailboxId: CARE });
		await contacts.save(
			ContactMessage.parse({
				id: 'contact_1',
				name: 'Rina Das',
				email: 'rina@example.test',
				subject: 'Blouse size',
				message: 'Do you stitch blouses?',
				locale: 'en',
				status: 'queued',
				contentHash: 'h_1',
				createdAt: new Date().toISOString(),
			}),
		);
		google.importMessage.mockRejectedValue(new MailboxAccessRevoked(ADDRESS));
		const settle = vi
			.spyOn(MongoContactMessageRepository.prototype, 'settle')
			.mockRejectedValueOnce(new Error('the server stopped'));
		await expect(contact.deliver('contact_1')).rejects.toThrow('the server stopped');
		settle.mockRestore();
		expect((await care()).status).toBe('connected');
		// Its hold has run out: the next try asks again, and both are saved.
		await contacts.save({
			...((await contacts.findById('contact_1')) as ContactMessage),
			claimUntil: LONG_AGO,
		});
		expect(await contact.deliver('contact_1')).toMatchObject({ status: 'failed', attempts: 1 });
		expect((await care()).status).toBe('needs_reconnect');
	});
});
