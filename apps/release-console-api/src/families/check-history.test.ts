import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CHECKS, CheckHistory, stackBeat, uptimeBeat } from './check-history.js';

const dirs: string[] = [];
function folder(): string {
	const d = mkdtempSync(join(tmpdir(), 'rc-checks-'));
	dirs.push(d);
	return d;
}
afterEach(() => {
	vi.useRealTimers();
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('the console’s own history of its checks (round 7 Dec, part G)', () => {
	it('reads an address as passed, slow over 3 s, or failed', () => {
		expect(uptimeBeat({ status: 200, ms: 120 })).toBe('ok');
		expect(uptimeBeat({ status: 301, ms: 3533 })).toBe('slow');
		expect(uptimeBeat({ status: 0, ms: 13 })).toBe('failed');
		expect(uptimeBeat({ status: 503, ms: 13 })).toBe('failed');
	});

	it('reads the stack’s /health/ready: nothing to check while it does not run', () => {
		expect(stackBeat(null)).toBe('none');
		expect(stackBeat(undefined)).toBe('none');
		expect(stackBeat({ status: 500, body: {} })).toBe('failed');
		expect(stackBeat({ body: null })).toBe('failed');
		expect(stackBeat({ status: 200, body: { status: 'degraded' } })).toBe('slow');
		expect(stackBeat({ status: 200, body: { status: 'ok' } })).toBe('ok');
		expect(stackBeat({ status: 200, body: 'plain' })).toBe('ok');
	});

	it('keeps the last 60 results, one a check, padded with none in front, and says when it last ran', () => {
		const dir = folder();
		const h = new CheckHistory(() => dir);
		expect(h.beats('a')).toEqual({ beats: Array.from({ length: 60 }, () => 'none'), lastAt: null });
		h.record('a', 'ok', 0);
		// A page that checked 10 s after the minute's own check is the same check.
		h.record('a', 'failed', 10_000);
		expect(h.beats('a', 3)).toEqual({ beats: ['none', 'none', 'failed'], lastAt: new Date(10_000).toISOString() });
		for (let i = 1; i <= 70; i++) h.record('a', i % 2 ? 'slow' : 'ok', i * 60_000);
		const { beats } = h.beats('a');
		expect(beats).toHaveLength(60);
		expect(beats.at(-1)).toBe('ok');
		expect(beats.at(-2)).toBe('slow');
		expect(h.beats('a', 70).beats.slice(0, 10)).toEqual(Array.from({ length: 10 }, () => 'none'));
	});

	it('keeps each night’s backup once, newest first, at most 30 a server', () => {
		const h = new CheckHistory(() => folder());
		h.recordBackup('staging/db-1', { at: '2026-12-06T21:00:00Z', ok: true, reason: null });
		h.recordBackup('staging/db-1', { at: '2026-12-06T21:00:00Z', ok: true, reason: null });
		h.recordBackup('staging/db-1', { at: '2026-12-05T21:00:00Z', ok: false, reason: 'disk full' });
		h.recordBackup('production/db-1', { at: '2026-12-06T21:00:00Z', ok: true, reason: null });
		expect(h.backups('staging/db-1').map((e) => [e.at, e.ok])).toEqual([
			['2026-12-06T21:00:00Z', true],
			['2026-12-05T21:00:00Z', false],
		]);
		expect(h.backups('none')).toEqual([]);
		expect(h.backupKeys()).toEqual(['production/db-1', 'staging/db-1']);
		for (let i = 0; i < 40; i++)
			h.recordBackup('staging/db-1', {
				at: new Date(Date.UTC(2026, 9, 1 + i)).toISOString(),
				ok: true,
				reason: null,
			});
		expect(h.backups('staging/db-1')).toHaveLength(30);
	});

	it('writes its file owner-only five minutes after a change, at once when stopping, and reads it back', () => {
		vi.useFakeTimers();
		const dir = folder();
		const h = new CheckHistory(() => join(dir, 'data'));
		h.now = () => 1000;
		h.flush();
		h.record('a', 'ok', 1000);
		h.record('b', 'slow', 1000);
		vi.advanceTimersByTime(5 * 60_000);
		const file = join(dir, 'data', 'check-history.json');
		expect(JSON.parse(readFileSync(file, 'utf8')).checks.a).toEqual([{ at: 1000, beat: 'ok' }]);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		h.recordBackup('staging/db-1', { at: '1970-01-01T00:00:00Z', ok: true, reason: null });
		h.flush();
		const again = new CheckHistory(() => join(dir, 'data'));
		expect(again.beats('b', 1).beats).toEqual(['slow']);
		expect(again.backups('staging/db-1')).toHaveLength(1);
		expect(CHECKS).toBeInstanceOf(CheckHistory);
	});

	it('starts again from a file it cannot read', () => {
		const dir = folder();
		writeFileSync(join(dir, 'check-history.json'), '{"checks":{"a":[{"at":"x"}]}}');
		const h = new CheckHistory(() => dir);
		expect(h.beats('a', 1).beats).toEqual(['none']);
		// Written at once when asked, without a change waiting.
		h.save();
		expect(JSON.parse(readFileSync(join(dir, 'check-history.json'), 'utf8'))).toEqual({ checks: {}, backups: {} });
	});
});

describe('review R7 of 12 Dec: the history file never stops the console, and stays small', () => {
	it('M4: a write that fails (a full or read-only disk) is logged, and the console keeps running', () => {
		vi.useFakeTimers();
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const dir = folder();
		const blocker = join(dir, 'not-a-folder');
		writeFileSync(blocker, 'x');
		const h = new CheckHistory(() => join(blocker, 'data'));
		h.record('a', 'ok', Date.now());
		expect(() => vi.advanceTimersByTime(5 * 60_000)).not.toThrow();
		expect(() => h.save()).not.toThrow();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('check-history.json could not be written'));
		expect(h.beats('a', 1).beats).toEqual(['ok']);
		warn.mockRestore();
	});

	it('L1: writes five minutes after a change (not every half minute), through a temp file it renames', () => {
		vi.useFakeTimers();
		const dir = folder();
		const file = join(dir, 'check-history.json');
		// A temp file a crashed write left behind, readable by others: the next write replaces it owner-only.
		writeFileSync(`${file}.tmp`, 'torn', { mode: 0o644 });
		const h = new CheckHistory(() => dir);
		const at = Date.now();
		h.record('a', 'ok', at);
		vi.advanceTimersByTime(30_000);
		expect(existsSync(file)).toBe(false);
		vi.advanceTimersByTime(5 * 60_000);
		expect(readdirSync(dir)).toEqual(['check-history.json']);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(file, 'utf8')).checks.a).toEqual([{ at, beat: 'ok' }]);
	});

	it('L1: forgets a check nothing ran for a day (a container that is gone), and a server with no backup in 30 days', () => {
		const dir = folder();
		const now = Date.parse('2026-12-12T00:00:00Z');
		const h = new CheckHistory(() => dir);
		h.now = () => now;
		h.record('health:gone-1', 'ok', now - 25 * 3600_000);
		h.record('health:api', 'ok', now - 60_000);
		h.recordBackup('staging/old', { at: '2026-11-01T21:00:00Z', ok: true, reason: null });
		h.recordBackup('staging/db-1', { at: '2026-12-11T21:00:00Z', ok: true, reason: null });
		h.save();
		const saved = JSON.parse(readFileSync(join(dir, 'check-history.json'), 'utf8'));
		expect(Object.keys(saved.checks)).toEqual(['health:api']);
		expect(Object.keys(saved.backups)).toEqual(['staging/db-1']);
		expect(h.beats('health:gone-1', 1).beats).toEqual(['none']);
		expect(h.backupKeys()).toEqual(['staging/db-1']);
		// Lists a file held empty are dropped too.
		writeFileSync(join(dir, 'check-history.json'), '{"checks":{"a":[]},"backups":{"b":[]}}');
		const empty = new CheckHistory(() => dir);
		empty.save();
		expect(JSON.parse(readFileSync(join(dir, 'check-history.json'), 'utf8'))).toEqual({ checks: {}, backups: {} });
	});
});
