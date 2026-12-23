import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CONSOLE_KEYS_FOLDER } from '@saha-textile/release-console-contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KeySourceService, keysFile } from './key-source.js';

import type { InfisicalIdentity } from '../server-mode/infisical-identity.js';

/** The console's keys: from the key file on the Mac, or from Infisical with the machine identity on its server. */

const keyFile = (contents: string | null): string => {
	const file = join(mkdtempSync(join(tmpdir(), 'key-source-')), 'console.env');
	if (contents !== null) writeFileSync(file, contents);
	vi.stubEnv('CONSOLE_KEYS_FILE', file);
	return file;
};

const identity = (available: boolean, read: () => Promise<Record<string, string>>) =>
	({
		available: vi.fn(() => available),
		readKeys: vi.fn(read),
		where: vi.fn(() => "Infisical · prod · /release-console (the console's machine identity)"),
	}) as unknown as InfisicalIdentity;

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe('the console’s key file', () => {
	it('says when it has not been written', async () => {
		const file = keyFile(null);
		const keys = new KeySourceService();
		await keys.onModuleInit();
		expect(keys.get('CONSOLE_GITHUB_TOKEN')).toBeNull();
		expect(keys.describe()).toMatchObject({
			file,
			present: false,
			readAt: null,
			names: [],
			folder: CONSOLE_KEYS_FOLDER,
		});
		expect(keysFile()).toBe(file);
	});

	it('reads names with a value, and reads the file again only when it changes', () => {
		const file = keyFile('CONSOLE_GITHUB_TOKEN=example-github-token\nCONSOLE_DO_WRITE_TOKEN=example-do\nBLANK=\n');
		utimesSync(file, new Date('2026-12-01T10:00:00Z'), new Date('2026-12-01T10:00:00Z'));
		const keys = new KeySourceService(identity(false, async () => ({})));
		expect(keys.get('CONSOLE_GITHUB_TOKEN')).toBe('example-github-token');
		expect(keys.get('BLANK')).toBeNull();
		const described = keys.describe();
		expect(described).toMatchObject({
			file,
			present: true,
			readAt: '2026-12-01T10:00:00.000Z',
			names: ['CONSOLE_DO_WRITE_TOKEN', 'CONSOLE_GITHUB_TOKEN'],
			folder: CONSOLE_KEYS_FOLDER,
		});
		// The write key stands in for the read key it pairs with.
		expect(described.missing).not.toContain('CONSOLE_DO_READ_TOKEN');
		expect(described.optionalBlank).toContain('CONSOLE_DO_READ_TOKEN');
		expect(described.missing).toContain('CONSOLE_CF_READ_TOKEN');
		writeFileSync(file, 'CONSOLE_GITHUB_TOKEN=example-changed\n');
		utimesSync(file, new Date('2026-12-02T10:00:00Z'), new Date('2026-12-02T10:00:00Z'));
		expect(keys.get('CONSOLE_GITHUB_TOKEN')).toBe('example-changed');
		expect(keys.describe().readAt).toBe('2026-12-02T10:00:00.000Z');
	});
});

describe('the console’s keys from its Infisical machine identity', () => {
	it('are read once at start instead of the file, blanks left out, and the place is named', async () => {
		keyFile('CONSOLE_GITHUB_TOKEN=from-the-file\n');
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-06T08:00:00Z'));
		const source = identity(true, async () => ({
			CONSOLE_GITHUB_TOKEN: 'from-infisical',
			CONSOLE_CF_READ_TOKEN: '',
		}));
		const keys = new KeySourceService(source);
		await keys.onModuleInit();
		expect(keys.get('CONSOLE_GITHUB_TOKEN')).toBe('from-infisical');
		expect(keys.get('CONSOLE_CF_READ_TOKEN')).toBeNull();
		expect(keys.describe()).toMatchObject({
			file: "Infisical · prod · /release-console (the console's machine identity)",
			folder: "Infisical · prod · /release-console (the console's machine identity)",
			present: true,
			readAt: '2026-12-06T08:00:00.000Z',
			names: ['CONSOLE_GITHUB_TOKEN'],
		});
		expect(source.readKeys).toHaveBeenCalledTimes(1);
	});

	it('stop the start when Infisical cannot give them', async () => {
		const keys = new KeySourceService(
			identity(true, async () => {
				throw new Error('Infisical answered 401 to sign in.');
			}),
		);
		await expect(keys.onModuleInit()).rejects.toThrow('Infisical answered 401 to sign in.');
	});
});
