import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The clocks a server, a test machine or a reader's computer may keep: UTC, India's own, one far behind that changes in
 * March and November, the first in the world to start a day (UTC+14), and one whose summer time is half an hour. A
 * figure that differs between them reads the computer's clock somewhere.
 */
export const ZONES: Readonly<Record<string, { january: number; july: number }>> = {
	UTC: { january: 0, july: 0 },
	'Asia/Kolkata': { january: 330, july: 330 },
	'America/Los_Angeles': { january: -480, july: -420 },
	'Pacific/Kiritimati': { january: 840, july: 840 },
	'Australia/Lord_Howe': { january: 660, july: 630 },
};

/** The same tests on a computer in each of the zones. Read a clock only inside a test, never while they are listed. */
export function onEveryClock(tests: () => void): void {
	describe.each(Object.entries(ZONES))('on a computer in %s', (zone, offset) => {
		const before = process.env['TZ'];
		beforeAll(() => {
			process.env['TZ'] = zone;
		});
		afterAll(() => {
			if (before === undefined) delete process.env['TZ'];
			else process.env['TZ'] = before;
		});
		it('keeps that clock', () => {
			expect(new Date(2027, 0, 15).getTimezoneOffset() + offset.january).toBe(0);
			expect(new Date(2027, 6, 15).getTimezoneOffset() + offset.july).toBe(0);
		});
		tests();
	});
}
