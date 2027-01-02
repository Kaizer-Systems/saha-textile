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
import { contactMailId, type MailDropPort, MailDropRefused } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { LanguageStore } from '../src/languages/language-store';
import { CONTACT_BATCH, ContactMessagesService } from '../src/mailboxes/contact-messages.service';
import { MailboxBookkeeping } from '../src/mailboxes/mailbox-support';
import { MailboxesAdminService } from '../src/mailboxes/mailboxes-admin.service';
import { canRun } from './accuracy/boot';
import { clusterHarness } from './cluster-harness';

/**
 * The round that brings waiting Contact Us messages to the shop's mailbox, with the mailbox's own sign-in and with the key
 * that may only add mail: the shipping services and the stores' own rows on the replica set, with Gmail answering from
 * here. No message has a last day, and one that Google never takes holds up no other.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_contact_round_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/contact-round-replica-set.test.ts
 */
const DATABASE = 'saha_textile_contact_round_test';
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
	/** The mails Google doesn't take. */
	let bad = /contact_bad/;
	const gmail = {
		findByMessageId: async () => null,
		importMessage: async (_: unknown, mail: { messageId: string }) => {
			if (bad.test(mail.messageId)) throw Object.assign(new Error('refused'), { status: 400 });
			placed.push(mail.messageId);
			return { id: `gm_${mail.messageId}` };
		},
		revoke: async () => undefined,
	};
	const config = {
		mail: { tokenKey: KEY.toString('base64'), adminUrl: 'https://admin.test', domain: 'saha-textile.test' },
	} as never;
	const form = {
		name: 'Asha Sen',
		email: 'asha@x.test',
		phone: '',
		subject: 'Delivery',
		message: 'When does it arrive?',
		locale: 'en',
		website: '',
		elapsedMs: 9_000,
	} as never;
	/** One API copy, with or without the add-only key. */
	const copy = (name: string, drop: MailDropPort | null = null) => {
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
			drop,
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
	/** Tried this long ago without arriving. */
	const tried = (id: string, agoMs: number, over: Partial<ContactMessage> = {}) =>
		waiting(id, agoMs, {
			status: 'failed',
			attempts: 3,
			triedAt: new Date(Date.now() - agoMs).toISOString(),
			...over,
		});
	/** More than a round reads at a time, none of which Google takes. */
	const refusedOnes = async () => {
		for (let n = 0; n <= CONTACT_BATCH; n += 1) await tried(`bad_${n}`, (100 + n) * MINUTE);
	};
	/** The next round: what was tried a moment ago is due again. */
	const later = () => new Date(Date.now() + 5 * MINUTE);
	const notArrived = async () => (await messages.listPending('2100-01-01T00:00:00.000Z', 100)).map(({ id }) => id);

	beforeAll(() => connectMongo({ dbName: DATABASE, autoIndex: false }));
	beforeEach(async () => {
		await getMongoose().connection.dropDatabase();
		placed.length = 0;
		bad = /contact_bad/;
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

	it('tries a message that Google never takes in its turn, so it holds up no other', async () => {
		await refusedOnes();
		const last = await tried('good', 10 * MINUTE);
		// The round ends with a batch of which none arrived.
		expect(await copy('copy-1').sweep()).toBe(0);
		// Next: the one never tried, then those tried longest ago.
		const fresh = await waiting('new', MINUTE);
		expect(await copy('copy-1').sweep()).toBe(2);
		expect(placed).toEqual([fresh, last]);
		expect(await messages.findById('contact_new')).toMatchObject({ status: 'delivered', mailboxId: CARE });
		expect(await messages.waiting()).toEqual({ count: CONTACT_BATCH + 1, lastError: 'Gmail 400' });
		// Nothing is given up: what Google takes at last is there.
		bad = /never/;
		expect(await copy('copy-1').sweep(later())).toBe(CONTACT_BATCH + 1);
		expect(await notArrived()).toEqual([]);
	});

	it('brings each message once when two copies run their round at the same moment', async () => {
		await refusedOnes();
		const fresh: string[] = [];
		for (const n of [3, 2, 1]) fresh.push(await waiting(`new_${n}`, n * MINUTE));

		const [one, two] = await Promise.all([copy('copy-1').sweep(), copy('copy-2').sweep()]);

		expect(one + two).toBe(3);
		expect([...placed].sort()).toEqual([...fresh].sort());
		expect(await notArrived()).toHaveLength(CONTACT_BATCH + 1);
	});

	it('brings what waited while the mailbox was disconnected, once it is connected again', async () => {
		await admin.disconnect(CARE, ACTOR);
		const waited = await waiting('waited', 30 * 24 * 60 * MINUTE);
		const contact = copy('copy-1');
		await contact.submit(form, '203.0.113.9');
		await vi.waitFor(async () => expect(await notArrived()).toHaveLength(2));
		const written = contactMailId((await notArrived()).at(-1) as string);
		expect(await contact.sweep()).toBe(0);
		expect(placed).toEqual([]);
		expect(await messages.findById('contact_waited')).toMatchObject({
			status: 'queued',
			attempts: 0,
			triedAt: null,
		});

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

	describe('with the key that may only add mail', () => {
		/** The mails Google took, by mailbox, and what it answers next. */
		const dropped: Array<[string, string]> = [];
		let answer: Array<() => unknown> = [];
		const drop: MailDropPort = {
			address: 'wecare@saha-textile.test',
			place: async (address, mail) => {
				await answer.shift()?.();
				dropped.push([address, mail.messageId]);
				return { id: `drop_${dropped.length}` };
			},
		};
		const fails = (error: unknown) => () => {
			throw error;
		};
		beforeEach(() => {
			dropped.length = 0;
			answer = [];
		});

		it('brings a message although no mailbox was ever connected, once while three copies try it at once', async () => {
			await getMongoose().connection.dropDatabase();
			await Promise.all([
				copy('copy-1', drop).submit(form, '203.0.113.9'),
				copy('copy-2', drop).sweep(later()),
				copy('copy-3', drop).sweep(later()),
			]);
			await vi.waitFor(async () => {
				expect(dropped).toHaveLength(1);
				expect(await messages.waiting()).toEqual({ count: 0, lastError: null });
			});
			expect(await copy('copy-2', drop).sweep(later())).toBe(0);
			expect(dropped).toEqual([['wecare@saha-textile.test', expect.stringMatching(/^<contact_/)]]);
		});

		it('brings it to the chosen mailbox although that one is not connected', async () => {
			await admin.disconnect(CARE, ACTOR);
			const mail = await waiting('one', MINUTE);
			expect(await copy('copy-1', drop).sweep()).toBe(1);
			expect(dropped).toEqual([[ADDRESS, mail]]);
			expect(await messages.findById('contact_one')).toMatchObject({
				status: 'delivered',
				mailboxId: CARE,
				gmailMessageId: 'drop_1',
			});
			expect((await mailboxes.findById(CARE))?.status).toBe('disconnected');
		});

		it('takes the connected sign-in when Google refuses the key, never after an unclear answer', async () => {
			const mail = await waiting('one', MINUTE);
			answer = [fails(new MailDropRefused('unauthorized_client'))];
			expect(await copy('copy-1', drop).sweep()).toBe(1);
			expect([placed, dropped]).toEqual([[mail], []]);

			const other = await waiting('two', MINUTE);
			answer = [fails(Object.assign(new Error('no answer'), { status: 503 }))];
			expect(await copy('copy-1', drop).sweep()).toBe(0);
			expect([placed, dropped]).toEqual([[mail], []]);
			expect(await messages.waiting()).toEqual({ count: 1, lastError: 'Gmail 503' });
			expect(await copy('copy-1', drop).sweep(later())).toBe(1);
			expect([placed, dropped]).toEqual([[mail], [[ADDRESS, other]]]);
		});

		it('sends the same mail again, and no other, when the server stopped after Google took it', async () => {
			const mail = await waiting('one', MINUTE);
			vi.spyOn(MongoContactMessageRepository.prototype, 'settle').mockRejectedValueOnce(
				new Error('the server stopped'),
			);
			await settings.set('mailboxes.contact', { mailboxId: null });
			await expect(copy('copy-1', drop).sweep()).rejects.toThrow('the server stopped');
			expect(await messages.findById('contact_one')).toMatchObject({ status: 'sending', attempts: 0 });
			// Held until the claim runs out, so no other copy takes it meanwhile.
			expect(await copy('copy-2', drop).sweep(later())).toBe(0);
			await messages.save({
				...((await messages.findById('contact_one')) as ContactMessage),
				claimUntil: new Date(Date.now() - 1_000).toISOString(),
			});
			expect(await copy('copy-2', drop).sweep(later())).toBe(1);
			expect(dropped.map(([, id]) => id)).toEqual([mail, mail]);
			expect(await copy('copy-1', drop).sweep(later())).toBe(0);
		});

		it('leaves the record to the copy that took the message over while Google was asked', async () => {
			await waiting('one', MINUTE);
			answer = [
				async () =>
					messages.save({
						...((await messages.findById('contact_one')) as ContactMessage),
						claimedBy: 'copy-2',
					}),
			];
			expect(await copy('copy-1', drop).sweep()).toBe(0);
			expect(await messages.findById('contact_one')).toMatchObject({ status: 'sending', claimedBy: 'copy-2' });
		});
	});
});
