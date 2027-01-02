import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';

import { DEBIT_NOTE_REPOSITORY, TAX_INVOICE_REPOSITORY } from '../src/infra/tokens';
import { BooksDocumentsService } from '../src/invoicing/books-documents.service';
import { InvoicingModule } from '../src/invoicing/invoicing.module';
import { BooksPostingService } from '../src/ledger/books-posting';
import { LedgerService } from '../src/ledger/ledger.service';
import { DocumentNumbersService } from '../src/orders-setup/document-numbers.service';

/**
 * Orders Q1 case B (30 Nov): a split's extra delivery, when the parcel sent separately has no new pieces to invoice, is
 * a debit note against the invoice that carried them: one delivery line at the goods' rate, taking the advance first.
 */

const invoice = {
	id: 'ti_1',
	number: 'TI/26-27/000010',
	orderId: 'ord_1',
	orderNumber: 'ST-2612-000001',
	gstRegistrationId: 'gst_wb',
	gstin: '19ABCPS1234K1ZJ',
	locationId: 'loc_wh',
	buyer: { name: 'Asha Roy', gstin: null, address: 'Kolkata', stateCode: '19' },
	placeOfSupply: '19',
	interState: false,
	billOfSupply: false,
	status: 'issued',
};

const write = {
	orderId: 'ord_1',
	invoiceId: 'ti_1',
	shipmentId: 'shp_2',
	amountINR: 150,
	ratePercent: 5,
	reason: 'Extra delivery for parcel 2',
};

function setup(options: { invoice?: unknown; made?: unknown[]; advanceINR?: number; audit?: boolean } = {}) {
	const posted: {
		lines: { ledger: { role: string }; locationId: string; debitPaise?: number; creditPaise?: number }[];
	}[] = [];
	const ledger = {
		post: vi.fn(async (request: (typeof posted)[number], _context: unknown, _actor: unknown) => {
			posted.push(request);
			return { id: 'jv_1' };
		}),
	};
	const debits = { insert: vi.fn(async () => undefined), listForOrder: vi.fn(async () => options.made ?? []) };
	const numbers = { issue: vi.fn(async () => 'DN/26-27/000003') };
	const tx = { withTransaction: vi.fn(async (fn: (ctx: unknown) => Promise<unknown>) => fn('tx_ctx')) };
	const audit = { append: vi.fn(async () => undefined) };
	const service = new BooksDocumentsService(
		{ get: async (id: string) => (id === 'ti_1' ? (options.invoice ?? invoice) : null) } as never,
		debits as never,
		numbers as never,
		ledger as never,
		{ advanceHeldINR: async () => options.advanceINR ?? 0 } as never,
		tx as never,
		(options.audit === false ? null : audit) as never,
	);
	return { service, ledger, posted, debits, numbers, tx, audit };
}

const NOW = new Date('2026-12-02T06:30:00.000Z');

describe('the debit note for an extra charge on an earlier invoice', () => {
	it('bills ₹150 at the goods’ 5%, from the advance first, against the invoice it is on', async () => {
		const { service, posted, debits, numbers, tx, audit } = setup({ advanceINR: 100 });
		const note = await service.extraChargeDebitNote(write, 'adm_1', undefined, NOW);
		expect(note).toMatchObject({
			kind: 'extra_charge',
			number: 'DN/26-27/000003',
			date: '2026-12-02',
			invoiceId: 'ti_1',
			invoiceNumber: 'TI/26-27/000010',
			creditNoteId: null,
			creditNoteNumber: null,
			shipmentId: 'shp_2',
			placeOfSupply: '19',
			taxableINR: 142.86,
			cgstINR: 3.57,
			sgstINR: 3.57,
			totalINR: 150,
			voucherId: 'jv_1',
			createdBy: 'adm_1',
		});
		expect(note.lines).toEqual([
			expect.objectContaining({ title: 'Extra delivery charge', hsn: '996812', delivery: true, ratePercent: 5 }),
		]);
		expect(
			posted[0]?.lines.map((l) => [l.ledger.role, l.locationId, l.debitPaise ?? 0, l.creditPaise ?? 0]),
		).toEqual([
			['customer_advances', 'loc_wh', 10_000, 0],
			['debtors_control', 'loc_wh', 5_000, 0],
			['sales', 'loc_wh', 0, 14_286],
			['output_cgst', 'loc_wh', 0, 357],
			['output_sgst', 'loc_wh', 0, 357],
		]);
		expect(posted[0]).toMatchObject({
			narration: 'Debit note DN/26-27/000003 · extra charge on TI/26-27/000010',
			source: { type: 'debitNote', number: 'DN/26-27/000003' },
			idempotencyKey: `debitNote:${note.id}`,
		});
		// The register names the paper the number went to and who had it issued.
		expect(numbers.issue).toHaveBeenCalledWith(
			'debitNote',
			{ date: NOW, gstRegistrationId: 'gst_wb', holder: { kind: 'debitNote', id: note.id }, by: 'adm_1' },
			'tx_ctx',
		);
		expect(debits.insert).toHaveBeenCalledWith(note, 'tx_ctx');
		expect(tx.withTransaction).toHaveBeenCalledOnce();
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({ action: 'debitNote.extraCharge', entityId: note.id, retentionTier: 'books' }),
			'tx_ctx',
		);
	});

	it('keeps how far the order’s payments cover the charge, when told how it was paid', async () => {
		const payments = [
			{ method: 'upi' as const, amountINR: 5_000, reference: 'A' },
			{ method: 'cash' as const, amountINR: 100 },
		];
		const paid = vi.fn(async () => ({ payments, dueINR: 0 }));
		/** With what the order owes by then, its ₹150 charge included. */
		const made = (dueINR: number) =>
			setup().service.extraChargeDebitNote(write, null, undefined, NOW, async () => ({ payments, dueINR }));
		expect((await made(400)).paidAhead).toEqual({ amountINR: 0, payments: [], owedBeforeINR: 250 });
		expect((await made(50)).paidAhead).toEqual({ amountINR: 100, payments: [payments[1]], owedBeforeINR: 0 });
		expect((await made(0)).paidAhead).toEqual({ amountINR: 150, payments, owedBeforeINR: 0 });
		expect(await setup().service.extraChargeDebitNote(write, null, undefined, NOW)).not.toHaveProperty('paidAhead');
		// The note already made for the parcel is returned as it is: nothing is read.
		const again = setup({ made: [{ id: 'dn_old', kind: 'extra_charge', shipmentId: 'shp_2' }] });
		await again.service.extraChargeDebitNote(write, null, undefined, NOW, paid);
		expect(paid).not.toHaveBeenCalled();
	});

	it('keeps the parcel’s own address from the invoice it adds to, and none when the invoice names none', async () => {
		const shippedTo = {
			name: 'Kaberi Dutta',
			line1: '7 Johari Bazaar',
			line2: null,
			city: 'Jaipur',
			postalCode: '302003',
			stateCode: '08',
		};
		const away = setup({ invoice: { ...invoice, shippedTo } });
		expect(await away.service.extraChargeDebitNote(write, null, undefined, NOW)).toMatchObject({ shippedTo });
		const home = await setup().service.extraChargeDebitNote(write, null, undefined, NOW);
		expect(home).not.toHaveProperty('shippedTo');
	});

	it('runs in the caller’s transaction, and without an edit log when none is wired', async () => {
		const { service, tx, debits } = setup({ audit: false });
		await service.extraChargeDebitNote(write, null, 'dispatch_ctx' as never, NOW);
		expect(tx.withTransaction).not.toHaveBeenCalled();
		expect(debits.insert).toHaveBeenCalledWith(expect.objectContaining({ kind: 'extra_charge' }), 'dispatch_ctx');
	});

	it('returns the note already made for the same parcel, and makes a new one for another', async () => {
		const made = { id: 'dn_old', kind: 'extra_charge', shipmentId: 'shp_2' };
		const again = setup({ made: [{ id: 'dn_undo', kind: 'undoes_credit_note', shipmentId: null }, made] });
		expect(await again.service.extraChargeDebitNote(write, null, undefined, NOW)).toBe(made);
		expect(again.ledger.post).not.toHaveBeenCalled();
		const other = setup({ made: [{ ...made, shipmentId: 'shp_9' }] });
		expect((await other.service.extraChargeDebitNote(write, null, undefined, NOW)).id).not.toBe('dn_old');
	});

	it('taxes nothing on a bill of supply, and IGST to another State', async () => {
		const supply = setup({ invoice: { ...invoice, billOfSupply: true } });
		const plain = await supply.service.extraChargeDebitNote(write, null, undefined, NOW);
		expect([plain.taxableINR, plain.cgstINR, plain.lines[0]?.ratePercent]).toEqual([150, 0, 0]);
		expect(supply.posted[0]?.lines.map((l) => l.ledger.role)).toEqual(['debtors_control', 'sales']);
		const away = setup({ invoice: { ...invoice, interState: true, placeOfSupply: '27' } });
		expect(await away.service.extraChargeDebitNote(write, null, undefined, NOW)).toMatchObject({
			igstINR: 7.14,
			cgstINR: 0,
		});
	});

	it('refuses an invoice it doesn’t know, one of another order, a cancelled one, or a charge of nothing', async () => {
		const { service } = setup();
		await expect(service.extraChargeDebitNote({ ...write, invoiceId: 'ti_x' }, null)).rejects.toThrow(
			'debit_note_invoice_unknown',
		);
		await expect(
			setup({ invoice: { ...invoice, orderId: 'ord_9' } }).service.extraChargeDebitNote(write, null),
		).rejects.toThrow('debit_note_invoice_unknown');
		await expect(
			setup({ invoice: { ...invoice, status: 'cancelled' } }).service.extraChargeDebitNote(write, null),
		).rejects.toThrow('debit_note_invoice_cancelled');
		await expect(service.extraChargeDebitNote({ ...write, amountINR: 0 }, null)).rejects.toThrow();
	});

	it('is wired by Nest from its tokens and services, the edit log optional, and exported for the orders side', () => {
		const self = Reflect.getMetadata('self:paramtypes', BooksDocumentsService) as {
			index: number;
			param: unknown;
		}[];
		expect(self).toEqual(
			expect.arrayContaining([
				{ index: 0, param: TAX_INVOICE_REPOSITORY },
				{ index: 1, param: DEBIT_NOTE_REPOSITORY },
				{ index: 2, param: DocumentNumbersService },
				{ index: 3, param: LedgerService },
				{ index: 4, param: BooksPostingService },
			]),
		);
		expect(Reflect.getMetadata('optional:paramtypes', BooksDocumentsService)).toContain(6);
		expect(Reflect.getMetadata('exports', InvoicingModule)).toContain(BooksDocumentsService);
		expect(Reflect.getMetadata('providers', InvoicingModule)).toContain(BooksDocumentsService);
	});
});
