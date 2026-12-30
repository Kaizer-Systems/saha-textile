import { describe, expect, it } from 'vitest';

import { PaymentMethod, WalletEntry, WalletListQuery, WalletView } from '../src/index';

/** The customer wallet (owner, 29 Nov 2026). */

describe('customer wallet contracts', () => {
	const entry = {
		id: 'wal_1',
		customerId: 'cus_1',
		kind: 'refund',
		amountINR: 9_400,
		balanceAfterINR: 9_400,
		orderId: 'ord_1',
		orderNumber: 'ST-2611-482190',
		document: { type: 'refundVoucher', id: 'rf_1', number: 'RF/26-27/000019' },
		key: 'refundVoucher:rf_1:refund',
		at: '2026-11-27T10:00:00.000Z',
	};

	it('reads an entry with its defaults, and refuses one that moves nothing', () => {
		expect(WalletEntry.parse(entry)).toMatchObject({ note: '', by: null });
		expect(WalletEntry.safeParse({ ...entry, amountINR: 0 }).error?.issues[0]?.message).toBe('wallet_entry_zero');
	});

	it('names the payments a refund came from, and leaves them out of an entry from before', () => {
		const from = [
			{ paymentId: 'pay_1', amountINR: 9_000 },
			{ paymentId: 'pay_2', amountINR: 400 },
		];
		expect(WalletEntry.parse({ ...entry, from }).from).toEqual(from);
		expect('from' in WalletEntry.parse(entry)).toBe(false);
		const nothing = [{ paymentId: 'pay_1', amountINR: 0 }];
		expect(WalletEntry.safeParse({ ...entry, from: nothing }).success).toBe(false);
	});

	it('pages by 20 unless asked, and takes the wallet as a way to pay', () => {
		expect(WalletListQuery.parse({})).toEqual({ page: 1, pageSize: 20 });
		// W21: a statement for a period, in Indian days.
		expect(WalletListQuery.parse({ from: '2026-04-01', to: '2026-11-30' })).toMatchObject({
			from: '2026-04-01',
			to: '2026-11-30',
		});
		expect(WalletListQuery.safeParse({ from: '1 Apr 2026' }).success).toBe(false);
		expect(PaymentMethod.parse('wallet')).toBe('wallet');
	});

	it('reads a wallet view whose older entries carry no reason and which no dispute holds (wallet brief W7, W23)', () => {
		const view = WalletView.parse({
			customerId: 'cus_1',
			balanceINR: 9_400,
			entries: [entry],
			total: 1,
			page: 1,
			pageSize: 20,
		});
		expect(view).toMatchObject({ heldINR: 0, holds: [], openingINR: 0 });
		expect(view.entries[0]?.reason).toBeNull();
		expect(
			WalletView.parse({
				customerId: 'cus_1',
				balanceINR: 4_680,
				heldINR: 4_680,
				holds: [{ orderNumber: 'ST-2611-881068', amountINR: 4_680, since: '2026-11-30T04:00:00.000Z' }],
				entries: [{ ...entry, reason: 'returned' }],
				total: 1,
				page: 1,
				pageSize: 20,
			}).entries[0]?.reason,
		).toBe('returned');
	});
});
