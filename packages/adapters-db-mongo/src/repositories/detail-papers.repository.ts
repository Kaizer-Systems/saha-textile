import { type DocumentKind, EDocKind, type NumberedDocumentType } from '@saha-textile/contracts';
import type {
	DetailPapersOf,
	DetailPapersPort,
	CarryingPaper,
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
	orderId?: unknown;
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
				orderId: { $ifNull: [shape.orderId ?? '$orderId', null] },
			},
		},
	],
});

/**
 * The series whose papers go to somebody, and the document each prints as. Purchase orders and payslips are read from
 * their own records: an order is numbered before it is sent, and a payslip's details are kept by its month. A stock
 * transfer's own number is on no paper but its challan.
 */
const HANDED: Partial<Record<NumberedDocumentType, { paper: DocumentKind; doc?: DocumentKind | null }>> = {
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
const SERIES = Object.entries(HANDED) as [NumberedDocumentType, { paper: DocumentKind; doc?: DocumentKind | null }][];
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
		{ paper: 'purchaseOrder', doc: null, day: dayOf('$sentAt') },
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
			orderId: null,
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
	papers(OrderModel, orders, { orderId: '$order', ...shape }, [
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
		{ $replaceRoot: { newRoot: { $mergeObjects: ['$paper', { order: '$_id' }] } } },
		...more,
	]);

const receiptsOf = (orders: Filter): Source =>
	byOrder(
		orders,
		PaymentModel,
		{ receiptNumber: IS_TEXT },
		{
			paper: 'receipt',
			number: '$receiptNumber',
			day: dayOf('$recordedAt'),
		},
	);

const CHALLAN: Shape = {
	paper: 'deliveryChallan',
	number: '$challans.number',
	day: '$challans.date',
	record: '$challans.id',
	key: named('deliveryChallan', '$challans.id'),
};

const noteOf = (kind: 'creditNote' | 'debitNote') => ({
	$cond: ['$commercial', 'commercialNote', { $literal: kind }],
});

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
		papers(TaxInvoiceModel, { locationId: here }, { paper: 'taxInvoice' }),
		papers(
			CreditNoteModel,
			{ locationId: here, number: IS_TEXT },
			{ paper: noteOf('creditNote'), key: named('creditNote') },
		),
		papers(DebitNoteModel, { locationId: here }, { paper: noteOf('debitNote'), key: named('debitNote') }),
		papers(RefundVoucherModel, { locationId: here }, { paper: 'refundVoucher' }),
		papers(SelfInvoiceModel, { locationId: here, number: IS_TEXT }, { paper: 'selfInvoice' }),
		papers(PaymentVoucherModel, { locationId: here }, { paper: 'paymentVoucher' }),
		papers(
			PurchaseReturnModel,
			{ locationId: here, number: IS_TEXT },
			{ paper: 'purchaseReturnNote', doc: null, day: dayOf('$sentAt') },
		),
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
		byOrder(orders, TaxInvoiceModel, {}, { paper: 'taxInvoice' }),
		byOrder(
			orders,
			CreditNoteModel,
			{ number: IS_TEXT },
			{ paper: noteOf('creditNote'), key: named('creditNote') },
		),
		byOrder(orders, DebitNoteModel, {}, { paper: noteOf('debitNote'), key: named('debitNote') }),
		byOrder(orders, RefundVoucherModel, {}, { paper: 'refundVoucher' }),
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
			},
		),
		sentOrders({ supplierId: id }),
		papers(
			PurchaseReturnModel,
			{ supplierId: id, number: IS_TEXT },
			{ paper: 'purchaseReturnNote', doc: null, day: dayOf('$sentAt') },
		),
		papers(SelfInvoiceModel, { supplierId: id, number: IS_TEXT }, { paper: 'selfInvoice' }),
		papers(PaymentVoucherModel, { supplierId: id }, { paper: 'paymentVoucher' }),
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

/** All of them as one list: the first collection's with every other's added to it. */
function together([first, ...others]: Source[], tail: Stages, context?: TransactionContext): Promise<unknown[]> {
	const { model, stages } = first as Source;
	return model
		.aggregate([
			...stages,
			...others.map((other) => ({
				$unionWith: { coll: other.model.collection.name, pipeline: other.stages as never },
			})),
			...tail,
		])
		.session((context ? sessionFrom(context) : undefined) ?? null)
		.exec();
}

const NEWEST_FIRST: Stages = [{ $sort: { day: -1, number: -1 } }];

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
	read: { number: unknown; at: unknown; amountINR: unknown; billedState?: unknown },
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
				billedState: read.billedState ?? { $literal: null },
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
			billedState: {
				$ifNull: [
					'$addresses.invoice.address.stateCode',
					'$addresses.billing.stateCode',
					'$addresses.delivery.stateCode',
					null,
				],
			},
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
			if ((await together([source], [...from(day), { $limit: 1 }], context)).length) return true;
		return false;
	}

	private async countOf(sources: Source[], tail: Stages = []): Promise<number> {
		const counts = await Promise.all(sources.map((source) => together([source], [...tail, { $count: 'n' }])));
		return counts.reduce((sum: number, [row]) => sum + ((row as { n: number } | undefined)?.n ?? 0), 0);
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

	async openWork(partyId: string): Promise<{ work: OpenWork[]; sent: OpenWork[] }> {
		const [work, sent] = await Promise.all([
			together(openOf({ kind: 'party', id: partyId }), [...NEWEST_FIRST, { $limit: MOST_OPEN }]),
			together(
				[purchaseOrders({ supplierId: partyId, status: { $in: ['sent', 'part_received'] } })],
				NEWEST_FIRST,
			),
		]);
		return { work: work as OpenWork[], sent: sent as OpenWork[] };
	}

	async list(
		of: DetailPapersOf,
		{ skip, limit, without }: { skip: number; limit: number; without: readonly string[] },
	): Promise<CarryingPaper[]> {
		const others: Stages = without.length ? [{ $match: { record: { $nin: [...without] } } }] : [];
		const rows = await together(sourcesOf(of), [...others, ...NEWEST_FIRST, { $skip: skip }, { $limit: limit }]);
		return rows as CarryingPaper[];
	}

	async notHandedOut(
		of: DetailPapersOf,
		limit: number,
		only?: { keys: readonly string[]; context?: TransactionContext },
	): Promise<CarryingPaper[]> {
		const rows = await together(
			sourcesOf(of),
			[
				{ $match: { key: only ? { $in: [...only.keys] } : { $ne: null } } },
				{
					$lookup: {
						from: COLLECTION_NAMES.DocumentIssuer,
						localField: 'key',
						foreignField: '_id',
						pipeline: [{ $project: { _id: 1 } }],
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
				...NEWEST_FIRST,
				{ $limit: limit },
			],
			only?.context,
		);
		return rows as CarryingPaper[];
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
		const rows = (await together(sourcesOf(of), [
			{ $match: { record: { $in: [...ackDates.keys()] } } },
			...NEWEST_FIRST,
		])) as CarryingPaper[];
		return rows.map((row) => ({ ...row, ackDate: ackDates.get(row.record as string) as string }));
	}
}
