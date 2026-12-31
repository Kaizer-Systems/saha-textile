import type { PeriodLock } from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ClosedUpTo } from '../src/ledger/closed-up-to';
import { accountant, administrator, filed, ledgerBench, lock, refusal } from './api-books-ledger';

/**
 * "Books closed up to" on Settings › Purchases and stock over the real rules of the month locks: 20 December 2026, books
 * that began on 1 April.
 */
const NOW = new Date('2026-12-20T06:00:00.000Z');
const REASON = 'Books closed up to, in Settings › Purchases and stock';
/** The settings' own step. The bench has one, which every write joins, as the books' own does inside a caller's. */
const context = { session: 'tx' } as never;

describe('books closed up to', () => {
	beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
	afterAll(() => void vi.useRealTimers());

	function build(
		locks: PeriodLock[] = [],
		over: { booksStartOn?: string | null; posted?: string[]; filings?: ReturnType<typeof filed>[] } = {},
	) {
		const bench = ledgerBench({ locks, filings: over.filings });
		bench.periods.save.mockImplementation(async (next) => {
			for (const row of next) {
				const at = locks.findIndex(({ month, part }) => month === row.month && part === row.part);
				if (at < 0) locks.push(row);
				else locks[at] = row;
			}
			return undefined;
		});
		const booksStartOn = over.booksStartOn === undefined ? '2026-04-01' : over.booksStartOn;
		const postedDays = vi.fn(async () => (over.posted ?? []).map((first) => ({ first })));
		const closed = new ClosedUpTo(
			bench.periods,
			{ getProfile: async () => (booksStartOn ? { booksStartOn } : null) } as never,
			{ postedDays } as never,
			bench.service,
		);
		return { ...bench, closed, locks, postedDays };
	}
	const both = (...months: string[]) =>
		months.flatMap((month) => ['purchases', 'stock'].map((part) => lock(month, part, 'locked')));
	const standing = (locks: PeriodLock[]) =>
		locks.map(({ month, part, state, reopenedOn }) => [month, part, state, reopenedOn].filter(Boolean).join(' '));

	it('reads its day from the month locks, also those set on Accounts › Periods and locks', async () => {
		expect(await build().closed.day()).toBeNull();
		const { closed, postedDays } = build(both('2026-04', '2026-05'));
		expect(await closed.day()).toBe('2026-05-31');
		expect(postedDays).not.toHaveBeenCalled();
		// Books with no first day count from their oldest entry.
		const noStart = build(both('2026-05'), { booksStartOn: null, posted: ['2026-06-02', '2026-05-09'] });
		expect(await noStart.closed.day()).toBe('2026-05-31');
		expect(await build([], { booksStartOn: null }).closed.day()).toBeNull();
	});

	it('locks purchases and stock of every month up to it, in the transaction it is given', async () => {
		const { closed, locks, periods, audit } = build([lock('2026-04', 'stock', 'locked', { reason: 'Count done' })]);
		await closed.move({ seen: null, to: '2026-05-31' }, administrator, context);
		expect(standing(locks)).toEqual([
			'2026-04 stock locked',
			'2026-04 purchases locked',
			'2026-05 purchases locked',
			'2026-05 stock locked',
		]);
		// A lock that stood keeps its own reason; the others say where they were set.
		expect(locks.map(({ reason, by }) => [reason, by])).toEqual([
			['Count done', locks[0]?.by],
			...Array.from({ length: 3 }, () => [REASON, 'adm_owner']),
		]);
		expect(periods.save.mock.calls.map((call) => (call as unknown[])[2])).toEqual([context, context]);
		expect(audit.append).toHaveBeenCalledTimes(2);
		expect(audit.append).toHaveBeenLastCalledWith(
			expect.objectContaining({ action: 'accounts.period.lock', metadata: { reason: REASON } }),
			context,
		);
		expect(await closed.day()).toBe('2026-05-31');
	});

	it('opens the months after an earlier day for today only, by the Administrator alone', async () => {
		const locks = both('2026-04', '2026-05', '2026-06');
		const { closed } = build(locks);
		expect(await refusal(closed.move({ seen: '2026-06-30', to: '2026-04-30' }, accountant, context))).toEqual([
			'reopen_super_admin_only',
			{ month: '2026-05', part: 'purchases', year: '2026-27' },
		]);
		await closed.move({ seen: '2026-06-30', to: '2026-04-30' }, administrator, context);
		expect(await closed.day()).toBe('2026-04-30');
		expect(standing(locks).filter((row) => row.includes('open'))).toEqual([
			'2026-05 purchases open 2026-12-20',
			'2026-05 stock open 2026-12-20',
			'2026-06 purchases open 2026-12-20',
			'2026-06 stock open 2026-12-20',
		]);
		// At midnight in India the opened months are locked again, and the day is back where it was.
		expect(await closed.day(new Date('2026-12-20T18:29:59.000Z'))).toBe('2026-04-30');
		expect(await closed.day(new Date('2026-12-20T18:30:00.000Z'))).toBe('2026-06-30');
	});

	it('never opens a month whose GST return is filed', async () => {
		const { closed, periods } = build(both('2026-04', '2026-05'), { filings: [filed('GSTR-3B', '2026-05')] });
		expect(await refusal(closed.move({ seen: '2026-05-31', to: null }, administrator, context))).toEqual([
			'reopen_gst_filed',
			{ month: '2026-05', part: 'purchases', year: '2026-27' },
		]);
		expect(periods.save).not.toHaveBeenCalled();
	});

	it('changes nothing when a lock moved the day meanwhile, or the page doesn’t say what it showed', async () => {
		const { closed, periods } = build(both('2026-04', '2026-05'));
		for (const seen of ['2026-04-30', null, undefined])
			expect(await refusal(closed.move({ seen, to: '2026-06-30' }, administrator, context))).toBe(
				'period_lock_changed',
			);
		expect(periods.save).not.toHaveBeenCalled();
		// Asked for what stands already: nothing to do.
		await closed.move({ seen: '2026-05-31', to: '2026-05-31' }, administrator, context);
		expect(periods.save).not.toHaveBeenCalled();
	});
});
