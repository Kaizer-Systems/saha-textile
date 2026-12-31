import { AccountsListQuery, JournalVoucher } from '@saha-textile/contracts';
import { StaleRevisionError, EVERY_PLACE } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { JournalLineModel, JournalVoucherModel } from '../src/models/ledger.model';
import { MongoAccountsListsReader } from '../src/repositories/accounts-lists.reader';
import { MongoGeneralLedgerRepository } from '../src/repositories/ledger.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv } from './mongo-test-env';

/**
 * E1 versions of a posted voucher (brief "Refunds, fees and draft entries" §4, owner 19 Dec 2026) against a real
 * replica set:
 *   node scripts/secrets/test-login.mjs run saha_textile_ed_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/voucher-versions.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('voucher versions persistence (integration, rs0)', () => {
	const repo = new MongoGeneralLedgerRepository();
	const reader = new MongoAccountsListsReader();
	const tx = new MongoTransactionManager();
	const at = '2026-12-19T10:00:00.000Z';
	const posted = (id: string, patch: Partial<JournalVoucher> & { debit: string }) => {
		const { debit, ...rest } = patch;
		return JournalVoucher.parse({
			id,
			number: 'JV/26-27/000123',
			kind: 'journal',
			date: '2026-12-12',
			narration: 'Rent',
			lines: [
				{ ledgerId: debit, locationId: 'loc_kol', debitPaise: 2_500_000 },
				{ ledgerId: 'hdfc', locationId: 'loc_kol', creditPaise: 2_500_000 },
			],
			idempotencyKey: `key-${id}`,
			totalPaise: 2_500_000,
			createdAt: at,
			...rest,
		});
	};
	const wipe = () => Promise.all([JournalVoucherModel.deleteMany({}), JournalLineModel.deleteMany({})]);

	beforeAll(async () => {
		await connectMongo();
		await Promise.all([JournalVoucherModel.syncIndexes(), JournalLineModel.syncIndexes()]);
		await wipe();
	});
	afterAll(async () => {
		await wipe();
		await disconnectMongo();
	});

	it('replaces a version with its reversal in one transaction, keeps both in the balances, and lists the latest', async () => {
		const v1 = posted('jv_v1', { debit: 'repairs' });
		await repo.insertVoucher(v1);
		const reversal = posted('jv_v1_rev', {
			debit: 'hdfc',
			reversalOfId: v1.id,
			replaced: true,
			lines: v1.lines.map((l) => ({ ...l, debitPaise: l.creditPaise, creditPaise: l.debitPaise })),
		});
		const v2 = posted('jv_v2', {
			debit: 'rent',
			version: 2,
			firstVersionId: v1.id,
			editReason: 'Booked to Repairs',
		});
		await tx.withTransaction(async (context) => {
			await repo.insertVoucher(reversal, context);
			await repo.insertVoucher(v2, context);
			await repo.replaceVersion(v1.id, v2.id, reversal.id, context);
		});
		expect(await repo.getVoucher(v1.id)).toMatchObject({
			reversedById: reversal.id,
			supersededById: v2.id,
			replaced: true,
		});
		expect((await repo.versionsOf(v1.id)).map((v) => [v.id, v.version])).toEqual([
			['jv_v1', 1],
			['jv_v2', 2],
		]);
		// The books still hold all three; balances read only what is left: rent, never repairs.
		expect(await repo.balancesAt('2026-12-31', EVERY_PLACE)).toEqual({
			repairs: 0,
			rent: 2_500_000,
			hdfc: -2_500_000,
		});
		expect(await repo.statementLines('repairs', '2026-12-01', '2026-12-31', EVERY_PLACE)).toEqual([]);
		expect(
			(await repo.statementLines('hdfc', '2026-12-01', '2026-12-31', EVERY_PLACE)).map((l) => l.voucherId),
		).toEqual(['jv_v2']);
		const listed = await repo.listVouchers({
			from: '2026-12-01',
			to: '2026-12-31',
			kinds: [],
			search: '',
			page: 1,
			pageSize: 25,
		});
		expect(listed.items.map((v) => v.id)).toEqual(['jv_v2']);
		const journal = await reader.list(
			'journal',
			AccountsListQuery.parse({ from: '2026-12-01', to: '2026-12-31' }),
			null,
		);
		expect(journal.items.map((row) => row.reference)).toEqual(['Rent']);
		// A second replacement of the same version (two people saving at once) is refused and undoes its writes.
		const late = posted('jv_v2_late', { debit: 'rent', version: 2, firstVersionId: v1.id });
		await expect(
			tx.withTransaction(async (context) => {
				await repo.insertVoucher(late, context);
				await repo.replaceVersion(v1.id, late.id, 'jv_other_rev', context);
			}),
		).rejects.toBeInstanceOf(StaleRevisionError);
		expect(await repo.getVoucher(late.id)).toBeNull();
		await expect(repo.replaceVersion('jv_missing', 'x', 'y')).rejects.toBeInstanceOf(StaleRevisionError);
	});

	it('takes entries for a bank line, changing nothing of them, and says when one was replaced or isn’t there', async () => {
		await repo.insertVoucher(posted('jv_claim', { debit: 'rent' }));
		const claim = (ids: string[]) => tx.withTransaction((context) => repo.claimForBankLine(ids, context));
		const before = await repo.getVoucher('jv_claim');
		expect(await claim(['jv_v2', 'jv_claim', 'jv_claim'])).toBe(true);
		expect(await claim([])).toBe(true);
		const kept = await JournalVoucherModel.findById('jv_claim').lean<{ bankLineRevision?: number }>().exec();
		expect(kept?.bankLineRevision).toBe(1);
		expect(await repo.getVoucher('jv_claim')).toEqual(before);
		// Version 1 was replaced by version 2; the other was never posted.
		expect(await claim(['jv_v1'])).toBe(false);
		expect(await claim(['jv_claim', 'jv_nowhere'])).toBe(false);
	});
});
