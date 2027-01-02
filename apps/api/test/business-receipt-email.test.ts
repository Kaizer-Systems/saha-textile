import { LedgerEntry, type OrderPayment } from '@saha-textile/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BusinessReceiptEmail } from '../src/admin-orders/business-receipt-email';
import { waitingMessagesInMemory } from './waiting-messages-copy';

const row = (over: Partial<LedgerEntry> = {}) =>
	LedgerEntry.parse({
		id: 'led_1',
		businessId: 'biz_1',
		side: 'receivable',
		kind: 'receipt',
		amountINR: -18_400,
		documentType: 'receipt',
		documentId: 'rcpt_1',
		documentNumber: 'RC/26-27/000457',
		method: 'upi',
		reference: '402112345678',
		at: '2026-11-20T06:00:00.000Z',
		by: 'adm_1',
		...over,
	});
const business = { id: 'biz_1', legalName: 'Bose Textiles Pvt Ltd' };

describe('the email of a receipt on a business’s account (bz06)', () => {
	let waiting: ReturnType<typeof waitingMessagesInMemory>;
	let receipt: LedgerEntry;
	/** What the account holds of the receipt: its own row, and what took it back. */
	let rows: LedgerEntry[];
	const sendBusinessReceipt = vi.fn(async (..._told: unknown[]): Promise<'done' | 'held'> => 'done');
	const emails = () =>
		new BusinessReceiptEmail(
			waiting.service,
			{ sendBusinessReceipt } as never,
			{
				receiptRow: async () => receipt,
				get: async () => business,
				receivableINR: async () => 15_000,
			} as never,
			{ settledBy: async () => [{ id: 'open_1', number: 'GS/114', share: {} }] } as never,
			{ forDocument: async () => rows },
			{
				listByReceiptNumber: async () =>
					[{ orderId: 'ord_a' }, { orderId: 'ord_gone' }, { orderId: 'ord_b' }] as OrderPayment[],
			},
			{
				findById: async (id) =>
					id === 'ord_gone' ? null : ({ orderNumber: `ST-${id.slice(-1).toUpperCase()}` } as never),
			},
		);

	beforeEach(() => {
		waiting = waitingMessagesInMemory();
		receipt = row();
		rows = [receipt];
		sendBusinessReceipt.mockReset().mockResolvedValue('done');
	});

	it('names what the receipt settled, the older bills first, and the balance left', async () => {
		const email = emails();
		await email.keep(receipt, {});
		// The row names the receipt and nothing of what the email says.
		expect([...waiting.rows.values()]).toMatchObject([{ kind: 'business_receipt', recordId: 'led_1', about: {} }]);
		await email.send(receipt);
		expect(sendBusinessReceipt).toHaveBeenCalledExactlyOnceWith(
			business,
			receipt,
			['GS/114', 'ST-A', 'ST-B'],
			15_000,
		);
		expect(waiting.rows.size).toBe(0);
	});

	it('asks for no orders by a number the receipt never got', async () => {
		receipt = row({ documentNumber: null });
		await emails().send(receipt);
		expect(sendBusinessReceipt.mock.calls[0]?.[2]).toEqual(['GS/114']);
	});

	it('says nothing of a receipt taken back meanwhile', async () => {
		rows.push(row({ id: 'led_2', kind: 'receiptBounced', amountINR: 18_400 }));
		const email = emails();
		await email.keep(receipt, {});
		await email.send(receipt);
		expect(sendBusinessReceipt).not.toHaveBeenCalled();
		expect(waiting.rows.size).toBe(0);
	});

	it('stays on the list while another copy sends it, and when ours could not', async () => {
		const email = emails();
		await email.keep(receipt, {});
		sendBusinessReceipt.mockResolvedValueOnce('held');
		await email.send(receipt);
		sendBusinessReceipt.mockRejectedValueOnce(new Error('the database did not answer'));
		await email.send(receipt);
		expect(waiting.rows.size).toBe(1);
	});
});
