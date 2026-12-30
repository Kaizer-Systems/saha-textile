import type { MediaJobHandlers } from '@saha-textile/adapters-queue-bullmq';
import { describe, expect, it, vi } from 'vitest';

import { countedJobs } from '../src/worker/counted-jobs';

describe('the worker’s jobs, counted while they run', () => {
	it('is at work from the first job’s start to the last one’s end, also when one fails', async () => {
		const ends: Array<{ resolve: (value: string) => void; reject: (error: Error) => void }> = [];
		const run = vi.fn(
			async (_job: unknown) => new Promise<string>((resolve, reject) => ends.push({ resolve, reject })),
		);
		const { handlers, atWork } = countedJobs({ 'process-image': run } as unknown as MediaJobHandlers);
		const job = { type: 'process-image', assetId: 'a1' } as never;
		expect(atWork()).toBe(false);
		const [first, second] = [handlers['process-image'](job), handlers['process-image'](job)];
		expect(run).toHaveBeenCalledWith(job);
		expect(atWork()).toBe(true);
		ends[0]?.reject(new Error('not a photo'));
		await expect(first).rejects.toThrow('not a photo');
		expect(atWork()).toBe(true);
		ends[1]?.resolve('made');
		await expect(second).resolves.toBe('made');
		expect(atWork()).toBe(false);
	});
});
