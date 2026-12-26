import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { Agent, type AgentIo } from './agent.js';
import { backupOf, bootOf, stampTime } from './backup.js';
import { signer } from './sign.js';

const { privateKey } = generateKeyPairSync('ed25519');
const KEY = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

describe('the nightly backup’s state (first-boot part backup)', () => {
	it('reads backup.sh’s stamps and a failure’s one line', () => {
		expect(stampTime('2026-12-07T21-05-03Z\n')).toBe('2026-12-07T21:05:03Z');
		expect(stampTime('yesterday')).toBeNull();
		expect(backupOf(null, null)).toBeNull();
		expect(backupOf('2026-12-06T21-04-00Z\n', null)).toEqual({
			lastAt: '2026-12-06T21:04:00Z',
			failedAt: null,
			reason: null,
		});
		expect(backupOf(null, `2026-12-07T21-05-03Z FAILED: the dump stopped ${'x'.repeat(300)}\n`)).toEqual({
			lastAt: null,
			failedAt: '2026-12-07T21:05:03Z',
			reason: `FAILED: the dump stopped ${'x'.repeat(300)}`.slice(0, 200),
		});
		// A failure with no words, or a line that is not a stamp, says only what it can.
		expect(backupOf('', '2026-12-07T21-05-03Z')).toEqual({
			lastAt: null,
			failedAt: '2026-12-07T21:05:03Z',
			reason: null,
		});
		expect(backupOf('', '2026-12-07T21-05-03Z   ')).toMatchObject({ reason: null });
		expect(backupOf('', 'garbled line\nmore')).toEqual({ lastAt: null, failedAt: null, reason: null });
	});

	it.each([
		['month 13', '2026-13-01T21-05-03Z'],
		['month 0', '2026-00-10T21-05-03Z'],
		['30 February', '2026-02-30T21-05-03Z'],
		['29 February outside a leap year', '2026-02-29T21-05-03Z'],
		['31 April', '2026-04-31T21-05-03Z'],
		['day 0', '2026-12-00T21-05-03Z'],
		['hour 24', '2026-12-07T24-00-00Z'],
		['minute 60', '2026-12-07T21-60-03Z'],
		['second 60', '2026-12-07T21-05-60Z'],
	])('refuses a stamp of the right shape that is no real moment: %s', (_label, stamp) => {
		expect(stampTime(stamp)).toBeNull();
		expect(backupOf(stamp, `${stamp} FAILED: the dump stopped`)).toEqual({
			lastAt: null,
			failedAt: null,
			reason: null,
		});
	});

	it('reads a failed start the same way, and nothing from a file with no real stamp', () => {
		expect(bootOf(null)).toBeNull();
		expect(bootOf('garbled line')).toBeNull();
		expect(bootOf('2026-12-07T21-30-00Z')).toEqual({ failedAt: '2026-12-07T21:30:00Z', reason: null });
	});

	it('takes the edges of real moments', () => {
		expect(stampTime('2028-02-29T00-00-00Z')).toBe('2028-02-29T00:00:00Z');
		expect(stampTime('2026-12-31T23-59-59Z')).toBe('2026-12-31T23:59:59Z');
		expect(stampTime('2026-01-01T00-00-00Z')).toBe('2026-01-01T00:00:00Z');
	});

	it('sends it in each frame where the status folder is mounted, and nothing where it is not', async () => {
		const files: Record<string, string> = {
			'/host/status/last-backup': '2026-12-06T21-04-00Z\n',
			'/host/status/last-backup-failed': '2026-12-07T21-05-03Z FAILED: Spaces refused the upload\n',
			'/host/status/last-boot-failed': '2026-12-07T21-30-00Z These parts did not come back: shop.\n',
		};
		const io: AgentIo = {
			readFile: async (path) => {
				const text = files[path];
				if (text === undefined) throw new Error('ENOENT');
				return text;
			},
			disk: async () => null,
			docker: async () => [],
			now: () => Date.parse('2026-12-07T22:00:00.000Z'),
		};
		const cfg = { server: 'db-1', environment: 'production', hostProc: '/p', cgroupRoot: '/cg' };
		const mounted = new Agent({ ...cfg, statusDir: '/host/status' }, io, signer(KEY));
		expect((await mounted.frame()).backup).toEqual({
			lastAt: '2026-12-06T21:04:00Z',
			failedAt: '2026-12-07T21:05:03Z',
			reason: 'FAILED: Spaces refused the upload',
		});
		expect((await mounted.frame()).boot).toEqual({
			failedAt: '2026-12-07T21:30:00Z',
			reason: 'These parts did not come back: shop.',
		});
		delete files['/host/status/last-boot-failed'];
		expect((await mounted.frame()).boot).toBeUndefined();
		delete files['/host/status/last-backup'];
		delete files['/host/status/last-backup-failed'];
		expect((await mounted.frame()).backup).toBeUndefined();
		expect((await new Agent(cfg, io, signer(KEY)).frame()).backup).toBeUndefined();
	});
});
