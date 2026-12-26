import {
	BillSeenBeforeError,
	type BillKeyHolder,
	type SupplierBillRegisterPort,
	starterTemplates,
} from '@saha-textile/core-domain';

import { BillRegister } from '../src/purchasing/bill-register';

/** The law years the app ships with (RS-YEARS): a supplier's paper is counted in its GST financial year. */
const lawYears = () => {
	const content = starterTemplates('2026-12-01T00:00:00.000Z')
		.find((template) => template.code === 'RS-YEARS')
		?.versions.at(-1)?.content;
	return content?.kind === 'taxRules' ? content.entries : [];
};

/** The register of supplier papers kept in memory: each key held by one document at a time, as the store keeps it. */
export function billsInMemory() {
	const held = new Map<string, BillKeyHolder>();
	const same = (a: Pick<BillKeyHolder, 'kind' | 'id'>, b: Pick<BillKeyHolder, 'kind' | 'id'> | null) =>
		a.kind === b?.kind && a.id === b.id;
	const other = (keys: readonly string[], own: Pick<BillKeyHolder, 'kind' | 'id'> | null) => {
		for (const key of keys) {
			const holder = held.get(key);
			if (holder && !same(holder, own)) return { key, holder, claimedAt: '2026-11-20T06:00:00.000Z' };
		}
		return null;
	};
	const port = {
		heldByAnother: async (keys, own) => other(keys, own),
		hold: async (holder, keys) => {
			if (other(keys, holder)) throw new BillSeenBeforeError(keys);
			for (const [key, by] of held) if (same(by, holder)) held.delete(key);
			for (const key of keys) held.set(key, holder);
		},
		release: async (holder) => {
			for (const [key, by] of held) if (same(by, holder)) held.delete(key);
		},
	} satisfies SupplierBillRegisterPort;
	const register = new BillRegister(
		port,
		{ years: async () => ({ gstYears: lawYears(), booksStartMonth: 4 }) },
		{ findManyByIds: async () => [] },
		{ findByGstin: async () => null },
	);
	return { register, held };
}
