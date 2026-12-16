import { Inject, Injectable, Optional } from '@nestjs/common';
import { publicRedirectView } from '@saha-textile/core-domain';

import { ChangeSignals, type SignalledCache, SignalledValue } from '../infra/cluster/change-signals';
import { CatalogPublicService } from './catalog-public.service';
import { CatalogService } from './catalog.service';
import { LEGACY_REDIRECTS_TOPIC } from './legacy-redirects-signal';

/**
 * The longest an API copy keeps the redirect list and the live addresses. Every shop copy asks for both every 15 s
 * (with the tag it holds, so an unchanged list is a 304); each API copy builds each list at most this often, however
 * many shop copies ask. A saved redirect reaches every copy at once through its topic; a retired category or a newly
 * live product within this time.
 */
export const LEGACY_LISTS_MAX_AGE_MS = 5000;

export type PublicRedirectRow = ReturnType<typeof publicRedirectView>;
export interface LivePaths {
	products: string[];
	collections: string[];
}

/**
 * The two lists the shop's old-address resolver reads (load-test finding A-06): the redirect rows (saved ones first,
 * then the automatic rows of retired categories) and the live product and category addresses. Kept per API copy for
 * a few seconds, so the work no longer grows with the number of shop copies; the catalogue's ETag on each answer lets
 * a shop copy that holds the same list get a 304 instead of the whole list again.
 */
@Injectable()
export class LegacyAddressesService {
	private readonly redirectRows: SignalledCache<PublicRedirectRow[]>;
	private readonly paths: SignalledCache<LivePaths>;

	constructor(
		private readonly catalog: CatalogService,
		private readonly publicCatalog: CatalogPublicService,
		@Optional() @Inject(ChangeSignals) signals: ChangeSignals | null = null,
	) {
		const kept = <T>(topics: readonly string[], load: () => Promise<T>): SignalledCache<T> =>
			signals
				? signals.cache(topics, load, { maxAgeMs: LEGACY_LISTS_MAX_AGE_MS })
				: new SignalledValue(load, LEGACY_LISTS_MAX_AGE_MS);
		this.redirectRows = kept([LEGACY_REDIRECTS_TOPIC], () => this.loadRedirects());
		this.paths = kept([], () => this.publicCatalog.livePaths());
	}

	redirects(): Promise<PublicRedirectRow[]> {
		return this.redirectRows.get();
	}

	livePaths(): Promise<LivePaths> {
		return this.paths.get();
	}

	private async loadRedirects(): Promise<PublicRedirectRow[]> {
		const [saved, retired] = await Promise.all([
			this.catalog.listRedirects(),
			this.publicCatalog.retiredCollectionRows(),
		]);
		// A row the merchant saved wins over the automatic one for the same collection.
		const named = new Set(saved.map((row) => row.sourcePath));
		const automatic = retired.filter((row) => !named.has(row.sourcePath));
		return [...saved, ...automatic].map((row) => publicRedirectView(row));
	}
}
