import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';

import { REQUEST_LIMIT_HEADERS } from '@saha-textile/contracts/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExportPace } from './export-pace';

/** The pause between the files of a long export: at most half of the calls one address has. */

const { limit, left, endsIn, retryAfter } = REQUEST_LIMIT_HEADERS;

describe('the pace of a long export', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	/** How long the next file waits, in milliseconds from now. */
	const waits = async (pace: ExportPace) => {
		const from = Date.now();
		const turn = pace.turn();
		await vi.runAllTimersAsync();
		await turn;
		return Date.now() - from;
	};
	const after = (says: Record<string, string>, tookMs = 0) => {
		const pace = new ExportPace();
		pace.heard(Date.now() - tookMs, new HttpHeaders(says));
		return waits(pace);
	};

	it('lets the first one go at once', async () => {
		expect(await waits(new ExportPace())).toBe(0);
	});

	it.each([
		['the calls above the half, over the time that is left', '99', '49', 1000],
		['a longer pause, when colleagues have used some', '60', '30', 3000],
		['the last one above the half', '51', '20', 20_000],
		['the new count, once only the half is left', '50', '20', 20_000],
		['the new count, when nothing is left', '0', '7', 7000],
	])('spreads %s', async (_, calls, seconds, wait) => {
		expect(await after({ [limit]: '100', [left]: calls, [endsIn]: seconds })).toBe(wait);
	});

	it('counts the time a file took to make, and waits no longer when it took more', async () => {
		const says = { [limit]: '100', [left]: '99', [endsIn]: '49' };
		expect([await after(says, 400), await after(says, 6000)]).toEqual([600, 0]);
	});

	it.each([
		['nothing', {}],
		['that nothing is counted now', { [limit]: '100', [left]: '100', [endsIn]: '0' }],
	])('keeps to 50 a minute by itself when an answer says %s', async (_, says) => {
		expect(await after(says)).toBe(1200);
	});

	it('goes by the time when an answer says no more than that', async () => {
		expect(await after({ [endsIn]: '9' })).toBe(9000);
	});

	it('takes at most half of what the address may call in a minute, whatever else is called from it', async () => {
		const pace = new ExportPace();
		let endsAt = 0;
		let calls = 0;
		const own: number[] = [];
		/** The API's count: 100 for the address, begun anew by the first call after a minute. */
		const call = () => {
			if (Date.now() >= endsAt) [endsAt, calls] = [Date.now() + 60_000, 0];
			calls += 1;
			return { [limit]: '100', [left]: String(100 - calls), [endsIn]: String((endsAt - Date.now()) / 1000) };
		};
		const started = Date.now();
		for (let file = 1; file <= 96; file += 1) {
			await waits(pace);
			// The colleagues make a call beside every second file.
			if (file % 2) call();
			const says = call();
			expect(Number(says[left])).toBeGreaterThanOrEqual(49);
			own.push(Date.now());
			pace.heard(Date.now(), new HttpHeaders(says));
		}
		const most = Math.max(...own.map((at) => own.filter((other) => other >= at && other < at + 60_000).length));
		expect(most).toBeLessThanOrEqual(50);
		expect(Date.now() - started).toBeLessThan(4 * 60_000);
	});

	it.each([
		['as long as a refusal for too many calls says', { [retryAfter]: '12' }, 12_000],
		['not at all when it says at once', { [retryAfter]: '0' }, 0],
		['a minute when it says nothing', {}, 60_000],
		['a minute when it names a day', { [retryAfter]: 'Fri, 01 Jan 2027 00:00:00 GMT' }, 60_000],
	])('waits %s', async (_, says, wait) => {
		const pace = new ExportPace();
		expect(pace.refused(new HttpErrorResponse({ status: 429, headers: new HttpHeaders(says) }))).toBe(true);
		expect(await waits(pace)).toBe(wait);
	});

	it.each([
		['another refusal', new HttpErrorResponse({ status: 503, headers: new HttpHeaders({ [retryAfter]: '9' }) })],
		['a fault of the page', new Error('gone')],
	])('leaves %s to the caller', async (_, error) => {
		const pace = new ExportPace();
		expect([pace.refused(error), await waits(pace)]).toEqual([false, 0]);
	});
});
