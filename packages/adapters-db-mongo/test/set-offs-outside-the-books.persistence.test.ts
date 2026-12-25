import type { LedgerEntry } from '@saha-textile/contracts';
import { standingSetOffRows } from '@saha-textile/core-domain';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TEST_DATABASE_NAME } from '../src/config';
import { connectMongo, disconnectMongo } from '../src/connection';
import { describeSetOffsOutsideBooks, listSetOffsOutsideBooks } from '../src/migrations/set-offs-outside-the-books';
import { AuditLogModel } from '../src/models/index';
import { LedgerEntryModel } from '../src/models/orders-build.model';
import { SupplierModel } from '../src/models/purchasing.model';
import { DATA_MIGRATIONS } from '../src/release/data-migrations';
import { MongoLedgerRepository } from '../src/repositories/orders-build.repository';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

/**
 * Release step 0132 and the reads of a business's set-offs, against the replica set, in a database of its own.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/set-offs-outside-the-books.persistence.test.ts
 */
const base = process.env.MONGODB_DB_NAME ?? '';
const ownDatabase = TEST_DATABASE_NAME.test(base);
if (ownDatabase) process.env.MONGODB_DB_NAME = `${base}_set_offs`;

const NOW = new Date('2026-12-25T04:00:00.000Z');
const NOTHING = 'every set-off that stands is entered in the books';

describe.skipIf(!hasMongoEnv() || !ownDatabase)('set-offs recorded before the books held them (rs0)', () => {
	const ledger = new MongoLedgerRepository();
	const row = (id: string, over: Partial<LedgerEntry> = {}): LedgerEntry => ({
		id,
		businessId: 'biz_loom',
		side: 'receivable',
		kind: 'setOff',
		amountINR: -400,
		documentType: 'journal',
		documentId: `jv_${id}`,
		documentNumber: `JV/${id}`,
		dueOn: null,
		note: 'Agreed set-off',
		reversalOf: null,
		agreement: null,
		// 11:30 at night in India: still the 3rd there.
		at: '2026-12-03T18:00:00.000Z',
		by: 'adm_1',
		...over,
	});
	const entered = {
		voucherId: 'v_1',
		on: '2026-12-20',
		tdsINR: 0,
		tdsDeducted: null,
		bills: [],
		orders: [],
		openings: [],
	};

	beforeAll(async () => {
		await connectMongo({ autoIndex: false });
		await mongoose.connection.db?.dropDatabase();
	}, 120_000);

	afterAll(async () => {
		await mongoose.connection.db?.dropDatabase();
		await disconnectMongo();
	}, 120_000);

	it('lists nothing in a database with none, and is the step of its number', async () => {
		expect(await listSetOffsOutsideBooks()).toBe(NOTHING);
		const step = DATA_MIGRATIONS.find((one) => one.id === '0132-set-offs-outside-the-books');
		expect(await step?.up()).toBe(NOTHING);
	});

	it('names each one that stands, leaving out one entered in the books and one reversed, and changes nothing', async () => {
		await insertRaw(SupplierModel, { _id: 'biz_loom', legalName: 'Loom House' });
		await ledger.append(row('old'));
		await ledger.append(row('old_payable', { documentId: 'jv_old', side: 'payable' }));
		await ledger.append(row('noname', { businessId: 'biz_gone', documentNumber: null, amountINR: -10.5 }));
		await ledger.append(row('undone', { at: '2026-12-04T05:00:00.000Z' }));
		await ledger.append(
			row('undone_reversed', { kind: 'reversal', amountINR: 400, reversalOf: 'undone', documentId: 'jv_undo' }),
		);
		await ledger.append(row('booked', { at: '2026-12-20T05:00:00.000Z', setOff: entered }));
		const before = await LedgerEntryModel.countDocuments({});

		expect(await listSetOffsOutsideBooks(() => NOW)).toBe(
			'2 to look at, nothing changed: jv_noname of 3 Dec 2026, ₹10.5, biz_gone; JV/old of 3 Dec 2026, ₹400, Loom House',
		);
		expect(await LedgerEntryModel.countDocuments({})).toBe(before);
		const audit = await AuditLogModel.find({ action: 'business.setoff_outside_books' }).lean().exec();
		expect(audit.map((one) => one.entityId).sort()).toEqual(['biz_gone', 'biz_loom']);
		expect(audit[0]).toMatchObject({ severity: 'warn', entityType: 'business' });
		// Run again, it names them again.
		expect(await listSetOffsOutsideBooks()).toMatch(/^2 to look at/);
	});

	it('reads the set-offs of the businesses asked for with what reversed them, oldest first', async () => {
		const rows = await ledger.setOffsOf(['biz_loom']);
		expect(rows.map((one) => one.id)).toEqual(['old', 'undone_reversed', 'undone', 'booked']);
		// Kept before a set-off could carry the customer's TDS or settle opening bills: read as having neither.
		expect(standingSetOffRows(rows).map((one) => [one.id, one.setOff])).toEqual([
			['booked', { ...entered, tdsDeducted: null, openings: [] }],
		]);
		expect(await ledger.setOffsOf([])).toEqual([]);
	});

	it('names twenty and counts the rest', () => {
		const one = {
			businessId: 'b',
			business: 'Loom House',
			documentId: 'jv',
			number: 'JV/1',
			at: NOW.toISOString(),
			amountINR: 1,
		};
		const said = describeSetOffsOutsideBooks(Array.from({ length: 22 }, () => one));
		expect(said).toMatch(/^22 to look at, nothing changed: JV\/1 of 25 Dec 2026, ₹1, Loom House; /);
		expect(said).toMatch(/; and 2 more in Governance › Audit$/);
	});
});
