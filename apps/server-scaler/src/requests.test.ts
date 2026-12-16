import { describe, expect, it } from 'vitest';

import type { Io } from './io.js';
import { REQUEST_STALE_MS, RequestDesk, requestId } from './requests.js';

export function memoryIo(files: Record<string, string> = {}): Io & { files: Record<string, string> } {
	return {
		files,
		read: async (path) => files[path] ?? null,
		write: async (path, text) => void (files[path] = text),
		append: async (path, text) => void (files[path] = (files[path] ?? '') + text),
		list: async (dir) =>
			Object.keys(files)
				.filter((path) => path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes('/'))
				.map((path) => path.slice(dir.length + 1)),
		remove: async (path) => void delete files[path],
	};
}

describe('requestId', () => {
	it('is time-ordered and a safe file name', () => {
		expect(requestId(1_765_000_000_000, () => 'abcd1234')).toMatch(/^[0-9a-z]{9}abcd1234$/);
		expect(requestId(1) < requestId(2)).toBe(true);
	});
});

describe('RequestDesk', () => {
	it('writes each request as one file, says what waits, and takes in the outcomes', async () => {
		const io = memoryIo();
		let now = 1_000_000;
		let next = 0;
		const desk = new RequestDesk(
			io,
			{ requests: '/r', results: '/h' },
			() => now,
			() => `req000000000${(next += 1)}`,
		);
		const sent = await desk.send({ word: 'scale', part: 'shop', copies: 3, why: 'p95 over its line' });
		expect(JSON.parse(io.files['/r/req0000000001.json'] as string)).toEqual({
			...sent,
			at: new Date(now).toISOString(),
		});
		expect(desk.waiting((request) => request.word === 'scale' && request.part === 'shop')).toBe(true);
		expect(await desk.collect()).toEqual([]);
		io.files['/h/req0000000001.json'] = 'not json';
		expect(await desk.collect()).toEqual([]);
		io.files['/h/req0000000001.json'] = JSON.stringify({
			id: 'req0000000001',
			at: 't',
			outcome: 'done',
			detail: '',
		});
		expect(await desk.collect()).toEqual([
			{ request: sent, result: { id: 'req0000000001', at: 't', outcome: 'done', detail: '' } },
		]);
		expect(desk.waiting(() => true)).toBe(false);
		now += 1;
		await desk.send({ word: 'traffic', copy: 'saha-textile-api-2', direction: 'out', why: '3 failed checks' });
		now += REQUEST_STALE_MS + 1;
		expect((await desk.collect())[0]?.result).toMatchObject({
			outcome: 'failed',
			detail: 'no answer from the host helper',
		});
	});

	it('makes its own ids by default', async () => {
		const desk = new RequestDesk(memoryIo(), { requests: '/r', results: '/h' }, () => 5);
		expect((await desk.send({ word: 'scale', part: 'api', copies: 2, why: 'calm for 15 min' })).id).toMatch(
			/^0{8}5[0-9a-f]{8}$/,
		);
	});
});
