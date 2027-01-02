import {
	connectMongo,
	disconnectMongo,
	getMongoose,
	MongoAdminUserRepository,
	MongoAuditLogRepository,
	MongoContactMessageRepository,
	MongoMailboxAccessRepository,
	MongoMailboxRepository,
	MongoMailboxTokenStore,
	MongoSiteSettingsRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { ContactMessage, Mailbox } from '@saha-textile/contracts';
import { contactMailId } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LanguageStore } from '../src/languages/language-store';
import { CONTACT_RETRY_FOR_MS, ContactMessagesService } from '../src/mailboxes/contact-messages.service';
import { MailboxBookkeeping } from '../src/mailboxes/mailbox-support';
import { MailboxesAdminService } from '../src/mailboxes/mailboxes-admin.service';
import { canRun } from './accuracy/boot';
import { clusterHarness } from './cluster-harness';

/**
 * The round that brings waiting Contact Us messages to the chosen mailbox: the shipping services and the stores' own rows
 * on the replica set, with Gmail answering from here. Messages Gmail refused too long lie before the newer ones in the
 * store; one that only waits for a mailbox has no last day.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_contact_round_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/contact-round-replica-set.test.ts
 */
const DATABASE = process.env.MONGODB_DB_NAME ?? 'saha_textile_contact_round_test';
const ACTOR = 'adm_1';
const CARE = 'mbx_care';
const KEY = Buffer.alloc(32, 9);
const ADDRESS = 'care@saha-textile.test';
const MINUTE = 60_000;

describe.skipIf(!canRun())('the round of waiting Contact Us messages', { timeout: 60_000 }, () => {
	const mailboxes = new MongoMailboxRepository();
	const tokens = new MongoMailboxTokenStore(KEY);
	const messages = new MongoContactMessageRepository();
	const settings = new MongoSiteSettingsRepository();
	const transactions = new MongoTransactionManager();
	/** What Gmail was given, in order. */
	const placed: string[] = [];
	const gmail = {
		findByMessageId: async () => null,
		importMessage: async (_: unknown, mail: { messageId: string }) => {
			placed.push(mail.messageId);
			return { id: `gm_${mail.messageId}` };
		},
		revoke: async () => undefined,
	};
	const config = { mail: { tokenKey: KEY.toString('base64'), adminUrl: 'https://admin.test' } } as never;
	/** One API copy. */
	const copy = (name: string) => {
		const { jobs, draining, holder } = clusterHarness(name);
		return new ContactMessagesService(
			messages,
			gmail as never,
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
	};
	const admin = new MailboxesAdminService(
		gmail as never,
		mailboxes,
		new MongoMailboxAccessRepository(),
		tokens,
		settings,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		config,
		new MailboxBookkeeping(mailboxes, new MongoAuditLogRepository(), new MongoAdminUserRepository()),
		transactions,
	);

	/** A message that came this long ago and has not arrived yet. */
	const waiting = async (id: string, ageMs: number, over: Partial<ContactMessage> = {}) => {
		await messages.save(
			ContactMessage.parse({
				id: `contact_${id}`,
				name: 'Rina Das',
				email: `${id}@x.test`,
				subject: 'Blouse size',
				message: 'Do you stitch blouses?',
				locale: 'en',
				status: 'queued',
				contentHash: `hash_${id}`,
				createdAt: new Date(Date.now() - ageMs).toISOString(),
				...over,
			}),
		);
		return contactMailId(`contact_${id}`);
	};
	/** Refused by Gmail itself since this long ago, as they came. */
	const refused = (id: string, forMs: number) =>
		waiting(id, forMs, { status: 'failed', attempts: 3, refusedSince: new Date(Date.now() - forMs).toISOString() });
	/** More than one round reads, all past their time. */
	const twentyOld = async () => {
		for (let n = 0; n < 20; n += 1) await refused(`old_${n}`, CONTACT_RETRY_FOR_MS + (n + 1) * MINUTE);
	};
	const notArrived = async () => (await messages.listPending('2000-01-01T00:00:00.000Z', 100)).map(({ id }) => id);

	beforeAll(() => connectMongo({ dbName: DATABASE, autoIndex: false }));
	beforeEach(async () => {
		await getMongoose().connection.dropDatabase();
		placed.length = 0;
		await mailboxes.save(
			Mailbox.parse({
				id: CARE,
				address: ADDRESS,
				status: 'connected',
				connectedBy: ACTOR,
				connectedAt: '2026-10-01T00:00:00.000Z',
				sendAs: [],
			}),
		);
		await tokens.put(CARE, 'r1');
		await settings.set('mailboxes.contact', { mailboxId: CARE });
	});
	afterAll(async () => {
		await getMongoose().connection.dropDatabase();
		await disconnectMongo();
	});

	it('brings a new message although twenty older ones are past their time, and leaves those as they are', async () => {
		await twentyOld();
		const before = await notArrived();
		const fresh = await waiting('new', MINUTE);

		expect(await copy('copy-1').sweep()).toBe(1);
		expect(placed).toEqual([fresh]);
		expect(await messages.findById('contact_new')).toMatchObject({ status: 'delivered', mailboxId: CARE });
		expect(await notArrived()).toEqual(before);
		expect(await copy('copy-1').sweep()).toBe(0);
		expect(placed).toHaveLength(1);
	});

	it('tries a message Gmail refuses until its last moment, the oldest one first', async () => {
		const last = await refused('last', CONTACT_RETRY_FOR_MS - MINUTE);
		const first = await waiting('first', MINUTE);
		await refused('over', CONTACT_RETRY_FOR_MS + MINUTE);

		expect(await copy('copy-1').sweep()).toBe(2);
		expect(placed).toEqual([last, first]);
		expect(await notArrived()).toEqual(['contact_over']);
	});

	it('brings each message once when two copies run their round at the same moment', async () => {
		await twentyOld();
		const fresh: string[] = [];
		for (const n of [3, 2, 1]) fresh.push(await waiting(`new_${n}`, n * MINUTE));

		const [one, two] = await Promise.all([copy('copy-1').sweep(), copy('copy-2').sweep()]);

		expect(one + two).toBe(3);
		expect([...placed].sort()).toEqual([...fresh].sort());
		expect(await notArrived()).toHaveLength(20);
	});

	it('brings what waited while the mailbox was disconnected, once it is connected again', async () => {
		await twentyOld();
		await admin.disconnect(CARE, ACTOR);
		// Ten times as long as Gmail may refuse one.
		const waited = await waiting('waited', 10 * CONTACT_RETRY_FOR_MS);
		const contact = copy('copy-1');
		await contact.submit(
			{
				name: 'Asha Sen',
				email: 'asha@x.test',
				phone: '',
				subject: 'Delivery',
				message: 'When does it arrive?',
				locale: 'en',
				website: '',
				elapsedMs: 9_000,
			} as never,
			'203.0.113.9',
		);
		await vi.waitFor(async () => {
			const last = (await notArrived()).at(-1) as string;
			expect(await messages.findById(last)).toMatchObject({
				email: 'asha@x.test',
				status: 'queued',
				lastError: 'No connected Contact Us mailbox is chosen.',
			});
		});
		const written = contactMailId((await notArrived()).at(-1) as string);
		expect(await contact.sweep()).toBe(0);
		expect(placed).toEqual([]);

		// The same mailbox again: its record as the sign-in at Google saves it.
		await mailboxes.save({
			...((await mailboxes.findById(CARE)) as Mailbox),
			status: 'connected',
			revocation: null,
		});
		await tokens.put(CARE, 'r2');

		expect(await contact.sweep()).toBe(2);
		expect(placed).toEqual([waited, written]);
	});
});
