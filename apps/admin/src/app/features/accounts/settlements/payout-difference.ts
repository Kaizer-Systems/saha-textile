import { rupees } from '@features/accounts/ledger-helpers';

import type { Settlement } from '@saha-textile/contracts';

/**
 * Brief 26 revision 8 (E4): a payout against what its payments should have brought, in words: "none", or "charged
 * ₹16.00 more on 1 payment". Null when no payment in it said what it would cost.
 */
export function payoutDifference(
	payout: Partial<Pick<Settlement, 'expectedPaise' | 'differencePaise' | 'differingRows'>>,
): { key: string; params: Record<string, string | number>; differs: boolean } | null {
	if (payout.expectedPaise === null || payout.expectedPaise === undefined) return null;
	const difference = payout.differencePaise ?? 0;
	if (difference === 0) return { key: 'stl_difference_none', params: {}, differs: false };
	const count = payout.differingRows ?? 0;
	const way = difference < 0 ? 'more' : 'less';
	return {
		key: `stl_difference_${way}_${count === 1 ? 'one' : 'many'}`,
		params: { amount: rupees(Math.abs(difference)), count },
		differs: true,
	};
}
