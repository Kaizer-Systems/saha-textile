import { vi } from 'vitest';

/**
 * `ProductRepository.change` over a test's own `save`: the test is handed the whole product as the change leaves it.
 * What the real one writes, and what it leaves alone, is tested on the database (`product-changes.persistence.test.ts`).
 */
export const changeThrough = (save: (after: never) => unknown) =>
	vi.fn(async (_before: unknown, after: unknown, _options?: unknown): Promise<unknown> => {
		await save(after as never);
		return after;
	});
