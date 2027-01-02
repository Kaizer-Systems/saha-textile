import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GeoModule } from '../src/geo/geo.module';
import { LANGUAGES_MAX_AGE_MS, LANGUAGES_TOPIC, LanguageStore } from '../src/languages/language-store';
import { clusterHarness } from './cluster-harness';
import { EmailPicturesService } from '../src/media/email-pictures.service';
import { mediaJobsInMemory } from './waiting-messages-copy';

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe('the language store: the remaining cases', () => {
	const repo = () => ({ seedIfEmpty: vi.fn(async () => undefined), list: vi.fn(async () => []) });

	it('reads nothing without a repository, and starts nothing then or while the documentation is built', async () => {
		const fixed = LanguageStore.fixed(['en', 'bn']);
		await expect(fixed.refresh()).resolves.toBeUndefined();
		fixed.onApplicationBootstrap();
		fixed.onModuleDestroy();
		vi.stubEnv('SAHA_TEXTILE_DOCUMENTATION_BUILD', '1');
		const stored = repo();
		new LanguageStore(stored as never, { locales: ['en', 'bn'] }).onApplicationBootstrap();
		expect(stored.list).not.toHaveBeenCalled();
	});

	it('reads at start, then behind the first read past its age, keeping the last list when a read fails', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.stubEnv('SAHA_TEXTILE_DOCUMENTATION_BUILD', '');
		const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const stored = repo();
		stored.list.mockRejectedValueOnce(new Error('database down'));
		const store = new LanguageStore(stored as never, { locales: ['en', 'bn'] });
		store.onApplicationBootstrap();
		await vi.waitFor(() =>
			expect(warn).toHaveBeenCalledWith('Could not read the languages (database down); keeping the last list.'),
		);
		expect(store.shop()).toEqual(['en', 'bn']);
		await vi.waitFor(() => expect(stored.list).toHaveBeenCalledTimes(2));
		// Fresh now: reads ask nothing more until the list is past its age.
		store.content();
		store.admin();
		store.redirect();
		store.records();
		expect(stored.list).toHaveBeenCalledTimes(2);
		vi.setSystemTime(Date.now() + LANGUAGES_MAX_AGE_MS);
		store.shop();
		await vi.waitFor(() => expect(stored.list).toHaveBeenCalledTimes(3));
		store.onModuleDestroy();
		warn.mockRestore();
	});

	it('reads the list again in every API copy when one copy saves a change', async () => {
		const a = clusterHarness('copy-a');
		const b = clusterHarness('copy-b', Date.now, a.shared);
		const rows = [{ code: 'en', status: 'on' }] as never[];
		const stored = { seedIfEmpty: vi.fn(async () => undefined), list: vi.fn(async () => rows) };
		const here = new LanguageStore(stored as never, { locales: ['en'] }, a.signals);
		const there = new LanguageStore(stored as never, { locales: ['en'] }, b.signals);
		a.signals.start();
		b.signals.start();
		try {
			await Promise.all([here.refresh(), there.refresh()]);
			const reads = stored.list.mock.calls.length;
			await here.changed();
			expect(a.records.versionsOf.get(LANGUAGES_TOPIC)).toBe(1);
			// Copy B reads again on the change record, without a read of its own asking.
			await vi.waitFor(() => expect(stored.list.mock.calls.length).toBeGreaterThanOrEqual(reads + 2));
		} finally {
			here.onModuleDestroy();
			there.onModuleDestroy();
			await Promise.all([a.signals.stop(), b.signals.stop()]);
		}
	});
});

describe('email pictures: the remaining cases', () => {
	const row = (key: string, goneBy: string | null) => ({ key, goneBy, goneAt: '2026-11-20T00:00:00.000Z' });

	it('names who removed a photo by any name they have, nobody when unknown or unreadable, and pages on from the last key', async () => {
		const rows = Array.from({ length: 100 }, (_, index) =>
			row(`k${index}`, ['adm_a', 'adm_b', 'adm_c', 'adm_d', null][index % 5] ?? null),
		);
		const findById = vi.fn(async (id: string) => {
			if (id === 'adm_a') return { displayName: null, username: 'rina' };
			if (id === 'adm_b') return { displayName: null, username: null, email: 'mou@example.test' };
			if (id === 'adm_c') return { displayName: null, username: null, email: null };
			throw new Error('down');
		});
		const service = new EmailPicturesService(
			{ list: async () => rows, totals: async () => ({ count: 100, bytes: 1 }), count: async () => 100 } as never,
			{ getUrl: (key: string) => `https://cdn.test/${key}` },
			mediaJobsInMemory({}, {}).service,
			{ append: vi.fn() } as never,
			{ findById } as never,
		);
		const page = await service.list({ sent: 'all' } as never);
		expect(page.rows.slice(0, 5).map((entry) => entry.goneByName)).toEqual([
			'rina',
			'mou@example.test',
			null,
			null,
			null,
		]);
		expect(page.next).toBe('k99');
	});
});

describe('country data at start-up', () => {
	it('warns when the country data cannot be read, whatever is thrown, and checks nothing in tests', async () => {
		vi.stubEnv('VITEST', '');
		vi.stubEnv('SAHA_TEXTILE_DOCUMENTATION_BUILD', '');
		const geo = {
			countries: vi.fn().mockRejectedValueOnce(new Error('no upload')).mockRejectedValueOnce('not an error'),
		};
		new GeoModule(geo as never).onApplicationBootstrap();
		new GeoModule(geo as never).onApplicationBootstrap();
		await Promise.resolve();
		expect(geo.countries).toHaveBeenCalledTimes(2);
		vi.stubEnv('SAHA_TEXTILE_DOCUMENTATION_BUILD', '1');
		new GeoModule(geo as never).onApplicationBootstrap();
		expect(geo.countries).toHaveBeenCalledTimes(2);
	});
});
