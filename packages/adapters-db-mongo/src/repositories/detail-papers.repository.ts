import { DetailPaperPage, type DocumentKind, EDocKind } from '@saha-textile/contracts';
import type {
	DetailPapersOf,
	DetailPapersPort,
	CarryingPaper,
	HandedSeries,
	OpenWork,
	TransactionContext,
} from '@saha-textile/core-domain';
import type { Model, PipelineStage } from 'mongoose';

import { COLLECTION_NAMES } from '../collection-names';
import { PayrollRunModel } from '../models/bank.model';
import { EDocumentModel } from '../models/edocs.model';
import { IssuedNumberModel } from '../models/issued-number.model';
import { IS_TEXT } from '../models/is-text';
import { TaxInvoiceModel } from '../models/ledger.model';
import { DocumentIssuerModel } from '../models/locations.model';
import { OrderModel } from '../models/order.model';
import { LedgerEntryModel, PaymentModel, ShipmentModel } from '../models/orders-build.model';
import { PurchaseOrderModel, PurchaseReturnModel } from '../models/purchasing.model';
import { CreditNoteModel, DebitNoteModel, RefundVoucherModel } from '../models/returns.model';
import { PaymentVoucherModel, SelfInvoiceModel } from '../models/self-invoices.model';
import { StockTransferModel } from '../models/transfer.model';
import { sessionFrom } from '../transaction-manager';

type Filter = Record<string, unknown>;
type Stages = Exclude<PipelineStage, PipelineStage.Merge | PipelineStage.Out>[];

/** One kind of paper: where it is kept, and the stages that read each as an `CarryingPaper`. */
interface Source {
	// Each collection has a shape of its own, and only an aggregation reads them here.
	model: Pick<Model<unknown>, 'aggregate' | 'collection'>;
	stages: Stages;
}

const dayOf = (moment: unknown) => ({
	$dateToString: { date: { $toDate: moment }, format: '%Y-%m-%d', timezone: 'Asia/Kolkata' },
});

/** What a print of the paper keeps its details under; `doc` null for a paper that always goes out with its goods. */
const named = (doc: DocumentKind | null, record: unknown = '$_id') =>
	doc ? { $concat: [`${doc}:`, record] } : { $literal: null };

interface Shape {
	paper: DocumentKind | object;
	/** The kind its details are kept under, where the list calls it something else. */
	doc?: DocumentKind | null;
	number?: unknown;
	day?: unknown;
	record?: unknown;
	key?: unknown;
	/** The page its number opens, or the kind of record the register names (`SHOWN_ON` says where that one shows). */
	page: DetailPaperPage | object;
	/** That page's id, where it isn't the record's own. */
	pageId?: unknown;
}

const papers = (model: unknown, match: Filter, shape: Shape, before: Stages = []): Source => ({
	model: model as Source['model'],
	stages: [
		{ $match: match },
		...before,
		{
			$project: {
				_id: 0,
				key: shape.key ?? named(shape.doc === undefined ? (shape.paper as DocumentKind) : shape.doc),
				paper: typeof shape.paper === 'string' ? { $literal: shape.paper } : shape.paper,
				number: shape.number ?? '$number',
				day: shape.day ?? '$date',
				record: shape.record ?? '$_id',
				page: typeof shape.page === 'string' ? { $literal: shape.page } : shape.page,
				pageId: { $ifNull: [shape.pageId ?? '$_id', null] },
			},
		},
	],
});

type RegisteredSeries = Exclude<HandedSeries, 'payslip'>;
/**
 * The series whose papers go to somebody (core `HANDED_SERIES`), and the document each prints as. Purchase orders and
 * payslips are read from their own records: an order is numbered before it is sent, and a payslip's details are kept by
 * its month.
 */
const HANDED: Record<RegisteredSeries, { paper: DocumentKind; doc?: DocumentKind | null }> = {
	taxInvoice: { paper: 'taxInvoice' },
	creditNote: { paper: 'creditNote' },
	commercialCreditNote: { paper: 'commercialNote', doc: 'creditNote' },
	debitNote: { paper: 'debitNote' },
	commercialDebitNote: { paper: 'commercialNote', doc: 'debitNote' },
	receipt: { paper: 'receipt' },
	moneyReceipt: { paper: 'receipt' },
	refundVoucher: { paper: 'refundVoucher' },
	deliveryChallan: { paper: 'deliveryChallan' },
	paymentVoucher: { paper: 'paymentVoucher' },
	supplierPayment: { paper: 'paymentVoucher' },
	selfInvoice: { paper: 'selfInvoice' },
	purchaseReturnNote: { paper: 'purchaseReturnNote', doc: null },
};
const SERIES = Object.entries(HANDED) as [RegisteredSeries, { paper: DocumentKind; doc?: DocumentKind | null }][];
const bySeries = (of: (kind: (typeof SERIES)[number][1]) => unknown) => ({
	$switch: { branches: SERIES.map(([series, kind]) => ({ case: { $eq: ['$series', series] }, then: of(kind) })) },
});
/** A paper that goes out with the goods, or whose record is kept elsewhere, is never one nobody has received. */
const WITH_GOODS = ['purchaseReturn', 'fixedAsset'];

const SENT_ORDER = { sentAt: IS_TEXT } as const;
const sentOrders = (match: Filter): Source =>
	papers(
		PurchaseOrderModel,
		{ ...SENT_ORDER, ...match },
		{ paper: 'purchaseOrder', doc: null, day: dayOf('$sentAt'), page: 'purchaseOrder' },
	);

const payslips = (match: Filter): Source =>
	papers(
		PayrollRunModel,
		{ rows: { $elemMatch: { ...match, payslipNo: IS_TEXT } } },
		{
			paper: 'payslip',
			number: '$rows.payslipNo',
			day: '$paidOn',
			record: { $concat: ['$_id', ':', '$rows.employeeId'] },
			key: { $concat: ['payslip:', '$month', ':', '$rows.employeeId'] },
			page: 'payslip',
			pageId: { $concat: ['$month', ':', '$rows.employeeId'] },
		},
		[
			{ $unwind: '$rows' },
			{
				$match: Object.fromEntries(
					Object.entries({ ...match, payslipNo: IS_TEXT }).map(([field, value]) => [`rows.${field}`, value]),
				),
			},
		],
	);

/** The whole company's: the register of issued numbers has every one in one place. */
const ofCompany = (): Source[] => [
	papers(
		IssuedNumberModel,
		{ series: { $in: SERIES.map(([series]) => series) } },
		{
			paper: bySeries((kind) => ({ $literal: kind.paper })),
			key: {
				$cond: [
					{ $in: [{ $ifNull: ['$holder.kind', 'fixedAsset'] }, WITH_GOODS] },
					null,
					bySeries((kind) => named(kind.doc === undefined ? kind.paper : kind.doc, '$holder.id')),
				],
			},
			day: { $ifNull: ['$day', dayOf('$issuedAt')] },
			record: { $ifNull: ['$holder.id', null] },
			page: { $ifNull: ['$holder.kind', null] },
			pageId: '$holder.id',
		},
	),
	sentOrders({}),
	payslips({}),
];

/** Papers that are found by their order: the orders first, then each one's own of a collection. */
const byOrder = (
	orders: Filter,
	model: { collection: { name: string } },
	match: Filter,
	shape: Shape,
	more: Stages = [],
) =>
	papers(OrderModel, orders, shape, [
		{ $project: { _id: 1 } },
		{
			$lookup: {
				from: model.collection.name,
				localField: '_id',
				foreignField: 'orderId',
				pipeline: [{ $match: match }],
				as: 'paper',
			},
		},
		{ $unwind: '$paper' },
		{ $replaceRoot: { newRoot: '$paper' } },
		...more,
	]);

/** A paper without a page of its own stands on its order's. */
const ON_ORDER = { page: 'order', pageId: '$orderId' } as const;
const receiptsOf = (orders: Filter): Source =>
	byOrder(
		orders,
		PaymentModel,
		{ receiptNumber: IS_TEXT },
		{
			paper: 'receipt',
			number: '$receiptNumber',
			day: dayOf('$recordedAt'),
			...ON_ORDER,
		},
	);

const CHALLAN: Shape = {
	paper: 'deliveryChallan',
	number: '$challans.number',
	day: '$challans.date',
	record: '$challans.id',
	key: named('deliveryChallan', '$challans.id'),
	...ON_ORDER,
};

const noteOf = (kind: 'creditNote' | 'debitNote') => ({
	$cond: ['$commercial', 'commercialNote', { $literal: kind }],
});
const CREDIT_NOTE: Shape = { paper: noteOf('creditNote'), key: named('creditNote'), page: 'creditNote' };
const DEBIT_NOTE: Shape = { paper: noteOf('debitNote'), key: named('debitNote'), ...ON_ORDER };
const RETURN_NOTE: Shape = {
	paper: 'purchaseReturnNote',
	doc: null,
	day: dayOf('$sentAt'),
	page: 'purchaseReturn',
};

/** When a transfer's goods left (core `transferLeftAt`). */
const LEFT_AT = {
	$getField: {
		field: 'at',
		input: {
			$first: {
				$filter: { input: { $ifNull: ['$timeline', []] }, cond: { $eq: ['$$this.status', 'in_transit'] } },
			},
		},
	},
};

/** The papers that print some locations as theirs. */
function ofPlaces(ids: readonly string[], unplaced: boolean): Source[] {
	const here = { $in: unplaced ? [...ids, null] : [...ids] };
	return [
		papers(TaxInvoiceModel, { locationId: here }, { paper: 'taxInvoice', page: 'taxInvoice' }),
		papers(CreditNoteModel, { locationId: here, number: IS_TEXT }, CREDIT_NOTE),
		papers(DebitNoteModel, { locationId: here }, DEBIT_NOTE),
		papers(RefundVoucherModel, { locationId: here }, { paper: 'refundVoucher', page: 'refundVoucher' }),
		papers(SelfInvoiceModel, { locationId: here, number: IS_TEXT }, { paper: 'selfInvoice', page: 'selfInvoice' }),
		papers(PaymentVoucherModel, { locationId: here }, { paper: 'paymentVoucher', page: 'paymentVoucher' }),
		papers(PurchaseReturnModel, { locationId: here, number: IS_TEXT }, RETURN_NOTE),
		// A transfer's paper names both places: the goods came with it.
		papers(
			StockTransferModel,
			{
				$and: [
					{ $or: [{ fromLocationId: here }, { toLocationId: here }] },
					{ $or: [{ challanNumber: IS_TEXT }, { 'branchInvoice.number': IS_TEXT }] },
				],
			},
			{
				paper: { $cond: ['$branchInvoice', 'taxInvoice', 'deliveryChallan'] },
				doc: null,
				number: { $ifNull: ['$branchInvoice.number', '$challanNumber'] },
				day: dayOf({ $ifNull: [LEFT_AT, '$updatedAt'] }),
				page: 'stockTransfer',
			},
		),
		papers(ShipmentModel, { 'challans.locationId': here }, CHALLAN, [
			{ $unwind: '$challans' },
			{ $match: { 'challans.locationId': here } },
		]),
		receiptsOf({ shipsFromLocationId: here }),
		sentOrders({ deliverToLocationId: here }),
		payslips({ locationId: here }),
	];
}

/** A business's papers as our customer, and ours to it as our supplier. */
function ofParty(id: string): Source[] {
	const orders = { 'buyer.businessId': id };
	return [
		byOrder(orders, TaxInvoiceModel, {}, { paper: 'taxInvoice', page: 'taxInvoice' }),
		byOrder(orders, CreditNoteModel, { number: IS_TEXT }, CREDIT_NOTE),
		byOrder(orders, DebitNoteModel, {}, DEBIT_NOTE),
		byOrder(orders, RefundVoucherModel, {}, { paper: 'refundVoucher', page: 'refundVoucher' }),
		byOrder(orders, ShipmentModel, {}, CHALLAN, [{ $unwind: '$challans' }]),
		receiptsOf(orders),
		papers(
			LedgerEntryModel,
			{ businessId: id, side: 'receivable', kind: 'receipt' },
			{
				paper: 'receipt',
				number: '$documentNumber',
				day: dayOf('$at'),
				record: '$documentId',
				key: named('receipt', '$documentId'),
				page: 'business',
				pageId: '$businessId',
			},
		),
		sentOrders({ supplierId: id }),
		papers(PurchaseReturnModel, { supplierId: id, number: IS_TEXT }, RETURN_NOTE),
		papers(SelfInvoiceModel, { supplierId: id, number: IS_TEXT }, { paper: 'selfInvoice', page: 'selfInvoice' }),
		papers(PaymentVoucherModel, { supplierId: id }, { paper: 'paymentVoucher', page: 'paymentVoucher' }),
	];
}

function sourcesOf(of: DetailPapersOf): Source[] {
	switch (of.kind) {
		case 'company':
			return ofCompany();
		case 'places':
			return ofPlaces(of.ids, of.unplaced);
		case 'party':
			return ofParty(of.id);
		case 'employee':
			return [payslips({ employeeId: of.id })];
	}
}

const from = (day: string | null): Stages => (day ? [{ $match: { day: { $gte: day } } }] : []);

/** A row of any list here: a paper names its record, open work its own id. */
interface Row {
	day: string;
	number: string | null;
	id?: string;
	record?: string;
	/** A paper's only (`Shape`). */
	page?: string | null;
	pageId?: string | null;
}
/** What is asked of every row, and which of them are given: the newest so many, or all. */
interface Asked {
	each?: Stages;
	skip?: number;
	limit?: number;
}
const ALL = 2 ** 31 - 1;

/** The newest day first, and of one day the highest number; its id or record keeps rows of one number in one order. */
const NEWEST_FIRST: Stages = [{ $sort: { day: -1, number: -1, id: 1, record: 1 } }];
const byText = (one = '', other = ''): number => (one === other ? 0 : one < other ? -1 : 1);
/** The same order for rows read one collection after the other. */
const newestFirst = (one: Row, other: Row): number =>
	byText(other.day, one.day) ||
	byText(other.number ?? '', one.number ?? '') ||
	byText(one.id, other.id) ||
	byText(one.record, other.record);

/** The rows of every collection as one list, the newest first. */
async function newest(
	sources: Source[],
	{ each = [], skip = 0, limit = ALL }: Asked,
	context?: TransactionContext,
): Promise<Row[]> {
	const session = sessionFrom(context) ?? null;
	if (!session) {
		const [{ model, stages }, ...others] = sources as [Source, ...Source[]];
		const added = others.map((other) => ({
			$unionWith: { coll: other.model.collection.name, pipeline: other.stages as never },
		}));
		return model
			.aggregate<Row>([...stages, ...added, ...each, ...NEWEST_FIRST, { $skip: skip }, { $limit: limit }])
			.session(session)
			.exec();
	}
	// A step can't add one collection to another, and its session takes one read at a time.
	const rows: Row[] = [];
	for (const { model, stages } of sources)
		rows.push(
			...(await model
				.aggregate<Row>([...stages, ...each, ...NEWEST_FIRST, { $limit: skip + limit }])
				.session(session)
				.exec()),
		);
	return rows.sort(newestFirst).slice(skip, skip + limit);
}

/** What the register calls a record, where its page goes by another name. */
const PAGE_NAMES: Readonly<Record<string, DetailPaperPage>> = { transfer: 'stockTransfer' };
/** The register's records that have no page of their own: the field that names them, and whose page shows them. */
const SHOWN_ON: Readonly<Record<string, { model: unknown; by: string; page: DetailPaperPage; id: string }>> = {
	debitNote: { model: DebitNoteModel, by: '_id', page: 'order', id: '$orderId' },
	payment: { model: PaymentModel, by: '_id', page: 'order', id: '$orderId' },
	parcelChallan: { model: ShipmentModel, by: 'challans.id', page: 'order', id: '$orderId' },
	businessReceipt: { model: LedgerEntryModel, by: 'documentId', page: 'business', id: '$businessId' },
};

/** The rows with the page each number opens, read one after the other: a step's session takes one read at a time. */
async function withPages(rows: Row[]): Promise<CarryingPaper[]> {
	const shown = new Map<string, string>();
	for (const [kind, { model, by, id }] of Object.entries(SHOWN_ON)) {
		const ids = rows.filter((row) => row.page === kind).map((row) => row.pageId);
		if (!ids.length) continue;
		const found = await (model as Source['model'])
			.aggregate<{
				names: string | string[];
				id: string | null;
			}>([{ $match: { [by]: { $in: ids } } }, { $project: { _id: 0, names: `$${by}`, id } }])
			.session(sessionFrom() ?? null)
			.exec();
		for (const row of found) for (const name of [row.names].flat()) shown.set(`${kind}:${name}`, row.id ?? '');
	}
	return rows.map(({ page, pageId, ...paper }) => {
		const on = SHOWN_ON[page ?? ''];
		const known = DetailPaperPage.safeParse(on?.page ?? PAGE_NAMES[page ?? ''] ?? page);
		const id = on ? shown.get(`${page}:${pageId}`) : pageId;
		return { ...paper, opens: known.success && id ? { page: known.data, id } : null } as unknown as CarryingPaper;
	});
}

/** An order still to be packed or sent, and its tax invoice not made yet. */
const OPEN_ORDER = { status: { $in: ['placed', 'processing', 'packed'] } };
const WITHOUT_INVOICE: Stages = [
	{
		$lookup: {
			from: TaxInvoiceModel.collection.name,
			localField: '_id',
			foreignField: 'orderId',
			pipeline: [{ $match: { status: { $ne: 'cancelled' } } }, { $limit: 1 }, { $project: { _id: 1 } }],
			as: 'invoiced',
		},
	},
	{ $match: { invoiced: { $size: 0 } } },
];

const open = (
	kind: OpenWork['kind'],
	model: unknown,
	match: Filter,
	read: { number: unknown; at: unknown; amountINR: unknown },
	more: Stages = [],
): Source => ({
	model: model as Source['model'],
	stages: [
		{ $match: match },
		...more,
		{
			$project: {
				_id: 0,
				id: '$_id',
				kind: { $literal: kind },
				number: { $ifNull: [read.number, null] },
				day: dayOf(read.at),
				amountINR: { $ifNull: [read.amountINR, 0] },
			},
		},
	],
});
const openOrders = (match: Filter) =>
	open(
		'order',
		OrderModel,
		{ ...OPEN_ORDER, ...match },
		{
			number: '$orderNumber',
			at: '$createdAt',
			amountINR: '$totalINR',
		},
		WITHOUT_INVOICE,
	);
const purchaseOrders = (match: Filter) =>
	open('purchaseOrder', PurchaseOrderModel, match, {
		number: '$number',
		at: '$createdAt',
		amountINR: '$orderedValueINR',
	});
const draftReturns = (match: Filter) =>
	open(
		'purchaseReturn',
		PurchaseReturnModel,
		{ status: 'draft', ...match },
		{ number: '$number', at: '$createdAt', amountINR: '$totalINR' },
	);

/** What will carry the detail once it is issued: orders without an invoice, and the drafts of every paper above. */
function openOf(of: DetailPapersOf): Source[] {
	const counted = (model: unknown, match: Filter) =>
		open('order', model, match, { number: null, at: '$createdAt', amountINR: null });
	if (of.kind === 'employee')
		return [counted(PayrollRunModel, { status: { $ne: 'paid' }, 'rows.employeeId': of.id })];
	if (of.kind === 'party')
		return [
			openOrders({ 'buyer.businessId': of.id }),
			purchaseOrders({ supplierId: of.id, status: 'draft' }),
			draftReturns({ supplierId: of.id }),
		];
	const here = of.kind === 'places' ? { $in: of.unplaced ? [...of.ids, null] : [...of.ids] } : null;
	const at = (field: string): Filter => (here ? { [field]: here } : {});
	return [
		openOrders(at('shipsFromLocationId')),
		purchaseOrders({ status: 'draft', ...at('deliverToLocationId') }),
		draftReturns(at('locationId')),
		counted(CreditNoteModel, { status: 'draft', ...at('locationId') }),
		counted(SelfInvoiceModel, { number: null, ...at('locationId') }),
	];
}

/** The most rows one window asks for: a tick is sent for each, and the save takes no more. */
const MOST_OPEN = 5000;

export class MongoDetailPapers implements DetailPapersPort {
	async carried(of: DetailPapersOf, day: string | null, context?: TransactionContext): Promise<boolean> {
		for (const source of sourcesOf(of))
			if ((await newest([source], { each: from(day), limit: 1 }, context)).length) return true;
		return false;
	}

	private async countOf(sources: Source[], each: Stages = []): Promise<number> {
		const counts = await Promise.all(
			sources.map(({ model, stages }) =>
				model.aggregate<{ n: number }>([...stages, ...each, { $count: 'n' }]).exec(),
			),
		);
		return counts.reduce((sum, [row]) => sum + (row?.n ?? 0), 0);
	}

	async count(of: DetailPapersOf, day: string | null): Promise<{ issued: number; since: number }> {
		const [issued, since] = await Promise.all([
			this.countOf(sourcesOf(of)),
			day ? this.countOf(sourcesOf(of), from(day)) : 0,
		]);
		return { issued, since };
	}

	openCount(of: DetailPapersOf): Promise<number> {
		return this.countOf(openOf(of));
	}

	async openWork(partyId: string, context?: TransactionContext): Promise<{ work: OpenWork[]; sent: OpenWork[] }> {
		// One after the other: a step's session takes one read at a time.
		const work = await newest(openOf({ kind: 'party', id: partyId }), { limit: MOST_OPEN }, context);
		// Once goods have arrived an order can't be sent again.
		const sent = await newest([purchaseOrders({ supplierId: partyId, status: 'sent' })], {}, context);
		return { work: work as unknown as OpenWork[], sent: sent as unknown as OpenWork[] };
	}

	async list(
		of: DetailPapersOf,
		{ skip, limit, without }: { skip: number; limit: number; without: readonly string[] },
	): Promise<CarryingPaper[]> {
		const each: Stages = without.length ? [{ $match: { record: { $nin: [...without] } } }] : [];
		return withPages(await newest(sourcesOf(of), { each, skip, limit }));
	}

	async notHandedOut(
		of: DetailPapersOf,
		limit: number,
		only?: { keys: readonly string[]; context?: TransactionContext },
	): Promise<CarryingPaper[]> {
		const each: Stages = [
			{ $match: { key: only ? { $in: [...only.keys] } : { $ne: null } } },
			{
				$lookup: {
					from: COLLECTION_NAMES.DocumentIssuer,
					localField: 'key',
					foreignField: '_id',
					// A row without a copy only counts the slips that put the paper right.
					pipeline: [{ $match: { issuer: { $exists: true } } }, { $project: { _id: 1 } }],
					as: 'printed',
				},
			},
			{
				$lookup: {
					from: EDocumentModel.collection.name,
					localField: 'record',
					foreignField: 'documentId',
					pipeline: [
						{ $match: { kind: { $in: EDocKind.options }, status: 'active' } },
						{ $project: { _id: 1 } },
					],
					as: 'registered',
				},
			},
			{ $match: { printed: { $size: 0 }, registered: { $size: 0 } } },
			{ $unset: ['printed', 'registered'] },
		];
		const rows = await newest(sourcesOf(of), { each, limit }, only?.context);
		return only
			? rows.map(({ page: _page, pageId: _pageId, ...paper }) => ({ ...(paper as CarryingPaper), opens: null }))
			: withPages(rows);
	}

	async putRight(keys: readonly string[], context?: TransactionContext): Promise<void> {
		await DocumentIssuerModel.bulkWrite(
			keys.map((key) => ({ updateOne: { filter: { _id: key }, update: { $inc: { slips: 1 } }, upsert: true } })),
			{ session: sessionFrom(context) },
		);
	}

	async freshEInvoices(of: DetailPapersOf, after: string): Promise<(CarryingPaper & { ackDate: string })[]> {
		const fresh = await EDocumentModel.find({ kind: 'eInvoice', status: 'active', ackDate: { $gt: after } })
			.select('documentId ackDate')
			.lean<{ documentId: string; ackDate: string }[]>()
			.exec();
		if (!fresh.length) return [];
		const withWayBill = await EDocumentModel.distinct('documentId', {
			kind: 'eWayBill',
			status: 'active',
			documentId: { $in: fresh.map((row) => row.documentId) },
		}).exec();
		const ackDates = new Map(fresh.map((row) => [row.documentId, row.ackDate]));
		for (const id of withWayBill) ackDates.delete(id as string);
		const each: Stages = [{ $match: { record: { $in: [...ackDates.keys()] } } }];
		const rows = await withPages(await newest(sourcesOf(of), { each }));
		return rows.map((row) => ({ ...row, ackDate: ackDates.get(row.record as string) as string }));
	}
}
