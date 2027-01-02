import { describe, expect, it, vi } from 'vitest';

import { PLACE_KINDS, type PlaceKind } from '../src/locations/place.decorator';
import { PlaceResolvers } from '../src/locations/place-resolvers';

/**
 * Which locations a record belongs to (Users and Roles round 3), one kind at a time: the place guard judges a request
 * by these and nothing else, so a kind that read the wrong field would open another location's record.
 */

const MAD = 'loc_mad';
const BAR = 'loc_bar';

type Rows = Record<string, unknown>;

/** The records each repository holds, by id. */
interface Books {
	orders?: Rows;
	notes?: Rows;
	invoices?: Rows;
	orderReturns?: Rows;
	creditNotes?: Rows;
	debitNotes?: Rows;
	refundVouchers?: Rows;
	disputes?: Rows;
	eDocuments?: Rows;
	purchaseOrders?: Rows;
	entries?: Rows;
	purchaseReturns?: Rows;
	counts?: Rows;
	adjustments?: Rows;
	transfers?: Rows;
	expenseBills?: Rows;
	paymentVouchers?: Rows;
	selfInvoices?: Rows;
	assets?: Rows;
	corrections?: Rows;
	boxes?: Rows;
	sheets?: Rows;
	claims?: Rows;
	cashMoves?: Rows;
	banks?: Rows;
	vouchers?: Rows;
	employees?: Rows;
	settlements?: Rows;
	paperBooks?: Rows;
	fileImports?: Rows;
	locations?: { id: string; active: boolean }[];
}

const resolvers = (books: Books = {}) => {
	const read = (rows: Rows = {}) => vi.fn(async (id: string) => rows[id] ?? null);
	const get = (rows?: Rows) => ({ get: read(rows) }) as never;
	const findById = (rows?: Rows) => ({ findById: read(rows) }) as never;
	return new PlaceResolvers(
		findById(books.orders),
		get(books.notes),
		get(books.invoices),
		get(books.orderReturns),
		get(books.creditNotes),
		get(books.debitNotes),
		get(books.refundVouchers),
		get(books.disputes),
		findById(books.eDocuments),
		findById(books.purchaseOrders),
		findById(books.entries),
		findById(books.purchaseReturns),
		findById(books.counts),
		findById(books.adjustments),
		get(books.transfers),
		get(books.expenseBills),
		get(books.paymentVouchers),
		get(books.selfInvoices),
		get(books.assets),
		get(books.corrections),
		{ box: read(books.boxes), sheet: read(books.sheets), claim: read(books.claims) } as never,
		get(books.cashMoves),
		get(books.banks),
		{ getVoucher: read(books.vouchers) } as never,
		get(books.employees),
		get(books.settlements),
		{ list: vi.fn(async () => books.locations ?? []) } as never,
		get(books.paperBooks),
		{ find: read(books.fileImports) } as never,
	);
};
const placesOf = (books: Books, kind: PlaceKind, id = 'one', params: Record<string, unknown> = {}) =>
	resolvers(books).of(kind).locate(id, params);

describe('a record at one location', () => {
	const at = (field: keyof Books, name = 'locationId') => ({ [field]: { one: { [name]: MAD }, unplaced: {} } });
	const kinds: [PlaceKind, Books][] = [
		['taxInvoice', at('invoices')],
		['creditNote', at('creditNotes')],
		['debitNote', at('debitNotes')],
		['refundVoucher', at('refundVouchers')],
		['paymentDispute', at('disputes')],
		['purchaseOrder', at('purchaseOrders', 'deliverToLocationId')],
		['purchaseEntry', at('entries')],
		['purchaseReturn', at('purchaseReturns')],
		['adjustmentRequest', at('adjustments')],
		['expenseBill', at('expenseBills')],
		['paymentVoucher', at('paymentVouchers')],
		['selfInvoice', at('selfInvoices')],
		['fixedAsset', at('assets')],
		['govCorrection', at('corrections')],
		['cashBox', at('boxes')],
		['cashSheet', at('sheets')],
		['cashClaim', at('claims')],
		['employee', at('employees')],
		['settlement', at('settlements')],
		['paperBook', at('paperBooks')],
	];

	it.each(kinds)('%s: its own location, and none yet for one not placed', async (kind, books) => {
		expect(await placesOf(books, kind)).toEqual([MAD]);
		expect(await placesOf(books, kind, 'unplaced')).toEqual([null]);
	});
});

describe('a file that is brought in', () => {
	it('belongs where the record it is for does, and nowhere when that one is gone', async () => {
		const expenseBills = { bill: { locationId: MAD } };
		const fileImports = { one: { kind: 'parcels', placeId: 'bill' }, lost: { kind: 'parcels', placeId: 'gone' } };
		const books = { expenseBills, fileImports };
		expect(await placesOf(books, 'fileImport')).toEqual([MAD]);
		expect(await placesOf(books, 'fileImport', 'lost')).toBeUndefined();
		expect(await placesOf(books, 'fileImport', 'none')).toBeUndefined();
	});
});

describe('a record of several locations', () => {
	it('a split order belongs wherever a part of it goes from, a transfer to both its ends', async () => {
		const orders = {
			one: { shipsFromLocationId: MAD, lines: [{ fromLocationId: BAR }, { fromLocationId: null }] },
		};
		expect(await placesOf({ orders }, 'order')).toEqual([MAD, BAR]);
		expect(await placesOf({ transfers: { one: { fromLocationId: MAD, toLocationId: BAR } } }, 'transfer')).toEqual([
			MAD,
			BAR,
		]);
	});

	it('cash on its way belongs to who sent it and who takes it in; cash with no other end to one', async () => {
		const cashMoves = {
			one: { locationId: MAD, toLocationId: BAR },
			bank: { locationId: MAD, toLocationId: null },
		};
		expect(await placesOf({ cashMoves }, 'cashMove')).toEqual([MAD, BAR]);
		expect(await placesOf({ cashMoves }, 'cashMove', 'bank')).toEqual([MAD]);
	});

	it('a bank account belongs to each location that uses it, once, and to none when it is the whole company’s', async () => {
		const banks = {
			one: { locationId: MAD, locationIds: [MAD, BAR] },
			company: { locationId: null, locationIds: [] },
		};
		expect(await placesOf({ banks }, 'bankAccount')).toEqual([MAD, BAR]);
		expect(await placesOf({ banks }, 'bankAccount', 'company')).toEqual([]);
	});

	it('a voucher belongs to each location a line of it is booked at', async () => {
		const vouchers = { one: { lines: [{ locationId: MAD }, { locationId: null }, { locationId: BAR }] } };
		expect(await placesOf({ vouchers }, 'voucher')).toEqual([MAD, BAR]);
	});

	it('a stock count belongs to its location, or to every one open today when it counts them all', async () => {
		const books: Books = {
			counts: { one: { locationId: BAR }, all: { locationId: null } },
			locations: [
				{ id: MAD, active: true },
				{ id: 'loc_shut', active: false },
				{ id: BAR, active: true },
			],
		};
		expect(await placesOf(books, 'stockCount')).toEqual([BAR]);
		expect(await placesOf(books, 'stockCount', 'all')).toEqual([MAD, BAR]);
	});
});

describe('a record that belongs where another one does', () => {
	it('a stock-out note is found under its own order only', async () => {
		const books = { notes: { one: { locationId: BAR, orderId: 'ord_1' } } };
		expect(await placesOf(books, 'stockOutNote', 'one', { id: 'ord_1' })).toEqual([BAR]);
		expect(await placesOf(books, 'stockOutNote', 'one', { id: 'ord_2' })).toBeUndefined();
		// A route that names no order asks for the note alone.
		expect(await placesOf(books, 'stockOutNote')).toEqual([BAR]);
		expect(await placesOf(books, 'stockOutNote', 'gone')).toBeUndefined();
	});

	it('a return follows its invoice, then its order, and is nowhere once both are gone', async () => {
		const books: Books = {
			orderReturns: {
				one: { invoiceId: 'inv_1', orderId: 'ord_1' },
				older: { invoiceId: 'inv_gone', orderId: 'ord_1' },
				alone: { invoiceId: 'inv_gone', orderId: 'ord_gone' },
				// A-73: handed in at another store, whose people check its pieces.
				handedIn: { invoiceId: 'inv_1', orderId: 'ord_1', receivedAtLocationId: MAD },
			},
			invoices: { inv_1: { locationId: BAR } },
			orders: { ord_1: { shipsFromLocationId: MAD, lines: [] } },
		};
		expect(await placesOf(books, 'orderReturn')).toEqual([BAR]);
		expect(await placesOf(books, 'orderReturn', 'older')).toEqual([MAD]);
		expect(await placesOf(books, 'orderReturn', 'alone')).toEqual([]);
		expect(await placesOf(books, 'orderReturn', 'handedIn')).toEqual([BAR, MAD]);
	});

	it('an e-invoice or e-way bill follows its document, then its order, and is nowhere once both are gone', async () => {
		const doc = (documentType: string, documentId: string, orderId: string | null = null) => ({
			documentType,
			documentId,
			orderId,
		});
		const books: Books = {
			eDocuments: {
				invoice: doc('taxInvoice', 'inv_1'),
				credit: doc('creditNote', 'cn_1'),
				debit: doc('debitNote', 'dn_1'),
				challan: doc('transferChallan', 'trf_1'),
				order: doc('taxInvoice', 'inv_gone', 'ord_1'),
				alone: doc('taxInvoice', 'inv_gone'),
			},
			invoices: { inv_1: { locationId: MAD } },
			creditNotes: { cn_1: { locationId: BAR } },
			debitNotes: { dn_1: { locationId: MAD } },
			transfers: { trf_1: { fromLocationId: BAR, toLocationId: MAD } },
			orders: { ord_1: { shipsFromLocationId: MAD, lines: [] } },
		};
		const places = await Promise.all(
			['invoice', 'credit', 'debit', 'challan', 'order', 'alone'].map((id) => placesOf(books, 'eDocument', id)),
		);
		expect(places).toEqual([[MAD], [BAR], [MAD], [BAR, MAD], [MAD], []]);
	});
});

describe('a record that does not exist', () => {
	it.each(PLACE_KINDS.map((kind) => [kind]))('%s: belongs nowhere, and has its own not-found words', async (kind) => {
		const resolver = resolvers().of(kind);
		expect(await resolver.locate('gone', {})).toBeUndefined();
		const missing = resolver.missing() as { issues: { code: string }[] };
		expect(missing.issues[0]?.code).toMatch(/not found$|_not_found$|_missing$/);
	});
});
