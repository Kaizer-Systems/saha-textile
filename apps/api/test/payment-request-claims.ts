import { PaymentRequestAttempt, type PaymentRequest } from '@saha-textile/contracts';
import type { PaymentRequestChange, PaymentRequestEnd } from '@saha-textile/core-domain';

/**
 * The payment request repository's claim and guarded writes, in memory (`claimCancel`, `releaseCancel`, `endActive`,
 * `change`, `addAttempts`, `addSend`), for the service tests: one holder at a time while the request is active, taken
 * over once the holder's time has run out on `clock`; only an active request ends; each write changes its own fields.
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
			if (row) Object.assign(row, end, { askAgainAt: new Date(clock()).toISOString() });
			return !!row;
		},
		change: async (
			id: string,
			from: readonly PaymentRequest['status'][] | null,
			set: PaymentRequestChange,
		): Promise<boolean> => {
			const row = rows().find((request) => request.id === id && (!from || from.includes(request.status)));
			if (row) Object.assign(row, set);
			return !!row;
		},
		addAttempts: async (id: string, attempts: PaymentRequest['attempts']): Promise<void> => {
			// As the real one is read back: an attempt our records don't take fails the whole step.
			for (const attempt of attempts) PaymentRequestAttempt.parse(attempt);
			const row = rows().find((request) => request.id === id);
			const known = new Set(row?.attempts.map((attempt) => attempt.gatewayReference));
			if (row)
				row.attempts = [
					...row.attempts,
					...attempts.filter((attempt) => !attempt.gatewayReference || !known.has(attempt.gatewayReference)),
				];
		},
		addSend: async (id: string, send: PaymentRequest['sends'][number]): Promise<void> => {
			const row = rows().find((request) => request.id === id);
			if (row) row.sends = [...row.sends, send];
		},
	};
}
