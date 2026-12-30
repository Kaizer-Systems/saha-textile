import type { EDocCall, EDocument, StockTransfer } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { EDocsService } from '../src/edocs/edocs.service';

/** E-way bill actions brief (EW6): a branch transfer's e-way bill kept as a record at dispatch, so its actions work. */

const NOW = new Date('2026-11-30T11:01:00.000Z');
const transfer = (patch: Partial<StockTransfer> = {}) =>
	({
		id: 'tr_1',
		number: 'TR/26-27/000019',
		ewayBillNumber: '141023456790',
		branchInvoice: null,
		challanNumber: 'DC/26-27/000004',
		valueINR: 8_200,
		vehicle: 'wb 26-c 7781',
		...patch,
	}) as StockTransfer;

function setup(shopGstin: string | null = '19DBYPS6736R1ZZ') {
	const docs: EDocument[] = [];
	const calls: EDocCall[] = [];
	const repo = {
		findActive: async (_kind: string, documentId: string) =>
			docs.find((d) => d.documentId === documentId && d.status === 'active') ?? null,
		insert: async (doc: EDocument) => void docs.push(doc),
		change: async (id: string, change: Partial<EDocument>) => {
			const at = docs.findIndex((d) => d.id === id);
			docs[at] = { ...(docs[at] as EDocument), ...change };
			return docs[at];
		},
		logCall: async (call: EDocCall) => void calls.push(call),
	};
	const shop = { get: async () => ({ gstin: shopGstin }) };
	const service = new EDocsService(repo as never, {} as never, shop as never, {} as never, {} as never);
	return { service, docs, calls };
}

describe('a transfer’s e-way bill record (EW6)', () => {
	it('takes the portal’s making time, validity and PDF when they were typed at packing (EW6B)', async () => {
		const { service, docs } = setup();
		await service.recordForTransfer(
			transfer({
				ewayBillMadeAt: '2026-11-30T10:40:00.000Z',
				ewayBillValidUntil: '2026-12-01T18:29:00.000Z',
				ewayBillPdfId: 'ast_ewb_pdf',
			}),
			{ name: 'Gariahat studio', gstin: null },
			'adm_meera',
			NOW,
		);
		expect(docs[0]).toMatchObject({
			generatedAt: '2026-11-30T10:40:00.000Z',
			validUntil: '2026-12-01T18:29:00.000Z',
			portalPdfId: 'ast_ewb_pdf',
		});
	});

	it('within one GSTIN: the challan, the shop’s GSTIN on both ends, the van, made at dispatch with no validity yet', async () => {
		const { service, docs, calls } = setup();
		await service.recordForTransfer(transfer(), { name: 'Gariahat studio', gstin: null }, 'adm_meera', NOW);
		expect(docs[0]).toMatchObject({
			kind: 'eWayBill',
			gstin: '19DBYPS6736R1ZZ',
			documentType: 'deliveryChallan',
			documentId: 'tr_1',
			documentNumber: 'DC/26-27/000004',
			documentDate: '2026-11-30',
			orderId: null,
			partyName: 'Gariahat studio',
			partyGstin: '19DBYPS6736R1ZZ',
			valueINR: 8_200,
			path: 'manual',
			status: 'active',
			ewbNumber: '141023456790',
			generatedAt: NOW.toISOString(),
			validUntil: null,
			partB: { mode: 'road', vehicleNo: 'WB26C7781', distanceKm: 0 },
			createdBy: 'adm_meera',
		});
		expect(calls.map((c) => [c.action, c.documentNumber, c.path])).toEqual([
			['manualEntry', 'DC/26-27/000004', 'manual'],
		]);
		// Entered again: the earlier record is cancelled as replaced; a vehicle that isn't a number is left out.
		await service.recordForTransfer(
			transfer({ challanNumber: null, vehicle: 'our own van' }),
			{ name: 'Gariahat studio', gstin: null },
			'adm_meera',
		);
		expect(docs.map((d) => [d.status, d.cancellation?.reason ?? null])).toEqual([
			['cancelled', 'replaced'],
			['active', null],
		]);
		expect([docs[1]?.documentNumber, docs[1]?.partB?.vehicleNo]).toEqual(['TR/26-27/000019', null]);
	});

	it('to another GSTIN: the branch invoice, from its GSTIN, at its value', async () => {
		const { service, docs } = setup(null);
		const invoice = {
			number: 'TI/26-27/000002',
			fromGstin: '19DBYPS6736R2ZY',
			toGstin: '16AAAAA0000A1Z5',
			totalINR: 8_610,
		} as StockTransfer['branchInvoice'];
		await service.recordForTransfer(
			transfer({ branchInvoice: invoice, challanNumber: null }),
			{ name: 'Agartala store', gstin: '16AAAAA0000A1Z5' },
			'adm_meera',
			NOW,
		);
		expect(docs[0]).toMatchObject({
			gstin: '19DBYPS6736R2ZY',
			documentType: 'taxInvoice',
			documentNumber: 'TI/26-27/000002',
			partyGstin: '16AAAAA0000A1Z5',
			valueINR: 8_610,
		});
	});

	it('records nothing without a bill number, or without a GSTIN to file it under', async () => {
		const bare = setup();
		await bare.service.recordForTransfer(transfer({ ewayBillNumber: null }), { name: 'x', gstin: null }, 'a', NOW);
		const noGstin = setup(null);
		await noGstin.service.recordForTransfer(transfer(), { name: 'x', gstin: null }, 'a', NOW);
		expect([bare.docs.length, noGstin.docs.length]).toEqual([0, 0]);
	});
});
