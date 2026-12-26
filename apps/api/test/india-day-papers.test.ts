import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { commissionStatementData } from '../src/documents/commission-statement-print';
import { returnNoteData } from '../src/documents/credit-note-print';
import { purchaseOrderData } from '../src/documents/purchase-order';
import { purchaseReturnData } from '../src/documents/purchase-prints';
import { revisionLetterData } from '../src/documents/revision-letter';
import { statementHtml, statementWorkbook } from '../src/gift-cards/gift-card-files';
import { PurchaseOrderDocument } from '../src/purchasing/purchase-order-document';
import { PurchasingPrints } from '../src/purchasing/purchasing-prints';
import { transferDocument } from '../src/transfers/transfer-print';

/**
 * A paper is dated by the day in India it was made on: 23:59 on 31 March and 02:00 on 1 April, whose UTC day is still
 * 31 March, print two different dates.
 */
const LATE_MARCH = '2027-03-31T18:29:59.999Z';
const EARLY_APRIL = '2027-03-31T20:30:00.000Z';
const DATES = [
	[LATE_MARCH, '31 Mar 2027'],
	[EARLY_APRIL, '1 Apr 2027'],
] as const;
const seller = { name: 'Saha Textile', lines: [] };

describe.each(DATES)('papers made at %s say %s', (at, printed) => {
	const order = {
		id: 'po_1',
		number: 'PO/1',
		supplierName: 'Bishnupur Weavers',
		expectedBy: '2027-05-05',
		deliverTo: 'Main shop',
		noteToSupplier: null,
		createdAt: at,
		orderedValueINR: 0,
		shopSnapshot: null,
		lines: [],
	} as never;

	it('a purchase order, on its format and on the built-in page', () => {
		const data = purchaseOrderData(order, null, seller);
		expect([data.date, data.values['date']]).toEqual([printed, printed]);
		const html = new PurchaseOrderDocument({} as never).html(
			order,
			null,
			{ legalName: '', tradeName: '', addressLines: [], gstin: null, phone: null, email: null } as never,
			{ hasLogo: false, shopName: 'Saha Textile', themeColor: null },
		);
		expect(html).toContain(`<td>PO/1</td><td>${printed}</td>`);
	});

	const purchaseReturn = {
		id: 'pr_1',
		number: 'PR/1',
		challanNumber: 'DC/1',
		status: 'sent',
		sentAt: at,
		reason: 'damaged_on_arrival',
		supplierName: 'Bishnupur Weavers',
		purchaseEntryNumber: 'PE/1',
		taxType: 'intra_state',
		lines: [],
		taxableINR: 0,
		cgstINR: 0,
		sgstINR: 0,
		igstINR: 0,
		totalINR: 0,
		noteToSupplier: null,
		courier: null,
		docket: null,
	} as never;

	it('a purchase return’s note and challan, on their formats and on the built-in page', () => {
		for (const kind of ['debit-note', 'challan'] as const)
			expect(purchaseReturnData(kind, purchaseReturn, null, null, seller).date).toBe(printed);
		const prints = new PurchasingPrints(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			null,
			null as never,
		);
		const html = prints.returnHtml('challan', purchaseReturn, null, null, { address: '' } as never, {
			hasLogo: false,
			shopName: 'Saha Textile',
			themeColor: null,
		});
		expect(html).toContain(`<td>DC/1</td><td>${printed}</td>`);
	});

	it('a customer’s return note', () => {
		const entry = {
			number: 'ST-1/R1',
			orderNumber: 'ST-1',
			createdAt: at,
			reason: 'damaged',
			note: '',
			refundTo: 'original_payment',
			lines: [],
		};
		const buyer = { name: 'Ananya Das', address: '', gstin: null };
		const data = returnNoteData(entry as never, { buyer, lines: [] } as never, seller);
		expect([data.date, data.values['date']]).toEqual([printed, printed]);
	});

	it('a salary letter, which keeps the day the salary starts', () => {
		const pay = { basic: 1, da: 0, hra: 0, conveyance: 0, special: 0, other: 0 };
		const data = revisionLetterData({
			seller,
			employee: { name: 'Priya Test', code: 'EMP-1', designation: '', department: '' },
			locationName: '',
			before: pay,
			version: { from: '2027-04-01', structure: pay, ctcYearINR: null, acceptedAt: at },
			ctcYearBeforeINR: null,
		} as never);
		expect([data.date, data.values['letterDate'], data.values['effectiveFrom']]).toEqual([
			printed,
			printed,
			'1 Apr 2027',
		]);
	});

	it('a commission line cut by a return', () => {
		const row = {
			kind: 'earned',
			invoiceNumber: 'TI/1',
			orderNumber: 'ST-1',
			itemTitle: 'Tant saree',
			saleDate: '2027-03-20',
			payDate: '2027-04-20',
			payrollMonth: null,
			taxableINR: 1_000,
			amountINR: 5,
			earnedINR: 10,
			standing: 'onHold',
			trace: null,
			takesBack: null,
			cuts: [{ at, amountINR: 5, reason: 'return' }],
		};
		const figures = { earnedThisYearINR: 0, paidINR: 0, takenBackINR: 0, onHoldINR: 0, dueINR: 0 };
		const data = commissionStatementData({
			seller,
			statement: {
				month: '2027-04',
				employee: { name: 'Sohini Pal', code: '', designation: '', locationName: '', ruleSetName: null },
				figures,
				rows: [row],
			},
			printedOn: '2027-04-30',
		} as never);
		expect(data.rows?.[0]?.cells['commissionItem']).toBe(`Tant saree, returned ${printed}`);
	});

	it('a gift card statement, as a page and as a workbook', async () => {
		const entries = [
			{ at, kind: 'spent', orderNumber: 'ST-1', last4: '7Q4R', until: null, amountINR: -100, balanceINR: 0 },
		] as never;
		expect(statementHtml('Priya', entries, '')).toContain(`<td>${printed}</td>`);
		const book = new ExcelJS.Workbook();
		await book.xlsx.load((await statementWorkbook('Priya', entries)) as never);
		expect(book.worksheets[0]?.getRow(4).getCell(1).value).toBe(at === LATE_MARCH ? '2027-03-31' : '2027-04-01');
	});

	it('a transfer’s delivery challan', () => {
		const place = { name: 'Garia', address: '', city: '', pin: '' };
		const data = transferDocument(
			{
				number: 'TR/1',
				challanNumber: 'DC/2',
				timeline: [
					{ status: 'in_transit', at, by: 'adm_meera' },
					{ status: 'received_short', at: '2027-04-03T06:00:00.000Z', by: 'adm_ravi' },
				],
				// The carrier's claim, recorded last: a reprint keeps the day the goods left.
				updatedAt: '2027-04-20T06:00:00.000Z',
				branchInvoice: null,
				vehicle: '',
				sealNumber: 'S1',
				ewayBillNumber: null,
				valueINR: 0,
				lines: [],
			} as never,
			seller,
			place as never,
			place as never,
			[],
		);
		const day = at === LATE_MARCH ? '2027-03-31' : '2027-04-01';
		expect([data.date, data.values['date']]).toEqual([day, day]);
	});
});
