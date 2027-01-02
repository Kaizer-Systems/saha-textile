import { OPENING_STOCK_TURN, type TransactionContext } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { OpeningStockDays } from '../src/purchasing/opening-stock-days';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('pur_problem_', 'co_problem_');

/**
 * The day opening stock stands on (the day before the books start): what a load needs before it is posted, and how the
 * saved loads follow a start that moves. The real-database run is `opening-stock-days-replica-set.test.ts`.
 */

interface Books {
	start?: string | null;
	yearStart?: number;
	/** The first year's own record, once somebody began to close it. */
	year?: { closedAt: string | null; finalised?: object | null } | null;
	/** Rows whose typed day lies between two starts, as each read finds them: the last one stays. */
	received?: number[];
}

function setup({ start = '2026-04-01', yearStart = 4, year = null, received = [0] }: Books = {}) {
	const done: unknown[][] = [];
	const context = {} as TransactionContext;
	const days = new OpeningStockDays(
		{
			getProfile: async () => ({ booksStartOn: start, financialYearStartMonth: yearStart }) as never,
		},
		{
			get: async (label: string) => {
				done.push(['year read', label]);
				return year as never;
			},
		},
		{
			receivedBetween: async (from, before, within) => {
				done.push(['asked', from, before, within === context]);
				return (received.length > 1 ? received.shift() : received[0]) ?? 0;
			},
			moveTo: async (on, within) => {
				done.push(['moved', on, within === context]);
				return 1;
			},
		},
		{
			takeTurns: async (keys, by, within) => {
				done.push(['turn', ...keys, by, within === context]);
			},
		},
		{ withTransaction: (work) => work(context) },
	);
	const save = async (within: TransactionContext) => void done.push(['saved', within === context]);
	return { days, done, save };
}

const refusal = (code: string, params?: Record<string, unknown>) => ({
	response: { issues: [expect.objectContaining({ code, ...(params ? { params } : {}) })] },
});

describe('the day opening stock stands on', () => {
	it('goes by the start that is set, and by none made up for it', async () => {
		const { days, done } = setup();
		expect(await days.start()).toBe('2026-04-01');
		expect(done).toEqual([['year read', '2026-27']]);
		await expect(setup({ start: null }).days.start()).rejects.toMatchObject(refusal('opening_needs_books_start'));
		const none = new OpeningStockDays(
			{ getProfile: async () => null },
			{ get: async () => null },
			{ receivedBetween: async () => 0, moveTo: async () => 0 },
			{ takeTurns: async () => undefined },
			{ withTransaction: (work) => work({} as TransactionContext) },
		);
		await expect(none.start()).rejects.toMatchObject(refusal('opening_needs_books_start'));
	});

	it('is refused once the first year is closed or signed off, by the company’s own year', async () => {
		const january = setup({ start: '2026-02-01', yearStart: 1, year: { closedAt: '2027-02-20T06:00:00.000Z' } });
		await expect(january.days.start()).rejects.toMatchObject(refusal('opening_year_closed'));
		expect(january.done).toEqual([['year read', '2026']]);
		const signed = { closedAt: '2027-05-20T06:00:00.000Z', finalised: { on: '2027-06-30' } };
		await expect(setup({ year: signed }).days.start()).rejects.toMatchObject(refusal('opening_year_closed'));
		// Being prepared, or opened again.
		expect(await setup({ year: { closedAt: null } }).days.start()).toBe('2026-04-01');
	});

	it('moves the loads with the start, in one transaction and in its own turn', async () => {
		const { days, done, save } = setup();
		await days.moveWith({ from: '2026-04-01', to: '2026-07-01' }, save);
		// Later: no typed day can come to lie inside the books, so none is looked for.
		expect(done).toEqual([
			['turn', OPENING_STOCK_TURN, null, true],
			['saved', true],
			['moved', '2026-06-30', true],
		]);
		const earlier = setup();
		await earlier.days.moveWith({ from: '2026-04-01', to: '2025-10-01' }, earlier.save);
		expect(earlier.done).toEqual([
			['turn', OPENING_STOCK_TURN, null, true],
			['asked', '2025-10-01', '2026-04-01', true],
			['saved', true],
			['moved', '2025-09-30', true],
		]);
	});

	it('holds the start for a load, and the month its day lies in, which the first year’s close takes too', async () => {
		const { days, done } = setup();
		await days.hold({} as TransactionContext, '2026-03-31');
		expect(done).toEqual([['turn', OPENING_STOCK_TURN, 'books-month:2026-03', null, false]]);
	});

	it('refuses a start before goods a load says came later, saying how many rows', async () => {
		const { days, done } = setup({ received: [3] });
		await expect(days.refuseMove('2026-04-01', '2025-10-01')).rejects.toMatchObject(
			refusal('books_start_opening_received', { count: 3, from: '2025-10-01' }),
		);
		expect(done).toEqual([['asked', '2025-10-01', '2026-04-01', false]]);
		// No start yet, the same one, and a later one have nothing to ask.
		const quiet = setup({ received: [3] });
		for (const [current, next] of [
			[null, '2025-10-01'],
			['2026-04-01', '2026-04-01'],
			['2026-04-01', '2026-07-01'],
		] as const)
			await expect(quiet.days.refuseMove(current, next)).resolves.toBeUndefined();
		expect(quiet.done).toEqual([]);
	});

	it('saves nothing when a load with such a row was posted after the person was answered', async () => {
		const { days, done, save } = setup({ received: [0, 2] });
		await days.refuseMove('2026-04-01', '2025-10-01');
		await expect(days.moveWith({ from: '2026-04-01', to: '2025-10-01' }, save)).rejects.toMatchObject(
			refusal('books_start_opening_received', { count: 2, from: '2025-10-01' }),
		);
		expect(done.map(([step]) => step)).toEqual(['asked', 'turn', 'asked']);
	});
});
