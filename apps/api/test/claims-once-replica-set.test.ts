import {
	ContactMessageModel,
	MongoContactMessageRepository,
	MongoAuditLogRepository,
	MongoGeneralLedgerRepository,
	MongoRecurringEntryRepository,
	MongoTransactionManager,
	RecurringEntryModel,
	VoucherDraftModel,
	buildMongoConfig,
	connectMongo,
	disconnectMongo,
	getMongoose,
} from '@saha-textile/adapters-db-mongo';
import type { RecurringEntry } from '@saha-textile/contracts';
import type { MailboxPort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { RecurringService } from '../src/assets/recurring.service';
import { LanguageStore } from '../src/languages/language-store';
import { LedgerService } from '../src/ledger/ledger.service';
import { ContactMessagesService } from '../src/mailboxes/contact-messages.service';
import { clusterHarness } from './cluster-harness';

/**
 * N-01 and N-02 (droplet brief, round 3) on the real replica set: two API copies, each its own service instance over
 * the same test database, start the same work through `Promise.all`, and exactly one effect is left.
 *
 * - Contact Us: both copies' rounds try one waiting message: one Gmail import, one delivered row.
 * - Recurring entries: both copies' hourly jobs find one entry due: one voucher draft (keyed `recurring:<entry>:<day>`),
 *   the entry moved to its next day once.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/api exec vitest run test/claims-once-replica-set.test.ts
 */
process.env.MONGODB_DB_NAME = 'saha_textile_it_claims_once';

function hasMongoEnv(): boolean {
	if (process.env.RUN_DB_IT !== '1') return false;
	try {
		buildMongoConfig();
		return true;
	} catch {
		return false;
	}
}

describe.skipIf(!hasMongoEnv())('once per item, raced by two API copies on the replica set', () => {
	const models = [ContactMessageModel, RecurringEntryModel, VoucherDraftModel] as unknown as Array<{
		deleteMany(filter: object): Promise<unknown>;
		syncIndexes(): Promise<unknown>;
	}>;

	beforeAll(async () => {
		await connectMongo();
		await getMongoose().connection.db?.dropDatabase();
		await Promise.all(models.map((model) => model.syncIndexes()));
	}, 180_000);

	beforeEach(async () => {
		await Promise.all(models.map((model) => model.deleteMany({})));
	});

	afterAll(async () => {
		await getMongoose().connection.db?.dropDatabase();
		await disconnectMongo();
	}, 180_000);

	it('imports a waiting Contact Us message once', async () => {
		const importMessage = vi.fn(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			return { id: `g_${importMessage.mock.calls.length}` };
		});
		const gmail = { importMessage, findByMessageId: vi.fn(async () => null) } as unknown as MailboxPort;
		const mailbox = { id: 'care', address: 'care@shop.test', status: 'connected' };
		let copies = 0;
		const copy = () => {
			const cluster = clusterHarness(`copy-${++copies}`);
			return new ContactMessagesService(
				new MongoContactMessageRepository(),
				gmail,
				{ findById: async () => mailbox, change: async () => mailbox } as never,
				{ get: async () => 'r1' } as never,
				{ get: async () => ({ mailboxId: 'care' }) } as never,
				{ mail: { tokenKey: undefined, domain: 'saha-textile.test' } } as never,
				LanguageStore.fixed(['en', 'bn']),
				cluster.jobs,
				cluster.draining,
				cluster.holder,
			);
		};
		const repo = new MongoContactMessageRepository();
		await repo.save({
			id: 'contact_race',
			name: 'Rina Das',
			email: 'rina@x.test',
			phone: null,
			subject: 'Blouse size',
			message: 'Do you stitch blouses?',
			locale: 'en',
			status: 'queued',
			ipHash: null,
			contentHash: 'h_race',
			mailboxId: null,
			gmailMessageId: null,
			attempts: 0,
			lastError: null,
			triedAt: null,
			leavingSaidAt: null,
			claimedBy: null,
			claimUntil: null,
			createdAt: new Date().toISOString(),
			deliveredAt: null,
		});
		const [first, second] = await Promise.all([copy().sweep(), copy().sweep()]);
		expect(first + second).toBe(1);
		expect(importMessage).toHaveBeenCalledTimes(1);
		expect(await repo.findById('contact_race')).toMatchObject({
			status: 'delivered',
			gmailMessageId: 'g_1',
			attempts: 1,
			claimedBy: null,
			claimUntil: null,
		});
	});

	it('makes one voucher draft for a recurring entry due once', async () => {
		const entries = new MongoRecurringEntryRepository();
		const entry: RecurringEntry = {
			id: 'rec_rent',
			what: 'Shop rent',
			party: 'Bose Properties',
			kind: 'journal',
			every: 'monthDay',
			day: 5,
			lines: [{ ledgerId: 'led_rent', locationId: 'loc_bar', debitPaise: 0, creditPaise: 0, narration: '' }],
			reverseNextDay: false,
			startOn: '2026-11-01',
			endOn: null,
			active: true,
			nextOn: '2026-11-05',
			lastMadeOn: null,
			lastDraftId: null,
			missedOn: ['2026-10-05'],
			createdBy: null,
			createdAt: '2026-11-01T00:00:00.000Z',
			updatedAt: '2026-11-01T00:00:00.000Z',
			version: 0,
		};
		await entries.insert(entry);
		// The ledger's draft save on the real store; nothing else of the ledger runs for a draft made by the job.
		const copy = () =>
			new RecurringService(
				new MongoRecurringEntryRepository(),
				Object.assign(Object.create(LedgerService.prototype) as LedgerService, {
					books: new MongoGeneralLedgerRepository(),
					audit: new MongoAuditLogRepository(),
				}),
				new MongoTransactionManager(),
				clusterHarness().jobs,
			);
		const now = new Date('2026-11-27T20:00:00.000Z');
		const [first, second] = await Promise.all([copy().makeDue(now), copy().makeDue(now)]);
		expect(first + second).toBe(1);
		const drafts = await VoucherDraftModel.find({}).lean().exec();
		expect(drafts.map((draft) => draft.key)).toEqual(['recurring:rec_rent:2026-11-05']);
		expect(await entries.get('rec_rent')).toMatchObject({
			lastMadeOn: '2026-11-05',
			lastDraftId: drafts[0]?._id,
			nextOn: '2026-12-05',
			version: 1,
		});
		// The next hour finds nothing due.
		expect(await copy().makeDue(now)).toBe(0);
		// A missed day's draft asked for on both copies at once: one draft, and the day is answered.
		const press = { day: '2026-10-05', make: true, version: 1 };
		const presses = await Promise.allSettled([
			copy().answerMissed('rec_rent', press, undefined, now),
			copy().answerMissed('rec_rent', press, undefined, now),
		]);
		expect(presses.map((p) => p.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(await VoucherDraftModel.countDocuments({ key: 'recurring:rec_rent:2026-10-05' }).exec()).toBe(1);
		expect(await entries.get('rec_rent')).toMatchObject({
			lastMadeOn: '2026-11-05',
			nextOn: '2026-12-05',
			missedOn: [],
			version: 2,
		});
	});
});
