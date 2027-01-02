import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readSnapshotFile, writeSnapshotFile } from '../src/sandbox/sandbox-snapshot-file';

const h = vi.hoisted(() => ({
	connect: vi.fn(async () => undefined),
	disconnect: vi.fn(async () => undefined),
	exportCollections: vi.fn(),
	restore: vi.fn(),
}));

vi.mock('@saha-textile/adapters-db-mongo', () => ({
	connectMongo: h.connect,
	disconnectMongo: h.disconnect,
	MongoSandboxStore: class {
		exportCollections = h.exportCollections;
		restore = h.restore;
		databaseName = () => 'saha_textile_sandbox';
	},
}));

const heldArgv = process.argv;
let out = '';
let err = '';

const run = async (argv: string[]) => {
	out = '';
	err = '';
	vi.resetModules();
	process.argv = ['node', 'sandbox-data.js', ...argv];
	await import('../src/sandbox-data.js');
	// The tool writes one line, to stdout or stderr, once its file work is done.
	await vi.waitFor(() => expect(`${out}${err}`).toContain('\n'));
	return { out, err, code: process.exitCode };
};

const snapshot = {
	database: 'saha_textile_sandbox',
	takenAt: '2026-12-02T00:00:00.000Z',
	collections: { customers: [{ _id: 'cus_1', passwordHash: 'x' }, { _id: 'cus_2' }], orders: [] },
};

beforeEach(() => {
	out = '';
	err = '';
	vi.spyOn(process.stdout, 'write').mockImplementation(((text: string) => ((out += text), true)) as never);
	vi.spyOn(process.stderr, 'write').mockImplementation(((text: string) => ((err += text), true)) as never);
	h.exportCollections.mockResolvedValue(snapshot);
	h.restore.mockResolvedValue({ collections: 2, documents: 2 });
});

afterEach(() => {
	process.argv = heldArgv;
	process.exitCode = undefined;
	vi.restoreAllMocks();
});

describe('the sandbox data tool', () => {
	it('saves the sandbox as the demo copy, leaving sessions and the outbox out', async () => {
		const file = join(await mkdtemp(join(tmpdir(), 'sandbox-data-')), 'demo.json.gz');
		const result = await run(['snapshot', '--output', file]);
		expect(result.out).toContain('Saved 2 documents in 2 collections of saha_textile_sandbox');
		expect(h.exportCollections).toHaveBeenCalledWith({
			exclude: ['authSessions', 'authRateLimits', 'sandboxOutbox', 'searchOutbox', 'searchRequestLists'],
		});
		expect(await readSnapshotFile(file)).toEqual(snapshot);
		expect(h.disconnect).toHaveBeenCalled();
	});

	it('puts a saved copy back', async () => {
		const file = join(await mkdtemp(join(tmpdir(), 'sandbox-data-')), 'demo.json');
		await writeSnapshotFile(file, snapshot);
		const result = await run(['restore', '--input', file]);
		expect(result.out).toContain('Put back 2 documents in 2 collections of saha_textile_sandbox');
		expect(h.restore).toHaveBeenCalledWith(snapshot);
	});

	it('writes a few readable sample rows per collection, secrets hidden (catalogue C6)', async () => {
		const folder = await mkdtemp(join(tmpdir(), 'sandbox-data-'));
		await run(['samples', '--output', join(folder, 'samples.json')]);
		expect(h.exportCollections).toHaveBeenLastCalledWith(
			expect.objectContaining({ perCollection: 3, relaxed: true }),
		);
		const written = JSON.parse(await readFile(join(folder, 'samples.json'), 'utf8')) as typeof snapshot;
		expect(written.collections.customers[0]).toEqual({ _id: 'cus_1', passwordHash: '[hidden]' });
		const result = await run(['samples', '--output', join(folder, 'two.json'), '--per-collection', '2']);
		expect(result.out).toContain('Wrote up to 2 sample documents for each of 2 collections');
	});

	it.each([
		[['samples', '--output', 'x.json', '--per-collection', '0'], '--per-collection must be 1 or more.'],
		[['snapshot'], '--output is required.'],
		[['nothing'], 'Say snapshot, restore or samples.'],
	])('refuses %j', async (argv, message) => {
		const result = await run(argv);
		expect(result.err).toContain(message);
		expect(result.code).toBe(1);
	});

	it('reports a failure that is not an Error', async () => {
		h.connect.mockRejectedValueOnce('no database');
		const result = await run(['snapshot', '--output', 'x.json']);
		expect(result.err).toContain('no database');
	});
});
