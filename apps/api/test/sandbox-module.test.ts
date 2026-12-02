import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../src/config/app-config';
import { rebuildSandboxSearch, SandboxModule, systemClock } from '../src/sandbox/sandbox.module';
import { SANDBOX_SNAPSHOT } from '../src/sandbox/sandbox.service';
import { writeSnapshotFile } from '../src/sandbox/sandbox-snapshot-file';

const search = vi.hoisted(() => ({
	refresh: vi.fn(async () => undefined),
	prepare: vi.fn(async () => 'Indexed 3 live products'),
}));

vi.mock('../src/search/search-release', () => ({
	releaseLanguages: () => ({ refresh: search.refresh }),
	releaseSearch: (languages: unknown) => ({ languages }),
	prepareSearchIndex: search.prepare,
}));

describe('the sandbox module', () => {
	it('keeps time with the real clock', () => {
		expect(systemClock.now()).toBeInstanceOf(Date);
		const run = vi.fn();
		const handle = systemClock.setTimeout(run, 60_000);
		systemClock.clearTimeout(handle);
		expect(run).not.toHaveBeenCalled();
	});

	it('rebuilds its own search index from its database after a reset', async () => {
		expect(await rebuildSandboxSearch()).toBe('Indexed 3 live products');
		expect(search.refresh).toHaveBeenCalled();
		expect(search.prepare).toHaveBeenCalledWith(expect.anything(), { release: false });
	});

	it('reads the saved demo copy named by SANDBOX_SNAPSHOT_FILE', async () => {
		const file = join(await mkdtemp(join(tmpdir(), 'sandbox-module-')), 'demo.json.gz');
		const snapshot = { database: 'x_sandbox', takenAt: '2026-12-02T00:00:00.000Z', collections: {} };
		await writeSnapshotFile(file, snapshot);
		const providers = Reflect.getMetadata('providers', SandboxModule) as Array<{
			provide: unknown;
			useFactory?: (...args: unknown[]) => unknown;
		}>;
		const reader = providers
			.find((provider) => provider.provide === SANDBOX_SNAPSHOT)
			?.useFactory?.(
				loadConfig({
					JWT_ACCESS_SECRET: 'a'.repeat(32),
					JWT_REFRESH_SECRET: 'b'.repeat(32),
					SANDBOX_MODE: 'true',
					SANDBOX_SNAPSHOT_FILE: file,
					MONGODB_DB_NAME: 'saha_textile_sandbox',
				}),
			) as () => Promise<unknown>;
		expect(await reader()).toEqual(snapshot);
		const store = providers.find(
			(provider) => typeof provider.useFactory === 'function' && provider.provide !== SANDBOX_SNAPSHOT,
		);
		expect(store?.useFactory?.()).toBeDefined();
	});
});
