import { describe, expect, it, vi } from 'vitest';

import { savedUnlessMoved } from '../src/infra/saved-unless-moved';

/** What is judged outside a transaction is saved in the turns it rests on, or judged again on what others saved. */
const bench = (counts: Record<string, number>) => {
	const taken: string[][] = [];
	const turns = {
		turnsTaken: async (name: string) => counts[name] ?? 0,
		takeTurns: async (names: readonly string[]) => {
			taken.push([...names]);
			for (const name of names) counts[name] = (counts[name] ?? 0) + 1;
		},
	};
	const transactions = {
		withTransaction: <T>(work: (context: never) => Promise<T>) => work({ session: 'tx' } as never),
	};
	return { turns, transactions, taken };
};

describe('saving what was judged outside a transaction', () => {
	it('saves once, in the turns of everything it rests on', async () => {
		const { turns, transactions, taken } = bench({ a: 3 });
		const save = vi.fn(async (_context: unknown) => 'done');
		expect(await savedUnlessMoved(turns, transactions, ['a', 'b'], async () => save)).toEqual({ saved: 'done' });
		expect([save.mock.calls, taken]).toEqual([[[{ session: 'tx' }]], [['a', 'b']]]);
	});

	it('reads a turn named twice the same way both times: books from 1 July name June as their eve and as a month', async () => {
		const counts: Record<string, number> = { june: 4 };
		const { turns, transactions } = bench(counts);
		const work = vi.fn(async () => async () => 'done');
		expect(await savedUnlessMoved(turns, transactions, ['june', 'june', 'july'], work)).toEqual({ saved: 'done' });
		expect(work).toHaveBeenCalledTimes(1);
		work.mockImplementationOnce(async () => {
			counts['june'] = (counts['june'] ?? 0) + 1;
			return async () => 'done';
		});
		expect(await savedUnlessMoved(turns, transactions, ['june', 'june', 'july'], work)).toEqual({ saved: 'done' });
		expect(work).toHaveBeenCalledTimes(3);
	});

	it('takes the turns before the save, or after it when others needn’t wait for a long one', async () => {
		const { turns, transactions } = bench({});
		const order: string[] = [];
		const takeTurns = async () => void order.push('turns');
		const work = async () => async () => order.push('save');
		await savedUnlessMoved({ ...turns, takeTurns }, transactions, ['a'], work);
		await savedUnlessMoved({ ...turns, takeTurns }, transactions, ['a'], work, 'last');
		expect(order).toEqual(['turns', 'save', 'save', 'turns']);
	});

	it('judges again when one of them was taken meanwhile, and gives up after three times with nothing saved', async () => {
		const counts: Record<string, number> = {};
		const { turns, transactions, taken } = bench(counts);
		const save = vi.fn(async () => 'done');
		const work = vi.fn(async () => {
			counts['b'] = work.mock.calls.length < 3 ? work.mock.calls.length : (counts['b'] ?? 0);
			return save;
		});
		expect(await savedUnlessMoved(turns, transactions, ['a', 'b'], work)).toEqual({ saved: 'done' });
		expect([work.mock.calls.length, save.mock.calls.length, taken]).toEqual([3, 1, [['a', 'b']]]);

		const always = vi.fn(async () => {
			counts['a'] = (counts['a'] ?? 0) + 1;
			return save;
		});
		expect(await savedUnlessMoved(turns, transactions, ['a', 'b'], always)).toBeNull();
		expect([always.mock.calls.length, save.mock.calls.length, taken.length]).toEqual([3, 1, 1]);
	});
});
