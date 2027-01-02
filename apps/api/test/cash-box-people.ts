import { locationScope } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { CashPayments } from '../src/cash/cash-payments';

/**
 * Who may pay out of which cash box, for a test: the real `CashPayments` over the cash boxes given (on the
 * cash ledger `led_cash`, or the one named), with the real rule for where a person works (`locationScope`). The people:
 * `adm_bar` works at Baranagar, `adm_gar` at Gariahat; `person(id, true)` is an Administrator. Where they work is read
 * each time, as the real service reads it, so a test may hand its own `worksAt` and change it on the way.
 */
const PLACES = ['loc_bar', 'loc_gar'];
const WORKS_AT: Readonly<Record<string, string[]>> = { adm_bar: ['loc_bar'], adm_gar: ['loc_gar'] };

export const person = (userId: string, administrator = false): AuthenticatedPrincipal => ({
	userId,
	sessionId: `ses_${userId}`,
	audience: 'admin',
	role: 'staff',
	permissions: ['refund.action'],
	administrator,
});

export function cashPaymentsOver(
	boxes: () => Promise<readonly { ledgerId: string; locationId: string }[]>,
	cashLedger = 'led_cash',
	worksAtNow: Readonly<Record<string, string[]>> = WORKS_AT,
): CashPayments {
	const chart = async () => ({
		ledgers: [{ id: cashLedger, groupId: 'g_cash', active: true }],
		groups: [{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null }],
	});
	const access = async (principal: AuthenticatedPrincipal | undefined) => {
		const worksAt = worksAtNow[principal?.userId ?? ''];
		const user = worksAt
			? { worksAt, homeLocationId: null, maySeeAll: false, maySwitch: false, currentLocationId: null }
			: null;
		const scope = locationScope(user, { superAdmin: !!principal?.administrator, activeIds: PLACES });
		return { all: scope.all, locationIds: scope.ids };
	};
	return new CashPayments({ boxes } as never, {} as never, {} as never, { chart } as never, { access } as never);
}
