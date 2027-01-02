const KEY = 'st_notify_intent';
const MAX_AGE_MS = 30 * 60 * 1000;

/** "Tell me when it's back", asked before signing in, as this tab keeps it until the shop has answered (`KeptStockAlerts`). */
export interface NotifyIntent {
	slug: string;
	variant: string;
	at: number;
	/** The account it was first sent for; null until then. It is never sent for another one. */
	by: string | null;
}

const isIntent = (row: unknown): row is NotifyIntent => {
	if (!row || typeof row !== 'object') return false;
	const { slug, variant, at, by } = row as Record<keyof NotifyIntent, unknown>;
	return (
		typeof slug === 'string' &&
		typeof variant === 'string' &&
		typeof at === 'number' &&
		(by === null || typeof by === 'string')
	);
};
const others = (kept: NotifyIntent[], { slug, variant }: Pick<NotifyIntent, 'slug' | 'variant'>) =>
	kept.filter((row) => row.slug !== slug || row.variant !== variant);

function write(storage: Storage, kept: NotifyIntent[]): void {
	if (kept.length) storage.setItem(KEY, JSON.stringify(kept));
	else storage.removeItem(KEY);
}

/** What is still waiting, oldest first; each for 30 minutes. */
export function readNotifyIntents(storage: Storage, now = Date.now()): NotifyIntent[] {
	try {
		const parsed: unknown = JSON.parse(storage.getItem(KEY) ?? '[]');
		return Array.isArray(parsed) ? parsed.filter(isIntent).filter((row) => now - row.at <= MAX_AGE_MS) : [];
	} catch {
		return [];
	}
}

/** Keeps one request, beside those for other products. The same one asked again counts from now. */
export function rememberNotifyIntent(storage: Storage, slug: string, variant: string, now = Date.now()): void {
	const intent = { slug, variant, at: now, by: null };
	write(storage, [...others(readNotifyIntents(storage, now), intent), intent]);
}

/** Notes whom a request is sent for, before it goes. */
export function claimNotifyIntent(storage: Storage, intent: NotifyIntent, by: string): NotifyIntent {
	const claimed = { ...intent, by };
	write(storage, [...others(readNotifyIntents(storage), intent), claimed]);
	return claimed;
}

/** The shop has answered it. One asked again meanwhile stays. */
export function forgetNotifyIntent(storage: Storage, { slug, variant, at }: NotifyIntent): void {
	write(
		storage,
		readNotifyIntents(storage).filter((row) => row.slug !== slug || row.variant !== variant || row.at !== at),
	);
}
