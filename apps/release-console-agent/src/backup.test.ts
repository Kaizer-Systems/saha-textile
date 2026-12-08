import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { Agent, type AgentIo } from './agent.js';
import { backupOf, stampTime } from './backup.js';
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

	it('sends it in each frame where the status folder is mounted, and nothing where it is not', async () => {
		const files: Record<string, string> = {
			'/host/status/last-backup': '2026-12-06T21-04-00Z\n',
			'/host/status/last-backup-failed': '2026-12-07T21-05-03Z FAILED: Spaces refused the upload\n',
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
		delete files['/host/status/last-backup'];
		delete files['/host/status/last-backup-failed'];
		expect((await mounted.frame()).backup).toBeUndefined();
		expect((await new Agent(cfg, io, signer(KEY)).frame()).backup).toBeUndefined();
	});
});
