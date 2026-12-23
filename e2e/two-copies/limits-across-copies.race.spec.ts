import { expect, test } from '@playwright/test';

import { COPIES, needTwoCopies } from './copies';

/**
 * N-06 and N-13 (NCOPY-DESIGN §3.4): a request limit counts across every copy. The general limit's count lives in Redis
 * since a8ec44fe1 and the operations address's since ee1fb51b2, so one caller's requests spread over both copies draw
 * down one count, never one count per copy.
 */
test.describe('request limits across two API copies', () => {
	test.beforeEach(needTwoCopies);

	test('the general limit draws down one count, whichever copy answers (N-06)', async ({ request }) => {
		const left: number[] = [];
		for (let index = 0; index < 8; index += 1) {
			// A read the limit counts (not a public catalogue read), sent to each copy in turn.
			const answer = await request.get(`${COPIES[index % 2]}/auth/admin/session-notice`, {
				ignoreHTTPSErrors: true,
			});
			expect(answer.status()).toBeLessThan(500);
			left.push(Number(answer.headers()['x-ratelimit-remaining']));
		}
		expect(left.every(Number.isFinite), `remaining counts: ${left.join(', ')}`).toBe(true);
		// Kept per copy, the counts would go 9, 9, 8, 8, … : each copy's answer must be below the one before it.
		for (let index = 1; index < left.length; index += 1) {
			expect(left[index], `remaining counts: ${left.join(', ')}`).toBeLessThan(left[index - 1] as number);
		}
	});

	test('the operations address allows 60 reads a minute per client across both copies (N-13)', async ({
		request,
	}) => {
		const token = process.env['OPS_TOKEN'];
		test.skip(!token, 'needs OPS_TOKEN on the API copies (pnpm e2e:stack -- --two-copies sets one)');
		const read = (index: number) =>
			request.get(`${COPIES[index % 2]}/ops/jobs`, {
				headers: { authorization: `Bearer ${token}` },
				ignoreHTTPSErrors: true,
			});
		const answers: number[] = [];
		for (let index = 0; index < 61; index += 1) answers.push((await read(index)).status());
		// Counted per copy, each copy would allow 60 and all 61 would pass.
		expect(answers.slice(0, 60).filter((status) => status === 429)).toEqual([]);
		expect(answers[60]).toBe(429);
	});
});
