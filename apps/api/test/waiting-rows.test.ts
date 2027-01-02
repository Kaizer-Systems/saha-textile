import { PhotoBusy } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { rowIsStuck, rowsGoWithTheirJobs } from '../src/worker/waiting-rows';

const ROW = { id: 'media_job:purge:1', request: 'one' };
const PURGE = { type: 'purge', urls: ['https://cdn.test/a.pdf'] } as const;
const FIVE_MINUTES = 5 * 60_000;

/** The worker's side of a job that was written down with the save it follows. */
describe('the row of a job, in the worker', () => {
	const made = (run: () => Promise<unknown>, more: object = {}) => {
		const rows = {
			remove: vi.fn(async () => undefined),
			lookAgain: vi.fn(async () => undefined),
			stuck: vi.fn(async () => undefined),
			...more,
		};
		const warn = vi.fn();
		const handlers = rowsGoWithTheirJobs({ purge: run } as never, rows as never, warn);
		return { rows, warn, purge: handlers.purge };
	};

	it('goes once the work is done, and the answer is the work’s own', async () => {
		const run = vi.fn(async () => undefined);
		const { rows, purge } = made(run);
		await purge({ ...PURGE, urls: [...PURGE.urls], waits: ROW });
		expect(run).toHaveBeenCalledOnce();
		expect(rows.remove).toHaveBeenCalledExactlyOnceWith(ROW.id, ROW.request);
		expect(rows.lookAgain).not.toHaveBeenCalled();
	});

	it('is none of its business on a job that follows no save', async () => {
		const { rows, purge } = made(async () => 'purged');
		expect(await purge({ ...PURGE, urls: [] })).toBe('purged');
		expect(rows.remove).not.toHaveBeenCalled();
	});

	it('stays while the work fails and is tried again', async () => {
		const { rows, purge } = made(async () => Promise.reject(new Error('the CDN is away')));
		await expect(purge({ ...PURGE, urls: [], waits: ROW })).rejects.toThrow('the CDN is away');
		expect([rows.remove, rows.lookAgain, rows.stuck].flatMap((one) => one.mock.calls)).toEqual([]);
	});

	it('stays while another run has the photo', async () => {
		const { rows, purge } = made(async () => ({ status: 'not_claimed' }));
		await purge({ ...PURGE, urls: [], waits: ROW });
		expect([rows.remove, rows.lookAgain].flatMap((one) => one.mock.calls)).toEqual([]);
	});

	it.each([
		['files wait for a photo that is being made', async () => ({ deleted: 1, waiting: 2 })],
		['a new name waits for another run', async () => Promise.reject(new PhotoBusy('med_1'))],
	])('is looked at again in five minutes when %s', async (_what, run) => {
		const { rows, purge } = made(run);
		await purge({ ...PURGE, urls: [], waits: ROW });
		expect(rows.lookAgain).toHaveBeenCalledExactlyOnceWith(ROW, FIVE_MINUTES);
		expect(rows.remove).not.toHaveBeenCalled();
	});

	it('fails no work that is done because its row can’t be taken off', async () => {
		const away = { remove: async () => Promise.reject(new Error('no answer')) };
		const { warn, purge } = made(async () => 'purged', away);
		expect(await purge({ ...PURGE, urls: [], waits: ROW })).toBe('purged');
		expect(warn).toHaveBeenCalledExactlyOnceWith('media_job:purge:1 is looked at again: Error: no answer');
	});

	it('says after the last try that it is stuck and why, without an address in it, and is tried again a day later', async () => {
		const { rows } = made(async () => undefined);
		const failed = new Error(`refused for asha@example.com ${'x'.repeat(400)}`);
		await rowIsStuck(rows as never, { ...PURGE, urls: [], waits: ROW }, failed);
		const [row, reason, ms] = rows.stuck.mock.calls[0] as unknown as [typeof ROW, string, number];
		expect([row, ms]).toEqual([ROW, 24 * 3_600_000]);
		expect(reason).toMatch(/^refused for a\S*\*\*\*@example\.com x+$/);
		expect(reason).toHaveLength(300);
		await rowIsStuck(rows as never, { type: 'process', assetId: 'med_1' }, failed);
		expect(rows.stuck).toHaveBeenCalledOnce();
	});
});
