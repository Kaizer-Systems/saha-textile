import { describe, expect, it } from 'vitest';

import { businessReceiptData, journalData, orderReceiptData, placeOfSupply } from '../src/documents/record-prints';

const seller = { name: 'Saha Textile', lines: [] };

describe('receipt vouchers for orders, edges', () => {
	const payment = {
		id: 'pay_1',
		method: 'cheque',
		amountINR: 500,
		reference: null,
		gateway: null,
		receivedOn: null,
		receiptNumber: null,
		recordedAt: '2026-11-21T20:00:00.000Z',
	};

	it('a receipt with no number, the day in India, an unknown method and no reference', () => {
		const data = orderReceiptData(
			{ orderNumber: 'ST-1', buyer: { name: 'Asha Roy' } } as never,
			payment as never,
			seller,
			'IN',
		);
		expect(data).toMatchObject({ number: '', date: '22 Nov 2026' });
		expect(data.values).toMatchObject({ method: 'cheque', reference: '', placeOfSupply: '' });
		expect(data.parties['payer']?.lines).toEqual(['Asha Roy']);
	});

	it('is dated the day it was issued, with the day the money came beside it; a money receipt says no tax on an advance', () => {
		const print = (issued: object, receivedOn: string) =>
			orderReceiptData(
				{ orderNumber: 'ST-1', buyer: { name: 'Asha Roy' } } as never,
				{ ...payment, receiptNumber: 'RC/1', receivedOn } as never,
				seller,
				'IN',
				issued as never,
			);
		const advance = print({ paper: 'receipt', issuedOn: '2026-11-24' }, '2026-11-22');
		expect(advance.values['date']).toBe('24 Nov 2026 (received on 22 Nov 2026)');
		const settled = print({ paper: 'moneyReceipt', issuedOn: '2026-11-22' }, '2026-11-22');
		expect([settled.title, settled.values['date']]).toEqual(['Money receipt', '22 Nov 2026']);
		expect(settled.values['taxOnAdvance']).toBe('');
		expect(advance.values['taxOnAdvance']).not.toBe('');
	});

	it('takes the gateway’s reference, the delivery address when there is no billing one, and no buyer at all', () => {
		const delivery = { fullName: 'Asha Roy', line1: '1 Lake Road', city: 'Kolkata', country: 'IN' };
		const data = orderReceiptData(
			{ orderNumber: 'ST-1', addresses: { delivery } } as never,
			{ ...payment, gateway: { reference: 'pay_X' } } as never,
			seller,
			'IN',
		);
		expect(data.values['reference']).toBe('pay_X');
		expect(data.parties['payer']?.lines).toEqual(['Asha Roy', '1 Lake Road', 'Kolkata']);
		const nobody = orderReceiptData({ orderNumber: 'ST-1' } as never, payment as never, seller, 'IN');
		expect(nobody.parties['payer']?.lines).toEqual([]);
	});

	it('names a State code the GST list does not know by the address’s State, or nothing', () => {
		const address = { fullName: 'A', line1: 'B', country: 'IN', gstStateCode: '99' };
		expect(placeOfSupply({ ...address, state: 'West Bengal' } as never, 'IN')).toBe('West Bengal (99)');
		expect(placeOfSupply(address as never, 'IN')).toBe(' (99)');
		expect(placeOfSupply({ ...address, gstStateCode: undefined } as never, 'IN')).toBe('');
	});
});

describe('receipts on account and journal vouchers, edges', () => {
	const business = {
		legalName: 'Boutique Nila',
		gstin: '99AAACB1234F1Z5',
		registeredAddress: { line: '4 Park Street', city: 'Kolkata', pin: '700016' },
	};
	const entry = {
		side: 'receivable',
		kind: 'receipt',
		amountINR: -100,
		documentNumber: null,
		note: null,
		at: '2026-11-21T06:00:00.000Z',
	};

	it('a business receipt without a note or number, its State unknown to the GST list', () => {
		const data = businessReceiptData(business as never, entry as never, seller);
		expect(data.number).toBe('');
		expect(data.values).toMatchObject({ method: '', reference: '', placeOfSupply: ' (99)' });
		const cheque = businessReceiptData(business as never, { ...entry, note: 'Cheque' } as never, seller);
		expect(cheque.values).toMatchObject({ method: 'Cheque', reference: '' });
		// A card or cash payment (and a payment back by either) is named in words on its receipt.
		for (const [method, words] of [
			['card', 'Card'],
			['cash', 'Cash'],
		])
			expect(
				orderReceiptData(
					{ orderNumber: 'ST-1' } as never,
					{
						method,
						receivedOn: '2026-11-21',
						recordedAt: '2026-11-21T06:00:00.000Z',
						amountINR: 100,
					} as never,
					seller,
					'IN',
				).values,
			).toMatchObject({
				method: words,
			});
	});

	it('a business without a GSTIN has no place of supply and no GSTIN line', () => {
		const data = businessReceiptData({ ...business, gstin: null } as never, entry as never, seller);
		expect(data.values['placeOfSupply']).toBe('');
		expect(data.parties['payer']?.lines).toEqual(['Boutique Nila', '4 Park Street, Kolkata, 700016']);
	});

	it('a journal of a reversal, and an empty journal', () => {
		const reversal = journalData(business as never, [{ ...entry, kind: 'reversal', note: null }] as never, seller);
		expect(reversal.values['narration']).toBe('Set-off reversed');
		expect(reversal.rows?.[0]?.cells['account']).toBe('Receivable from Boutique Nila');
		// Set off 10,400 with TDS on both sides: each has its line, and the entry comes to the same on both sides.
		const tds = { tdsINR: 100, tdsDeducted: { amountINR: 104, section: '194C' } };
		const papers = {
			bills: [{ number: 'PE/1' }],
			orders: [{ orderNumber: 'ST-7' }],
			openings: [{ number: 'NT/118' }],
		};
		const both = (kind: string, sign: number) =>
			journalData(
				business as never,
				[
					{ ...entry, kind, amountINR: -10_504 * sign },
					{ ...entry, kind, side: 'payable', amountINR: -10_500 * sign },
				] as never,
				seller,
				{ ...tds, ...papers } as never,
			);
		const cells = (kind: string, sign: number) =>
			both(kind, sign).rows?.map((row) => [row.cells['account'], row.cells['debit'], row.cells['credit']]);
		expect(cells('setOff', 1)).toEqual([
			['Receivable from Boutique Nila', '', '₹10,504.00'],
			['Payable to Boutique Nila', '₹10,500.00', ''],
			['TDS payable', '', '₹100.00'],
			['TDS receivable', '₹104.00', ''],
		]);
		expect(cells('reversal', -1)).toEqual([
			['Receivable from Boutique Nila', '₹10,504.00', ''],
			['Payable to Boutique Nila', '', '₹10,500.00'],
			['TDS payable', '₹100.00', ''],
			['TDS receivable', '', '₹104.00'],
		]);
		expect(both('setOff', 1).values['narration']).toBe('Set-off: PE/1 against ST-7, NT/118');
		const empty = journalData(business as never, [], seller);
		expect(empty).toMatchObject({ number: '', date: '' });
		expect(empty.values).toMatchObject({ voucherNo: '', date: '', narration: 'Set-off' });
	});
});
