import { describe, expect, it, vi } from 'vitest';

import type { JobDefinition } from '../src/infra/cluster/scheduled-jobs';
import { VoucherReversalsService } from '../src/ledger/voucher-reversals';

/** IB-3: the timed job that posts planned reversals, and what its run row says. */
describe('the timed job for planned reversals', () => {
	it('registers one hourly job that passes on the stop signal and writes a row only when it did something', async () => {
		const jobs: JobDefinition[] = [];
		const run = vi.fn(async () => ({ done: 0, refused: [] }));
		new VoucherReversalsService({ runDueReversals: run }, {
			register: (job: JobDefinition) => void jobs.push(job),
		} as never).onModuleInit();
		expect(jobs.map((j) => [j.name, j.every, j.record])).toEqual([['voucher-reversals', 3_600_000, 'work-only']]);
		const { signal } = new AbortController();
		expect(await jobs[0]?.run({ signal } as never)).toBeUndefined();
		expect(run).toHaveBeenCalledWith(undefined, signal);
		// Without the timed jobs (a composition that has none) there is nothing to register.
		expect(() => new VoucherReversalsService({ runDueReversals: run }).onModuleInit()).not.toThrow();
	});

	it('says how many it reversed and which the books refused, naming the first ten', async () => {
		const said = (done: number, refused: { number: string; why: string }[]) =>
			new VoucherReversalsService({ runDueReversals: async () => ({ done, refused }) }).round();
		expect(await said(2, [])).toBe('reversed 2');
		expect(await said(1, [{ number: 'JV/1', why: 'voucher_problem:period_locked' }])).toBe(
			'reversed 1; 1 not taken: JV/1 (voucher_problem:period_locked)',
		);
		const many = Array.from({ length: 12 }, (_, at) => ({ number: `JV/${at + 1}`, why: 'x' }));
		const words = (await said(0, many)) ?? '';
		expect([
			words.startsWith('12 not taken: JV/1 (x)'),
			words.includes('JV/10 (x)'),
			words.includes('JV/11'),
		]).toEqual([true, true, false]);
	});
});
