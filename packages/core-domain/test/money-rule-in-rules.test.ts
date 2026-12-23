import { describe, expect, it } from 'vitest';

import { restockCost, writeOffInputTax } from '../src/invoicing/credit-note-rules';
import { stockAdjustmentPosting } from '../src/invoicing/stock-adjustment-rules';
import { inRupees } from '../src/ledger/expense-bills';
import { drawnValueINR, splitArrived } from '../src/locations/transfer-rules';
import { orderBalance } from '../src/orders/balance';
import { allocateReceipt, checkCredit, manualPaymentEffect } from '../src/orders/payment-policies';
import { orderChildMoney } from '../src/orders/set-lines';
import { settlementOpen } from '../src/purchasing/purchase-return-rules';
import { fifoDraw, layersValue, onHandValue } from '../src/purchasing/stock-rules';
import { roundINR } from '../src/shipping/engine';
import { foreignAmountFromINR } from '../src/shipping/gateway-route';

/**
 * The owner's money rule (19 Dec 2026) in each rule that stores an amount: to the paisa, under half down, half and over
 * up, a negative like its positive. Each case lands on half a paisa where the old `Math.round(x * 100) / 100` read the
 * float just under the half and rounded down (or rounded a negative half toward zero).
 */

describe('money rule: orders', () => {
	it('keeps an order balance to the paisa, half up', () => {
		const balance = orderBalance({ lineTotalsINR: [10_000.005], couponINR: 0, shippingINR: 0, payments: [] });
		expect(balance).toMatchObject({ goodsINR: 10_000.01, totalINR: 10_000.01, dueINR: 10_000.01 });
	});

	it('rounds what a payment leaves due, a credit check and a receipt split, half away from zero', () => {
		const balance = orderBalance({ lineTotalsINR: [10_000.01], couponINR: 0, shippingINR: 0, payments: [] });
		expect(manualPaymentEffect(balance, 0.005)).toEqual({ kind: 'leavesDue', dueINR: 10_000.01 });
		// Owing more than the limit leaves a negative amount available: −₹2.675 is −₹2.68, not −₹2.67.
		expect(
			checkCredit({
				standing: 'active',
				limitINR: 0,
				outstandingINR: 2.675,
				orderINR: 0,
				businessAccounts: true,
			}).availableINR,
		).toBe(-2.68);
		expect(allocateReceipt([{ orderId: 'o1', dueINR: 20_000, placedAt: '2026-12-01' }], 10_000.005)).toEqual({
			allocations: [{ orderId: 'o1', amountINR: 10_000.01 }],
			unallocatedINR: 0,
		});
	});

	it('rounds a set piece’s unit price half up: two pieces for ₹20,000.01 are ₹10,000.01 each', () => {
		const [piece] = orderChildMoney([{ role: 'piece', key: 'a', quantity: 2, priceINR: 20_000.01 }], 1);
		expect(piece).toMatchObject({ unitPriceINR: 10_000.01, lineTotalINR: 20_000.01 });
	});
});

describe('money rule: shipping and foreign amounts', () => {
	it('rounds a delivery charge to the paisa, half away from zero', () => {
		expect(roundINR(10_000.005)).toBe(10_000.01);
		expect(roundINR(-2.675)).toBe(-2.68);
		expect(roundINR(-0.004)).toBe(0);
	});

	it('rounds a foreign amount to the cent, half up: ₹10,248.40 at 0.0125 is 128.105, so 128.11', () => {
		expect(foreignAmountFromINR(10_248.4, 0.0125, 0)).toBe(128.11);
	});

	it('turns a foreign bill line into rupees half up: 100.03 at ₹83.50 is ₹8,352.505, so ₹8,352.51', () => {
		expect(inRupees([{ taxableINR: 0, foreignAmount: 100.03 }], 83.5)).toEqual([
			{ taxableINR: 8_352.51, foreignAmount: 100.03 },
		]);
	});
});

describe('money rule: stock at cost', () => {
	// Three pieces at ₹3,333.365 (a unit cost kept to four places) are ₹10,000.095: ₹10,000.10.
	const layer = { id: 'l1', receivedAt: '2026-12-01', quantityRemaining: 3, unitCostINR: 3_333.365 };

	it('values FIFO draws, what is left and what is on hand half up', () => {
		expect(fifoDraw([layer], 3, 'piece').valueINR).toBe(10_000.1);
		expect(layersValue([layer])).toBe(10_000.1);
		expect(onHandValue([layer], 3)).toEqual({ valueINR: 10_000.1, uncosted: 0 });
	});

	it('values a transfer’s drawn layers and what is short half up', () => {
		const drawn = [{ layerId: 'l1', quantity: 3, unitCostINR: 3_333.365, receivedAt: '2026-12-01' }];
		expect(drawnValueINR(drawn)).toBe(10_000.1);
		expect(splitArrived(drawn, 0).shortValueINR).toBe(10_000.1);
	});

	it('values pieces back in stock and their input tax half up', () => {
		const back = [{ outcome: 'restock' as const, quantity: 3, unitCostINR: 3_333.365 }];
		expect(restockCost(back)).toBe(10_000.1);
		// 5% of 1,000,010 paise is 50,000.5 paise: 50,001 paise, ₹500.01 (the old cost of 1,000,009 paise gave ₹500.00).
		expect(writeOffInputTax([{ outcome: 'write_off', quantity: 3, unitCostINR: 3_333.365, ratePercent: 5 }])).toBe(
			500.01,
		);
	});

	it('posts a stock adjustment of ₹10,000.005 as 1,000,001 paise', () => {
		expect(stockAdjustmentPosting('remove', 10_000.005)).toEqual([
			{ role: 'stock_loss', debitPaise: 1_000_001 },
			{ role: 'stock_in_hand', creditPaise: 1_000_001 },
		]);
	});

	it('leaves a purchase return’s open part to the paisa, half up', () => {
		expect(settlementOpen(10_000.005, 0)).toBe(10_000.01);
	});
});
