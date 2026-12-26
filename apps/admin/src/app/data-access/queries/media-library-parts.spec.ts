import { TestBed } from '@angular/core/testing';

import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { MediaLibraryGateway } from '@core/media-library/media-library.gateway';

import { injectMediaBrowseQuery, injectMediaPartsQuery, mediaBrowseKey } from './media-library.queries';

interface Options {
	queryKey: readonly unknown[];
	queryFn: () => Promise<{ files: Array<{ id: string }> }>;
	enabled: boolean;
	placeholderData: (previous: unknown) => unknown;
}
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<object>()),
	injectQuery: (options: () => Options) => options,
}));

/** The options a page's query is made with, over a library of 250 files. */
function options(build: () => unknown) {
	const files = Array.from({ length: 250 }, (_, i) => ({ id: `med_${i}` }));
	const browse = vi.fn(({ page = 1, pageSize = 60 }: { page?: number; pageSize?: number }) =>
		of({ files: files.slice((page - 1) * pageSize, page * pageSize), total: files.length }),
	);
	const queries = new QueryClient();
	TestBed.configureTestingModule({
		providers: [
			{ provide: MediaLibraryGateway, useValue: { browse } },
			{ provide: QueryClient, useValue: queries },
		],
	});
	const made = (TestBed.runInInjectionContext(build) as unknown as () => Options)();
	return { made, browse, queries };
}

describe('the media library’s lists', () => {
	it('reads one page of a view, switched on unless told otherwise', async () => {
		const query = { view: 'recent', page: 1, pageSize: 6 } as const;
		const { made, browse } = options(() => injectMediaBrowseQuery(() => query));
		expect(made.queryKey).toEqual(mediaBrowseKey(query));
		expect(made.enabled).toBe(true);
		expect((await made.queryFn()).files).toHaveLength(6);
		expect(browse).toHaveBeenCalledWith(query);
		const shown = { files: [] };
		expect(made.placeholderData(shown)).toBe(shown);
	});

	it('reads a view as far as it is scrolled, each length kept by itself', async () => {
		const query = { view: 'folder' } as const;
		const { made, browse, queries } = options(() =>
			injectMediaPartsQuery(
				() => query,
				() => 2,
			),
		);
		expect(made.queryKey).toEqual([...mediaBrowseKey(query), 2]);
		expect(made.enabled).toBe(true);
		expect((await made.queryFn()).files).toHaveLength(250);
		expect(browse).toHaveBeenCalledTimes(3);
		const shown = { files: [] };
		expect(made.placeholderData(shown)).toBe(shown);
		queries.clear();
	});
});
