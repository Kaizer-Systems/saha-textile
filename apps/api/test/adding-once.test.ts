import { OnceKeyBusyError } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { addingEachOnce, addingOnce, onceId, type PendingSave } from '../src/common/once/adding-once';
import { runWithRequest } from '../src/common/request-context';
import { OnceKeysInMemory } from './once-keys-in-memory';

/** The step that adds a record once: the form's key and the record are saved together or not at all. */

const of = { person: 'adm_1', route: 'POST /suppliers', key: '0b0f7a52-9d5c-4d2b-8f0e-6f0f3a1c2d4e' };

/** One API copy handling a request that carries a once-only key; `database` is what the copies share. */
function requestOn(database: OnceKeysInMemory, over: Partial<PendingSave> = {}) {
	const pendingSave: PendingSave = {
		kind: 'supplier',
		of,
		contents: 'a1b2',
		keys: database,
		open: false,
		done: false,
		...over,
	};
	const within = <T>(work: () => T): T => runWithRequest({ id: 'req_1', pendingSave } as never, work);
	return { pendingSave, within };
}

afterEach(() => vi.useRealTimers());

describe('addingOnce', () => {
	it('writes the key first, then the record, then what was added, all in one step', async () => {
		const database = new OnceKeysInMemory();
		const { pendingSave, within } = requestOn(database);
		const order: string[] = [];
		const [keep, made] = [vi.spyOn(database, 'keep'), vi.spyOn(database, 'made')];
		keep.mockImplementationOnce(async (...sent) => {
			order.push('key');
			keep.mockRestore();
			await database.keep(...sent);
		});
		const work = vi.fn(async () => {
			order.push('record');
			expect(pendingSave).toMatchObject({ open: true, done: false });
			// Not to be seen by anyone before the step has ended.
			expect(await database.find(of)).toBeNull();
			return { id: 'sup_1', number: 'SUP-0001', gstin: 'never kept' };
		});
		const record = await within(() => addingOnce(database, 'supplier', work, (supplier) => supplier));
		expect(record).toMatchObject({ id: 'sup_1' });
		expect(order).toEqual(['key', 'record']);
		expect(database.steps).toBe(1);
		expect(made).toHaveBeenCalledOnce();
		expect(await database.find(of)).toEqual({
			...of,
			contents: 'a1b2',
			savedAt: expect.stringMatching(/^\d{4}-.*Z$/),
			added: [{ id: 'sup_1', number: 'SUP-0001' }],
		});
		expect(pendingSave).toMatchObject({ open: false, done: true });
	});

	it('notes several records, and a part of one without a number', async () => {
		const database = new OnceKeysInMemory();
		await requestOn(database).within(() =>
			addingOnce(
				database,
				'supplier',
				async () => [{ id: 'a', number: 'A-1' }, { id: 'b' }, { id: 'c', number: null }],
				(all) => all,
			),
		);
		expect((await database.find(of))?.added).toEqual([
			{ id: 'a', number: 'A-1' },
			{ id: 'b', number: null },
			{ id: 'c', number: null },
		]);
	});

	it('is a plain step outside a request, without a key, and for another kind of record', async () => {
		const database = new OnceKeysInMemory();
		const add = () =>
			addingOnce(
				database,
				'supplier',
				async () => ({ id: 'sup_1' }),
				(supplier) => supplier,
			);
		await add();
		await runWithRequest({ id: 'req_1' } as never, add);
		await requestOn(database, { kind: 'product' }).within(add);
		expect(database.steps).toBe(3);
		expect(database.rows.size).toBe(0);
	});

	it('takes a step of the same kind inside it as part of it', async () => {
		const database = new OnceKeysInMemory();
		const keep = vi.spyOn(database, 'keep');
		const inner = () =>
			addingOnce(
				database,
				'supplier',
				async () => ({ id: 'inner' }),
				(made) => made,
			);
		await requestOn(database).within(() =>
			addingOnce(
				database,
				'supplier',
				async () => ({ id: (await inner()).id }),
				(made) => made,
			),
		);
		expect(keep).toHaveBeenCalledOnce();
		expect((await database.find(of))?.added).toEqual([{ id: 'inner', number: null }]);
	});

	it('leaves no key behind when the record is refused, so the corrected form is saved by the same key', async () => {
		const database = new OnceKeysInMemory();
		const { pendingSave, within } = requestOn(database);
		const add = (work: () => Promise<{ id: string }>) =>
			within(() => addingOnce(database, 'supplier', work, (made) => made));
		await expect(add(() => Promise.reject(new Error('gstin_taken')))).rejects.toThrow('gstin_taken');
		expect(pendingSave).toMatchObject({ open: false, done: false });
		expect(database.rows.size).toBe(0);
		await add(async () => ({ id: 'sup_1' }));
		expect(database.rows.size).toBe(1);
	});

	it('refuses a second step of its own request, which would never be saved', async () => {
		const database = new OnceKeysInMemory();
		const add = () =>
			addingOnce(
				database,
				'supplier',
				async () => ({ id: 'sup_1' }),
				(made) => made,
			);
		await requestOn(database).within(async () => {
			await add();
			await expect(add()).rejects.toThrow('Two separate steps add a supplier in one request');
		});
	});

	it('waits for the same save at work in another request, and goes on when that one fails', async () => {
		vi.useFakeTimers();
		const database = new OnceKeysInMemory();
		let stop = (_reason: Error) => {};
		const first = requestOn(database).within(() =>
			addingOnce(
				database,
				'supplier',
				() => new Promise<{ id: string }>((_done, fails) => (stop = fails)),
				(made) => made,
			),
		);
		first.catch(() => undefined);
		await vi.advanceTimersByTimeAsync(0);
		const work = vi.fn(async () => ({ id: 'sup_2' }));
		const second = requestOn(database).within(() => addingOnce(database, 'supplier', work, (made) => made));
		await vi.advanceTimersByTimeAsync(5_000);
		expect(work).not.toHaveBeenCalled();
		stop(new Error('the line is refused'));
		await expect(first).rejects.toThrow('the line is refused');
		await vi.advanceTimersByTimeAsync(100);
		expect(await second).toEqual({ id: 'sup_2' });
		expect(work).toHaveBeenCalledOnce();
	});

	it('waits ten seconds and no longer', async () => {
		vi.useFakeTimers();
		const database = new OnceKeysInMemory();
		void requestOn(database).within(() =>
			addingOnce(
				database,
				'supplier',
				() => new Promise<{ id: string }>(() => undefined),
				(made) => made,
			),
		);
		await vi.advanceTimersByTimeAsync(0);
		const second = requestOn(database).within(() =>
			addingOnce(
				database,
				'supplier',
				async () => ({ id: 'sup_2' }),
				(made) => made,
			),
		);
		const answered = vi.fn();
		second.catch(answered);
		await vi.advanceTimersByTimeAsync(9_900);
		expect(answered).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(200);
		await expect(second).rejects.toBeInstanceOf(OnceKeyBusyError);
	});

	it('is the work alone in a service made by hand, which has no database steps', async () => {
		const add = () =>
			addingOnce(
				null,
				'supplier',
				async (context) => ({ id: 'sup_1', context }),
				(supplier) => supplier,
			);
		expect(await add()).toEqual({ id: 'sup_1', context: {} });
	});
});

describe('onceId', () => {
	it('is the same for the same save, in whichever request, and another for anything else', () => {
		const database = new OnceKeysInMemory();
		const idOf = (over: Partial<PendingSave> = {}) => requestOn(database, over).within(() => onceId('supplier'));
		const id = idOf();
		expect(id).toMatch(/^[0-9a-f]{32}$/);
		expect(idOf()).toBe(id);
		const others = [
			idOf({ contents: 'c3d4' }),
			idOf({ of: { ...of, person: 'adm_2' } }),
			idOf({ of: { ...of, route: 'POST /customers' } }),
			idOf({ of: { ...of, key: 'another' } }),
			// Of another kind than the request adds, or outside a request: new each time.
			idOf({ kind: 'customer' }),
			idOf({ kind: 'customer' }),
			onceId('supplier'),
		];
		expect(new Set([id, ...others]).size).toBe(8);
	});
});

describe('addingEachOnce', () => {
	/** Copies of products, one step each; `made` counts how often each was really made. */
	function copies(database: OnceKeysInMemory | null, over: Partial<PendingSave> = {}) {
		const made: string[] = [];
		const { within } = requestOn(database ?? new OnceKeysInMemory(), { kind: 'product', ...over });
		const make = vi.fn(async (product: string) => {
			made.push(product);
			return { id: `copy of ${product}`, sku: `${product}-COPY` };
		});
		const again = vi.fn(async (id: string) => ({ id, sku: 'as it is now' }));
		const copy = (product: string) =>
			within(() =>
				addingEachOnce(
					database,
					'product',
					{ name: product },
					() => make(product),
					({ id, sku }) => ({ id, number: sku }),
					again,
				),
			);
		return { made, make, again, copy };
	}

	it('keeps each under its own name, and finds each again without the ones that failed', async () => {
		const database = new OnceKeysInMemory();
		const { copy, make, made, again } = copies(database);
		await copy('SILK');
		make.mockRejectedValueOnce(new Error('no free code'));
		await expect(copy('COTTON')).rejects.toThrow('no free code');
		// The same form, sent again: the first is found, the second is made now.
		expect(await copy('SILK')).toEqual({ id: 'copy of SILK', sku: 'as it is now' });
		expect(await copy('COTTON')).toEqual({ id: 'copy of COTTON', sku: 'COTTON-COPY' });
		expect(made).toEqual(['SILK', 'COTTON']);
		expect(again).toHaveBeenCalledExactlyOnceWith('copy of SILK');
		expect([...database.rows.values()].map(({ key, added }) => [key, added])).toEqual([
			[`${of.key}/SILK`, [{ id: 'copy of SILK', number: 'SILK-COPY' }]],
			[`${of.key}/COTTON`, [{ id: 'copy of COTTON', number: 'COTTON-COPY' }]],
		]);
	});

	it('finds the one that another request made while this one was at it', async () => {
		const database = new OnceKeysInMemory();
		const [here, there] = [copies(database), copies(database)];
		here.make.mockImplementationOnce(async () => {
			// The other copy's step ended first; the database then refuses this one.
			database.rows.set('ended first', {
				...of,
				key: `${of.key}/SILK`,
				contents: '',
				savedAt: '',
				added: [{ id: 'theirs', number: null }],
			});
			vi.spyOn(database, 'find').mockResolvedValueOnce([...database.rows.values()][0] ?? null);
			throw new Error('that code is taken');
		});
		expect(await here.copy('SILK')).toEqual({ id: 'theirs', sku: 'as it is now' });
		expect(there.made).toEqual([]);
	});

	it('prepares a save only while it isn’t done, and tells one that was changed in between', async () => {
		const database = new OnceKeysInMemory();
		const { within } = requestOn(database, { kind: 'salaryRevision' });
		const prepare = vi.fn(async () => 'worked out');
		const raise = (percent: number) =>
			within(() =>
				addingEachOnce(
					database,
					'salaryRevision',
					{ name: 'emp_priya', contents: { percent } },
					async (_context, ready: string) => ({ id: 'emp_priya', ready, percent }),
					({ id }) => ({ id }),
					async (id) => ({ id, ready: 'as it is now', percent }),
					prepare,
				),
			);
		expect(await raise(5)).toEqual({ id: 'emp_priya', ready: 'worked out', percent: 5 });
		prepare.mockRejectedValue(new Error('not after the last one'));
		expect(await raise(5)).toMatchObject({ ready: 'as it is now' });
		expect(prepare).toHaveBeenCalledTimes(1);
		await expect(raise(8)).rejects.toMatchObject({
			status: 422,
			response: { issues: [{ code: 'once_saved_already_unnumbered' }] },
		});
		// Refused before its step, and nobody else had saved it: the refusal is said as it is.
		database.rows.clear();
		await expect(raise(8)).rejects.toThrow('not after the last one');
	});

	it('is a plain step for another kind of record, and the work alone without database steps', async () => {
		const database = new OnceKeysInMemory();
		await copies(database, { kind: 'supplier' }).copy('SILK');
		expect([database.steps, database.rows.size]).toEqual([1, 0]);
		expect(await copies(null, { kind: 'supplier' }).copy('SILK')).toMatchObject({ sku: 'SILK-COPY' });
	});
});
