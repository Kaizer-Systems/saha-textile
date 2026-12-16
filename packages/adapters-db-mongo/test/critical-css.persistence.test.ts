import { createHash, randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { CRITICAL_CSS_KEEP_SECONDS, CriticalCssModel } from '../src/models/critical-css.model';
import { MongoCriticalCssStore } from '../src/repositories/critical-css.repository';
import { hasMongoEnv, insertRaw } from './mongo-test-env';

const store = new MongoCriticalCssStore();
const body = (text: string) => new TextEncoder().encode(text);
const exec = <T>(value: T) => ({ lean: () => ({ exec: async () => value }), exec: async () => value });

afterEach(() => vi.restoreAllMocks());

describe('the critical CSS store when another copy keeps changing the row (no database)', () => {
	const row = { _id: 'x', key: 'k', samples: [Buffer.from('a')], allShape: ['div'], cssSamples: 1, version: 3 };

	it('gives up after a few tries and answers what it read, sample not added', async () => {
		vi.spyOn(CriticalCssModel, 'findById').mockReturnValue(exec(row) as never);
		const update = vi.spyOn(CriticalCssModel, 'updateOne').mockReturnValue(exec({ matchedCount: 0 }) as never);
		await expect(
			store.addSample({ id: 'x', key: 'k', shape: ['span'], body: body('b'), maxSamples: 16 }),
		).resolves.toEqual({ added: false, samples: 1, cssSamples: 1 });
		expect(update).toHaveBeenCalledTimes(5);
	});

	it('passes on a failure that is not a lost race when it makes a row', async () => {
		vi.spyOn(CriticalCssModel, 'findById').mockReturnValue(exec(null) as never);
		vi.spyOn(CriticalCssModel, 'create').mockRejectedValue(new Error('disk full'));
		await expect(
			store.addSample({ id: 'x', key: 'k', shape: ['div'], body: body('a'), maxSamples: 16 }),
		).rejects.toThrow('disk full');
	});

	it('tries again after losing the race to make the row, then counts what the winner made', async () => {
		const found = vi
			.spyOn(CriticalCssModel, 'findById')
			.mockReturnValueOnce(exec(null) as never)
			.mockReturnValue(exec({ _id: 'x', key: 'k', version: 1 }) as never);
		vi.spyOn(CriticalCssModel, 'create').mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));
		vi.spyOn(CriticalCssModel, 'updateOne').mockReturnValue(exec({ matchedCount: 1 }) as never);
		// A row made with nothing in it (as by an older copy): every field read as empty.
		await expect(
			store.addSample({ id: 'x', key: 'k', shape: ['div'], body: body('a'), maxSamples: 16 }),
		).resolves.toEqual({ added: true, samples: 1, cssSamples: 0 });
		expect(found).toHaveBeenCalledTimes(2);
	});

	it('reads a sample kept as a Buffer as well as one read back as BSON binary', async () => {
		vi.spyOn(CriticalCssModel, 'findById').mockReturnValue(
			exec({ _id: 'x', key: 'k', samples: [Buffer.from('a'), { buffer: new Uint8Array([98]) }] }) as never,
		);
		const record = await store.read('x');
		expect(record?.samples.map((sample) => new TextDecoder().decode(sample))).toEqual(['a', 'b']);
	});

	it('answers counts of nothing when it gives up on a row it never saw', async () => {
		vi.spyOn(CriticalCssModel, 'findById').mockReturnValue(exec(null) as never);
		vi.spyOn(CriticalCssModel, 'create').mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));
		await expect(
			store.addSample({ id: 'x', key: 'k', shape: ['div'], body: body('a'), maxSamples: 16 }),
		).resolves.toEqual({ added: false, samples: 0, cssSamples: 0 });
	});
});

describe.skipIf(!hasMongoEnv())('the critical CSS store (integration)', () => {
	const suffix = randomUUID();
	const id = (what: string) => createHash('sha256').update(`${what}-${suffix}`).digest('hex');
	const made: string[] = [];
	const fresh = (what: string) => {
		const value = id(what);
		made.push(value);
		return value;
	};

	beforeAll(async () => {
		await connectMongo();
		await CriticalCssModel.createIndexes();
	});

	afterAll(async () => {
		await CriticalCssModel.deleteMany({ _id: { $in: made } });
		await disconnectMongo();
	});

	it('expires a row nobody wrote for a month', async () => {
		const indexes = await CriticalCssModel.collection.indexes();
		expect(indexes.find((index) => index.key['updatedAt'] === 1)?.expireAfterSeconds).toBe(
			CRITICAL_CSS_KEEP_SECONDS,
		);
	});

	it('makes the row with its first sample, adds samples with something new, and takes none it already covers', async () => {
		const answer = fresh('grow');
		expect(await store.read(answer)).toBeNull();
		const first = await store.addSample({
			id: answer,
			key: 'k1',
			shape: ['div', '.a'],
			body: body('one'),
			maxSamples: 3,
		});
		expect(first).toEqual({ added: true, samples: 1, cssSamples: 0 });
		const covered = await store.addSample({
			id: answer,
			key: 'k1',
			shape: ['.a'],
			body: body('again'),
			maxSamples: 3,
		});
		expect(covered).toEqual({ added: false, samples: 1, cssSamples: 0 });
		const second = await store.addSample({
			id: answer,
			key: 'k1',
			shape: ['.b'],
			body: body('two'),
			maxSamples: 3,
		});
		expect(second).toEqual({ added: true, samples: 2, cssSamples: 0 });
		const record = await store.read(answer);
		expect(record?.key).toBe('k1');
		expect(record?.samples.map((sample) => new TextDecoder().decode(sample))).toEqual(['one', 'two']);
		expect([...(record?.allShape ?? [])].sort()).toEqual(['.a', '.b', 'div']);
		expect([record?.css, record?.answerShape, record?.cssSamples]).toEqual(['', [], 0]);
	});

	it('takes no sample beyond its most, and lets two copies adding at once both land', async () => {
		const answer = fresh('full');
		await Promise.all(
			['.a', '.b', '.c'].map((part) =>
				store.addSample({ id: answer, key: 'k', shape: [part], body: body(part), maxSamples: 3 }),
			),
		);
		expect((await store.read(answer))?.samples).toHaveLength(3);
		expect(await store.addSample({ id: answer, key: 'k', shape: ['.d'], body: body('d'), maxSamples: 3 })).toEqual({
			added: false,
			samples: 3,
			cssSamples: 0,
		});
	});

	it('keeps an answer only when it comes from more samples than the one stored', async () => {
		const answer = fresh('answer');
		await store.addSample({ id: answer, key: 'k', shape: ['div'], body: body('one'), maxSamples: 16 });
		expect(await store.saveAnswer({ id: answer, css: 'div{}', shape: ['div'], from: 1 })).toBe(true);
		expect(await store.saveAnswer({ id: answer, css: 'stale{}', shape: [], from: 1 })).toBe(false);
		expect(await store.saveAnswer({ id: fresh('none'), css: 'x{}', shape: [], from: 1 })).toBe(false);
		const record = await store.read(answer);
		expect([record?.css, record?.answerShape, record?.cssSamples]).toEqual(['div{}', ['div'], 1]);
	});

	it('reads a row an older copy wrote with fields missing', async () => {
		const answer = fresh('raw');
		await insertRaw(CriticalCssModel, { _id: answer, key: 'k', updatedAt: new Date() });
		expect(await store.read(answer)).toEqual({
			id: answer,
			key: 'k',
			css: '',
			answerShape: [],
			cssSamples: 0,
			samples: [],
			allShape: [],
		});
	});
});
