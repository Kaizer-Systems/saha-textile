import { type PayrollRow, type PurchaseReturn, TaxInvoice } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { payslipData } from '../src/documents/payslip-print';
import { purchaseOrderData } from '../src/documents/purchase-order';
import { purchaseReturnData } from '../src/documents/purchase-prints';
import { creditPaymentLine, taxInvoiceData } from '../src/documents/tax-invoice-print';

/** What the prints say in the cases their own specs leave out: a bill on credit, an open price, a return note, commission. */

const seller = { name: 'K.R. Marketing', lines: ['Barasat, West Bengal'] };

describe('a tax invoice on credit, sold at a counter (picture 22, f4)', () => {
	const party = { name: 'Rang Mahal', gstin: null, address: 'Barasat', stateCode: '19' };
	const invoice = TaxInvoice.parse({
		id: 'ti_1',
		number: 'TI/26-27/000001',
		date: '2026-12-22',
		gstRegistrationId: 'reg_wb',
		gstin: '19DBYPS6736R1ZZ',
		locationId: 'loc_bar',
		orderId: 'ord_1',
		orderNumber: 'ST-2612-000001',
		seller: { ...party, gstin: '19DBYPS6736R1ZZ' },
		buyer: party,
		placeOfSupply: '19',
		interState: false,
		lines: [
			{
				lineId: 'a',
				sku: 'S1',
				title: 'Saree',
				hsn: '5007',
				quantity: 1,
				unitPriceINR: 1_050,
				ratePercent: 5,
				taxableINR: 1_000,
				cgstINR: 25,
				sgstINR: 25,
				totalINR: 1_050,
			},
		],
		taxableINR: 1_000,
		cgstINR: 25,
		sgstINR: 25,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 1_050,
		createdAt: '2026-12-22T10:00:00.000Z',
	});

	it('says how long the credit is and the day the payment is due, one day in the singular', () => {
		expect(creditPaymentLine({ days: 30, dueOn: '2027-01-21' })).toBe(
			'Not paid yet · on 30 days’ credit · payment due by 21 Jan 2027',
		);
		expect(creditPaymentLine({ days: 1, dueOn: '2026-12-23' })).toBe(
			'Not paid yet · on 1 day’s credit · payment due by 23 Dec 2026',
		);
	});

	it('prints the salesman and the payment line only when the bill has them', () => {
		const payment = creditPaymentLine({ days: 30, dueOn: '2027-01-21' });
		const data = taxInvoiceData(invoice, seller, 'original', null, 'Sohini Pal', payment);
		expect(data.values).toMatchObject({ salesman: 'Sohini Pal', payment });
		const plain = taxInvoiceData(invoice, seller, 'original', null);
		expect(plain.values).not.toHaveProperty('salesman');
		expect(plain.values).not.toHaveProperty('payment');
	});

	it('prints the order date an invoice was issued with, none on an older one, and numbers the lines in their column', () => {
		const made = taxInvoiceData({ ...invoice, orderDate: '2026-11-22' }, seller, 'original', null);
		expect(made.values['orderDate']).toBe('22 Nov 2026');
		expect(made.rows?.map(({ cells }) => [cells['index'], cells['item']])).toEqual(
			invoice.lines.map((line, at) => [String(at + 1), line.title]),
		);
		// Issued before the day was kept: it prints again without one, as it did.
		expect(taxInvoiceData(invoice, seller, 'original', null).values).not.toHaveProperty('orderDate');
	});
});

describe('a purchase order printed before its prices are agreed', () => {
	it('leaves the price, its GST and its amount open', () => {
		const data = purchaseOrderData(
			{
				id: 'po_1',
				number: 'PO/26-27/000001',
				supplierName: 'Bishnupur Weavers',
				expectedBy: '2026-12-01',
				deliverTo: 'Barasat\n11/1A K.B. Bose Road',
				noteToSupplier: null,
				createdAt: '2026-11-20T05:00:00.000Z',
				orderedValueINR: 0,
				lines: [
					{
						sku: 'FAB-1',
						title: 'Mulmul',
						optionsLabel: '',
						supplierItemCode: null,
						soldBy: 'piece',
						quantity: 2,
						agreedPriceINR: null,
						gstRatePct: null,
					},
				],
			} as never,
			null,
			seller,
		);
		expect(data.rows?.[0]?.cells).toMatchObject({ rate: '—', gstRate: '—', amount: '—' });
		expect(data.parties?.deliverTo?.lines).toEqual(['Barasat', '11/1A K.B. Bose Road']);
	});
});

describe('a purchase return note (PR series)', () => {
	const doc = {
		id: 'pr_1',
		paper: 'purchaseReturnNote',
		number: 'PR/26-27/000004',
		challanNumber: null,
		status: 'sent',
		sentAt: '2026-12-10T06:00:00.000Z',
		taxType: 'intra_state',
		reason: 'other',
		noteToSupplier: 'Two shades.',
		purchaseEntryNumber: 'PE/26-27/000016',
		supplierName: 'Bishnupur Weavers',
		lines: [],
		taxableINR: 1_000,
		cgstINR: 25,
		sgstINR: 25,
		igstINR: 0,
		totalINR: 1_050,
	} as unknown as PurchaseReturn;
	const entry = { billNumber: 'BW/1', billDate: '2026-11-20', lines: [] } as never;

	it('names our entry and the supplier’s bill, with the tax head it takes back', () => {
		const data = purchaseReturnData('debit-note', doc, entry, null, seller);
		expect(data).toMatchObject({
			doc: 'purchaseReturnNote',
			number: 'PR/26-27/000004',
			taxHeading: 'CGST + SGST',
			values: {
				returnNo: 'PR/26-27/000004',
				entryNo: 'PE/26-27/000016',
				billNo: 'BW/1',
				billDate: '20 Nov 2026',
			},
		});
		expect(data.totals?.totals?.map((row) => row.label)).toEqual(['Taxable value', 'CGST + SGST', 'Total']);
		expect(data.totals?.totals?.map((row) => row.value.replace(/[^\d.]/g, ''))).toEqual(
			['1000', '50', '1050'].map((value) => expect.stringMatching(new RegExp(`^${value}(\\.00)?$`))),
		);
	});

	it('leaves the bill out when its entry is gone, and the entry’s number when it had none', () => {
		const data = purchaseReturnData('debit-note', { ...doc, purchaseEntryNumber: null }, null, null, seller);
		expect(data.values).toMatchObject({ entryNo: '' });
		expect(data.values).not.toHaveProperty('billNo');
	});
});

describe('a payslip with sales commission and an expense claim (d3)', () => {
	const row = (over: Partial<PayrollRow>): PayrollRow => ({
		employeeId: 'emp_1',
		name: 'Sohini Pal',
		locationId: 'loc_bar',
		paidDays: 30,
		grossPaise: 20_000_00,
		pfWagesPaise: 0,
		pfEmployeePaise: 0,
		pfEmployerPaise: 0,
		epsPaise: 0,
		esiEmployeePaise: 0,
		esiEmployerPaise: 0,
		ptPaise: 0,
		tdsPaise: 0,
		advancePaise: 0,
		netPaise: 20_000_00,
		...over,
	});
	const commission = (earnedPaise: number) =>
		({
			earnedPaise,
			duePaise: earnedPaise,
			takenBackPaise: 0,
			deductionPaise: 0,
			entries: [],
			takeBacks: [],
		}) as unknown as NonNullable<PayrollRow['commission']>;
	const data = payslipData({
		seller,
		month: '2026-11',
		row: row({
			commission: commission(1_914_29),
			claims: [
				{ claimId: 'c1', number: 'EC/26-27/000003', headName: 'Travel', locationId: 'loc_bar', paise: 45_000 },
			],
		}),
		// October paid commission too; September had none and kept no figure for it.
		earlier: [row({ commission: commission(100_00) }), row({})],
		employee: {
			code: 'E015',
			designation: 'Sales',
			department: 'Sarees',
			joinedOn: '2025-04-01',
			leftOn: null,
			pan: 'ABCDE1234F',
			uan: '100200300400',
			esiNumber: '3100000001',
			bankAccount: '000012345678',
			dateOfBirth: null,
			structure: { basic: 20_000, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
		},
		locationName: 'Barasat',
		stateName: 'West Bengal',
		daysInMonth: 30,
		paidOn: '2026-12-01',
		rulesFrom: '2026-04-01',
		year: '2026-27',
		pfChargesPaise: 0,
	});
	const earnings = data.payTables?.earnings?.rows.map((r) => r.cells) ?? [];

	it('prints the commission as an earning, with the year’s so far', () => {
		expect(earnings).toContainEqual({
			head: 'Sales commission',
			monthlyRate: '₹0.00',
			thisMonth: '₹1,914.29',
			yearToDate: '₹2,014.29',
		});
	});

	it('prints the claim beside the wages, after the gross', () => {
		expect(earnings.at(-1)).toEqual({
			head: 'Travel · EC/26-27/000003 (expense claim, paid beside the wages)',
			thisMonth: '₹450.00',
		});
	});
});
