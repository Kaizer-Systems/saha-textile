import { describe, expect, it } from 'vitest';

import { PaymentMethod, WalletEntry, WalletListQuery } from '../src/index';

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

	it('pages by 20 unless asked, and takes the wallet as a way to pay', () => {
		expect(WalletListQuery.parse({})).toEqual({ page: 1, pageSize: 20 });
		expect(PaymentMethod.parse('wallet')).toBe('wallet');
	});
});
