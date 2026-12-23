import { type H3Event, getResponseStatus } from 'h3';

import { DEFAULT_LOCALE } from '../../app/core/i18n/locale';
import { markServed, readiness, watchForStop } from '../readiness';
import { WARM_HEADER } from './critical-css';

/** Between tries of the copy's own first page while it does not answer (a broken render answers 500). */
export const READY_CHECK_RETRY_MS = 5000;

type LocalFetch = (path: string, init?: { headers?: Record<string, string> }) => Promise<{ status: number }>;

interface NitroAppLike {
	hooks: { hook(name: 'beforeResponse', fn: (event: H3Event, response: { body?: unknown }) => void): void };
	localFetch?: LocalFetch;
}

/**
 * Readiness and the drain (`../readiness.ts`). The copy is ready once it has drawn a page below 500: it draws its own
 * Home right after it starts, as the critical CSS warm-up does (marked as the warm-up's, so its CSS run waits behind a
 * visitor's), and tries again every few seconds until a page answers; any shopper's page counts too. A stop signal
 * makes it unready at once (see `watchForStop`).
 */
export default function readinessPlugin(nitroApp: NitroAppLike): void {
	watchForStop();
	nitroApp.hooks.hook('beforeResponse', (event, response) => {
		if (readiness() !== 'starting' || typeof response.body !== 'string') return;
		if (getResponseStatus(event) >= 500) return;
		if (response.body.startsWith('<!') || response.body.startsWith('<html')) markServed();
	});
	const localFetch = nitroApp.localFetch;
	if (!localFetch) {
		// A server that cannot open its own pages is ready as soon as it answers.
		markServed();
		return;
	}
	const check = async () => {
		if (readiness() !== 'starting') return;
		await localFetch(`/${DEFAULT_LOCALE}/`, { headers: { [WARM_HEADER]: '1' } }).catch(() => null);
		if (readiness() === 'starting') setTimeout(() => void check(), READY_CHECK_RETRY_MS);
	};
	setTimeout(() => void check(), 0);
}
