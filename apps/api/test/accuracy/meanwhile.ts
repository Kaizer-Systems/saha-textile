import { AsyncLocalStorage } from 'node:async_hooks';

import { vi } from 'vitest';

/** Taken before any step runs: what is done through it never joins the transaction of a step under way. */
const outside = AsyncLocalStorage.snapshot();

/**
 * What another person saves in the middle of a step. The next call of `method` lets `change` be saved whole, as another
 * copy of the API would save it, `before` it reads or `after` it has read; then its own step goes on. A step the database
 * runs again reads without waiting. Tells how often the method was called, so a test knows whether the step ran again.
 */
export function meanwhile<Store extends object, Method extends keyof Store & string>(
	store: Store,
	method: Method,
	when: 'before' | 'after',
	change: () => Promise<unknown>,
): { calls: () => number } {
	const real = store[method] as (...args: unknown[]) => Promise<unknown>;
	let calls = 0;
	vi.spyOn(store as Record<string, (...args: unknown[]) => unknown>, method).mockImplementation(async function (
		this: Store,
		...args: unknown[]
	) {
		calls += 1;
		if (calls > 1) return real.apply(this, args);
		if (when === 'before') await outside(change);
		const found = await real.apply(this, args);
		if (when === 'after') await outside(change);
		return found;
	});
	return { calls: () => calls };
}
