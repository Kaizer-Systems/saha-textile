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
	MongoSiteSettingsRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { ContactMessage, Mailbox } from '@saha-textile/contracts';
import { MailboxAccessRevoked } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LanguageStore } from '../src/languages/language-store';
import { ContactMessagesService } from '../src/mailboxes/contact-messages.service';
import { InboxService } from '../src/mailboxes/inbox.service';
import { MailboxSettingsService } from '../src/mailboxes/mailbox-settings.service';
import { MailboxBookkeeping } from '../src/mailboxes/mailbox-support';
import { MailboxesAdminService } from '../src/mailboxes/mailboxes-admin.service';
import { canRun } from './accuracy/boot';
import { clusterHarness } from './cluster-harness';

/**
 * A mailbox that somebody switched off, or connected again, while Google was asked about it stays as they left it: the
 * shipping services and the stores' own rows on the replica set, with Google answering from here.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_mailbox_off_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/mailbox-stays-off-replica-set.test.ts
 */
const DATABASE = 'saha_textile_mailbox_off_test';
const ACTOR = 'adm_1';
const CARE = 'mbx_care';
const KEY = Buffer.alloc(32, 9);
const ADDRESS = 'care@saha-textile.test';
const LONG_AGO = '2026-10-01T00:00:00.000Z';
const alias = (signature: string) => ({ address: ADDRESS, displayName: 'Care', signature, isPrimary: true });

describe.skipIf(!canRun())('a mailbox that changes while Google is asked', { timeout: 60_000 }, () => {
	const mailboxes = new MongoMailboxRepository();
	const access = new MongoMailboxAccessRepository();
	const tokens = new MongoMailboxTokenStore(KEY);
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
		importMessage: vi.fn(async () => ({ id: 'gm_9' })),
	};
	const config = {
		mail: { tokenKey: KEY.toString('base64'), adminUrl: 'https://admin.test', domain: 'saha-textile.test' },
	} as never;
	const books = new MailboxBookkeeping(mailboxes, audit, new MongoAdminUserRepository(), transactions);
	const inbox = new InboxService(
		google as never,
		mailboxes,
		access,
		tokens,
		books,
		new MongoMailboxOutboxRepository(),
		transactions,
	);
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

	const lines = async (action: string) =>
		(await audit.list({ page: 1, pageSize: 200 })).items.filter((entry) => entry.action === action);
	const care = async () => (await mailboxes.findById(CARE)) as Mailbox;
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
	const disconnect = () => admin.disconnect(CARE, ACTOR);
	const off = { status: 'disconnected', revocation: 'done', sendAs: [] };

	beforeAll(async () => {
		await connectMongo({ dbName: DATABASE, autoIndex: false });
	});
	beforeEach(async () => {
		await getMongoose().connection.dropDatabase();
		for (const call of Object.values(google)) if (vi.isMockFunction(call)) call.mockReset();
		google.listSendAs.mockResolvedValue([alias('<p>New</p>')]);
		google.unreadCount.mockResolvedValue(3);
		await connected();
		await tokens.put(CARE, 'r1');
		await access.replaceForMailbox(
			CARE,
			[{ mailboxId: CARE, adminUserId: ACTOR, rights: ['read', 'send', 'settings'] }],
			0,
		);
	});
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});

	describe('an unread count and Disconnect at the same moment', () => {
		it('leave it switched off when Disconnect is saved first', async () => {
			google.unreadCount.mockImplementationOnce(async () => {
				await disconnect();
				return 3;
			});
			await inbox.summary(ACTOR);
			expect(await care()).toMatchObject({ ...off, lastSyncAt: LONG_AGO });
			expect(await tokens.get(CARE)).toBeNull();
		});

		it('leave it switched off when the count is saved first, while Disconnect is being saved', async () => {
			let answer: (unread: number) => void = () => undefined;
			google.unreadCount.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
			const count = inbox.summary(ACTOR);
			await vi.waitFor(() => expect(google.unreadCount).toHaveBeenCalledTimes(1));
			const append = MongoAuditLogRepository.prototype.append;
			const line = vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockImplementationOnce(async function (
				this: MongoAuditLogRepository,
				...args
			) {
				answer(3);
				// Long enough for the count to be saved, where nothing of Disconnect stands in its way.
				await Promise.race([count, new Promise((resolve) => setTimeout(resolve, 2_000))]);
				return append.apply(this, args);
			});
			await disconnect();
			line.mockRestore();
			await count;
			expect(await care()).toMatchObject(off);
			expect(await tokens.get(CARE)).toBeNull();
			expect(await lines('mailbox.disconnected')).toHaveLength(1);
		});

		it('keep a withdrawal that Google refused known, with its key, until it is tried again', async () => {
			google.revoke.mockRejectedValueOnce(new Error('Google is down'));
			google.unreadCount.mockImplementationOnce(async () => {
				await disconnect();
				return 3;
			});
			await inbox.summary(ACTOR);
			expect(await care()).toMatchObject({ ...off, revocation: 'failed' });
			expect(await tokens.get(CARE)).toBe('r1');
			expect(await lines('mailbox.access_withdrawn')).toMatchObject([{ metadata: { outcome: 'failed' } }]);
			expect(await admin.retryRevocation(CARE, ACTOR)).toMatchObject(off);
			expect(google.revoke).toHaveBeenLastCalledWith({ address: ADDRESS, refreshToken: 'r1' });
			expect(await tokens.get(CARE)).toBeNull();
		});
	});

	const asked: [what: string, press: () => Promise<unknown>][] = [
		[
			'a count that the withdrawal made fail',
			async () => {
				google.unreadCount.mockImplementationOnce(async () => {
					await disconnect();
					throw new MailboxAccessRevoked(ADDRESS);
				});
				await inbox.summary(ACTOR);
			},
		],
		[
			'a count that found no key any more',
			async () => {
				const get = vi.spyOn(tokens, 'get').mockImplementationOnce(async () => {
					await disconnect();
					return null;
				});
				await inbox.summary(ACTOR);
				get.mockRestore();
			},
		],
		[
			'Refresh aliases',
			async () => {
				google.listSendAs.mockImplementationOnce(async () => {
					await disconnect();
					return [alias('<p>New</p>')];
				});
				expect(await admin.refreshSendAs(CARE)).toMatchObject(off);
			},
		],
		[
			'a signature being saved',
			async () => {
				google.updateSignature.mockImplementationOnce(async () => void (await disconnect()));
				await gmailSettings.saveSignature(ACTOR, CARE, { html: '<p>New</p>', asRead: '<p>New</p>' });
			},
		],
		[
			'a Contact Us message being delivered',
			async () => {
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
				google.importMessage.mockImplementationOnce(async () => {
					await disconnect();
					throw new MailboxAccessRevoked(ADDRESS);
				});
				expect(await contact.deliver('contact_1')).toMatchObject({ status: 'failed' });
			},
		],
	];

	it.each(asked)('%s leaves a mailbox that was switched off meanwhile switched off', async (_what, press) => {
		await press();
		expect(await care()).toMatchObject(off);
		expect(await tokens.get(CARE)).toBeNull();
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
		expect(await disconnect()).toMatchObject({ status: 'connected', connectedAt });
		expect(await tokens.get(CARE)).toBe('r2');
		expect(await lines('mailbox.access_withdrawn')).toEqual([]);
	});

	it('is switched off once by two presses, and a withdrawal that Google has done is not called failed', async () => {
		// The later of the two asks for what is withdrawn already, and Google refuses it.
		google.revoke.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
			await vi.waitFor(async () => expect((await care()).revocation).toBe('done'), { timeout: 20_000 });
			throw new Error('already withdrawn');
		});
		await Promise.allSettled([disconnect(), disconnect()]);
		expect(await care()).toMatchObject(off);
		expect(await tokens.get(CARE)).toBeNull();
		expect(await lines('mailbox.disconnected')).toHaveLength(1);
		expect(await lines('mailbox.access_withdrawn')).toHaveLength(1);
	});
});
