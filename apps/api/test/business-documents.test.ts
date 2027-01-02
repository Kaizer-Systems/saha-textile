import { ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { DocumentData } from '../src/documents/document-data';
import { BusinessDocuments } from '../src/orders-setup/business-documents';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('setup_problem_', 'pur_problem_');

const business = {
	id: 'biz_1',
	legalName: 'Boutique Ltd',
	tradeName: 'Boutique',
	gstin: null,
	stateCode: '19',
	stateName: 'West Bengal',
	registeredAddress: { line: '1 Road', city: 'Kolkata', pin: '700001' },
	contacts: [],
};
const entry = (over: Record<string, unknown>) => ({
	id: 'led_1',
	businessId: 'biz_1',
	side: 'receivable',
	kind: 'receipt',
	amountINR: -500,
	documentType: 'receipt',
	documentId: 'doc_1',
	documentNumber: 'RC/26-27/000001',
	note: 'upi · UTR1',
	at: '2026-11-20T06:00:00.000Z',
	by: 'adm',
	...over,
});

function documents(
	rows: Record<string, unknown>[],
	found = true,
	{ recorded = null, details }: { recorded?: string | null; details?: object[] } = {},
) {
	const rendered: string[] = [];
	const printed: DocumentData[] = [];
	const asked: unknown[][] = [];
	const issued: (string | null)[] = [];
	const service = new BusinessDocuments(
		{ findById: async () => (found ? { ...business, ...(details ? { details } : {}) } : null) } as never,
		{
			forDocument: async (id: string) => rows.filter((row) => row['documentId'] === id),
			setOffsOf: async () => rows.filter((row) => row['kind'] === 'setOff' || row['kind'] === 'reversal'),
		} as never,
		{
			sellerOf: async (ref: { issuedAt: string | null }) => (issued.push(ref.issuedAt), null),
			issuedReceipt: async (...args: unknown[]) => (asked.push(args), null),
			issuedAt: async () => recorded,
			renderActive: async (doc: string, data: DocumentData) => {
				rendered.push(doc);
				printed.push(data);
				return new Uint8Array([1]);
			},
		} as never,
	);
	return { service, rendered, printed, asked, issued };
}

describe('a business account’s documents as PDF', () => {
	it('prints a receipt on the receipt format, named by its number', async () => {
		const { service, rendered, asked, issued } = documents([entry({})]);
		expect((await service.pdf('biz_1', 'doc_1')).fileName).toBe('receipt-RC-26-27-000001.pdf');
		expect(asked).toEqual([['RC/26-27/000001', 'doc_1']]);
		// The shop's details are those of the moment the money was recorded.
		expect(issued).toEqual(['2026-11-20T06:00:00.000Z']);
		expect(rendered).toEqual(['receipt']);
	});

	it('prints the business by the name it had on the paper’s day, as far as that was known when it was made', async () => {
		const held = (legalName: string, from: string | null, recordedAt: string) => ({
			...{ id: legalName, from, recordedAt, recordedBy: null, kind: from ? 'day' : 'first', reason: null },
			...{ legalName, gstin: null, pan: null, stateCode: '19', address: business.registeredAddress },
		});
		const details = [
			held('Boutique & Co', null, '2026-04-01T06:00:00.000Z'),
			held('Boutique Ltd', '2026-11-15', '2026-11-25T06:00:00.000Z'),
		];
		const payer = async (recorded: string | null, documentType = 'receipt') => {
			const { service, printed } = documents([entry({ documentType })], true, { recorded, details });
			await service.pdf('biz_1', 'doc_1');
			return documentType === 'journal'
				? printed[0]?.rows?.[0]?.cells['account']
				: printed[0]?.parties['payer']?.lines[0];
		};
		// Made on the day it says, before anybody had typed the new name.
		expect(await payer('2026-11-20T06:00:00.000Z')).toBe('Boutique & Co');
		expect(await payer(null, 'journal')).toBe('Receivable from Boutique & Co');
		// Typed later for that day, when the new name was known to hold from the 15th.
		expect(await payer('2026-12-01T06:00:00.000Z')).toBe('Boutique Ltd');
	});

	it('prints a receipt with TDS from the money received, never from its TDS row (F-15)', async () => {
		const { service, rendered } = documents([
			entry({ id: 'led_tds', kind: 'tdsDeducted', amountINR: -50, note: '194Q' }),
			entry({}),
		]);
		expect((await service.pdf('biz_1', 'doc_1')).fileName).toBe('receipt-RC-26-27-000001.pdf');
		expect(rendered).toEqual(['receipt']);
		// A TDS row with no receipt beside it is nothing to print.
		await expect(
			documents([entry({ kind: 'tdsDeducted', amountINR: -50 })]).service.pdf('biz_1', 'doc_1'),
		).rejects.toBeInstanceOf(NotFoundException);
	});

	it('prints a journal voucher from both sides, named by its id when it has no number', async () => {
		const { service, rendered } = documents([
			entry({ documentType: 'journal', kind: 'setOff', documentNumber: null, documentId: 'jv_1' }),
			entry({
				id: 'led_2',
				side: 'payable',
				documentType: 'journal',
				kind: 'setOff',
				documentNumber: null,
				documentId: 'jv_1',
				amountINR: 500,
			}),
		]);
		expect((await service.pdf('biz_1', 'jv_1')).fileName).toBe('journal-jv-1.pdf');
		expect(rendered).toEqual(['journal']);
	});

	it('prints a set-off entered in the books with both sides, its TDS and its papers, and its undo turned round', async () => {
		const setOff = {
			voucherId: 'jv_a',
			on: '2026-11-20',
			tdsINR: 20,
			bills: [
				{ kind: 'expenseBill', id: 'eb_1', number: 'EB/1', amountINR: 400 },
				{ kind: 'purchaseEntry', id: 'pe_1', number: 'PE/2', amountINR: 120 },
			],
			orders: [{ orderId: 'ord_1', orderNumber: 'ST-1', paymentId: 'pay_1', amountINR: 500 }],
		};
		const journal = { documentType: 'journal', documentNumber: 'JV/26-27/000009' };
		const { service, printed } = documents([
			entry({ ...journal, kind: 'setOff', documentId: 'jv_setoff_1', note: 'By phone', setOff }),
			entry({
				...journal,
				id: 'led_back',
				kind: 'reversal',
				documentId: 'jv_undo',
				amountINR: 500,
				note: 'Wrong bill',
				reversalOf: 'led_1',
			}),
		]);
		const lines = (data?: DocumentData) =>
			data?.rows?.map((row) => [row.cells['account'], row.cells['debit'], row.cells['credit']]);
		await service.pdf('biz_1', 'jv_setoff_1');
		expect(printed[0]?.values['narration']).toBe('Set-off: EB/1, PE/2 against ST-1: By phone');
		expect(lines(printed[0])).toEqual([
			['Receivable from Boutique Ltd', '', '₹500.00'],
			['Payable to Boutique Ltd', '₹520.00', ''],
			['TDS payable', '', '₹20.00'],
		]);
		await service.pdf('biz_1', 'jv_undo');
		expect(printed[1]?.values['narration']).toBe('Set-off reversed: EB/1, PE/2 against ST-1: Wrong bill');
		expect(lines(printed[1])).toEqual([
			['Receivable from Boutique Ltd', '₹500.00', ''],
			['Payable to Boutique Ltd', '', '₹520.00'],
			['TDS payable', '₹20.00', ''],
		]);
	});

	it('prints the customer side of a journal before the supplier side, whichever was written first', async () => {
		const journal = {
			documentType: 'journal',
			kind: 'setOff',
			documentId: 'jv_2',
			documentNumber: 'JV/26-27/000010',
		};
		const { service, printed } = documents([
			entry({ ...journal, id: 'led_1', side: 'payable', amountINR: 500 }),
			entry({ ...journal, id: 'led_2' }),
		]);
		await service.pdf('biz_1', 'jv_2');
		expect(printed[0]?.rows?.map((row) => row.cells['account'])).toEqual([
			'Receivable from Boutique Ltd',
			'Payable to Boutique Ltd',
		]);
	});

	it('never prints another business’s document', async () => {
		const { service, rendered } = documents([entry({ businessId: 'biz_2' })]);
		await expect(service.pdf('biz_1', 'doc_1')).rejects.toBeInstanceOf(NotFoundException);
		expect(rendered).toEqual([]);
	});

	it('refuses an unknown business, an unknown document, and an entry that prints with its order', async () => {
		const refused = await documents([], false)
			.service.pdf('biz_x', 'doc_1')
			.catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(NotFoundException);
		expect(refused).toMatchObject({ response: { issues: [{ code: 'business_not_found' }] } });
		await expect(documents([]).service.pdf('biz_1', 'doc_1')).rejects.toBeInstanceOf(NotFoundException);
		await expect(
			documents([entry({ documentType: 'order' })]).service.pdf('biz_1', 'doc_1'),
		).rejects.toBeInstanceOf(ConflictException);
	});
});
