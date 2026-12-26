import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHECK_SECONDS, LockService, MAX_TRIES } from './lock.service.js';
import { ConsoleStore } from '../store/console-store.js';

/** The console's only account. */
const own = (lock: LockService) => lock.accountOf(lock.unlock('482913'))?.id as string;

beforeEach(() => {
	process.env['CONSOLE_DATA_DIR'] = mkdtempSync(join(tmpdir(), 'release-console-lock-devices-'));
	vi.useFakeTimers({ now: new Date('2026-12-06T10:00:00Z') });
});
afterEach(() => {
	vi.useRealTimers();
	delete process.env['CONSOLE_DATA_DIR'];
});

describe('sessions on devices (brief D4)', () => {
	it('keeps a passkey session 12 hours, used or not, and knows its device', () => {
		const lock = new LockService(new ConsoleStore());
		lock.setup('482913');
		const s = lock.open('passkey', 'phone', own(lock));
		expect(lock.deviceOf(s)).toBe('phone');
		vi.setSystemTime(new Date('2026-12-06T21:59:00Z'));
		expect(lock.valid(s)).toBe(true);
		vi.setSystemTime(new Date('2026-12-06T22:00:01Z'));
		expect(lock.valid(s)).toBe(false);
		expect(lock.deviceOf(s)).toBeNull();
		expect(lock.deviceOf(undefined)).toBeNull();
	});

	it('ties a PIN session to its device, and removing a device ends its sessions only', () => {
		const lock = new LockService(new ConsoleStore());
		const pin = lock.setup('482913');
		expect(lock.deviceOf(pin)).toBeNull();
		lock.bind(pin, 'linux');
		lock.bind('not a session', 'linux');
		const phone = lock.open('passkey', 'phone', own(lock));
		lock.endDevice('linux');
		expect(lock.valid(pin)).toBe(false);
		expect(lock.valid(phone)).toBe(true);
	});
});

describe('the device check', () => {
	it('takes a passkey check’s one-time code once, on its own session, within 2 minutes', () => {
		const lock = new LockService(new ConsoleStore());
		lock.setup('482913');
		const told: [string | null, string][] = [];
		lock.onConfirmed((device, what) => told.push([device, what]));
		const s = lock.open('passkey', 'phone', own(lock));
		const other = lock.open('passkey', 'mac', own(lock));
		const code = lock.grantCheck(s);
		expect(code).toMatch(/^\d{6}$/);
		expect(() => lock.confirm(s, code, 'restart a container')).not.toThrow();
		expect(told).toEqual([['phone', 'restart a container']]);
		// Used once: the same code again is a wrong PIN (unless it happens to be the PIN).
		if (code !== '482913') expect(() => lock.confirm(s, code, 'again')).toThrow('Wrong PIN or password.');
		const late = lock.grantCheck(other);
		vi.setSystemTime(Date.now() + (CHECK_SECONDS + 1) * 1000);
		if (late !== '482913') expect(() => lock.confirm(other, late, 'late')).toThrow('Wrong PIN or password.');
		const theirs = lock.grantCheck(other);
		const pinSession = lock.unlock('482913');
		if (theirs !== '482913')
			expect(() => lock.confirm(pinSession, theirs, 'borrowed')).toThrow('Wrong PIN or password.');
		expect(() => lock.confirm(pinSession, '482913', 'with the PIN')).not.toThrow();
		expect(told.at(-1)).toEqual([null, 'with the PIN']);
	});

	it('forgets a session’s code when it locks, idles out or the console locks out', () => {
		const lock = new LockService(new ConsoleStore());
		const a = lock.setup('482913');
		lock.grantCheck(a);
		lock.lock(a);
		const b = lock.unlock('482913');
		const code = lock.grantCheck(b);
		vi.setSystemTime(Date.now() + 16 * 60_000);
		expect(lock.valid(b)).toBe(false);
		const c = lock.unlock('482913');
		lock.grantCheck(c);
		for (let i = 0; i < MAX_TRIES; i++)
			expect(() => lock.confirm(c, code === '000000' ? '111111' : '000000', 'x')).toThrow();
		expect(lock.valid(c)).toBe(false);
		lock.lock(undefined);
	});
});
