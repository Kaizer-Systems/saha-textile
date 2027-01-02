import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';

import { REQUEST_LIMIT_HEADERS } from '@saha-textile/contracts/values';
import { describe, expect, it, vi } from 'vitest';

import { waitAsked, waited } from './too-many-calls';
import { tooManyCalls } from './too-many-calls.testing';

/** How long a refused call waits before it is made again. */

const { retryAfter } = REQUEST_LIMIT_HEADERS;
const answer = (status: number, says: Record<string, string>) =>
	new HttpErrorResponse({ status, headers: new HttpHeaders(says) });

describe('the wait after too many calls', () => {
	it.each([
		['as long as the answer says', tooManyCalls(12), 12_000],
		['not at all when it says at once', tooManyCalls(0), 0],
		['a minute when it says nothing', tooManyCalls(), 60_000],
		['a minute when it names a day', answer(429, { [retryAfter]: 'Fri, 01 Jan 2027 00:00:00 GMT' }), 60_000],
		['a minute when it says less than nothing', tooManyCalls(-5), 60_000],
	])('is %s', (_, error, wait) => {
		expect(waitAsked(error)).toBe(wait);
	});

	it.each([
		['another refusal, though it says how long', answer(503, { [retryAfter]: '9' })],
		['a fault of the page', new Error('gone')],
		['nothing at all', undefined],
	])('is none after %s', (_, error) => {
		expect(waitAsked(error)).toBeNull();
	});

	it('is over when its time has passed', async () => {
		vi.useFakeTimers();
		const over = vi.fn();
		void waited(12_000).then(over);
		await vi.advanceTimersByTimeAsync(11_999);
		expect(over).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(over).toHaveBeenCalledOnce();
		vi.useRealTimers();
	});
});
