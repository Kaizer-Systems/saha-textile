import type { PeriodLock, VoucherDraft } from '@saha-textile/contracts';
import { StaleRevisionError, type YearCloseRecord } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectOneWinner } from '../../../scripts/test-support/race.mjs';
import { connectMongo, disconnectMongo } from '../src/connection';
import { YearCloseModel } from '../src/models/bank.model';
import { PeriodLockModel, VoucherDraftModel } from '../src/models/ledger.model';
import { MongoGeneralLedgerRepository, MongoPeriodLockRepository } from '../src/repositories/ledger.repository';
import { MongoYearCloseRepository } from '../src/repositories/year-close.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * Exactly once, with two people or two copies of the API at the same moment (audit B-21, NB-30, A-14):
 *  - one saved journal draft posted twice at once becomes one voucher; the other posting is turned back;
 *  - "Post closing entries" is claimed by a revision-checked save of the year's record: one of two claims wins;
 *  - a month lock is replaced only while it stands as it was read: of two changes that cross, one is refused.
 * On a test database only:
 *   node scripts/secrets/test-login.mjs run saha_textile_s10_test -- pnpm --filter @saha-textile/adapters-db-mongo exec vitest run test/books-locks-once.persistence.test.ts
 */
describe.skipIf(!hasMongoEnv())('the books’ locks, exactly once (integration, rs0)', () => {
	const scope = runPrefix('s10');
	const transactions = new MongoTransactionManager();
	const stale = (error: unknown) => error instanceof StaleRevisionError;
	/** A year and its months no other run uses. */
	const yearStart = 3000 + Math.floor(Math.random() * 6000);
	const year = `${yearStart}-${String((yearStart + 1) % 100).padStart(2, '0')}`;
	const month = `${yearStart}-04`;

	beforeAll(async () => {
		await connectMongo();
	});
	afterAll(async () => {
		await VoucherDraftModel.deleteMany({ _id: { $regex: `^${scope}` } });
		await PeriodLockModel.deleteMany({ month: { $regex: `^${yearStart}-` } });
		await YearCloseModel.deleteMany({ _id: year });
		await disconnectMongo();
	});

	it('B-21: a draft posted by two people at once is used up once; the other posting is turned back', async () => {
		const id = `${scope}draft`;
		const at = '2026-12-23T06:00:00.000Z';
		const draft: VoucherDraft = {
			id,
			kind: 'journal',
			date: '2026-12-23',
			narration: 'A provision',
			lines: [],
			reverseOn: null,
			attachments: [],
			createdBy: null,
			createdByName: '',
			createdAt: at,
			updatedAt: at,
			updatedBy: null,
			key: null,
			postedVoucherId: null,
			postedNumber: null,
		};
		await new MongoGeneralLedgerRepository().saveDraft(draft, null);
		/** One person's posting on one copy of the API: its own repository, its own transaction, as the service does. */
		const post = (index: number) =>
			transactions.withTransaction(async (context) => {
				const mine = `${scope}jv_${index}`;
				const claimed = await new MongoGeneralLedgerRepository().claimDraft(
					id,
					{ voucherId: mine, number: `JV/${index}`, at: new Date().toISOString() },
					context,
				);
				if (claimed?.postedVoucherId !== mine) throw new Error('draft_already_posted');
				return mine;
			});
		const { winner } = await expectOneWinner(2, post, {
			lost: (error: unknown) => (error as Error).message === 'draft_already_posted',
		});
		const stored = await new MongoGeneralLedgerRepository().getDraft(id);
		expect(stored?.postedVoucherId).toBe(winner.value);
		// It has left the drafts list, and a third posting from an old screen is told the same voucher.
		expect((await new MongoGeneralLedgerRepository().listDrafts()).some((row) => row.id === id)).toBe(false);
		await expect(post(9)).rejects.toThrow('draft_already_posted');
		expect((await new MongoGeneralLedgerRepository().getDraft(id))?.postedVoucherId).toBe(winner.value);
	});

	it('NB-30: the closing-entries step of a year is claimed once at a time, by the record’s revision', async () => {
		const blank: YearCloseRecord = {
			year,
			accrualsConfirmedBy: null,
			accrualsConfirmedAt: null,
			suspenseNote: null,
			closingVoucherId: null,
			profitPaise: null,
			closedBy: null,
			closedAt: null,
			updatedAt: '2026-12-23T06:00:00.000Z',
		};
		// Two first claims of a year that has no record yet.
		const claim = (read: YearCloseRecord) => () =>
			new MongoYearCloseRepository().save({ ...read, closingRun: (read.closingRun ?? 0) + 1 });
		await expectOneWinner(2, claim(blank), { lost: stale });
		const first = (await new MongoYearCloseRepository().get(year)) as YearCloseRecord;
		expect([first.revision, first.closingRun]).toEqual([1, 1]);
		// Two claims made on the same read of the saved record.
		await expectOneWinner(2, claim(first), { lost: stale });
		const second = (await new MongoYearCloseRepository().get(year)) as YearCloseRecord;
		expect([second.revision, second.closingRun]).toEqual([2, 2]);
		// A save made on a read someone has since replaced is refused, and changes nothing.
		await expect(new MongoYearCloseRepository().save({ ...first, suspenseNote: 'late' })).rejects.toBeInstanceOf(
			StaleRevisionError,
		);
		expect((await new MongoYearCloseRepository().get(year))?.suspenseNote).toBeNull();
	});

	it('C-10: a closed year is reopened once; the second approval, made on the same read, changes nothing', async () => {
		const years = new MongoYearCloseRepository();
		const next = `${yearStart + 1}-${String((yearStart + 2) % 100).padStart(2, '0')}`;
		try {
			const read = (await years.get(year)) as YearCloseRecord;
			const closed = await years.save({ ...read, closedAt: '2026-12-24T05:00:00.000Z', closedBy: 'adm_1' });
			const after = await years.save({
				year: next,
				accrualsConfirmedBy: null,
				accrualsConfirmedAt: null,
				suspenseNote: null,
				closingVoucherId: null,
				profitPaise: null,
				closedBy: null,
				closedAt: null,
				updatedAt: '2026-12-24T05:00:00.000Z',
			});
			// What the service's reopening does, twice at once on one read: the year saved as open and the year after
			// told its opening changed, in one transaction.
			const reopen = (index: number) =>
				transactions.withTransaction(async (context) => {
					const at = `2026-12-24T06:00:0${index}.000Z`;
					await years.save({ ...closed, closedAt: null, closedBy: null, closingStaleSince: at }, context);
					const later = (await years.get(next, context)) as YearCloseRecord;
					await years.save({ ...later, openingChanged: { year, at } }, context);
					return at;
				});
			const { winner } = await expectOneWinner(2, reopen, {
				lost: (error) => stale(error) || (error as { code?: number }).code === 112,
			});
			const now = (await years.get(year)) as YearCloseRecord;
			expect([now.closedAt, now.closingStaleSince, now.revision]).toEqual([
				null,
				winner.value,
				(closed.revision as number) + 1,
			]);
			// The year after was flagged by the winner alone: one more revision, the winner's moment.
			const flagged = (await years.get(next)) as YearCloseRecord;
			expect([flagged.openingChanged, flagged.revision]).toEqual([
				{ year, at: winner.value },
				(after.revision as number) + 1,
			]);
		} finally {
			await YearCloseModel.deleteMany({ _id: next });
		}
	});

	it('A-14: a month lock is replaced only while it stands as read; two changes that cross leave one', async () => {
		const row = (state: PeriodLock['state'], at: string, by: string): PeriodLock => ({
			month,
			part: 'purchases',
			state,
			reason: 'month end',
			by,
			at,
			reopenedOn: null,
		});
		const key = `${month}:purchases`;
		const save = (lock: PeriodLock, asRead: string | null) =>
			transactions.withTransaction((context) =>
				new MongoPeriodLockRepository().save([lock], new Map([[key, asRead]]), context),
			);
		// No row yet: two people lock the month at once.
		const first = (index: number) =>
			save(row('locked', `2026-12-23T06:00:0${index}.000Z`, `adm_${index}`), null).then(() => index + 1);
		const { winner } = await expectOneWinner(2, first, { lost: stale });
		const stored = (await new MongoPeriodLockRepository().list()).find((l) => l.month === month) as PeriodLock;
		expect(stored.by).toBe(`adm_${(winner.value as number) - 1}`);
		// Both read the locked row; one steps it down, the other's change, judged on the old row, is refused.
		const next = (index: number) =>
			save(row('closed_for_staff', `2026-12-23T07:00:0${index}.000Z`, `adm_${index}`), stored.at).then(
				() => index + 1,
			);
		await expectOneWinner(2, next, { lost: stale });
		const rows = (await new MongoPeriodLockRepository().list()).filter((l) => l.month === month);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.state).toBe('closed_for_staff');
	});
});
