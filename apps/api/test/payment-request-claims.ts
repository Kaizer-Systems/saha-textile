import type { PaymentRequest } from '@saha-textile/contracts';
import type { PaymentRequestEnd } from '@saha-textile/core-domain';

/**
 * The payment request repository's claim and guarded end, in memory (`claimCancel`, `releaseCancel`, `endActive`), for
 * the service tests: one holder at a time while the request is active, taken over once the holder's time has run out
 * on `clock`; and only an active request ends.
 */
export function cancelClaims(rows: () => readonly PaymentRequest[], clock: () => number = () => Date.now()) {
	const held = new Map<string, { holder: string; until: number }>();
	return {
		held,
		claimCancel: async (id: string, holder: string, forMs: number): Promise<PaymentRequest | null> => {
			const row = rows().find((request) => request.id === id);
			const claim = held.get(id);
			if (!row || row.status !== 'active' || (claim && claim.until >= clock())) return null;
			held.set(id, { holder, until: clock() + forMs });
			return row;
		},
		releaseCancel: async (id: string, holder: string): Promise<void> => {
			if (held.get(id)?.holder === holder) held.delete(id);
		},
		endActive: async (id: string, end: PaymentRequestEnd): Promise<boolean> => {
			const row = rows().find((request) => request.id === id && request.status === 'active');
			if (row) Object.assign(row, end);
			return !!row;
		},
	};
}
