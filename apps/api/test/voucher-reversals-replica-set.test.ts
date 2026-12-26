import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { JournalVoucherWrite, PeriodLockWrite } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { LedgerService } from '../src/ledger/ledger.service';
import { WorklistService } from '../src/payroll/worklist';
import { bootOn, type Books, canRun, key, owner, rs, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * Audit IB-3 on the real books: October's rent accrued and undone in November by the timed job's round, by two copies
 * at once; one whose November is locked, undone on the first open day.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_s28_reversals_test -- pnpm --filter @saha-textile/api exec vitest run test/voucher-reversals-replica-set.test.ts
 */
const DATABASE = 'saha_textile_s28_reversals_test';

describe.skipIf(!canRun())('a voucher with a "Reverse on" day', () => {
	let app: NestFastifyApplication;
	let books: Books;
	let storeId = '';
	const ledger = () => service(app, LedgerService);
	const at = (day: string) => vi.setSystemTime(new Date(`${day}T06:00:00.000Z`));

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		at('2026-10-31');
		({ books, storeId } = await oneStore(app, '2026-04-01'));
	}, 180_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	const accrue = (amountINR: number) =>
		ledger().postByHand(
			JournalVoucherWrite.parse({
				kind: 'journal',
				date: '2026-10-31',
				narration: 'October rent, billed in November',
				reverseOn: '2026-11-01',
				idempotencyKey: key(),
				lines: [
					{
						ledgerId: books.ledgerId('Rent'),
						locationId: storeId,
						debitPaise: rs(amountINR),
						creditPaise: 0,
					},
					{
						ledgerId: books.ledgerId('Audit fees'),
						locationId: storeId,
						debitPaise: 0,
						creditPaise: rs(amountINR),
					},
				],
			}),
			owner,
		);

	it('is undone once on its day, however many copies run the round', async () => {
		await accrue(30_000);
		const accrued = { Rent: rs(30_000), 'Audit fees': rs(-30_000) };
		expect(await ledger().runDueReversals()).toEqual({ done: 0, refused: [] });
		at('2026-11-02');
		const runs = await raceAtOnce(2, () => ledger().runDueReversals());
		const said = runs.map((run) => (run as { value: { done: number; refused: unknown[] } }).value);
		expect(said.reduce((sum, run) => sum + run.done, 0)).toBe(1);
		expect(said.flatMap((run) => run.refused)).toEqual([]);
		expect(await ledger().runDueReversals()).toEqual({ done: 0, refused: [] });
		expect(await books.trial('2026-10-31')).toEqual(accrued);
		expect(await books.trial('2026-11-01')).toEqual({});
	});

	it('waits on the worklist while no month takes it, and is undone on the first open day', async () => {
		at('2026-10-31');
		const { id, number } = await accrue(12_000);
		at('2026-11-30');
		await ledger().lockPeriods(
			PeriodLockWrite.parse({ months: ['2026-11'], parts: ['journal'], state: 'locked', reason: 'Closed' }),
			owner,
		);
		expect(await ledger().runDueReversals()).toEqual({
			done: 0,
			refused: [{ number, why: 'voucher_problem:period_locked' }],
		});
		const row = async () =>
			(await service(app, WorklistService).rows(owner)).find((r) => r.id === `reversal_waiting:${id}`);
		expect(await row()).toMatchObject({
			needs: 'fix',
			area: 'accounts',
			params: { number, day: '2026-11-01', why: 'no_open_month' },
			open: { path: ['/accounts/vouchers', id] },
		});
		at('2026-12-02');
		expect(await ledger().runDueReversals()).toEqual({ done: 1, refused: [] });
		expect(await row()).toBeUndefined();
		expect(await books.trial('2026-11-30')).toEqual({ Rent: rs(12_000), 'Audit fees': rs(-12_000) });
		expect(await books.trial('2026-12-01')).toEqual({});
		const reversal = await ledger().voucherByKey(`auto-reverse:${id}`);
		expect(reversal).toMatchObject({ date: '2026-12-01', ownDate: '2026-11-01', reversalOfId: id });
	});
});
