import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_UNKNOWN, UnknownIds, addressOf } from './unknown-ids.js';

afterEach(() => vi.useRealTimers());

describe('unknown emails and login IDs', () => {
	it('allows ten a minute for each address, then waits', () => {
		vi.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') });
		const unknown = new UnknownIds();
		for (let i = 0; i < MAX_UNKNOWN; i++) {
			expect(unknown.full('1.2.3.4')).toBe(false);
			unknown.add('1.2.3.4');
		}
		expect(unknown.full('1.2.3.4')).toBe(true);
		expect(unknown.full('5.6.7.8')).toBe(false);
		vi.setSystemTime(new Date('2026-12-25T10:01:01Z'));
		expect(unknown.full('1.2.3.4')).toBe(false);
	});

	it('counts by the address Cloudflare saw, or the connection’s own on this computer', () => {
		const ip = '127.0.0.1';
		expect(addressOf({ headers: { 'cf-connecting-ip': '1.2.3.4' }, ip })).toBe('1.2.3.4');
		expect(addressOf({ headers: {}, ip })).toBe(ip);
	});
});
