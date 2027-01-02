import { CreditNote, DebitNote, OrderReturn, TaxInvoiceLine } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
	creditNoteData,
	creditNoteFormat,
	debitNoteData,
	debitNoteFormat,
	GST_NOT_CHANGED,
	GST_NOT_REDUCED,
	returnNoteData,
} from '../src/documents/credit-note-print';
import { CreditNotesController, ReturnsController } from '../src/returns/returns.controller';

/** The returns routes, the credit note routes and the note prints (accounts brief B1–B11). */

const line = (patch: Record<string, unknown> = {}) => ({
	lineId: 'a',
	sku: 'BAN-3',
	title: 'Banarasi Silk Saree',
	hsn: '5007',
	quantity: 1,
	unitPriceINR: 4_680,
	ratePercent: 5,
	taxableINR: 4_457.14,
	cgstINR: 111.43,
	sgstINR: 111.43,
	totalINR: 4_680,
	...patch,
});
const base = {
	date: '2026-11-25',
	gstRegistrationId: 'reg_wb',
	gstin: '19DBYPS6736R1ZZ',
	locationId: 'loc_bar',
	orderId: 'ord_1',
	orderNumber: 'ST-2611-482190',
	invoiceId: 'ti_1',
	invoiceNumber: 'TI/26-27/000145',
	buyer: { name: 'Ananya Das', gstin: null, address: 'Kolkata', stateCode: '19' },
	placeOfSupply: '19',
	interState: false,
	taxableINR: 4_457.14,
	cgstINR: 111.43,
	sgstINR: 111.43,
	igstINR: 0,
	roundOffINR: 0,
	totalINR: 4_680,
	createdAt: '2026-11-25T05:00:00.000Z',
};
const note = CreditNote.parse({
	...base,
	id: 'cn_1',
	number: 'CN/26-27/000012',
	status: 'issued',
	kind: 'goods_returned',
	invoiceDate: '2026-11-18',
	reason: 'Damaged on arrival',
	refundTo: 'original_payment',
	lines: [
		line(),
		line({
			lineId: 'delivery',
			sku: '',
			hsn: '996812',
			delivery: true,
			totalINR: 0,
			taxableINR: 0,
			cgstINR: 0,
			sgstINR: 0,
			unitPriceINR: 0,
			ratePercent: 0,
		}),
	],
	deadline: '2027-11-30',
});
const debit = DebitNote.parse({
	...base,
	id: 'dn_1',
	number: 'DN/26-27/000001',
	creditNoteId: 'cn_1',
	creditNoteNumber: 'CN/26-27/000012',
	reason: 'October already filed',
	interState: true,
	placeOfSupply: '96',
	buyer: { name: 'Rang Mahal', gstin: '27AAKFR1234M1Z2', address: 'Mumbai', stateCode: '27' },
	lines: [line({ unit: 'MTR', quantity: 25, igstINR: 222.86, cgstINR: 0, sgstINR: 0 })],
	cgstINR: 0,
	sgstINR: 0,
	igstINR: 222.86,
});
const seller = { name: 'K.R. Marketing', lines: [] };

describe('note prints (Rule 53)', () => {
	it('prints a credit note quoting its invoice, CGST and SGST, the delivery share and where the money goes', () => {
		const data = creditNoteData(note, seller);
		expect(data.values).toMatchObject({
			noteNo: 'CN/26-27/000012',
			originalInvoiceNo: 'TI/26-27/000145',
			placeOfSupply: 'West Bengal (19)',
			refundTo: 'The original payment',
		});
		expect(data.taxHeading).toBe('CGST + SGST');
		expect(data.rows?.map((r) => r.cells['item'])).toEqual(['Banarasi Silk Saree', 'Delivery charge share']);
		expect(data.rows?.[1]?.cells['qty']).toBe('—');
		expect(data.hsnSummary).toHaveLength(1);
		expect(data.totals?.totals?.at(-1)).toEqual({ label: 'Credited', value: '₹4,680.00' });
		expect(creditNoteData({ ...note, number: null, refundTo: 'customer_account' }, seller)).toMatchObject({
			number: 'Draft',
			values: { refundTo: 'Kept on the customer’s account' },
		});
		expect(creditNoteData({ ...note, refundTo: 'bank_transfer' }, seller).values['refundTo']).toBe(
			'A bank transfer to the customer',
		);
		// Owner, 7 Dec 2026: a rupee refund to the shop wallet at the buyer's request, planned on the return or paid so.
		const atRequest = 'Refunded to your shop wallet at your request';
		expect(creditNoteData({ ...note, refundTo: 'wallet' }, seller).values['refundTo']).toBe(atRequest);
		const paid = {
			status: 'paid' as const,
			paidAt: null,
			paidBy: null,
			method: 'wallet' as const,
			reference: 'WCN1',
			voucherId: null,
			paymentId: null,
			currency: null,
			amount: null,
			wallet: null,
			buyerAsked: {
				how: 'email' as const,
				words: 'Keep it',
				recordedBy: null,
				recordedAt: '2026-12-07T05:00:00.000Z',
			},
		};
		expect(creditNoteData({ ...note, refund: paid }, seller).values['refundTo']).toBe(atRequest);
	});

	it('prints a debit note to the buyer, in IGST, metres as metres, saying which note it undoes', () => {
		const data = debitNoteData(debit, seller);
		expect(data.values['reason']).toBe('October already filed (undoes credit note CN/26-27/000012)');
		expect(data.taxHeading).toBe('IGST');
		expect([data.rows?.[0]?.cells['qty'], data.rows?.[0]?.cells['rate']]).toEqual(['2.5 m', '₹1,872.00']);
		expect(data.parties?.['party']?.lines).toContain('GSTIN 27AAKFR1234M1Z2');
		expect(
			debitNoteData({ ...debit, buyer: { ...debit.buyer, stateCode: '96' } }, seller).parties?.['party']?.lines,
		).toContain('Outside India (96)');
		expect(
			debitNoteData({ ...debit, buyer: { ...debit.buyer, stateCode: '00' } }, seller).parties?.['party']?.lines,
		).toContain('00 (00)');
	});

	it('prints a commercial credit note without GST, and says GST is not reduced (date rules, QG)', () => {
		const late = { ...note, number: 'CC/26-27/000001', commercial: true };
		expect([creditNoteFormat(note), creditNoteFormat(late)]).toEqual(['creditNote', 'commercialNote']);
		const data = creditNoteData(late, seller);
		expect(data).toMatchObject({
			doc: 'commercialNote',
			title: 'Commercial credit note',
			number: 'CC/26-27/000001',
		});
		expect(data.values).toEqual({
			noteNo: 'CC/26-27/000001',
			noteDate: '25 Nov 2026',
			originalInvoiceNo: 'TI/26-27/000145',
			originalInvoiceDate: '18 Nov 2026',
			amountInWords: 'Rupees Four Thousand Six Hundred Eighty Only',
			reason: 'Damaged on arrival',
			refundTo: 'The original payment',
			gstNote: GST_NOT_REDUCED,
		});
		// The saree at what was paid for it; no tax column, no HSN summary, and the ₹0 share of the delivery left out.
		expect(data.rows?.map((row) => row.cells)).toEqual([
			{ index: '1', item: 'Banarasi Silk Saree', qty: '1 pc', rate: '₹4,680.00', amount: '₹4,680.00' },
		]);
		expect([data.taxHeading, data.hsnSummary]).toEqual([undefined, undefined]);
		expect(data.totals).toEqual({ totals: [{ label: 'Credited', value: '₹4,680.00' }], roundOff: [] });
		// Delivery really given back is a line of its own; a round off prints when there is one; a draft says so.
		const delivery = line({ lineId: 'delivery', delivery: true, unitPriceINR: 99.6, totalINR: 99.6 });
		const more = creditNoteData(
			{ ...late, number: null, lines: [...note.lines.slice(0, 1), delivery as never], roundOffINR: 0.4 },
			seller,
		);
		expect(more.number).toBe('Draft');
		expect(more.rows?.at(-1)?.cells).toMatchObject({ item: 'Delivery charge share', qty: '—', rate: '₹99.60' });
		expect(more.totals?.['roundOff']).toEqual([{ label: 'Round off', value: '₹0.40' }]);
	});

	it('prints the debit note undoing one as a commercial debit note', () => {
		const undoing = { ...debit, number: 'CD/26-27/000001', creditNoteNumber: 'CC/26-27/000001', commercial: true };
		expect(debitNoteFormat(undoing)).toBe('commercialNote');
		const data = debitNoteData(undoing, seller);
		expect(data).toMatchObject({
			doc: 'commercialNote',
			title: 'Commercial debit note',
			number: 'CD/26-27/000001',
		});
		expect(data.values).toMatchObject({
			reason: 'October already filed (undoes commercial credit note CC/26-27/000001)',
			gstNote: GST_NOT_CHANGED,
		});
		// A debit note made before the invoice's date was kept names the invoice alone.
		expect(data.values['originalInvoiceDate']).toBeUndefined();
		expect(data.totals?.['totals']).toEqual([{ label: 'Total', value: '₹4,680.00' }]);
	});

	it('prints an extra charge as a supplementary invoice on its own format (orders Q1 case B; picture 24)', () => {
		const delivery = line({
			lineId: 'delivery',
			sku: '',
			title: 'Extra delivery',
			hsn: '996812',
			unitPriceINR: 80,
			taxableINR: 76.2,
			cgstINR: 1.9,
			sgstINR: 1.9,
			totalINR: 80,
			delivery: true,
		});
		const charge = DebitNote.parse({
			...base,
			id: 'dn_2',
			number: 'DN/26-27/000002',
			kind: 'extra_charge',
			creditNoteId: null,
			creditNoteNumber: null,
			orderNumber: 'ST-2612-531483',
			invoiceNumber: 'TI/26-27/000005',
			invoiceDate: '2026-12-22',
			date: '2026-12-23',
			buyer: {
				name: 'Kaberi Dutta',
				gstin: null,
				address: '9 Salt Lake Sector I, Kolkata, 700064',
				stateCode: '19',
			},
			reason: 'Extra delivery for parcel ST-2612-531483/P2',
			lines: [delivery],
			taxableINR: 76.2,
			cgstINR: 1.9,
			sgstINR: 1.9,
			totalINR: 80,
		});
		expect(debitNoteFormat(charge)).toBe('supplementaryInvoice');
		expect(debitNoteFormat(debit)).toBe('debitNote');
		const extra = debitNoteData(charge, seller);
		expect(extra).toMatchObject({
			doc: 'supplementaryInvoice',
			title: 'Supplementary invoice',
			number: charge.number,
		});
		expect(extra.values).toEqual({
			copyLabel: 'Original for recipient',
			invoiceNo: 'DN/26-27/000002',
			invoiceDate: '23 Dec 2026',
			orderNo: 'ST-2612-531483',
			forTaxInvoice: 'TI/26-27/000005 of 22 Dec 2026',
			placeOfSupply: 'West Bengal (19)',
			reverseCharge: 'No',
			amountInWords: 'Rupees Eighty Only',
		});
		// Picture 24: once its charge is paid, the paper says how; no other debit note has the line.
		const paid = 'Paid · UPI · ref 425519904417';
		expect(debitNoteData(charge, seller, paid).values).toEqual({ ...extra.values, payment: paid });
		expect(debitNoteData(debit, seller, paid).values).not.toHaveProperty('payment');
		expect(extra.parties['billTo']).toEqual({
			heading: 'Billed to',
			lines: ['Kaberi Dutta', '9 Salt Lake Sector I, Kolkata, 700064', 'West Bengal (19)'],
		});
		expect(extra.parties['shipTo']).toEqual({ ...extra.parties['billTo'], heading: 'Shipped to' });
		// The invoice it adds to went to another address: that one stands under "Shipped to", the billed one stays.
		const shippedTo = {
			name: 'Kaberi Dutta',
			line1: '7 Johari Bazaar',
			line2: null,
			city: 'Jaipur',
			postalCode: '302003',
			stateCode: '08',
		};
		const elsewhere = debitNoteData(DebitNote.parse({ ...charge, shippedTo }), seller);
		expect(elsewhere.parties['billTo']).toEqual(extra.parties['billTo']);
		expect(elsewhere.parties['shipTo']).toEqual({
			heading: 'Shipped to',
			lines: ['Kaberi Dutta', '7 Johari Bazaar, Jaipur, 302003', 'Rajasthan (08)'],
		});
		expect(extra.taxHeading).toBe('CGST + SGST');
		expect(extra.rows?.[0]?.cells).toEqual({
			index: '1',
			item: 'Extra delivery for parcel ST-2612-531483/P2',
			hsn: '996812',
			qty: '1',
			rate: '₹80.00',
			taxable: '₹76.20',
			gstRate: '5%',
			tax: '₹3.80',
			amount: '₹80.00',
		});
		// The delivery line's SAC is the supplementary invoice's HSN summary.
		expect(extra.hsnSummary).toEqual([{ hsn: '996812', taxable: '₹76.20', rate: '5%', tax: '₹3.80' }]);
		expect(extra.totals?.['totals']?.map((row) => row.label)).toEqual(['Taxable value', 'CGST', 'SGST', 'Total']);
		expect(extra.totals?.['roundOff']).toEqual([]);
		expect(extra.signatures?.['declaration']).toContain('We declare');
		// To another State in IGST, with a round off; a note made before the invoice's date was kept names it alone.
		const igst = debitNoteData(
			{
				...charge,
				interState: true,
				placeOfSupply: '27',
				cgstINR: 0,
				sgstINR: 0,
				igstINR: 3.8,
				roundOffINR: 0.01,
				invoiceDate: undefined,
				lines: charge.lines.map((row) => ({ ...row, cgstINR: 0, sgstINR: 0, igstINR: 3.8 })),
			},
			seller,
		);
		expect(igst.values['forTaxInvoice']).toBe('TI/26-27/000005');
		expect(igst.taxHeading).toBe('IGST');
		expect(igst.totals?.['totals']?.map((row) => row.label)).toEqual(['Taxable value', 'IGST', 'Total']);
		expect(igst.totals?.['roundOff']).toEqual([{ label: 'Round off', value: '₹0.01' }]);
		expect(igst.parties['shipTo']?.lines.at(-1)).toBe('Maharashtra (27)');
	});
});

const entry = OrderReturn.parse({
	id: 'ret_1',
	number: 'ST-2611-482190/R1',
	orderId: 'ord_1',
	orderNumber: 'ST-2611-482190',
	invoiceId: 'ti_1',
	invoiceNumber: 'TI/26-27/000145',
	status: 'checked',
	lines: [
		{
			lineId: 'a',
			sku: 'BAN-3',
			title: 'Banarasi',
			quantity: 1,
			unitPriceINR: 4_680,
			outcome: 'damaged',
			note: 'Zari pulled',
		},
		// 2 m of fabric, counted in tenths of a metre as the order is.
		{ lineId: 'b', sku: 'COT-1', title: 'Cotton', quantity: 20, unit: 'MTR', unitPriceINR: 100 },
	],
	reason: 'damaged_on_arrival',
	how: 'pickup',
	refundTo: 'original_payment',
	createdAt: '2026-11-22T05:00:00.000Z',
	updatedAt: '2026-11-22T05:00:00.000Z',
});

/** The invoice of what came back: the saree, and 2.5 m of cotton at ₹1,000 a metre. */
const sold = {
	buyer: note.buyer,
	lines: [
		line(),
		line({ lineId: 'b', sku: 'COT-1', unit: 'MTR', quantity: 25, unitPriceINR: 100, totalINR: 2_500 }),
	].map((row) => TaxInvoiceLine.parse(row)),
};

describe('return note print (B3)', () => {
	it('gives the refund as its part of the invoice line, to the paisa', () => {
		// 2.3 m at ₹175.55 a metre: ₹403.77, where ₹17.56 a tenth of a metre makes ₹403.88.
		const cloth = { lineId: 'b', sku: 'COT-1', unit: 'MTR' as const, quantity: 23, unitPriceINR: 17.56 };
		const back = OrderReturn.parse({ ...entry, lines: [{ ...cloth, title: 'Cotton' }] });
		const invoice = { buyer: note.buyer, lines: [TaxInvoiceLine.parse(line({ ...cloth, totalINR: 403.77 }))] };
		expect(returnNoteData(back, invoice, seller).values['refund']).toBe('₹403.77 to the original payment');
	});

	it('prints what came back, its condition, the reason in words and where the refund goes', () => {
		const data = returnNoteData(entry, sold, seller);
		expect(data.values).toMatchObject({
			returnNo: 'ST-2611-482190/R1',
			orderNo: 'ST-2611-482190',
			date: '22 Nov 2026',
			reason: 'Damaged on arrival',
			refund: '₹6,680.00 to the original payment',
		});
		expect(data.rows?.map((r) => r.cells['condition'])).toEqual([
			'Damaged, kept (not for sale): Zari pulled',
			'Not checked yet',
		]);
		expect(data.rows?.map((r) => r.cells['qty'])).toEqual(['1 pc', '2 m']);
		expect(data.parties?.['customer']?.lines).toContain('Ananya Das');
		expect(returnNoteData({ ...entry, note: 'Box torn' }, sold, seller).values['reason']).toBe(
			'Damaged on arrival: Box torn',
		);
		expect(returnNoteData({ ...entry, refundTo: 'wallet' }, sold, seller).values['refund']).toBe(
			'₹6,680.00 to your shop wallet, at your request',
		);
	});
});

describe('returns routes', () => {
	const calls: unknown[][] = [];
	const service = new Proxy(
		{ returnNote: async () => ({ entry, invoice: sold }) },
		{
			get: (target, name) =>
				(target as Record<string | symbol, unknown>)[name] ??
				((...args: unknown[]) => (calls.push([name, ...args]), Promise.resolve(name))),
		},
	);
	const formats = { sellerOf: vi.fn(async () => seller), renderActive: async () => new Uint8Array([37]) };
	const routes = new ReturnsController(service as never, formats as never);
	const principal = { userId: 'adm_1' } as never;

	it('passes each route to the service with who is acting', async () => {
		expect(await routes.view('ord_1')).toBe('view');
		await routes.start('ord_1', {} as never, principal);
		await routes.start('ord_1', {} as never);
		await routes.priceAdjustment('ord_1', {} as never, principal);
		await routes.priceAdjustment('ord_1', {} as never);
		await routes.undelivered('ord_1', 'shp_1', principal);
		await routes.undelivered('ord_1', 'shp_1');
		await routes.lostInTransit('ord_1', 'shp_1', {} as never, principal);
		await routes.lostInTransit('ord_1', 'shp_1', {} as never);
		await routes.getReturn('ret_1');
		await routes.step('ret_1', { to: 'received' }, principal);
		await routes.step('ret_1', { to: 'received' });
		await routes.check('ret_1', { lines: [] }, principal);
		await routes.check('ret_1', { lines: [] });
		await routes.creditNoteFromReturn('ret_1', principal);
		await routes.creditNoteFromReturn('ret_1');
		expect(calls.map((c) => c[0])).toEqual([
			'view',
			'start',
			'start',
			'priceAdjustment',
			'priceAdjustment',
			'undelivered',
			'undelivered',
			'lostInTransit',
			'lostInTransit',
			'getReturn',
			'step',
			'step',
			'check',
			'check',
			'fromReturn',
			'fromReturn',
		]);
		expect(calls[1]?.at(-1)).toBe('adm_1');
		expect(calls[2]?.at(-1)).toBeNull();
	});

	it('prints the return note named by its number, and logs the print', async () => {
		const headers: Record<string, string> = {};
		const reply = {
			header(name: string, value: string) {
				headers[name] = value;
				return this;
			},
			send: () => undefined,
		};
		await routes.returnNotePdf('ret_1', reply as never, principal);
		await routes.returnNotePdf('ret_1', reply as never);
		expect(headers['Content-Disposition']).toBe('inline; filename="ST-2611-482190-R1 return note.pdf"');
		expect(calls.slice(-2)).toEqual([
			['printed', 'orderReturn', 'ret_1', 'adm_1'],
			['printed', 'orderReturn', 'ret_1', null],
		]);
		// Locations brief §9b: the sale's own location and registration (its invoice's).
		const own = (invoice: unknown) =>
			new ReturnsController(
				{ returnNote: async () => ({ entry, invoice }), printed: async () => undefined } as never,
				formats as never,
			).returnNotePdf('ret_1', reply as never);
		await own({ ...sold, locationId: 'loc_mad', gstRegistrationId: 'reg_wb' });
		expect(formats.sellerOf).toHaveBeenLastCalledWith({
			doc: 'returnNote',
			id: entry.id,
			locationId: 'loc_mad',
			registrationId: 'reg_wb',
			issuedAt: entry.createdAt,
		});
	});
});

describe('credit note routes', () => {
	const calls: unknown[][] = [];
	let extraCharge = false;
	let commercial = false;
	const service = new Proxy(
		{
			creditNote: async () => note,
			creditNoteView: async (id: string) =>
				id === 'cn_draft'
					? { ...note, id, number: null, status: 'draft' }
					: id === 'cn_later'
						? { ...note, id, issuedAt: '2026-11-28T05:00:00.000Z' }
						: commercial
							? { ...note, commercial }
							: note,
			debitNoteById: async () =>
				extraCharge
					? { ...debit, kind: 'extra_charge', creditNoteId: null, creditNoteNumber: null }
					: { ...debit, commercial },
		},
		{
			get: (target, name) =>
				(target as Record<string | symbol, unknown>)[name] ??
				((...args: unknown[]) => (calls.push([name, ...args]), Promise.resolve(name))),
		},
	);
	const rendered: string[] = [];
	const formats = {
		sellerOf: vi.fn(async (_ref: unknown) => seller),
		renderActive: async (doc: string) => (rendered.push(doc), new Uint8Array([37])),
	};
	const editLog = { entries: async (type: string, id: string) => [type, id] };
	const routes = new CreditNotesController(service as never, formats as never, editLog as never);
	const principal = { userId: 'adm_1', permissions: [] } as never;
	const reply = () => {
		const headers: Record<string, string> = {};
		return {
			headers,
			header(name: string, value: string) {
				headers[name] = value;
				return this;
			},
			send: () => undefined,
		};
	};

	it('lists, reads, saves, deletes, issues, checks, cancels and undoes, with who is acting', async () => {
		await routes.list({ from: '2026-11-01', to: '2026-11-30', search: '', status: null, page: 1, pageSize: 25 });
		await routes.keptForPersons();
		expect(await routes.get('cn_1')).toBe(note);
		await routes.save('cn_1', { version: 0, lines: [] }, principal);
		await routes.save('cn_1', { version: 0, lines: [] });
		await routes.remove('cn_1', principal);
		await routes.remove('cn_1');
		await routes.issue('cn_1', { version: 0, commercial: true }, principal);
		await routes.issue('cn_1', { version: 0 });
		// QG: the kind of note the person's screen showed goes along; none when the screen sends none.
		expect(calls.slice(-2)).toEqual([
			['issue', 'cn_1', 0, 'adm_1', expect.any(Date), true],
			['issue', 'cn_1', 0, null, expect.any(Date), undefined],
		]);
		await routes.cancelChecks('cn_1', principal);
		await routes.cancel('cn_1', { reason: 'Wrong invoice' }, principal);
		await routes.refundSplit('cn_1');
		await routes.refund('cn_1', { how: 'gateway' }, principal);
		await routes.refund('cn_1', { how: 'gateway' });
		await routes.courierClaim('cn_1', {} as never, principal);
		await routes.courierClaim('cn_1', {} as never);
		await routes.debitNote('cn_1', { reason: 'October filed' }, principal);
		await routes.debitNote('cn_1', { reason: 'October filed' });
		// R4-18: the person goes along, whose locations say which cash boxes are theirs.
		expect(calls.filter(([name]) => name === 'refund')).toEqual([
			['refund', 'cn_1', { how: 'gateway' }, 'adm_1', expect.any(Date), principal],
			['refund', 'cn_1', { how: 'gateway' }, null, expect.any(Date), undefined],
		]);
		expect(calls.filter(([name]) => name === 'courierClaim').map((call) => call.at(-1))).toEqual([
			principal,
			undefined,
		]);
		expect(await routes.getDebitNote('dn_1')).toEqual(debit);
		expect(calls.map((c) => c[0])).toEqual([
			'listCreditNotes',
			'personsKeptNotes',
			'saveDraft',
			'saveDraft',
			'deleteDraft',
			'deleteDraft',
			'issue',
			'issue',
			'cancelChecks',
			'cancel',
			'refundSplit',
			'refund',
			'refund',
			'courierClaim',
			'courierClaim',
			'debitNote',
			'debitNote',
		]);
	});

	it('prints a credit note and a debit note as PDFs named by their numbers', async () => {
		const first = reply();
		await routes.creditNotePdf('cn_1', first as never, principal);
		await routes.creditNotePdf('cn_1', reply() as never);
		expect(calls.slice(-2)).toEqual([
			['printed', 'creditNote', 'cn_1', 'adm_1'],
			['printed', 'creditNote', 'cn_1', null],
		]);
		expect(first.headers['Content-Disposition']).toBe('inline; filename="CN-26-27-000012.pdf"');
		const second = reply();
		await routes.debitNotePdf('dn_1', second as never);
		expect(second.headers['Content-Type']).toBe('application/pdf');
		// Picture 24: an extra charge prints on the Supplementary invoice format; its seller is the debit note's own.
		extraCharge = true;
		await routes.debitNotePdf('dn_2', reply() as never);
		extraCharge = false;
		expect(rendered).toEqual(['creditNote', 'creditNote', 'debitNote', 'supplementaryInvoice']);
		// Locations brief §9b: each note's own location and registration, as on the day it was made.
		expect(formats.sellerOf.mock.calls.map(([ref]) => ref)).toEqual([
			...[1, 2].map(() => ({
				doc: 'creditNote',
				id: note.id,
				locationId: 'loc_bar',
				registrationId: 'reg_wb',
				issuedAt: '2026-11-25T05:00:00.000Z',
				day: note.date,
			})),
			...[1, 2].map(() => ({
				doc: 'debitNote',
				id: debit.id,
				locationId: 'loc_bar',
				registrationId: 'reg_wb',
				issuedAt: '2026-11-25T05:00:00.000Z',
				day: debit.date,
			})),
		]);
		expect(await routes.creditNoteLog('cn_1')).toEqual(['creditNote', 'cn_1']);
		// Date rules, QG: a commercial credit note and the debit note undoing one print on their own format.
		commercial = true;
		await routes.creditNotePdf('cn_1', reply() as never);
		await routes.debitNotePdf('dn_1', reply() as never);
		commercial = false;
		expect(rendered.slice(-2)).toEqual(['commercialNote', 'commercialNote']);
	});

	it('prints a credit note’s draft as no issued paper, and an issued one as of its issue, not of its draft', async () => {
		formats.sellerOf.mockClear();
		await routes.creditNotePdf('cn_draft', reply() as never);
		await routes.creditNotePdf('cn_later', reply() as never);
		expect(formats.sellerOf.mock.calls.map(([ref]) => (ref as { issuedAt: string | null }).issuedAt)).toEqual([
			null,
			'2026-11-28T05:00:00.000Z',
		]);
	});
});
