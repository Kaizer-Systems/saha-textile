import type { OrderPayment, PaymentRequest } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { isBalanceShare, moneyAllowsCancel, recordedMoneyOn } from '../src';

type Paid = Pick<OrderPayment, 'method' | 'state'>;
const paid = (method: Paid['method'], state: Paid['state'] = 'received'): Paid => ({ method, state });
const link = (status: PaymentRequest['status']) => ({ status });

describe('the money on an order that waits for payment', () => {
	it.each([
		['nothing recorded', [], [], 'none'],
		['a payment that bounced, failed or went back', [paid('upi', 'void'), paid('card', 'failed')], [], 'none'],
		['a payment given back in full', [paid('bankTransfer', 'refunded')], [], 'none'],
		['a payment staff recorded', [paid('bankTransfer')], [], 'payment'],
		['a transfer still expected', [paid('bankTransfer', 'pending')], [], 'payment'],
		['a payment given back in part', [paid('gateway', 'partRefunded')], [], 'payment'],
		['the wallet’s and the gift cards’ shares', [paid('wallet'), paid('giftCard')], [], 'share'],
		['a share given back in part', [paid('wallet', 'partRefunded')], [], 'payment'],
		['a share beside a payment', [paid('wallet'), paid('upi')], [], 'payment'],
		['a link that can be paid', [], [link('replaced'), link('active')], 'link'],
		['a link beside a share', [paid('wallet')], [link('active')], 'link'],
		[
			'links that ended',
			[paid('giftCard')],
			[link('paid'), link('expired'), link('cancelled'), link('replaced'), link('failed')],
			'share',
		],
	] as const)('%s', (_what, payments, links, money) => {
		expect(recordedMoneyOn(payments, links)).toBe(money);
	});

	it('lets the order be cancelled only with nothing on it, or with shares that go back at once', () => {
		expect(moneyAllowsCancel('none')).toBe(true);
		expect(moneyAllowsCancel('share')).toBe(true);
		for (const money of ['payment', 'link', 'atGateway', 'unanswered'] as const)
			expect(moneyAllowsCancel(money)).toBe(false);
		expect(isBalanceShare(paid('wallet', 'refunded'))).toBe(false);
		expect(isBalanceShare(paid('cash'))).toBe(false);
	});
});
