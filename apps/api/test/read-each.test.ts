import { describe, expect, it } from 'vitest';

import { readEach } from '../src/infra/read-each';

/** The most reads under way at once while three rows are read, and what was found. */
async function reading(inStep: boolean): Promise<{ most: number; found: number[] }> {
	let [now, most] = [0, 0];
	const found = await readEach(
		[1, 2, 3],
		async (row) => {
			now += 1;
			most = Math.max(most, now);
			await new Promise((done) => setTimeout(done, 4 - row));
			now -= 1;
			return row * 10;
		},
		inStep,
	);
	return { most, found };
}

describe('something read for each row', () => {
	it('is read side by side, and one after the other inside a step, in the order of the rows', async () => {
		expect(await reading(false)).toEqual({ most: 3, found: [10, 20, 30] });
		expect(await reading(true)).toEqual({ most: 1, found: [10, 20, 30] });
	});
});
