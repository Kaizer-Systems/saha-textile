import type { SeoRedirectRepository } from '@saha-textile/core-domain';

import type { ChangeSignals } from '../infra/cluster/change-signals';

/** Change topic of the redirect list: raised after every redirect write, from whichever service makes it. */
export const LEGACY_REDIRECTS_TOPIC = 'legacy-redirects';

/**
 * The redirect store, raising `LEGACY_REDIRECTS_TOPIC` after each write. Bound in place of the plain repository, so
 * every service that writes a redirect (catalogue saves, renames, moves, discontinued products, blog slugs) signals it
 * without knowing. A write inside a transaction signals before the commit; a copy that reloads in between keeps the
 * old list for at most `LEGACY_LISTS_MAX_AGE_MS` (`legacy-addresses.service.ts`). Without change signals (the worker, scripts) it is the plain store.
 */
export function signalledRedirects(
	inner: SeoRedirectRepository,
	signals: Pick<ChangeSignals, 'bump'> | null,
): SeoRedirectRepository {
	if (!signals) return inner;
	return {
		list: (context) => inner.list(context),
		findBySource: (sourcePath, context) => inner.findBySource(sourcePath, context),
		save: async (row, context) => {
			const saved = await inner.save(row, context);
			await signals.bump(LEGACY_REDIRECTS_TOPIC);
			return saved;
		},
		remove: async (sourcePath, context) => {
			await inner.remove(sourcePath, context);
			await signals.bump(LEGACY_REDIRECTS_TOPIC);
		},
	};
}
