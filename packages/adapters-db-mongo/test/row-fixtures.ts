import { AccountGroupModel, JournalLineModel, JournalVoucherModel, LedgerModel } from '../src/models/ledger.model';

import { type Doc, put } from './own-database';

/** Whole stored rows, as their contracts read them, for the suites that keep a database of their own. */
export const AT = '2026-12-01T06:00:00.000Z';
export const NOW = '2026-12-24T06:00:00.000Z';
/** The run's own moment, where a step takes a clock. */
export const now = () => new Date(NOW);

export const locationRow = (id: string, over: Doc = {}): Doc => ({
	_id: id,
	name: `Place ${id}`,
	shortCode: id
		.replace(/[^a-z0-9]/gi, '')
		.slice(-4)
		.toUpperCase(),
	stateCode: '19',
	createdAt: AT,
	updatedAt: AT,
	...over,
});

export const registrationRow = (id: string, gstin: string, over: Doc = {}): Doc => ({
	_id: id,
	gstin,
	stateCode: gstin.slice(0, 2),
	terms: [{ from: '2020-04-01', kind: 'regular', scheme: 'monthly' }],
	createdAt: AT,
	updatedAt: AT,
	...over,
});

export const paymentRow = (id: string, orderId: string, amountINR: number, over: Doc = {}): Doc => ({
	_id: id,
	orderId,
	method: 'upi',
	state: 'received',
	amountINR,
	currency: 'INR',
	amount: amountINR,
	reference: null,
	receivedOn: '2026-12-01',
	receiptNumber: `RC/${id}`,
	recordedBy: null,
	recordedAt: AT,
	...over,
});

/** One piece at ₹1,000 on an order in rupees. */
export const orderLineRow = (lineId: string, over: Doc = {}): Doc => ({
	lineId,
	productId: `prd_${lineId}`,
	variationId: null,
	title: { en: `Saree ${lineId}` },
	sku: `SKU-${lineId}`,
	quantity: 1,
	unitPriceINR: 1_000,
	unitPricePaid: 1_000,
	lineTotalINR: 1_000,
	lineTotalPaid: 1_000,
	...over,
});

/** An order of one such piece. */
export const orderRow = (id: string, over: Doc = {}): Doc => ({
	_id: id,
	orderNumber: `ST-${id}`,
	currency: 'INR',
	lines: [orderLineRow('a')],
	subtotalINR: 1_000,
	subtotalPaid: 1_000,
	totalINR: 1_000,
	totalPaid: 1_000,
	status: 'placed',
	revision: 1,
	createdAt: new Date(AT),
	updatedAt: new Date(AT),
	...over,
});

export const disputeRow = (id: string, orderId: string, over: Doc = {}): Doc => ({
	_id: id,
	orderId,
	orderNumber: `ST-${orderId}`,
	paymentId: `pay_${orderId}`,
	gateway: 'ccavenue',
	caseId: `CASE-${id}`,
	kind: 'chargeback',
	source: 'staff',
	status: 'open',
	openedOn: '2026-12-10',
	currency: 'INR',
	amount: 1_000,
	locationId: 'loc',
	createdAt: AT,
	updatedAt: AT,
	...over,
});

/** A parcel on its way, with the lines in it. */
export const parcelRow = (id: string, orderId: string, lineIds: string[], over: Doc = {}): Doc => ({
	_id: id,
	orderId,
	number: `ST-${orderId}/${id}`,
	lineIds,
	mode: 'manual',
	courierName: 'Delhivery',
	trackingNumber: `TR-${id}`,
	trackingKey: `TR-${id}`,
	shippedOn: '2026-12-10',
	deliveredOn: null,
	status: 'shipped',
	events: [],
	createdBy: null,
	createdAt: AT,
	...over,
});

const party = { name: 'Asha', gstin: null, address: '1 Park Street', stateCode: '19' };

export const invoiceLineRow = (lineId: string, over: Doc = {}): Doc => ({
	lineId,
	sku: `SKU-${lineId}`,
	title: `Saree ${lineId}`,
	hsn: '5208',
	quantity: 1,
	unitPriceINR: 1_000,
	ratePercent: 5,
	taxableINR: 1_000,
	cgstINR: 25,
	sgstINR: 25,
	igstINR: 0,
	totalINR: 1_050,
	...over,
});

/** One saree of ₹1,000 with 5% GST: ₹1,050. */
export const taxInvoiceRow = (id: string, orderId: string, over: Doc = {}): Doc => ({
	_id: id,
	number: `TI/${id}`,
	date: '2026-12-01',
	gstRegistrationId: 'reg',
	gstin: '19DBYPS6736R1ZZ',
	locationId: 'loc',
	orderId,
	orderNumber: `ST-${orderId}`,
	seller: { ...party, name: 'Saha Textile' },
	buyer: party,
	placeOfSupply: '19',
	interState: false,
	lines: [invoiceLineRow('a')],
	taxableINR: 1_000,
	cgstINR: 25,
	sgstINR: 25,
	igstINR: 0,
	roundOffINR: 0,
	totalINR: 1_050,
	status: 'issued',
	createdAt: AT,
	...over,
});

/** The whole of `taxInvoiceRow` credited. */
export const creditNoteRow = (id: string, orderId: string, over: Doc = {}): Doc => ({
	_id: id,
	number: `CN/${id}`,
	status: 'issued',
	kind: 'goods_returned',
	date: '2026-12-05',
	invoiceId: 'inv',
	invoiceNumber: 'TI/inv',
	invoiceDate: '2026-12-01',
	gstRegistrationId: 'reg',
	gstin: '19DBYPS6736R1ZZ',
	locationId: 'loc',
	orderId,
	orderNumber: `ST-${orderId}`,
	buyer: party,
	placeOfSupply: '19',
	interState: false,
	reason: 'The colour is not as ordered',
	refundTo: 'original_payment',
	lines: [invoiceLineRow('a')],
	taxableINR: 1_000,
	cgstINR: 25,
	sgstINR: 25,
	igstINR: 0,
	roundOffINR: 0,
	totalINR: 1_050,
	deadline: '2027-11-30',
	version: 0,
	createdAt: AT,
	issuedAt: AT,
	...over,
});

export const refundVoucherRow = (id: string, orderId: string, amountINR: number, over: Doc = {}): Doc => ({
	_id: id,
	number: `RF/${id}`,
	date: '2026-12-05',
	orderId,
	orderNumber: `ST-${orderId}`,
	paymentId: 'p1',
	eventKey: id,
	receiptNumber: null,
	receiptDate: null,
	payee: 'Asha',
	amountINR,
	currency: 'INR',
	amount: amountINR,
	how: 'bank_transfer',
	reference: '',
	reason: 'order_cancelled',
	status: 'refunded',
	locationId: 'loc',
	createdAt: AT,
	updatedAt: AT,
	...over,
});

export const groupRow = (id: string, over: Doc = {}): Doc => ({
	_id: id,
	systemKey: null,
	roles: [],
	name: `Group ${id}`,
	parentId: null,
	nature: 'asset',
	order: 1,
	createdAt: AT,
	updatedAt: AT,
	...over,
});

export const ledgerRow = (id: string, over: Doc = {}): Doc => ({
	_id: id,
	systemKey: null,
	roles: [],
	name: `Ledger ${id}`,
	groupId: 'grp',
	nature: 'asset',
	active: true,
	createdAt: AT,
	updatedAt: AT,
	...over,
});

/** Groups and ledgers of one small chart. */
export async function chart(groups: Doc[], ledgers: Doc[]): Promise<void> {
	if (groups.length) await put(AccountGroupModel, ...groups);
	if (ledgers.length) await put(LedgerModel, ...ledgers);
}

type Line = readonly [ledgerId: string, debitPaise: number, creditPaise: number, over?: Doc];

/** A posted entry with its lines, as the books keep them: the voucher and one row per line. */
export async function journal(id: string, lines: readonly Line[], over: Doc = {}): Promise<void> {
	const voucher = {
		_id: id,
		number: `JV/${id}`,
		kind: 'journal',
		date: '2026-12-01',
		totalPaise: lines.reduce((sum, [, debitPaise]) => sum + debitPaise, 0),
		reversedById: null,
		reversalOfId: null,
		createdAt: AT,
		...over,
	};
	const rows = lines.map(([ledgerId, debitPaise, creditPaise, more]) => ({
		ledgerId,
		locationId: 'loc',
		debitPaise,
		creditPaise,
		...more,
	}));
	await put(JournalVoucherModel, { ...voucher, lines: rows });
	await put(
		JournalLineModel,
		...rows.map((row, n) => ({
			_id: `${id}:${n}`,
			voucherId: id,
			number: voucher.number,
			kind: voucher.kind,
			date: voucher.date,
			...row,
		})),
	);
}
