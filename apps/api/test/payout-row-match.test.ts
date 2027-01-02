import { describe, expect, it, vi } from 'vitest';

import { PAYOUT_ROW_MATCH_MS, PayoutRowMatch } from '../src/banks/payout-row-match';
import type { WaitingMatched } from '../src/banks/settlements.service';
import type { JobDefinition } from '../src/infra/cluster/scheduled-jobs';

/** The hourly look for the payments of payout rows that wait in Suspense (audit A-11). */
describe('payout rows waiting for their payment', () => {
	const over = (answer: WaitingMatched) => {
		const matchWaiting = vi.fn(async (_now?: Date, _signal?: AbortSignal) => answer);
		const registered: JobDefinition[] = [];
		const match = new PayoutRowMatch({ matchWaiting }, {
			register: (job: JobDefinition) => void registered.push(job),
		} as never);
		match.onModuleInit();
		return { matchWaiting, registered, match };
	};

	it('are looked at every hour, and the run is kept only when it did something', async () => {
		const { registered, matchWaiting } = over({ cleared: 2, refused: [] });
		expect(registered.map((job) => [job.name, job.every, job.record])).toEqual([
			['payout-row-match', PAYOUT_ROW_MATCH_MS, 'work-only'],
		]);
		const { signal } = new AbortController();
		expect(await registered[0]?.run({ signal } as never)).toBe('matched 2');
		expect(matchWaiting).toHaveBeenCalledWith(undefined, signal);
		// A composition with no timed jobs registers none.
		expect(() => new PayoutRowMatch({ matchWaiting }).onModuleInit()).not.toThrow();
	});

	it('say nothing when nothing was found, and name the first ten that were refused', async () => {
		expect(await over({ cleared: 0, refused: [] }).match.round()).toBeUndefined();
		const refused = Array.from({ length: 12 }, (_, i) => ({ reference: `tr_${i}`, why: 'shut' }));
		const said = await over({ cleared: 1, refused }).match.round();
		expect(said).toMatch(/^matched 1; 12 not taken: tr_0 \(shut\), /);
		expect(said).toContain('tr_9 (shut)');
		expect(said).not.toContain('tr_10');
	});
});
