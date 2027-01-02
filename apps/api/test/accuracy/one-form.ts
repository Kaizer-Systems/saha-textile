import { AuditLogModel } from '@saha-textile/adapters-db-mongo';
import { describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../../scripts/test-support/race.mjs';
import { refusal } from './boot';
import { oneWithItsLine } from './line-with-step';

/** One form: what it opens with, its save with the `n`th value typed, the value as it is stored, and what refuses it. */
export interface Form<Opened> {
	open: () => Promise<Opened>;
	save: (opened: Opened, n: number) => Promise<unknown>;
	now: () => Promise<unknown>;
	value: (n: number) => unknown;
	/** What an older form is refused with. */
	older: string;
	/** What the second of two saves of the same moment is refused with, where that isn't the same. */
	atOnce?: string;
	/** Its line in the edit log; null where the save is one record with none. */
	line: string | null;
}
export const form = <Opened>(one: Form<Opened>) => one as Form<unknown>;

/**
 * Two people have one form open, on the whole API and the replica set: a save goes through only over the copy its form was
 * filled from, one of two of the same moment wins, and it is saved whole with its line.
 */
export function eachKeepsTheFirstSave(FORMS: Record<string, Form<unknown>>): void {
	describe.each(Object.entries(FORMS))('%s', (_name, { open, save, now, value, older, atOnce, line }) => {
		const lines = () => (line ? AuditLogModel.countDocuments({ action: line }) : Promise.resolve(0));
		const added = line ? 1 : 0;

		it('keeps what the first one saved, when the second one saves the form opened before', async () => {
			await save(await open(), 1);
			const [first, second] = [await open(), await open()];
			const had = await lines();
			await save(first, 2);
			expect(await refusal(save(second, 3))).toBe(older);
			expect([await now(), await lines()]).toEqual([value(2), had + added]);
			// Opened again, the second one's goes in.
			await save(await open(), 3);
			expect(await now()).toEqual(value(3));
		});

		it('takes one of two saves of the same moment', async () => {
			for (let round = 0; round < 5; round += 1) {
				const opened = await open();
				const typed = [10 + 2 * round, 11 + 2 * round];
				const had = await lines();
				const saves = await raceAtOnce(2, (index) => save(opened, typed[index] as number));
				const won = saves.filter(({ ok }) => ok);
				expect(won).toHaveLength(1);
				const [refused] = saves.flatMap((one) => (one.ok ? [] : [one.error]));
				expect([older, atOnce]).toContain(await refusal(Promise.reject(refused)));
				expect([await now(), await lines()]).toEqual([value(typed[won[0]?.index ?? 0] as number), had + added]);
			}
		});

		it.skipIf(!line)('is saved whole with its line, or not at all', async () => {
			const opened = await open();
			await oneWithItsLine(line as string, () => save(opened, 4));
			expect(await now()).toEqual(value(4));
		});
	});
}
