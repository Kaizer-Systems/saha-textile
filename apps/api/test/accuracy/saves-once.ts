import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import { ONCE_KEY_HEADER } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { raceAtOnce } from '../../../../scripts/test-support/race.mjs';
import { type Answer, ask, type SignedIn } from './over-http';

/** A save as a page sends it. */
export interface Save {
	url: string;
	body?: unknown;
}

/** One route that adds something, for `savesOnce`. */
export interface OnceRoute {
	/** The route as its controller names it: `POST /admin/suppliers`. `pnpm check:adds-once` finds it here. */
	route: string;
	/** A save that can be made; each call makes ready another one. */
	make(): Save | Promise<Save>;
	/** The same form with something in it changed. Left out where the page has nothing to type. */
	changed?(save: Save): Save;
	/** What the person sent first and was refused, before they corrected it to `save`. */
	refused?(save: Save): Save;
	/** Whether the record has a number, which a changed save is told; the pattern where it may hold no digit. */
	numbered?: true | RegExp;
	/** Fields that say how far the work is at that moment (a message being sent): two answers may differ in them. */
	underWay?: readonly string[];
}

/** Everything the tests ask of: two copies of the API on one database, and who is signed in. */
export interface Copies {
	copies: readonly [NestFastifyApplication, NestFastifyApplication];
	person: SignedIn;
}

/** What tells no more than that something was asked: the other copies' reminders to read again, and a session's last use. */
const APART = ['changeSignals', 'authSessions'];

/** Every document of the database, by collection and id, each as text. */
async function everything(): Promise<Map<string, string>> {
	const kept = new Map<string, string>();
	for (const collection of (await getMongoose().connection.db?.collections()) ?? []) {
		if (APART.includes(collection.collectionName)) continue;
		for await (const doc of collection.find({}))
			kept.set(`${collection.collectionName}:${String(doc._id)}`, JSON.stringify(doc));
	}
	return kept;
}

const changed = (before: Map<string, string>, after: Map<string, string>): string[] =>
	[...new Set([...before.keys(), ...after.keys()])].filter((id) => before.get(id) !== after.get(id)).sort();

/** How many documents each collection gained. */
function gained(before: Map<string, string>, after: Map<string, string>): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const id of after.keys()) {
		const collection = id.slice(0, id.indexOf(':'));
		// A turn is no record: one row for each name, written the first time a step takes it (a month of attendance).
		if (collection === 'cashTurns') continue;
		if (!before.has(id)) counts[collection] = (counts[collection] ?? 0) + 1;
	}
	return counts;
}

/** What an answer says: a field it leaves out, or answers with null, says nothing. */
const saidIn = (answer: unknown): unknown =>
	JSON.parse(JSON.stringify(answer, (_field, value: unknown) => (value === null ? undefined : value)));

/**
 * The second answer is the record read as it is now, and a read may say more than the save did (a bill's place in the
 * books). It never says less, and never anything else.
 */
const saysTheSame = (second: Answer, first: Answer): void => {
	expect(second.status).toBe(first.status);
	expect(second.refusal).toBeNull();
	expect(second.body).toMatchObject(saidIn(first.body) as object);
};

const without = (answer: Answer, fields: readonly string[]): Answer => ({
	...answer,
	body: Object.fromEntries(Object.entries(answer.body as object).filter(([field]) => !fields.includes(field))),
});

/** Of two answers to one save, the one that says less first. */
const lessFirst = (answers: readonly Answer[]): Answer[] => [...answers].sort((one, other) => size(one) - size(other));
const size = (answer: Answer): number => JSON.stringify(saidIn(answer)).length;

/** A form's once-only key, as its header carries it. */
export const formKey = (): Record<string, string> => ({ [ONCE_KEY_HEADER]: `"${randomUUID()}"` });

/**
 * Every route that adds something adds it once, on two copies of the whole API over one database: a form sent twice at
 * the same moment, sent again after its answer got lost, sent again with something changed, and sent without a key. A
 * second try changes not one document, and is answered as the first was.
 */
export function savesOnce(on: () => Copies, routes: readonly OnceRoute[]): void {
	describe.each(routes)('$route', ({ route, make, changed: change, refused, numbered, underWay = [] }) => {
		const method = route.startsWith('PUT ') ? 'PUT' : 'POST';
		const send = (copy: 0 | 1, save: Save, headers: Record<string, string>) =>
			ask(on().copies[copy], on().person, { ...save, method, headers });

		it('adds one record for a form sent to two copies at the same moment, and answers both with it', async () => {
			// What one save of this kind writes: the first of all may begin a series as well, so it is not counted.
			expect((await send(0, await make(), formKey())).refusal).toBeNull();
			const alone = await make();
			const before = await everything();
			const one = await send(0, alone, formKey());
			expect(one.refusal).toBeNull();
			const adds = gained(before, await everything());
			const [twice, key] = [await make(), formKey()];
			const start = await everything();
			const both = await raceAtOnce(2, (copy) => send(copy as 0 | 1, twice, key));
			const answers = both.map((run) => (run.ok ? run.value : Promise.reject(run.error as Error)));
			const [first, second] = lessFirst(await Promise.all(answers)) as [Answer, Answer];
			expect(first).toMatchObject({ status: one.status, refusal: null });
			saysTheSame(second, underWay.length ? without(first, underWay) : first);
			expect(gained(start, await everything())).toEqual(adds);
		});

		it('adds nothing when the form is sent again after its answer got lost', async () => {
			const [save, key] = [await make(), formKey()];
			const first = await send(0, save, key);
			expect(first.refusal).toBeNull();
			const saved = await everything();
			for (const copy of [1, 0] as const) saysTheSame(await send(copy, save, key), first);
			expect(changed(saved, await everything())).toEqual([]);
		});

		it('refuses a save without a key, and adds nothing', async () => {
			const save = await make();
			const before = await everything();
			expect(await send(0, save, {})).toMatchObject({ status: 400, refusal: { code: 'once_key_missing' } });
			expect(changed(before, await everything())).toEqual([]);
		});

		if (change)
			it('says what stands when the form was changed after its answer got lost, and adds nothing', async () => {
				const [save, key] = [await make(), formKey()];
				expect((await send(0, save, key)).refusal).toBeNull();
				const saved = await everything();
				const refusal = numbered
					? {
							code: 'once_saved_already',
							params: { number: expect.stringMatching(numbered === true ? /\d/ : numbered) as string },
						}
					: { code: 'once_saved_already_unnumbered' };
				for (const copy of [1, 0] as const)
					expect(await send(copy, change(save), key)).toMatchObject({ status: 422, refusal });
				expect(changed(saved, await everything())).toEqual([]);
			});

		if (refused)
			it('saves the form once it is corrected, with the key it was refused with', async () => {
				const [save, key] = [await make(), formKey()];
				const before = await everything();
				const answer = await send(0, refused(save), key);
				expect(answer.status).toBeGreaterThanOrEqual(400);
				expect(String(answer.refusal?.code)).not.toMatch(/^once_/);
				expect(changed(before, await everything())).toEqual([]);
				const good = await send(1, save, key);
				expect(good.refusal).toBeNull();
				saysTheSame(await send(0, save, key), good);
			});
	});
}
