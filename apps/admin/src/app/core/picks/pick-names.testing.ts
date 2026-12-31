import { vi } from 'vitest';

import { PickNames } from './pick-names';

/** The names of a page's picks as a test knows them, so no list is read: hand it to the page's own `providers`. */
export function namesKnown() {
	const need = vi.fn((_kind: string, _ids: readonly string[]) => undefined);
	return { provide: PickNames, useValue: { need, nameOf: (_kind: string, id: string) => `name of ${id}` }, need };
}
