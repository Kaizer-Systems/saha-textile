import { randomUUID } from 'node:crypto';

import {
	type AdjustmentRequest,
	CompanyProfile,
	InventorySettings,
	IssuedNumber,
	type Location,
	LocationStock,
	type NumberSeries,
	type NumberSeriesKey,
	OpeningNumber,
	ShopDetails,
	type PurchaseEntry,
	type PurchaseOrder,
	type PurchaseReturn,
	type StockCount,
	type StockCountLine,
	Supplier,
	SupplierMsme,
	type SupplierPayment,
} from '@saha-textile/contracts';
import {
	type AdjustmentRequestRepository,
	type CountedLine,
	type DocumentListFilter,
	type InventorySettingsRepository,
	type ShopDetailsRepository,
	type ShopSources,
	type LastPurchaseFact,
	type ListPage,
	type NumberAllocatorPort,
	NumberAlreadyIssuedError,
	type NumberIssueFacts,
	type NumberSeriesStand,
	type NumberingYears,
	type OpeningNumberOutcome,
	type OpeningStockRecord,
	type OpeningStockRepository,
	type PurchaseEntryRepository,
	type PurchaseOrderRepository,
	type PurchaseReturnRepository,
	CreditNoteUsedMeanwhileError,
	type ReturnCreditNote,
	SHOP_LOW_STOCK_THRESHOLD,
	StaleRevisionError,
	StaleVersionError,
	StockMovementRefusedError,
	type StockCountRepository,
	type StockHoldRecord,
	type StockHoldRepository,
	type StockItemFacts,
	type StockLayerRow,
	type StockLedgerRow,
	type ReservedAt,
	type StockMovementPort,
	type StockPlaceFilter,
	type StockReadRepository,
	type SupplierItemCodeRepository,
	type SupplierListFilter,
	type SupplierPaymentRepository,
	type SupplierRepository,
	type FinancialYearBounds,
	type PartyIdentity,
	type SameBillByYear,
	type TransactionContext,
	boughtOnLine,
	COMPANY_NUMBER_SCOPE,
	GstinTakenError,
	SupplierIncompleteError,
	supplierSideMissing,
	LAW_YEARS,
	financialYearOfDay,
	firstMomentOf,
	gstYearOf,
	hsnSoldUnder,
	istDay,
	istDayBounds,
	normalizeBillNumber,
	openingReceivedAt,
	sameBillByYear,
	shopDetailsNow,
	withDetailsOf,
} from '@saha-textile/core-domain';
import type { Model, PipelineStage, QueryFilter } from 'mongoose';

type FilterQuery<T> = QueryFilter<T>;

import {
	type AggregateDoc,
	AttributeDefinitionModel,
	CategoryModel,
	CompanyProfileModel,
	ExpenseBillModel,
	GstRegistrationModel,
	type InventoryCostLayerDoc,
	type InventoryLedgerDoc,
	InventoryCostLayerModel,
	InventoryLedgerModel,
	InventorySettingsModel,
	LedgerEntryModel,
	LIVE_PURCHASE_ENTRY_STATUSES,
	LocationModel,
	LocationStockModel,
	ShopDetailsModel,
	OpeningStockModel,
	OrderModel,
	PartyOpeningModel,
	ProductModel,
	ProductVariantModel,
	PurchaseInvoiceModel,
	PurchaseOrderModel,
	PurchaseReturnModel,
	SelfInvoiceModel,
	SequenceModel,
	IssuedNumberModel,
	type IssuedNumberDoc,
	issuedNumberId,
	StockAdjustmentModel,
	StockCountModel,
	StockHoldModel,
	SupplierItemCodeModel,
	SupplierModel,
	type SupplierReturnNoteDoc,
	SupplierReturnNoteModel,
	SupplierPaymentModel,
	isGstinClash,
} from '../models/index';
import { sessionFrom } from '../transaction-manager';
import { MongoCompanyRepository } from './company.repository';
import { MongoAccountsTemplateRepository, MongoTemplateInstallRepository } from './ledger.repository';

/* ------------------------------------------------------------------ shared helpers */

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Rows kept at one location (brief "Locations, refunds and money from abroad" §2, 2026-12-07); for the default stock
 * location also those placed before locations (no location on them), as transfers and the location page count them.
 */
const placedAt = <T = AggregateDoc>(at: StockPlaceFilter): FilterQuery<T> =>
	(at.orUnplaced
		? { $or: [{ locationId: at.locationId }, { locationId: null }, { locationId: { $exists: false } }] }
		: { locationId: at.locationId }) as FilterQuery<T>;

/** `{ id, …rest }` → `{ _id, …rest }`. */
function toDoc<T extends { id: string }>(value: T): AggregateDoc {
	const { id, ...rest } = value;
	return { _id: id, ...rest };
}

/** `{ _id, …rest }` → `{ id, …rest }`, dropping Mongo's own keys. */
function fromDoc<T>(doc: AggregateDoc | null | undefined): T | null {
	if (!doc) return null;
	const { _id, __v, ...rest } = doc as AggregateDoc & { __v?: unknown };
	void __v;
	return { id: _id, ...rest } as T;
}

/** A named list filter, falling back to the unfiltered list for an unknown name. */
function pick(
	filters: Record<string, (today: string) => FilterQuery<AggregateDoc>>,
	name: string,
	today: string,
): FilterQuery<AggregateDoc> {
	const build = filters[name];
	return build ? build(today) : {};
}

/**
 * V-19 (owner, 2026-12-06): a list keeps the records at the reader's locations and those with no location; no reach
 * (null or left out) keeps every record. Added under `$and`, so a search's own `$or` stays as it is.
 */
function withinReach(
	base: FilterQuery<AggregateDoc>,
	field: string,
	reach: readonly string[] | null | undefined,
): FilterQuery<AggregateDoc> {
	if (!reach) return base;
	return { ...base, $and: [{ $or: [{ [field]: { $in: [...reach] } }, { [field]: null }] }] };
}

const page = (filter: { page: number; pageSize: number }) => ({
	skip: (Math.max(filter.page, 1) - 1) * filter.pageSize,
	limit: filter.pageSize,
});

/**
 * Insert at version 1, or update only when the stored version is the one the caller read.
 * A miss raises `StaleVersionError` with who changed it, so the screen can say so.
 */
async function versionedSave(
	model: Model<AggregateDoc>,
	entity: string,
	value: { id: string; version: number; updatedAt?: string },
	extra: Record<string, unknown>,
	expectedVersion: number | null,
	context?: TransactionContext,
): Promise<number> {
	const session = sessionFrom(context);
	const doc = { ...toDoc(value as { id: string }), ...extra };
	if (expectedVersion === null) {
		await model.create([{ ...doc, version: 1 }], { session });
		return 1;
	}
	const next = expectedVersion + 1;
	const { _id, ...rest } = doc;
	const result = await model
		.updateOne({ _id, version: expectedVersion }, { $set: { ...rest, version: next } }, { session })
		.exec();
	if (result.matchedCount === 0) {
		const current = await model
			.findById(_id)
			.session(session ?? null)
			.lean<AggregateDoc>()
			.exec();
		if (!current) throw new Error(`${entity} ${String(_id)} does not exist`);
		throw new StaleVersionError(entity, String(_id), {
			version: Number(current.version ?? 0),
			updatedAt: String(current.updatedAt ?? ''),
			updatedBy: (current.updatedBy as string | null | undefined) ?? null,
		});
	}
	return next;
}

/**
 * MC-03 (CGST rule 46(b)): the financial year a supplier's invoice number must be unique in, by the invoice's date. It
 * is the GST financial year by law (General Clauses Act s.3(21)), never the books' own year: RS-YEARS'
 * `gst_financial_year_start` read with `gstYearOf`, from the version the company installed (the shipped entries until
 * the set is first read). A bill dated before any GST year (before July 2017) falls back to the books' year.
 */
export async function supplierInvoiceYears(): Promise<(day: string) => FinancialYearBounds> {
	const { gstYears: entries, booksStartMonth: booksMonth } = await numberingYears();
	return (day) => gstYearOf(entries, day) ?? financialYearOfDay(day, booksMonth);
}

/**
 * What decides the year a paper belongs to, read from data: the law's years (RS-YEARS) from the version the company
 * installed (the shipped entries until the set is first read), and the month the company's books year starts in.
 * Release steps read them here; the API reads the same through its accounts templates service.
 */
export async function numberingYears(): Promise<NumberingYears> {
	// One after the other: a bill's save asks in its own step, whose session takes one read at a time.
	const template = await new MongoAccountsTemplateRepository().findByCode(LAW_YEARS_SET);
	const installs = await new MongoTemplateInstallRepository().list();
	const profile = await new MongoCompanyRepository().getProfile();
	const installed = installs.find((install) => install.code === LAW_YEARS_SET)?.version;
	const content = template?.versions.find((version) => version.version === installed)?.content;
	return {
		gstYears: content?.kind === 'taxRules' ? content.entries : LAW_YEARS.entries,
		booksStartMonth: (profile ?? CompanyProfile.parse({})).financialYearStartMonth,
	};
}

/** The rule set holding the law's years (builder K's RS-YEARS). */
const LAW_YEARS_SET = 'RS-YEARS';

/* ------------------------------------------------------------------ suppliers */

/**
 * A stored party read as a supplier, checked against the Supplier contract (the stored shape never reaches the
 * services by a cast). The collection also holds businesses that only buy from us and parties saved before the
 * Businesses form kept the supplier side: those lack the supplier's own fields and raise `SupplierIncompleteError`,
 * naming what is missing, instead of passing as a supplier with holes.
 */
function toSupplier(doc: AggregateDoc): Supplier {
	const { _id, __v, ...rest } = doc as AggregateDoc & { __v?: unknown };
	void __v;
	// The contract asks for every supplier-side field, so a party that lacks one never parses.
	const parsed = Supplier.safeParse({ id: _id, ...rest, revision: rest.businessRevision ?? 0 });
	if (parsed.success) return parsed.data;
	const wrong = parsed.error.issues.map((issue) => issue.path.join('.'));
	const missing = [...new Set([...supplierSideMissing(rest), ...wrong])];
	throw new SupplierIncompleteError(String(_id), String(rest.legalName ?? ''), missing);
}

/** Who a stored party is, for the look-ups that only name it. */
const toIdentity = (doc: AggregateDoc): PartyIdentity => ({
	id: String(doc._id),
	legalName: String(doc.legalName ?? ''),
	gstin: typeof doc.gstin === 'string' ? doc.gstin : null,
});

/** The supplier's own fields being there: what the Suppliers list keeps and the "to complete" list leaves out. */
const SUPPLIER_SIDE_SAVED = {
	kind: { $type: 'string' },
	paymentTermsDays: { $type: 'number' },
	usesItemCodes: { $type: 'bool' },
	taxType: { $type: 'string' },
} as const;

export class MongoSupplierRepository implements SupplierRepository {
	async findById(id: string, context?: TransactionContext): Promise<Supplier | null> {
		const doc = await SupplierModel.findOne({ _id: id, deletedAt: null })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? toSupplier(doc) : null;
	}

	async findByGstin(gstin: string): Promise<PartyIdentity | null> {
		const doc = await SupplierModel.findOne({ gstin, deletedAt: null }).lean<AggregateDoc>().exec();
		return doc ? toIdentity(doc) : null;
	}

	async findByPan(pan: string): Promise<PartyIdentity[]> {
		const docs = await SupplierModel.find({ pan, deletedAt: null }).lean<AggregateDoc[]>().exec();
		return docs.map(toIdentity);
	}

	async registrations(ids: readonly string[]): Promise<Map<string, SupplierMsme | null>> {
		const docs = await SupplierModel.find({ _id: { $in: [...ids] } }, { msme: 1, abroad: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		// The Act is for enterprises registered in India, so a supplier abroad has nothing to be asked.
		return new Map(
			docs
				.filter((doc) => doc.abroad || doc.msme !== undefined)
				.map((doc) => [doc._id, doc.abroad ? null : SupplierMsme.nullable().parse(doc.msme)]),
		);
	}

	async listIncomplete(): Promise<Array<PartyIdentity & { missing: string[] }>> {
		const docs = await SupplierModel.find({
			deletedAt: null,
			'roles.supplier': { $ne: false },
			$nor: [SUPPLIER_SIDE_SAVED],
		})
			.sort({ legalName: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => ({ ...toIdentity(doc), missing: supplierSideMissing(doc) }));
	}

	async list(
		filter: SupplierListFilter,
		owedBySupplier: ReadonlyMap<string, number>,
		context?: TransactionContext,
	): Promise<ListPage<Supplier>> {
		// One record per business (orders brief, 2026-11-20): the Suppliers page lists those that sell to us and whose
		// supplier side is saved (a party still to be completed is on the Businesses page, marked so).
		const query: FilterQuery<AggregateDoc> = {
			deletedAt: null,
			'roles.supplier': { $ne: false },
			...SUPPLIER_SIDE_SAVED,
		};
		if (filter.filter === 'inactive') query.active = false;
		if (filter.filter === 'owed')
			query._id = { $in: [...owedBySupplier].filter(([, owed]) => owed > 0).map(([id]) => id) };
		if (filter.q) {
			const pattern = new RegExp(escapeRegex(filter.q), 'i');
			query.$or = [
				{ legalName: pattern },
				{ shortName: pattern },
				{ gstin: pattern },
				{ 'address.city': pattern },
			];
		}
		const { skip, limit } = page(filter);
		// One after the other: the step that moves every supplier's tax reads the list on its own session.
		const session = sessionFrom(context) ?? null;
		const docs = await SupplierModel.find(query)
			.sort({ legalName: 1, _id: 1 })
			.skip(skip)
			.limit(limit)
			.session(session)
			.lean<AggregateDoc[]>()
			.exec();
		const total = await SupplierModel.countDocuments(query).session(session).exec();
		return { items: docs.map(toSupplier), total };
	}

	async hasDocuments(id: string): Promise<boolean> {
		// Every paper that names the supplier and reads its record again: stock bills and orders, expense bills,
		// self-invoices.
		const [entries, orders, expenseBills, selfInvoices] = await Promise.all([
			PurchaseInvoiceModel.exists({ supplierId: id }).exec(),
			PurchaseOrderModel.exists({ supplierId: id }).exec(),
			ExpenseBillModel.exists({ supplierId: id }).exec(),
			SelfInvoiceModel.exists({ supplierId: id }).exec(),
		]);
		return Boolean(entries || orders || expenseBills || selfInvoices);
	}

	async save(supplier: Supplier, context?: TransactionContext, expectedRevision?: number): Promise<void> {
		const { _id, prepaidUses: _uses, revision: _revision, ...rest } = toDoc(supplier) as AggregateDoc;
		const session = sessionFrom(context);
		try {
			if (expectedRevision === undefined) {
				await SupplierModel.updateOne(
					{ _id },
					{ $set: { ...rest, deletedAt: null } },
					{ upsert: true, session },
				).exec();
				return;
			}
			// The party's one counter: the Businesses form raises and checks the same.
			const saved = await SupplierModel.updateOne(
				{ _id, businessRevision: expectedRevision || { $in: [0, null] } },
				{ $set: { ...rest, deletedAt: null, businessRevision: expectedRevision + 1 } },
				{ session },
			).exec();
			if (!saved.matchedCount) throw new StaleRevisionError('supplier', supplier.id);
		} catch (error) {
			// Two saves of one GSTIN at once: the index lets one through and the other is told so in words.
			if (isGstinClash(error)) throw new GstinTakenError(supplier.gstin);
			throw error;
		}
	}

	async claimPrepayments(id: string, context: TransactionContext): Promise<void> {
		await SupplierModel.updateOne(
			{ _id: id },
			{ $inc: { prepaymentsRevision: 1 } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async addPrepaidUse(
		id: string,
		use: NonNullable<Supplier['prepaidUses']>[number],
		at: string,
		context: TransactionContext,
	): Promise<void> {
		await SupplierModel.updateOne(
			{ _id: id },
			{ $push: { prepaidUses: use }, $set: { updatedAt: at } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async removePrepaidUse(id: string, useId: string, at: string, context: TransactionContext): Promise<void> {
		await SupplierModel.updateOne(
			{ _id: id },
			{ $pull: { prepaidUses: { id: useId } }, $set: { updatedAt: at } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async hasDealings(id: string, context?: TransactionContext): Promise<boolean> {
		// One after the other: the delete asks inside its step, whose session takes one read at a time.
		const session = sessionFrom(context) ?? null;
		const named =
			(await PurchaseInvoiceModel.exists({ supplierId: id }).session(session)) ??
			(await PurchaseOrderModel.exists({ supplierId: id }).session(session)) ??
			(await ExpenseBillModel.exists({ supplierId: id }).session(session)) ??
			(await SelfInvoiceModel.exists({ supplierId: id }).session(session)) ??
			(await SupplierPaymentModel.exists({ supplierId: id }).session(session)) ??
			(await PartyOpeningModel.exists({ businessId: id }).session(session)) ??
			(await LedgerEntryModel.exists({ businessId: id }).session(session)) ??
			(await OrderModel.exists({ 'buyer.businessId': id }).session(session));
		return named !== null;
	}

	async softDelete(id: string, actorId: string | null, at: string): Promise<void> {
		await SupplierModel.updateOne(
			{ _id: id },
			{ $set: { deletedAt: at, deletedBy: actorId, active: false } },
			{ session: sessionFrom() },
		).exec();
	}

	async countActive(): Promise<{ all: number; inactive: number }> {
		const [all, inactive] = await Promise.all([
			SupplierModel.countDocuments({
				deletedAt: null,
				'roles.supplier': { $ne: false },
				...SUPPLIER_SIDE_SAVED,
			}).exec(),
			SupplierModel.countDocuments({
				deletedAt: null,
				active: false,
				'roles.supplier': { $ne: false },
				...SUPPLIER_SIDE_SAVED,
			}).exec(),
		]);
		return { all, inactive };
	}
}

export class MongoSupplierItemCodeRepository implements SupplierItemCodeRepository {
	async findVariant(supplierId: string, code: string): Promise<string | null> {
		const doc = await SupplierItemCodeModel.findOne({ supplierId, code: code.trim().toUpperCase() }).lean().exec();
		return doc?.variantId ?? null;
	}

	async codesFor(supplierId: string, variantIds: readonly string[]): Promise<Map<string, string>> {
		const docs = await SupplierItemCodeModel.find({ supplierId, variantId: { $in: [...variantIds] } })
			.lean()
			.exec();
		return new Map(docs.map((doc) => [doc.variantId, doc.code]));
	}

	async remember(supplierId: string, code: string, variantId: string, context?: TransactionContext): Promise<void> {
		const normalized = code.trim().toUpperCase();
		if (!normalized) return;
		await SupplierItemCodeModel.updateOne(
			{ supplierId, code: normalized },
			{ $set: { variantId, updatedAt: new Date().toISOString() }, $setOnInsert: { _id: `sic_${randomUUID()}` } },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
	}
}

/* ------------------------------------------------------------------ orders */

const ORDER_FILTERS: Record<string, (today: string) => FilterQuery<AggregateDoc>> = {
	all: () => ({}),
	draft: () => ({ status: 'draft' }),
	sent: () => ({ status: 'sent' }),
	part_received: () => ({ status: 'part_received' }),
	late: (today) => ({ status: { $in: ['sent', 'part_received'] }, expectedBy: { $lt: today } }),
	closed: () => ({ status: { $in: ['received', 'closed_short', 'cancelled'] } }),
};

export class MongoPurchaseOrderRepository implements PurchaseOrderRepository {
	async findById(id: string, context?: TransactionContext): Promise<PurchaseOrder | null> {
		return fromDoc<PurchaseOrder>(
			await PurchaseOrderModel.findById(id)
				.session(sessionFrom(context) ?? null)
				.lean<AggregateDoc>()
				.exec(),
		);
	}

	async list(filter: DocumentListFilter): Promise<ListPage<PurchaseOrder> & { counts: Record<string, number> }> {
		let base: FilterQuery<AggregateDoc> = {};
		if (filter.supplierId) base.supplierId = filter.supplierId;
		if (filter.q) {
			const pattern = new RegExp(escapeRegex(filter.q), 'i');
			base.$or = [{ number: pattern }, { supplierName: pattern }, { 'lines.sku': pattern }];
		}
		base = withinReach(base, 'deliverToLocationId', filter.reach);
		const query = { ...base, ...pick(ORDER_FILTERS, filter.filter, filter.today) };
		const { skip, limit } = page(filter);
		const [docs, total, counts] = await Promise.all([
			PurchaseOrderModel.find(query)
				.sort({ createdAt: -1, _id: -1 })
				.skip(skip)
				.limit(limit)
				.lean<AggregateDoc[]>()
				.exec(),
			PurchaseOrderModel.countDocuments(query).exec(),
			countEach(PurchaseOrderModel, base, ORDER_FILTERS, filter.today),
		]);
		return { items: docs.map((doc) => fromDoc<PurchaseOrder>(doc) as PurchaseOrder), total, counts };
	}

	save(order: PurchaseOrder, expectedVersion: number | null, context?: TransactionContext): Promise<number> {
		return versionedSave(PurchaseOrderModel, 'purchase_order', order, {}, expectedVersion, context);
	}

	async remove(id: string, context?: TransactionContext): Promise<void> {
		await PurchaseOrderModel.deleteOne({ _id: id, status: 'draft' }, { session: sessionFrom(context) }).exec();
	}

	async openForSupplier(supplierId: string): Promise<PurchaseOrder[]> {
		const docs = await PurchaseOrderModel.find({ supplierId, status: { $in: ['sent', 'part_received'] } })
			.sort({ createdAt: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => fromDoc<PurchaseOrder>(doc) as PurchaseOrder);
	}

	async stillToCome(variantIds: readonly string[]): Promise<Map<string, number>> {
		if (!variantIds.length) return new Map();
		const rows = await PurchaseOrderModel.aggregate<{ _id: string; quantity: number }>([
			{ $match: { status: { $in: ['sent', 'part_received'] }, 'lines.variantId': { $in: [...variantIds] } } },
			{ $unwind: '$lines' },
			{ $match: { 'lines.variantId': { $in: [...variantIds] } } },
			{
				$group: {
					_id: '$lines.variantId',
					quantity: {
						$sum: {
							$max: [0, { $subtract: ['$lines.quantity', { $ifNull: ['$lines.receivedQuantity', 0] }] }],
						},
					},
				},
			},
			{ $match: { quantity: { $gt: 0 } } },
		]).exec();
		return new Map(rows.map((row) => [row._id, row.quantity]));
	}
}

async function countEach(
	model: Model<AggregateDoc>,
	base: FilterQuery<AggregateDoc>,
	filters: Record<string, (today: string) => FilterQuery<AggregateDoc>>,
	today: string,
): Promise<Record<string, number>> {
	const entries = await Promise.all(
		Object.entries(filters).map(
			async ([key, build]) => [key, await model.countDocuments({ ...base, ...build(today) }).exec()] as const,
		),
	);
	return Object.fromEntries(entries);
}

/* ------------------------------------------------------------------ entries */

const ENTRY_FILTERS: Record<string, (today: string) => FilterQuery<AggregateDoc>> = {
	all: () => ({}),
	draft: () => ({ status: 'draft' }),
	checked: () => ({ status: 'checked' }),
	unpaid: () => ({ status: 'posted', paymentStatus: { $ne: 'paid' } }),
	void: () => ({ status: 'void' }),
};

export class MongoPurchaseEntryRepository implements PurchaseEntryRepository {
	async findById(id: string, context?: TransactionContext): Promise<PurchaseEntry | null> {
		return fromDoc<PurchaseEntry>(
			await PurchaseInvoiceModel.findById(id)
				.session(sessionFrom(context) ?? null)
				.lean<AggregateDoc>()
				.exec(),
		);
	}

	async list(filter: DocumentListFilter): Promise<ListPage<PurchaseEntry> & { counts: Record<string, number> }> {
		let base: FilterQuery<AggregateDoc> = {};
		if (filter.q) {
			const pattern = new RegExp(escapeRegex(filter.q), 'i');
			base.$or = [
				{ number: pattern },
				{ billNumber: pattern },
				{ supplierName: pattern },
				{ 'lines.sku': pattern },
			];
		}
		if (filter.supplierId) base.supplierId = filter.supplierId;
		if (filter.from || filter.to)
			base.billDate = {
				...(filter.from ? { $gte: filter.from } : {}),
				...(filter.to ? { $lte: filter.to } : {}),
			};
		base = withinReach(base, 'locationId', filter.reach);
		const query = { ...base, ...pick(ENTRY_FILTERS, filter.filter, filter.today) };
		const { skip, limit } = page(filter);
		const [docs, total, counts] = await Promise.all([
			PurchaseInvoiceModel.find(query)
				// Entries saved in one moment (an import) stand by their id, so each is on one page of the list, never two.
				.sort({ createdAt: -1, _id: -1 })
				.skip(skip)
				.limit(limit)
				.lean<AggregateDoc[]>()
				.exec(),
			PurchaseInvoiceModel.countDocuments(query).exec(),
			countEach(PurchaseInvoiceModel, base, ENTRY_FILTERS, filter.today),
		]);
		return { items: docs.map((doc) => fromDoc<PurchaseEntry>(doc) as PurchaseEntry), total, counts };
	}

	/**
	 * MC-03: the bill is keyed by its normalized number and the first day of its financial year, so the unique index
	 * refuses the same bill twice in a year and lets a supplier's numbering start again the next.
	 */
	async save(entry: PurchaseEntry, expectedVersion: number | null, context?: TransactionContext): Promise<number> {
		const billYear = (await supplierInvoiceYears())(entry.billDate);
		return versionedSave(
			PurchaseInvoiceModel,
			'purchase_entry',
			entry,
			{ billNumberKey: normalizeBillNumber(entry.billNumber), billYearFrom: billYear.from },
			expectedVersion,
			context,
		);
	}

	async remove(id: string, context?: TransactionContext): Promise<void> {
		await PurchaseInvoiceModel.deleteOne(
			{ _id: id, status: { $in: ['draft', 'checked'] } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async findByBill(
		supplierId: string,
		normalizedBillNumber: string,
		excludeId: string | null,
		billDate: string,
	): Promise<SameBillByYear<PurchaseEntry>> {
		// The statuses of the bill index's own filter, so the index answers (a "not void" filter would not use it).
		const query: FilterQuery<AggregateDoc> = {
			supplierId,
			billNumberKey: normalizedBillNumber,
			status: { $in: [...LIVE_PURCHASE_ENTRY_STATUSES] },
		};
		if (excludeId) query._id = { $ne: excludeId };
		const docs = await PurchaseInvoiceModel.find(query).sort({ billDate: -1 }).lean<AggregateDoc[]>().exec();
		const bills = docs.map((doc) => fromDoc<PurchaseEntry>(doc) as PurchaseEntry);
		return sameBillByYear(bills, billDate, await supplierInvoiceYears());
	}

	async toCountAgain(reach: readonly string[] | null = null): Promise<PurchaseEntry[]> {
		const docs = await PurchaseInvoiceModel.find(
			withinReach(
				{ status: 'posted', countAgain: { $exists: true, $elemMatch: { countedIn: null } } },
				'locationId',
				reach,
			),
		)
			.sort({ goodsReceivedOn: 1, number: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => fromDoc<PurchaseEntry>(doc) as PurchaseEntry);
	}

	async settleCountAgain(
		change: Parameters<PurchaseEntryRepository['settleCountAgain']>[0],
		context?: TransactionContext,
	): Promise<void> {
		const reopen = 'reopen' in change;
		const rows = reopen
			? { countedIn: change.reopen }
			: { countedIn: null, variantId: { $in: [...change.variantIds] } };
		const place = !reopen && change.locationId ? { locationId: change.locationId } : {};
		await PurchaseInvoiceModel.updateMany(
			{ status: 'posted', countAgain: { $exists: true, $elemMatch: rows }, ...place },
			{ $set: { 'countAgain.$[row].countedIn': reopen ? null : change.countedIn }, $inc: { version: 1 } },
			{
				arrayFilters: [Object.fromEntries(Object.entries(rows).map(([key, value]) => [`row.${key}`, value]))],
				session: sessionFrom(context),
			},
		).exec();
	}

	async waitingOnOrder(
		purchaseOrderId: string,
		context?: TransactionContext,
	): Promise<Array<Pick<PurchaseEntry, 'id' | 'billNumber' | 'status'>>> {
		const docs = await PurchaseInvoiceModel.find({ purchaseOrderId, status: { $in: ['draft', 'checked'] } })
			.select({ _id: 1, billNumber: 1, status: 1, createdAt: 1 })
			.sort({ createdAt: 1 })
			.session(sessionFrom(context) ?? null)
			.lean<Array<{ _id: string; billNumber: string; status: PurchaseEntry['status'] }>>()
			.exec();
		return docs.map((doc) => ({ id: doc._id, billNumber: doc.billNumber, status: doc.status }));
	}

	async findLookalike(
		supplierId: string,
		billDate: string,
		totalINR: number,
		excludeId: string | null,
	): Promise<PurchaseEntry | null> {
		const query: FilterQuery<AggregateDoc> = {
			supplierId,
			billDate,
			'totals.totalINR': totalINR,
			status: { $ne: 'void' },
		};
		if (excludeId) query._id = { $ne: excludeId };
		return fromDoc<PurchaseEntry>(await PurchaseInvoiceModel.findOne(query).lean<AggregateDoc>().exec());
	}

	async lastPurchases(
		variantIds: readonly string[],
		excludeEntryId: string | null,
	): Promise<Map<string, LastPurchaseFact>> {
		if (variantIds.length === 0) return new Map();
		const match: FilterQuery<AggregateDoc> = { status: 'posted', 'lines.variantId': { $in: [...variantIds] } };
		if (excludeEntryId) match._id = { $ne: excludeEntryId };
		const rows = await PurchaseInvoiceModel.aggregate<{
			_id: string;
			unitPriceExGstINR: number | null;
			number: string | null;
			supplierId: string;
			supplierName: string;
			billDate: string;
		}>([
			{ $match: match },
			{ $sort: { postedAt: -1 } },
			{ $unwind: '$lines' },
			{ $match: { 'lines.variantId': { $in: [...variantIds] }, 'lines.freeOnBill': { $ne: true } } },
			{
				$group: {
					_id: '$lines.variantId',
					unitPriceExGstINR: { $first: '$lines.unitPriceExGstINR' },
					number: { $first: '$number' },
					supplierId: { $first: '$supplierId' },
					supplierName: { $first: '$supplierName' },
					billDate: { $first: '$billDate' },
				},
			},
		]).exec();
		return new Map(
			rows.map((row) => [
				row._id,
				{
					variantId: row._id,
					unitPriceExGstINR: row.unitPriceExGstINR ?? null,
					entryNumber: row.number,
					supplierId: row.supplierId,
					supplierName: row.supplierName,
					billDate: row.billDate,
				},
			]),
		);
	}

	async openPayables(supplierId?: string): Promise<PurchaseEntry[]> {
		const query: FilterQuery<AggregateDoc> = {
			status: 'posted',
			// An entry paid beyond what is owed on it is "paid", and what the supplier owes back still counts.
			$or: [
				{ paymentStatus: { $ne: 'paid' } },
				{
					$expr: {
						$gt: [
							{ $add: ['$paidINR', { $ifNull: ['$creditedINR', 0] }] },
							{ $add: ['$totals.totalINR', 0.005] },
						],
					},
				},
			],
		};
		if (supplierId) query.supplierId = supplierId;
		const docs = await PurchaseInvoiceModel.find(query).sort({ dueOn: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map((doc) => fromDoc<PurchaseEntry>(doc) as PurchaseEntry);
	}

	async postedBetween(from: string, to: string, orReceived = false): Promise<PurchaseEntry[]> {
		const between = { $gte: from, $lte: to };
		const docs = await PurchaseInvoiceModel.find({
			status: 'posted',
			...(orReceived ? { $or: [{ billDate: between }, { goodsReceivedOn: between }] } : { billDate: between }),
		})
			.sort({ billDate: 1, number: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => fromDoc<PurchaseEntry>(doc) as PurchaseEntry);
	}

	async postedDays(): Promise<string[]> {
		const posted = { status: 'posted' };
		const [billed, received] = await Promise.all([
			PurchaseInvoiceModel.distinct('billDate', posted).exec(),
			PurchaseInvoiceModel.distinct('goodsReceivedOn', posted).exec(),
		]);
		return [...new Set([...billed, ...received].map(String))];
	}

	async postedOn(days: readonly string[]): Promise<PurchaseEntry[]> {
		if (!days.length) return [];
		const on = { $in: [...days] };
		const docs = await PurchaseInvoiceModel.find({
			status: 'posted',
			$or: [{ billDate: on }, { goodsReceivedOn: on }],
		})
			.sort({ billDate: -1, number: -1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => fromDoc<PurchaseEntry>(doc) as PurchaseEntry);
	}

	async forSupplier(supplierId: string): Promise<PurchaseEntry[]> {
		const docs = await PurchaseInvoiceModel.find({ supplierId })
			.sort({ billDate: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => fromDoc<PurchaseEntry>(doc) as PurchaseEntry);
	}

	async claimRequestKey(key: string, entryId: string, context?: TransactionContext): Promise<'claimed' | 'seen'> {
		const result = await PurchaseInvoiceModel.updateOne(
			{ _id: entryId, postRequestKey: null },
			{ $set: { postRequestKey: key } },
			{ session: sessionFrom(context) },
		).exec();
		if (result.modifiedCount === 1) return 'claimed';
		return 'seen';
	}
}

/* ------------------------------------------------------------------ payments */

/** A payment saved before brief 26 B2 had no TDS: it reads as none. */
const paymentOf = (doc: AggregateDoc): SupplierPayment => {
	const payment = fromDoc<SupplierPayment>(doc) as Omit<SupplierPayment, 'tdsINR'> & { tdsINR?: number };
	return { ...payment, tdsINR: payment.tdsINR ?? 0 };
};

export class MongoSupplierPaymentRepository implements SupplierPaymentRepository {
	async forEntry(entryId: string): Promise<SupplierPayment[]> {
		const docs = await SupplierPaymentModel.find({ purchaseEntryId: entryId })
			.sort({ paidOn: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(paymentOf);
	}

	async forSupplier(supplierId: string): Promise<SupplierPayment[]> {
		const docs = await SupplierPaymentModel.find({ supplierId }).sort({ paidOn: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(paymentOf);
	}

	async save(payment: SupplierPayment, context?: TransactionContext): Promise<void> {
		const { _id, ...rest } = toDoc(payment);
		await SupplierPaymentModel.updateOne(
			{ _id },
			{ $set: rest },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
	}

	async findById(id: string): Promise<SupplierPayment | null> {
		const doc = await SupplierPaymentModel.findById(id).lean<AggregateDoc>().exec();
		return doc ? paymentOf(doc) : null;
	}
}

/* ------------------------------------------------------------------ returns */

const RETURN_FILTERS: Record<string, (today: string) => FilterQuery<AggregateDoc>> = {
	all: () => ({}),
	draft: () => ({ status: 'draft' }),
	sent: () => ({ status: 'sent' }),
	// Sent and nothing settled yet: waiting for the supplier's credit note or refund.
	waiting: () => ({ status: 'sent', settledINR: 0 }),
	settled: () => ({ status: 'settled' }),
};

export class MongoPurchaseReturnRepository implements PurchaseReturnRepository {
	async findById(id: string, context?: TransactionContext): Promise<PurchaseReturn | null> {
		return fromDoc<PurchaseReturn>(
			await PurchaseReturnModel.findById(id)
				.session(sessionFrom(context) ?? null)
				.lean<AggregateDoc>()
				.exec(),
		);
	}

	async list(filter: DocumentListFilter): Promise<ListPage<PurchaseReturn> & { counts: Record<string, number> }> {
		let base: FilterQuery<AggregateDoc> = {};
		if (filter.supplierId) base.supplierId = filter.supplierId;
		if (filter.q) {
			const pattern = new RegExp(escapeRegex(filter.q), 'i');
			base.$or = [
				{ number: pattern },
				{ supplierName: pattern },
				{ purchaseEntryNumber: pattern },
				{ 'lines.sku': pattern },
			];
		}
		base = withinReach(base, 'locationId', filter.reach);
		const query = { ...base, ...pick(RETURN_FILTERS, filter.filter, filter.today) };
		const { skip, limit } = page(filter);
		const [docs, total, counts] = await Promise.all([
			PurchaseReturnModel.find(query)
				.sort({ createdAt: -1, _id: -1 })
				.skip(skip)
				.limit(limit)
				.lean<AggregateDoc[]>()
				.exec(),
			PurchaseReturnModel.countDocuments(query).exec(),
			countEach(PurchaseReturnModel, base, RETURN_FILTERS, filter.today),
		]);
		return { items: docs.map((doc) => fromDoc<PurchaseReturn>(doc) as PurchaseReturn), total, counts };
	}

	save(doc: PurchaseReturn, expectedVersion: number | null, context?: TransactionContext): Promise<number> {
		return versionedSave(PurchaseReturnModel, 'purchase_return', doc, {}, expectedVersion, context);
	}

	async remove(id: string, context?: TransactionContext): Promise<void> {
		await PurchaseReturnModel.deleteOne({ _id: id, status: 'draft' }, { session: sessionFrom(context) }).exec();
	}

	async forEntry(entryId: string, context?: TransactionContext): Promise<PurchaseReturn[]> {
		const docs = await PurchaseReturnModel.find({ purchaseEntryId: entryId })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => fromDoc<PurchaseReturn>(doc) as PurchaseReturn);
	}

	async claimSendKey(key: string, returnId: string, context?: TransactionContext): Promise<'claimed' | 'seen'> {
		const result = await PurchaseReturnModel.updateOne(
			{ _id: returnId, sendRequestKey: null },
			{ $set: { sendRequestKey: key } },
			{ session: sessionFrom(context) },
		).exec();
		return result.modifiedCount === 1 ? 'claimed' : 'seen';
	}

	async creditNote(key: string, context?: TransactionContext): Promise<ReturnCreditNote | null> {
		const doc = await SupplierReturnNoteModel.findOne({ key })
			.session(sessionFrom(context) ?? null)
			.lean<SupplierReturnNoteDoc>()
			.exec();
		if (!doc) return null;
		const { _id, ...note } = doc;
		void _id;
		return note;
	}

	async saveCreditNote(
		note: ReturnCreditNote,
		expectedUsedPaise: number | null,
		context?: TransactionContext,
	): Promise<void> {
		const session = sessionFrom(context);
		if (expectedUsedPaise === null) {
			await SupplierReturnNoteModel.create([{ _id: `srn_${randomUUID()}`, ...note }], { session }).catch(
				(error: unknown) => {
					// Another return used the note first: its record stands, and the caller reads it.
					if ((error as { code?: number }).code === 11000) throw new CreditNoteUsedMeanwhileError(note.key);
					throw error;
				},
			);
			return;
		}
		const done = await SupplierReturnNoteModel.updateOne(
			{ key: note.key, usedPaise: expectedUsedPaise },
			{ $set: { totalPaise: note.totalPaise, usedPaise: note.usedPaise } },
			{ session },
		).exec();
		if (done.matchedCount !== 1) throw new CreditNoteUsedMeanwhileError(note.key);
	}

	async forSupplier(supplierId: string): Promise<PurchaseReturn[]> {
		const docs = await PurchaseReturnModel.find({ supplierId })
			.sort({ createdAt: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => fromDoc<PurchaseReturn>(doc) as PurchaseReturn);
	}
}

/* ------------------------------------------------------------------ holds, adjustments, counts */

export class MongoStockHoldRepository implements StockHoldRepository {
	async findById(id: string, context?: TransactionContext): Promise<StockHoldRecord | null> {
		return fromDoc<StockHoldRecord>(
			await StockHoldModel.findById(id)
				.session(sessionFrom(context) ?? null)
				.lean<AggregateDoc>()
				.exec(),
		);
	}

	async open(filter: {
		reason?: string;
		q?: string;
		variantIds?: readonly string[];
		page: number;
		pageSize: number;
		at?: StockPlaceFilter;
	}) {
		const base: FilterQuery<AggregateDoc> = { status: 'open', ...(filter.at ? placedAt(filter.at) : {}) };
		if (filter.variantIds) base.variantId = { $in: [...filter.variantIds] };
		const query = { ...base, ...(filter.reason ? { reason: filter.reason } : {}) };
		const { skip, limit } = page(filter);
		const [docs, total, grouped] = await Promise.all([
			StockHoldModel.find(query).sort({ since: 1, _id: 1 }).skip(skip).limit(limit).lean<AggregateDoc[]>().exec(),
			StockHoldModel.countDocuments(query).exec(),
			StockHoldModel.aggregate<{ _id: string; units: number }>([
				{ $match: base },
				{ $group: { _id: '$reason', units: { $sum: '$quantity' } } },
			]).exec(),
		]);
		const counts: Record<string, number> = { all: grouped.reduce((sum, row) => sum + row.units, 0) };
		for (const row of grouped) counts[row._id] = row.units;
		return { items: docs.map((doc) => fromDoc<StockHoldRecord>(doc) as StockHoldRecord), total, counts };
	}

	async openForVariant(variantId: string, at?: StockPlaceFilter): Promise<StockHoldRecord[]> {
		const docs = await StockHoldModel.find({ variantId, status: 'open', ...(at ? placedAt(at) : {}) })
			.sort({ since: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => fromDoc<StockHoldRecord>(doc) as StockHoldRecord);
	}

	async openByReason(variantIds: readonly string[], at?: StockPlaceFilter) {
		if (!variantIds.length) return [];
		const rows = await StockHoldModel.aggregate<{
			_id: { variantId: string; reason: StockHoldRecord['reason'] };
			quantity: number;
		}>([
			{ $match: { status: 'open', variantId: { $in: [...variantIds] }, ...(at ? placedAt(at) : {}) } },
			{ $group: { _id: { variantId: '$variantId', reason: '$reason' }, quantity: { $sum: '$quantity' } } },
			{ $sort: { '_id.variantId': 1, '_id.reason': 1 } },
		]).exec();
		return rows.map((row) => ({ variantId: row._id.variantId, reason: row._id.reason, quantity: row.quantity }));
	}

	async save(hold: StockHoldRecord, context?: TransactionContext): Promise<void> {
		const { _id, ...rest } = toDoc(hold);
		await StockHoldModel.updateOne({ _id }, { $set: rest }, { upsert: true, session: sessionFrom(context) }).exec();
	}
}

/** An adjustment request without the store's own bookkeeping (request key, seen time). */
function stripRequestDoc(doc: AggregateDoc): AdjustmentRequest {
	const { requestKey: _key, requesterSeenAt: _seen, ...rest } = doc;
	return fromDoc<AdjustmentRequest>(rest as AggregateDoc) as AdjustmentRequest;
}

export class MongoAdjustmentRequestRepository implements AdjustmentRequestRepository {
	async findById(id: string, context?: TransactionContext): Promise<AdjustmentRequest | null> {
		const doc = await StockAdjustmentModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? stripRequestDoc(doc) : null;
	}

	async list(filter: Parameters<AdjustmentRequestRepository['list']>[0]) {
		let query: FilterQuery<AggregateDoc> =
			filter.status === 'approved'
				? { status: { $in: ['approved', 'applied'] }, decidedBy: { $ne: null } }
				: { status: filter.status };
		if (filter.q) {
			const pattern = new RegExp(escapeRegex(filter.q), 'i');
			query.$or = [{ sku: pattern }, { title: pattern }, { requestedByName: pattern }];
		}
		query = withinReach(query, 'locationId', filter.reach);
		const { skip, limit } = page(filter);
		const [docs, total] = await Promise.all([
			StockAdjustmentModel.find(query)
				.sort({ requestedAt: -1, _id: -1 })
				.skip(skip)
				.limit(limit)
				.lean<AggregateDoc[]>()
				.exec(),
			StockAdjustmentModel.countDocuments(query).exec(),
		]);
		return { items: docs.map(stripRequestDoc), total };
	}

	pendingCount(): Promise<number> {
		return StockAdjustmentModel.countDocuments({ status: 'pending' }).exec();
	}

	async findByRequestKey(key: string): Promise<AdjustmentRequest | null> {
		const doc = await StockAdjustmentModel.findOne({ requestKey: key }).lean<AggregateDoc>().exec();
		return doc ? stripRequestDoc(doc) : null;
	}

	async save(request: AdjustmentRequest, requestKey: string | null, context?: TransactionContext): Promise<void> {
		const { _id, ...rest } = toDoc(request);
		await StockAdjustmentModel.updateOne(
			{ _id },
			{ $set: rest, $setOnInsert: { requestKey, requesterSeenAt: null } },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
	}

	async claim(id: string, expect: 'pending' | 'unreversed', context?: TransactionContext): Promise<boolean> {
		const filter =
			expect === 'pending' ? { _id: id, status: 'pending' } : { _id: id, status: 'applied', reversedBy: null };
		const done = await StockAdjustmentModel.updateOne(
			filter,
			{ $set: { claimedAt: new Date().toISOString() } },
			{ session: sessionFrom(context) },
		).exec();
		return done.matchedCount === 1;
	}

	async unseenDecisions(requesterId: string): Promise<AdjustmentRequest[]> {
		const docs = await StockAdjustmentModel.find({
			requestedBy: requesterId,
			status: { $in: ['rejected', 'applied'] },
			selfApproved: false,
			requesterSeenAt: null,
		})
			.sort({ decidedAt: -1 })
			.limit(20)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(stripRequestDoc);
	}

	async markSeen(requesterId: string, ids: readonly string[]): Promise<void> {
		await StockAdjustmentModel.updateMany(
			{ _id: { $in: [...ids] }, requestedBy: requesterId },
			{ $set: { requesterSeenAt: new Date().toISOString() } },
		).exec();
	}
}

/* ------------------------------------------------------------------ opening stock */

/** A load as the writes below need it: its id, and the layers of the rows left blank. */
export interface OpeningLoadLayers {
	id: string;
	blankLayerIds: string[];
}

/**
 * Gives opening-stock loads their day, the day before the books start: on the load, its stock movements and its cost
 * layers. The day is a copy of the books' start, and follows it in the same transaction: the caller's. One write for each
 * collection, whatever the loads hold; only the rows left blank take one more for each load, since their goods came by
 * that day, so their place among the pieces to sell first moves too. Draws already made stay as they are, and a layer a
 * transfer split off keeps the day it took.
 */
export async function dateOpeningLoads(
	loads: readonly OpeningLoadLayers[],
	on: string,
	context: TransactionContext,
): Promise<void> {
	const session = sessionFrom(context);
	const ids = loads.map(({ id }) => id);
	await OpeningStockModel.updateMany({ _id: { $in: ids } }, { $set: { on } }, { session }).exec();
	await InventoryLedgerModel.updateMany(
		{ referenceType: 'opening_stock', referenceId: { $in: ids } },
		{ $set: { docDate: on } },
		{ session },
	).exec();
	await InventoryCostLayerModel.updateMany(
		{ sourceType: 'opening_stock', sourceLineId: { $in: ids } },
		{ $set: { docDate: on } },
		{ session },
	).exec();
	for (const { blankLayerIds } of loads)
		await InventoryCostLayerModel.updateMany(
			{ _id: { $in: blankLayerIds } },
			{ $set: { receivedAt: new Date(openingReceivedAt(on)) } },
			{ session },
		).exec();
}

export class MongoOpeningStockRepository implements OpeningStockRepository {
	async findByRequestKey(key: string): Promise<OpeningStockRecord | null> {
		return fromDoc<OpeningStockRecord>(
			await OpeningStockModel.findOne({ requestKey: key }).lean<AggregateDoc>().exec(),
		);
	}

	async save(record: OpeningStockRecord, context?: TransactionContext): Promise<void> {
		await OpeningStockModel.create([toDoc(record)], { session: sessionFrom(context) });
	}

	async list(): Promise<OpeningStockRecord[]> {
		const docs = await OpeningStockModel.find().sort({ postedAt: -1 }).lean<AggregateDoc[]>().exec();
		return docs.map((doc) => fromDoc<OpeningStockRecord>(doc) as OpeningStockRecord);
	}

	async receivedBetween(from: string, before: string, context?: TransactionContext): Promise<number> {
		const between = { $gte: from, $lt: before };
		const [found] = await OpeningStockModel.aggregate<{ rows: number }>([
			{ $match: { on: { $ne: null }, 'rows.receivedOn': between } },
			{ $unwind: '$rows' },
			{ $match: { 'rows.receivedOn': between } },
			{ $count: 'rows' },
		])
			.session(sessionFrom(context) ?? null)
			.exec();
		return found?.rows ?? 0;
	}

	async moveTo(on: string, context: TransactionContext): Promise<number> {
		const loads = await OpeningStockModel.find(
			{ on: { $nin: [null, on] } },
			{ 'rows.receivedOn': 1, 'rows.layerId': 1 },
			{ session: sessionFrom(context) },
		)
			.lean<Array<{ _id: string } & Pick<OpeningStockRecord, 'rows'>>>()
			.exec();
		await dateOpeningLoads(
			loads.map((load) => ({
				id: load._id,
				blankLayerIds: load.rows.filter((row) => row.receivedOn === null).map((row) => row.layerId),
			})),
			on,
			context,
		);
		return loads.length;
	}
}

export class MongoStockCountRepository implements StockCountRepository {
	async findById(id: string, context?: TransactionContext): Promise<StockCount | null> {
		return fromDoc<StockCount>(
			await StockCountModel.findById(id)
				.session(sessionFrom(context) ?? null)
				.lean<AggregateDoc>()
				.exec(),
		);
	}

	async list(filter: Parameters<StockCountRepository['list']>[0]) {
		const filters: Record<string, FilterQuery<AggregateDoc>> = Object.fromEntries(
			Object.entries({
				all: {},
				counting: { status: 'counting' },
				review: { status: { $in: ['review', 'awaiting_approval'] } },
				posted: { status: 'posted' },
			}).map(([key, value]) => [key, withinReach(value, 'locationId', filter.reach)]),
		);
		const query = filters[filter.filter] ?? withinReach({}, 'locationId', filter.reach);
		const { skip, limit } = page(filter);
		const [docs, total, ...counts] = await Promise.all([
			StockCountModel.find(query, { lines: 0 })
				.sort({ startedAt: -1, _id: -1 })
				.skip(skip)
				.limit(limit)
				.lean<AggregateDoc[]>()
				.exec(),
			StockCountModel.countDocuments(query).exec(),
			...Object.values(filters).map((value) => StockCountModel.countDocuments(value).exec()),
		]);
		const keys = Object.keys(filters);
		return {
			items: docs.map((doc) => fromDoc<StockCount>({ ...doc, lines: [] }) as StockCount),
			total,
			// One count per filter, in the filters' own order.
			counts: Object.fromEntries(keys.map((key, index) => [key, counts[index] as number])),
		};
	}

	save(count: StockCount, expectedVersion: number | null, context?: TransactionContext): Promise<number> {
		return versionedSave(StockCountModel, 'stock_count', count, {}, expectedVersion, context);
	}

	async countedFrom(
		filter: { variantIds: readonly string[]; day: string; locationId: string | null },
		context?: TransactionContext,
	): Promise<CountedLine[]> {
		const rows = await StockCountModel.aggregate<{ count: AggregateDoc; line: StockCountLine }>([
			{
				// A line is counted before its count is posted, so a count posted before that day counted nothing on it.
				$match: {
					status: 'posted',
					reversal: null,
					postedAt: { $gte: firstMomentOf(filter.day) },
					locationId: filter.locationId ? { $in: [filter.locationId, null] } : null,
				},
			},
			{ $unwind: '$lines' },
			{ $match: { 'lines.variantId': { $in: [...filter.variantIds] }, 'lines.counted': { $ne: null } } },
			{
				$project: {
					_id: 0,
					line: '$lines',
					count: {
						_id: '$_id',
						number: '$number',
						startedAt: '$startedAt',
						postedAt: '$postedAt',
						locationId: '$locationId',
						posting: '$posting',
						yearEnd: '$yearEnd',
					},
				},
			},
			{ $sort: { 'count.postedAt': 1 } },
		])
			.session(sessionFrom(context) ?? null)
			.exec();
		return rows.map(({ count, line }) => ({
			count: fromDoc<CountedLine['count']>(count) as CountedLine['count'],
			line,
		}));
	}

	async keepCameWith(
		countId: string,
		variantId: string,
		cameWith: NonNullable<StockCountLine['cameWith']>,
		context?: TransactionContext,
	): Promise<void> {
		await StockCountModel.updateOne(
			{ _id: countId, lines: { $elemMatch: { variantId } } },
			{ $set: { 'lines.$.cameWith': cameWith }, $inc: { version: 1 } },
			{ session: sessionFrom(context) },
		).exec();
	}

	async lastDifferences(): Promise<string[]> {
		const last = await StockCountModel.findOne({ status: 'posted', reversal: null })
			.sort({ postedAt: -1 })
			.lean<AggregateDoc>()
			.exec();
		const lines = (last?.lines as Array<{ variantId: string; difference: number | null }> | undefined) ?? [];
		return lines.filter((line) => (line.difference ?? 0) !== 0).map((line) => line.variantId);
	}
}

/* ------------------------------------------------------------------ numbers and settings */

/**
 * The names the first counters were stored under, kept so every count carries on: the purchases module's own
 * (`PE`, `PO`, `OS`, `SC`, and `DN`, `DC` from when it numbered them), and `doc:<type>` for the rest.
 */
const FIRST_COUNTER_NAMES: Partial<Record<NumberSeries, string>> = {
	purchaseEntry: 'PE',
	purchaseOrder: 'PO',
	openingStock: 'OS',
	stockCount: 'SC',
	debitNote: 'DN',
	deliveryChallan: 'DC',
};

/** A counter's `_id` in `sequences`: `TI@<registration>:2026-27`, `doc:journal:2026-27`, `doc:order:all`. */
export function counterId(key: NumberSeriesKey): string {
	const name = FIRST_COUNTER_NAMES[key.series] ?? `doc:${key.series}`;
	return `${name}${key.scope === COMPANY_NUMBER_SCOPE ? '' : `@${key.scope}`}:${key.year}`;
}

const isDuplicateKey = (error: unknown): boolean => (error as { code?: number } | null)?.code === 11000;

const lineOf = (doc: IssuedNumberDoc): IssuedNumber => {
	const { _id, ...line } = doc;
	void _id;
	return IssuedNumber.parse(line);
};

/**
 * `sequences` and `issuedNumbers` (numbering review, 23 Dec 2026): the one allocator. A count is an atomic `$inc` on
 * its counter and the number printed from it one insert in the register, both on the caller's transaction, so a
 * refused or failed document keeps neither.
 */
export class MongoNumberAllocator implements NumberAllocatorPort {
	async issue(
		key: NumberSeriesKey,
		print: (count: number) => string,
		facts: NumberIssueFacts,
		context?: TransactionContext,
	): Promise<IssuedNumber> {
		const session = sessionFrom(context);
		// A number taken outside the save of its document would stay used when that save fails.
		if (!session?.inTransaction()) throw new Error('number_outside_transaction');
		const id = counterId(key);
		const counter = await SequenceModel.findOneAndUpdate(
			{ _id: id },
			{ $inc: { seq: 1 } },
			{ upsert: true, returnDocument: 'after', session },
		)
			.lean()
			.exec();
		// An upsert that answers the document after the change always has one.
		let count = (counter as { seq: number }).seq;
		// B-24: a counter moved back (or lost) never hands out a count at or below the highest the register holds.
		const highest = await IssuedNumberModel.findOne({ series: key.series, scope: key.scope, year: key.year })
			.sort({ count: -1 })
			.session(session)
			.lean<IssuedNumberDoc>()
			.exec();
		if (highest && highest.count >= count) {
			count = highest.count + 1;
			await SequenceModel.updateOne({ _id: id }, { $set: { seq: count } }, { session }).exec();
		}
		// Copied values: the line's `number` and `holder` are also kept on the document that takes the number. Both are
		// written in this one transaction and neither changes afterwards (kept as issued on purpose).
		const line: IssuedNumber = {
			...key,
			count,
			number: print(count),
			day: facts.day,
			holder: facts.holder,
			...(facts.reportedIn ? { reportedIn: facts.reportedIn } : {}),
			issuedBy: facts.by,
			issuedAt: facts.at,
			source: 'issued',
		};
		try {
			await IssuedNumberModel.create([{ _id: issuedNumberId(line), ...line }], { session });
		} catch (error) {
			throw isDuplicateKey(error) ? new NumberAlreadyIssuedError(key, line.number) : error;
		}
		return line;
	}

	async skip(key: NumberSeriesKey): Promise<void> {
		// From where the next issue would count: the counter, or the register's highest when the counter is behind it.
		const from = (await this.peek(key)) - 1;
		// `$max`, so two copies that met the same clash skip that one count, not two.
		await SequenceModel.updateOne({ _id: counterId(key) }, { $max: { seq: from + 1 } }, { upsert: true }).exec();
	}

	async meet(keys: readonly NumberSeriesKey[], context: TransactionContext): Promise<void> {
		const session = sessionFrom(context);
		if (!session?.inTransaction()) throw new Error('number_outside_transaction');
		const ids = keys.map(counterId);
		// Counted, because a write that changes nothing is no write to the database, and the other step would not meet it.
		await SequenceModel.bulkWrite(
			ids.map((_id) => ({
				updateOne: { filter: { _id }, update: { $inc: { met: 1 }, $setOnInsert: { seq: 0 } }, upsert: true },
			})),
			{ session },
		);
		// Those made just now go again in the same step: a series that hasn't begun can still be given its opening number.
		await SequenceModel.deleteMany(
			{ _id: { $in: ids }, seq: 0, 'opening.setAt': { $exists: false } },
			{ session },
		).exec();
	}

	async peek(key: NumberSeriesKey): Promise<number> {
		const counter = await SequenceModel.findById(counterId(key)).lean().exec();
		const highest = await this.highestIssued(key);
		return Math.max(counter?.seq ?? 0, highest?.count ?? 0) + 1;
	}

	async setOpeningNumber(opening: OpeningNumber, replaces: number | null): Promise<OpeningNumberOutcome> {
		const id = counterId(opening);
		const { series, scope, year } = opening;
		// A series the register already holds a number of has started: its first number can no longer be chosen.
		const session = sessionFrom();
		const issued = await IssuedNumberModel.exists({ series, scope, year })
			.session(session ?? null)
			.exec();
		if (issued) return { outcome: 'already_issued' };
		if (replaces !== null) {
			// A correction, up or down (lead's decision, 23 Dec 2026): only over the opening number its editor read, and
			// only while the counter still stands on it. The first number issued moves the counter past it, inside its own
			// transaction, so this guarded write and that issue can never both win: after the first issue it never changes.
			const corrected = await SequenceModel.updateOne(
				{ _id: id, seq: replaces, 'opening.lastNumber': replaces },
				{ $set: { seq: opening.lastNumber, opening } },
				{ session },
			).exec();
			if (corrected.matchedCount === 1) return { outcome: 'set', opening };
		}
		if (replaces === null) {
			// Insert-only: two people, two copies or a double click set it once; a counter that exists is never moved.
			const added = await SequenceModel.updateOne(
				{ _id: id },
				{ $setOnInsert: { seq: opening.lastNumber, opening } },
				{ upsert: true, session },
			).exec();
			if (added.upsertedCount === 1) return { outcome: 'set', opening };
		}
		const current = await SequenceModel.findById(id)
			.session(session ?? null)
			.lean()
			.exec();
		return current?.opening && current.seq === current.opening.lastNumber
			? { outcome: 'already_set', opening: OpeningNumber.parse(current.opening) }
			: { outcome: 'already_issued' };
	}

	async openingNumbers(): Promise<OpeningNumber[]> {
		const docs = await SequenceModel.find({ 'opening.setAt': { $type: 'string' } })
			.sort({ 'opening.setAt': -1 })
			.lean()
			.exec();
		return docs.map((doc) => OpeningNumber.parse(doc.opening));
	}

	async highestIssued(
		key: Pick<NumberSeriesKey, 'series' | 'scope'> & { year?: string },
	): Promise<IssuedNumber | null> {
		const doc = await IssuedNumberModel.findOne({
			series: key.series,
			scope: key.scope,
			...(key.year === undefined ? {} : { year: key.year }),
		})
			.sort(key.year === undefined ? { count: -1, year: -1 } : { count: -1 })
			.lean<IssuedNumberDoc>()
			.exec();
		return doc ? lineOf(doc) : null;
	}

	async findIssued(series: readonly NumberSeries[], number: string): Promise<IssuedNumber[]> {
		const docs = await IssuedNumberModel.find({ number, series: { $in: [...series] } })
			.sort({ issuedAt: 1 })
			.lean<IssuedNumberDoc[]>()
			.exec();
		return docs.map(lineOf);
	}

	async keepFound(line: IssuedNumber, context?: TransactionContext): Promise<boolean> {
		const session = sessionFrom(context) ?? null;
		const { series, scope, year, count } = line;
		// Looked for first, by the number and by its count: inside a transaction a refused insert would undo the
		// caller's whole save, and a line that is there (the first version's, or another number on that count) stands.
		const there = await IssuedNumberModel.exists({
			$or: [{ _id: issuedNumberId(line) }, { series, scope, year, count }],
		})
			.session(session)
			.exec();
		if (there) return false;
		await IssuedNumberModel.create([{ _id: issuedNumberId(line), ...line }], { session });
		return true;
	}

	async stands(keys: readonly NumberSeriesKey[]): Promise<NumberSeriesStand[]> {
		if (!keys.length) return [];
		const counters = await SequenceModel.find({ _id: { $in: keys.map(counterId) } })
			.lean()
			.exec();
		// The line with the highest count of every series, scope and year asked for, in one read.
		const tops = await IssuedNumberModel.aggregate<{ top: IssuedNumberDoc }>([
			{
				$match: {
					series: { $in: [...new Set(keys.map((key) => key.series))] },
					scope: { $in: [...new Set(keys.map((key) => key.scope))] },
					year: { $in: [...new Set(keys.map((key) => key.year))] },
				},
			},
			{ $sort: { series: 1, scope: 1, year: 1, count: -1 } },
			{ $group: { _id: { series: '$series', scope: '$scope', year: '$year' }, top: { $first: '$$ROOT' } } },
		]).exec();
		return keys.map((key) => {
			const counter = counters.find((doc) => doc._id === counterId(key));
			const top = tops.find(
				({ top: line }) => line.series === key.series && line.scope === key.scope && line.year === key.year,
			)?.top;
			return {
				key,
				// As `peek`: never at or below the highest count the register holds.
				nextCount: Math.max(counter?.seq ?? 0, top?.count ?? 0) + 1,
				last: top ? lineOf(top) : null,
				opening: counter?.opening ? OpeningNumber.parse(counter.opening) : null,
			};
		});
	}

	async issuedBetween(query: {
		series: readonly NumberSeries[];
		scopes: readonly string[];
		from: string;
		to: string;
		months?: readonly string[];
	}): Promise<IssuedNumber[]> {
		// A line without a day (found by release step 0039) keeps the paper's date or moment in `issuedAt`.
		const [firstMoment, afterLastMoment] = istDayBounds(query.from, query.to);
		// A return's table 13 leaves a paper that carries a month to the return of that month.
		const byItsDay = query.months ? { reportedIn: null } : {};
		const docs = await IssuedNumberModel.find({
			series: { $in: [...query.series] },
			scope: { $in: [...query.scopes] },
			$or: [
				{ day: { $gte: query.from, $lte: query.to }, ...byItsDay },
				{ day: null, issuedAt: { $gte: firstMoment, $lt: afterLastMoment }, ...byItsDay },
				...(query.months ? [{ reportedIn: { $in: [...query.months] } }] : []),
			],
		})
			.sort({ series: 1, year: 1, count: 1 })
			.lean<IssuedNumberDoc[]>()
			.exec();
		return docs.map(lineOf);
	}

	async highestRunningNumber(series: NumberSeries, scope: string, prefix: string): Promise<number | null> {
		const rows = await IssuedNumberModel.aggregate<{ highest: number }>([
			{ $match: { series, scope, number: { $regex: `^${escapeRegex(prefix)}\\d+$` } } },
			{
				$group: {
					_id: null,
					highest: {
						$max: {
							$toLong: {
								$substrCP: [
									'$number',
									prefix.length,
									{ $subtract: [{ $strLenCP: '$number' }, prefix.length] },
								],
							},
						},
					},
				},
			},
		]).exec();
		return rows[0] ? Number(rows[0].highest) : null;
	}
}

/**
 * Saves a settings record only over the copy the editor read, and says whether it did. A first save
 * (`expectedUpdatedAt` null) inserts; if someone saved first, the insert hits the existing `_id` and is refused the
 * same way.
 */
async function savedOverRead(
	model: Model<AggregateDoc>,
	id: string,
	next: object,
	expectedUpdatedAt: string | null,
	context?: TransactionContext,
): Promise<boolean> {
	const session = sessionFrom(context);
	const result = await model.updateOne({ _id: id, updatedAt: expectedUpdatedAt }, { $set: next }, { session }).exec();
	if (result.matchedCount === 1) return true;
	if (expectedUpdatedAt !== null) return false;
	// Saved for the first time. A row somebody else added since is left as it is, never met as a duplicate key: that
	// would end the step, and who saved it could not be read any more.
	const added = await model.updateOne({ _id: id }, { $setOnInsert: next }, { upsert: true, session }).exec();
	return added.upsertedCount === 1;
}

/** The refusal of a save over a record someone changed since: who saved the newer copy, and when. */
const changedSince = (
	entity: string,
	id: string,
	current: { updatedAt?: string | null; updatedBy?: string | null } | null,
): StaleVersionError =>
	new StaleVersionError(entity, id, {
		version: 0,
		updatedAt: current?.updatedAt ?? '',
		updatedBy: current?.updatedBy ?? null,
	});

export class MongoInventorySettingsRepository implements InventorySettingsRepository {
	async get(context?: TransactionContext): Promise<InventorySettings> {
		const doc = await InventorySettingsModel.findById('inventory')
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		const { _id, ...rest } = doc ?? { _id: 'inventory' };
		void _id;
		return InventorySettings.parse(rest);
	}

	async save(
		settings: InventorySettings,
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<void> {
		if (await savedOverRead(InventorySettingsModel, 'inventory', settings, expectedUpdatedAt, context)) return;
		throw changedSince('inventory_settings', 'inventory', await this.get(context));
	}

	async setCountRollDays(days: number | null, context?: TransactionContext): Promise<void> {
		const field = 'yearEndCount.rollDays';
		await InventorySettingsModel.updateOne(
			{ _id: 'inventory' },
			days === null ? { $unset: { [field]: 1 } } : { $set: { [field]: days } },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
	}
}

/** The fields of a registration and of a location the shop's details are read from, each with the days they hold from. */
const HOME_FIELDS = { gstin: 1, stateCode: 1, active: 1, createdAt: 1 } as const;
const PLACE_FIELDS = {
	address: 1,
	city: 1,
	pin: 1,
	stateCode: 1,
	gstRegistrationId: 1,
	active: 1,
	createdAt: 1,
	places: 1,
} as const;
type Stored<Row> = Omit<Row, 'id'> & { _id: string };
/** What a record saved before a field was there reads as, as its contract has it. */
const UNSAID_HOME = { active: true, createdAt: '' };
const UNSAID_PLACE = { ...UNSAID_HOME, address: '', city: '', pin: '', gstRegistrationId: null };

export class MongoShopDetailsRepository implements ShopDetailsRepository {
	/** The records the details are typed in, one read after the other: a step takes one at a time. */
	private async sources(context?: TransactionContext): Promise<ShopSources> {
		const session = sessionFrom(context) ?? null;
		const now = new Date();
		const company = await CompanyProfileModel.findById('company', { legalName: 1, tradeName: 1, pan: 1, names: 1 })
			.session(session)
			.lean<Pick<CompanyProfile, 'legalName' | 'tradeName' | 'pan' | 'names'>>()
			.exec();
		const registrations = await GstRegistrationModel.find({}, HOME_FIELDS)
			.session(session)
			.lean<Stored<ShopSources['registrations'][number]>[]>()
			.exec();
		const locations = await LocationModel.find({}, PLACE_FIELDS)
			.session(session)
			.lean<Array<Stored<ShopSources['locations'][number]> & Pick<Location, 'places'>>>()
			.exec();
		return {
			company: company && withDetailsOf(company, company.names, now),
			registrations: registrations.map(({ _id, ...one }) => ({ ...UNSAID_HOME, ...one, id: _id })),
			locations: locations.map(({ _id, places, ...one }) => ({
				...UNSAID_PLACE,
				...withDetailsOf(one, places, now),
				id: _id,
			})),
		};
	}

	async get(context?: TransactionContext): Promise<ShopDetails | null> {
		const doc = await ShopDetailsModel.findById('shop')
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		const sources = await this.sources(context);
		if (!doc && !sources.company?.legalName && !sources.registrations.length) return null;
		const { _id, ...rest } = doc ?? { _id: 'shop' };
		void _id;
		return shopDetailsNow(ShopDetails.parse(rest), sources);
	}

	async save(
		details: Parameters<ShopDetailsRepository['save']>[0],
		expectedUpdatedAt: string | null,
		context?: TransactionContext,
	): Promise<void> {
		if (await savedOverRead(ShopDetailsModel, 'shop', details, expectedUpdatedAt, context)) return;
		throw changedSince('shop_details', 'shop', await this.get(context));
	}

	async nameHome(registrationId: string, context?: TransactionContext): Promise<void> {
		await ShopDetailsModel.updateOne(
			{ _id: 'shop' },
			{ $set: { registrationId } },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
	}
}

/* ------------------------------------------------------------------ stock movement */

export class MongoStockMovement implements StockMovementPort {
	/**
	 * One conditional update moves on-hand, held and reserved together, so the guard cannot be raced:
	 * the result must keep held ≥ 0, reserved ≥ 0 and on-hand ≥ held + reserved (held and reserved
	 * pieces are part of on-hand). Untracked variants skip the guard. The ledger row commits with it
	 * inside the caller's transaction.
	 */
	async move(input: Parameters<StockMovementPort['move']>[0], context?: TransactionContext) {
		const session = sessionFrom(context);
		const reservedDelta = input.reservedDelta ?? 0;
		const heldAfter = { $add: [{ $ifNull: ['$stock.held', 0] }, input.heldDelta] };
		const reservedAfter = { $add: [{ $ifNull: ['$stock.reserved', 0] }, reservedDelta] };
		// Free pieces the move changes, wherever they are: less than nought when it takes some.
		const freed = input.quantityDelta - input.heldDelta - reservedDelta;
		// What the website may sell before the move covers what it takes: free everywhere, less the free pieces at
		// locations whose stock stays off it (core `websiteFreeToSell`), read in the same update that takes them.
		const websiteCovers = {
			$gte: [
				{
					$subtract: [
						'$stock.quantity',
						{
							$add: [
								{ $ifNull: ['$stock.held', 0] },
								{ $ifNull: ['$stock.reserved', 0] },
								{ $ifNull: ['$stock.offWebsite', 0] },
							],
						},
					],
				},
				-freed,
			],
		};
		const guard =
			input.quantityDelta < 0 || input.heldDelta !== 0 || reservedDelta !== 0
				? {
						$or: [
							{ 'stock.tracked': false },
							{
								$expr: {
									$and: [
										{ $gte: [heldAfter, 0] },
										{ $gte: [reservedAfter, 0] },
										{
											$gte: [
												{ $add: ['$stock.quantity', input.quantityDelta] },
												{ $add: [heldAfter, reservedAfter] },
											],
										},
										...(input.guardWebsite ? [websiteCovers] : []),
									],
								},
							},
						],
					}
				: {};
		// §2, decision 4: free pieces moving at a location whose stock stays off the website move its share with them (the
		// `offWebsite` below). Part 7 (§8): the location's own share must cover the move too; checked first, inside the caller's transaction.
		const placedFirst =
			!!input.guardLocation && !!input.locationId && (await this.guardedAtLocation(input, session));
		const updated = await ProductVariantModel.findOneAndUpdate(
			{ _id: input.variantId, ...guard },
			{
				$inc: {
					'stock.quantity': input.quantityDelta,
					'stock.held': input.heldDelta,
					...(reservedDelta ? { 'stock.reserved': reservedDelta } : {}),
					...(input.offWebsite && freed ? { 'stock.offWebsite': freed } : {}),
				},
			},
			{ returnDocument: 'after', session },
		)
			.select('stock')
			.lean<{ _id: string; stock: { quantity: number; held?: number; reserved?: number } }>()
			.exec();
		if (!updated) throw new StockMovementRefusedError(input.variantId);

		const ledgerId = `led_${randomUUID()}`;
		await InventoryLedgerModel.create(
			[
				{
					_id: ledgerId,
					variantId: input.variantId,
					productId: input.productId,
					quantityDelta: input.quantityDelta,
					balanceAfter: updated.stock.quantity,
					heldDelta: input.heldDelta,
					// The $inc above always writes held, so the variant has it now.
					heldAfter: updated.stock.held as number,
					reservedDelta,
					reservedAfter: updated.stock.reserved ?? 0,
					source: input.source,
					reasonCode: input.reasonCode,
					note: input.note,
					referenceType: input.referenceType,
					referenceId: input.referenceId,
					referenceNumber: input.referenceNumber,
					actorUserId: input.actorUserId,
					approverUserId: input.approverUserId,
					locationId: input.locationId ?? null,
					// Audit V-11: the day the books date the move by; `createdAt` stays the moment it was recorded.
					docDate: input.on ?? istDay(input.at),
					createdAt: new Date(input.at),
				},
			],
			{ session },
		);
		if (input.locationId && !placedFirst) {
			// The location's share of the variant moves with it, in the same transaction (F4).
			await LocationStockModel.updateOne(
				{ _id: `${input.variantId}:${input.locationId}` },
				{
					$inc: { onHand: input.quantityDelta, held: input.heldDelta, reserved: reservedDelta },
					$set: {
						variantId: input.variantId,
						productId: input.productId,
						locationId: input.locationId,
						updatedAt: input.at,
					},
				},
				{ upsert: true, session },
			).exec();
		}
		return { ledgerId, onHandAfter: updated.stock.quantity, heldAfter: updated.stock.held as number };
	}

	/**
	 * Part 7 (§8): moves the location's share only when it stays covered there (on hand ≥ held + reserved, neither below
	 * nought); refuses otherwise. An untracked variant has no limit, as the variant's own guard allows. True once moved.
	 */
	private async guardedAtLocation(
		input: Parameters<StockMovementPort['move']>[0],
		session: ReturnType<typeof sessionFrom>,
	): Promise<boolean> {
		const variant = await ProductVariantModel.findById(input.variantId)
			.select('stock.tracked')
			.session(session ?? null)
			.lean<{ stock?: { tracked?: boolean } }>()
			.exec();
		if (variant?.stock?.tracked === false) return false;
		const reservedDelta = input.reservedDelta ?? 0;
		const heldAfter = { $add: [{ $ifNull: ['$held', 0] }, input.heldDelta] };
		const reservedAfter = { $add: [{ $ifNull: ['$reserved', 0] }, reservedDelta] };
		const moved = await LocationStockModel.updateOne(
			{
				_id: `${input.variantId}:${input.locationId as string}`,
				$expr: {
					$and: [
						{ $gte: [heldAfter, 0] },
						{ $gte: [reservedAfter, 0] },
						{
							$gte: [
								{ $add: [{ $ifNull: ['$onHand', 0] }, input.quantityDelta] },
								{ $add: [heldAfter, reservedAfter] },
							],
						},
					],
				},
			},
			{
				$inc: { onHand: input.quantityDelta, held: input.heldDelta, reserved: reservedDelta },
				$set: { updatedAt: input.at },
			},
			{ session },
		).exec();
		if (moved.matchedCount === 0) {
			// Read in the same transaction, so the refusal says what the guard saw: a place with no row holds none.
			const row = await LocationStockModel.findById(`${input.variantId}:${input.locationId as string}`)
				.session(session ?? null)
				.lean<{ onHand?: number; held?: number; reserved?: number }>()
				.exec();
			throw new StockMovementRefusedError(input.variantId, {
				locationId: input.locationId as string,
				onHand: row?.onHand ?? 0,
				held: row?.held ?? 0,
				reserved: row?.reserved ?? 0,
			});
		}
		return true;
	}

	async reservedFor(referenceType: string, referenceId: string, context?: TransactionContext): Promise<ReservedAt[]> {
		const rows = await InventoryLedgerModel.aggregate<{
			_id: { variantId: string; locationId: string | null };
			reserved: number;
		}>([
			{ $match: { referenceType, referenceId, reservedDelta: { $ne: 0 } } },
			{
				$group: {
					_id: { variantId: '$variantId', locationId: { $ifNull: ['$locationId', null] } },
					reserved: { $sum: '$reservedDelta' },
				},
			},
			{ $match: { reserved: { $ne: 0 } } },
			{ $sort: { '_id.variantId': 1, '_id.locationId': 1 } },
		])
			.session(sessionFrom(context) ?? null)
			.exec();
		return rows.map((row) => ({
			variantId: String(row._id.variantId),
			locationId: row._id.locationId,
			reserved: row.reserved,
		}));
	}

	/** Joins a transaction only when it is given one: some callers read this beside another query of theirs. */
	async locationStock(variantIds: readonly string[], context?: TransactionContext): Promise<LocationStock[]> {
		if (!variantIds.length) return [];
		const docs = await LocationStockModel.find({ variantId: { $in: [...variantIds] } })
			.session(context ? (sessionFrom(context) ?? null) : null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => LocationStock.parse(doc));
	}

	async recountOffWebsite(locationIds: readonly string[]): Promise<{ variants: number; productIds: string[] }> {
		// Joins the running transaction, when there is one: the figures are then read and written as one.
		const session = sessionFrom();
		const kept = locationIds.length
			? await LocationStockModel.aggregate<{ _id: string; productId: string; free: number }>([
					{ $match: { locationId: { $in: [...locationIds] } } },
					{
						$group: {
							_id: '$variantId',
							productId: { $first: '$productId' },
							free: {
								$sum: {
									$subtract: [
										{ $ifNull: ['$onHand', 0] },
										{ $add: [{ $ifNull: ['$held', 0] }, { $ifNull: ['$reserved', 0] }] },
									],
								},
							},
						},
					},
				])
					.session(session ?? null)
					.exec()
			: [];
		const want = new Map(kept.map((row) => [row._id, row]));
		const now = await ProductVariantModel.find(
			{ $or: [{ _id: { $in: [...want.keys()] } }, { 'stock.offWebsite': { $exists: true, $ne: 0 } }] },
			{ productId: 1, 'stock.offWebsite': 1 },
			{ session },
		)
			.lean<{ _id: string; productId: string; stock?: { offWebsite?: number } }[]>()
			.exec();
		const changed = now.filter(
			(variant) => (variant.stock?.offWebsite ?? 0) !== (want.get(variant._id)?.free ?? 0),
		);
		if (changed.length)
			await ProductVariantModel.bulkWrite(
				changed.map((variant) => ({
					updateOne: {
						filter: { _id: variant._id },
						update: { $set: { 'stock.offWebsite': want.get(variant._id)?.free ?? 0 } },
					},
				})),
				{ session },
			);
		return {
			variants: changed.length,
			productIds: [...new Set(changed.map((variant) => String(variant.productId)))],
		};
	}

	async placeUnlocatedStock(locationId: string): Promise<{ variants: number; ledgerRows: number; layers: number }> {
		const placed = new Set<string>((await LocationStockModel.distinct('variantId').exec()).map(String));
		const unplaced = await ProductVariantModel.find({
			$or: [{ 'stock.quantity': { $ne: 0 } }, { 'stock.held': { $gt: 0 } }, { 'stock.reserved': { $gt: 0 } }],
		})
			.select('productId stock')
			.lean<
				{ _id: string; productId: string; stock?: { quantity?: number; held?: number; reserved?: number } }[]
			>()
			.exec();
		const now = new Date().toISOString();
		const rows = unplaced
			.filter((variant) => !placed.has(String(variant._id)))
			.map((variant) => ({
				updateOne: {
					filter: { _id: `${variant._id}:${locationId}` },
					update: {
						$setOnInsert: {
							variantId: String(variant._id),
							productId: String(variant.productId),
							locationId,
							onHand: variant.stock?.quantity ?? 0,
							held: variant.stock?.held ?? 0,
							reserved: variant.stock?.reserved ?? 0,
							updatedAt: now,
						},
					},
					upsert: true,
				},
			}));
		if (rows.length) await LocationStockModel.bulkWrite(rows);
		const unset = { $or: [{ locationId: { $exists: false } }, { locationId: null }] };
		const [ledger, layers] = await Promise.all([
			InventoryLedgerModel.updateMany(unset, { $set: { locationId } }).exec(),
			InventoryCostLayerModel.updateMany(unset, { $set: { locationId } }).exec(),
		]);
		return { variants: rows.length, ledgerRows: ledger.modifiedCount, layers: layers.modifiedCount };
	}

	async consumeLayer(
		layerId: string,
		quantity: number,
		context?: TransactionContext,
		on?: string | null,
	): Promise<void> {
		if (quantity <= 0) return;
		const at = new Date();
		const updated = await InventoryCostLayerModel.findOneAndUpdate(
			{ _id: layerId, quantityRemaining: { $gte: quantity } },
			// Audit V-11: the draw is kept with its moment and its books day, for stock value on a past day.
			{ $inc: { quantityRemaining: -quantity }, $push: { draws: { quantity, at, on: on ?? istDay(at) } } },
			{ returnDocument: 'after', session: sessionFrom(context) },
		)
			.lean()
			.exec();
		if (!updated) throw new StockMovementRefusedError(`layer:${layerId}`);
	}
}

/* ------------------------------------------------------------------ stock read side */

/** A cost layer as the valuation reads it: its draws after the day and in all, added up (audit V-11). */
interface LayerOnDay {
	variantId: string;
	receivedAt: Date;
	quantityReceived: number;
	quantityRemaining: number;
	unitCostINR: number;
	sourceType?: string;
	drawnAfter: number;
	drawn: number;
}

interface ItemRow {
	_id: string;
	productId: string;
	sku: string;
	barcode?: string | null;
	optionSelections?: Array<{ attributeCode: string; termCode: string }>;
	isBaseVariant?: boolean;
	priceINR: number;
	salePriceINR?: number | null;
	compareAtPriceINR?: number | null;
	stock?: {
		tracked?: boolean;
		quantity?: number;
		held?: number;
		reserved?: number;
		lowStockThreshold?: number | null;
	};
	media?: { primaryAssetId?: string | null };
	taxProfile?: { hsnCode?: string | null };
	p: {
		_id: string;
		type: 'simple' | 'variable' | 'bundle';
		status: 'draft' | 'live' | 'disabled' | 'discontinued';
		title: Record<string, string>;
		soldBy?: 'piece' | 'metre';
		madeToOrder?: boolean;
		lowStockThreshold?: number | null;
		categoryIds?: string[];
		media?: { gallery?: string[] };
		hsnCode?: string | null;
	};
	variantCount?: number;
}

type CategoryFacts = { _id: string; name?: Record<string, string>; hsnCode?: string | null };

const productLookup: PipelineStage[] = [
	{
		$lookup: {
			from: 'products',
			localField: 'productId',
			foreignField: '_id',
			as: 'p',
			pipeline: [
				{
					$project: {
						type: 1,
						status: 1,
						title: 1,
						soldBy: 1,
						madeToOrder: 1,
						lowStockThreshold: 1,
						categoryIds: 1,
						media: 1,
						hsnCode: 1,
					},
				},
			],
		},
	},
	{ $unwind: '$p' },
];

const stockFields: PipelineStage = {
	$addFields: {
		onHand: { $ifNull: ['$stock.quantity', 0] },
		heldUnits: { $ifNull: ['$stock.held', 0] },
		// Free to sell, as every row says it: on hand, less held, less kept for orders and transfers.
		free: {
			$subtract: [
				{ $ifNull: ['$stock.quantity', 0] },
				{ $add: [{ $ifNull: ['$stock.held', 0] }, { $ifNull: ['$stock.reserved', 0] }] },
			],
		},
		lowLevel: {
			$ifNull: ['$stock.lowStockThreshold', { $ifNull: ['$p.lowStockThreshold', SHOP_LOW_STOCK_THRESHOLD] }],
		},
	},
};

/**
 * §2 (brief "Locations, refunds and money from abroad", 2026-12-07): a variant's stock as one location holds it. Its
 * row there (`locationStock`, kept by every move) stands in for the variant's own totals.
 */
const atLocation = (at: StockPlaceFilter): PipelineStage[] => [
	{ $addFields: { placeKey: { $concat: ['$_id', `:${at.locationId}`] } } },
	{
		$lookup: {
			from: LocationStockModel.collection.collectionName,
			localField: 'placeKey',
			foreignField: '_id',
			as: 'here',
		},
	},
	{
		$set: {
			'stock.quantity': { $ifNull: [{ $first: '$here.onHand' }, 0] },
			'stock.held': { $ifNull: [{ $first: '$here.held' }, 0] },
			'stock.reserved': { $ifNull: [{ $first: '$here.reserved' }, 0] },
		},
	},
	{ $project: { here: 0, placeKey: 0 } },
];

/** §2: the variants with stock kept at a location (a row there, even at nought: once held there, listed there). */
async function variantsAt(at: StockPlaceFilter): Promise<string[]> {
	return (await LocationStockModel.distinct('variantId', { locationId: at.locationId }).exec()).map(String);
}

export class MongoStockReadRepository implements StockReadRepository {
	private async labels(
		rows: readonly ItemRow[],
	): Promise<{ options: Map<string, string>; categories: Map<string, { name: string; hsnCode: string | null }> }> {
		const attributeCodes = new Set(
			rows.flatMap((row) => (row.optionSelections ?? []).map((pick) => pick.attributeCode)),
		);
		const categoryIds = new Set(rows.flatMap((row) => (row.p.categoryIds ?? []).slice(0, 1)));
		const [attributes, categories] = await Promise.all([
			attributeCodes.size
				? AttributeDefinitionModel.find({ code: { $in: [...attributeCodes] } }, { code: 1, terms: 1 })
						.lean<
							Array<{ code: string; terms?: Array<{ code: string; label?: Record<string, string> }> }>
						>()
						.exec()
				: Promise.resolve([]),
			categoryIds.size
				? CategoryModel.find({ _id: { $in: [...categoryIds] } }, { name: 1, hsnCode: 1 })
						.lean<CategoryFacts[]>()
						.exec()
				: Promise.resolve([]),
		]);
		const termLabel = new Map<string, string>();
		for (const attribute of attributes) {
			for (const term of attribute.terms ?? [])
				termLabel.set(`${attribute.code}:${term.code}`, term.label?.en ?? term.code);
		}
		const options = new Map<string, string>();
		for (const row of rows) {
			const label = (row.optionSelections ?? [])
				.map((pick) => termLabel.get(`${pick.attributeCode}:${pick.termCode}`) ?? pick.termCode)
				.join(' · ');
			options.set(row._id, label);
		}
		return {
			options,
			categories: new Map(
				categories.map((category: CategoryFacts) => [
					category._id,
					{ name: category.name?.en ?? '', hsnCode: category.hsnCode ?? null },
				]),
			),
		};
	}

	private async facts(rows: readonly ItemRow[]): Promise<StockItemFacts[]> {
		const { options, categories } = await this.labels(rows);
		return rows.map((row) => {
			const sale = row.salePriceINR ?? null;
			const category = categories.get(row.p.categoryIds?.[0] ?? '');
			return {
				variantId: row._id,
				productId: row.productId,
				sku: row.sku,
				barcode: row.barcode ?? null,
				title: row.p.title ?? {},
				// labels() names every row it is given.
				optionsLabel: options.get(row._id) as string,
				galleryAssetId: row.media?.primaryAssetId ?? row.p.media?.gallery?.[0] ?? null,
				productType: row.p.type,
				productStatus: row.p.status,
				soldBy: row.p.soldBy ?? 'piece',
				madeToOrder: Boolean(row.p.madeToOrder),
				tracked: row.stock?.tracked !== false,
				hsnCode: hsnSoldUnder(row.taxProfile?.hsnCode, row.p.hsnCode, category?.hsnCode),
				categoryIds: row.p.categoryIds ?? [],
				categoryName: category?.name ?? null,
				sellingPriceINR: sale ?? row.priceINR,
				mrpINR: row.compareAtPriceINR ?? null,
				onHand: row.stock?.quantity ?? 0,
				held: row.stock?.held ?? 0,
				reserved: row.stock?.reserved ?? 0,
				lowStockLevel: row.stock?.lowStockThreshold ?? row.p.lowStockThreshold ?? SHOP_LOW_STOCK_THRESHOLD,
				variantCount: row.variantCount ?? 1,
			};
		});
	}

	private async aggregateItems(
		match: FilterQuery<AggregateDoc>,
		extra: PipelineStage[] = [],
	): Promise<StockItemFacts[]> {
		const rows = await ProductVariantModel.aggregate<ItemRow>([
			{ $match: match },
			...productLookup,
			...extra,
			{
				$lookup: {
					from: 'productVariants',
					let: { pid: '$productId' },
					pipeline: [{ $match: { $expr: { $eq: ['$productId', '$$pid'] } } }, { $count: 'n' }],
					as: 'siblings',
				},
			},
			{ $addFields: { variantCount: { $ifNull: [{ $first: '$siblings.n' }, 1] } } },
		]).exec();
		return this.facts(rows);
	}

	async items(variantIds: readonly string[]): Promise<Map<string, StockItemFacts>> {
		if (variantIds.length === 0) return new Map();
		const facts = await this.aggregateItems({ _id: { $in: [...variantIds] } });
		return new Map(facts.map((fact) => [fact.variantId, fact]));
	}

	async variantsOfProduct(productId: string): Promise<StockItemFacts[]> {
		const facts = await this.aggregateItems({ productId }, [{ $sort: { isBaseVariant: -1, sku: 1 } }]);
		return facts;
	}

	async search(q: string, limit: number): Promise<StockItemFacts[]> {
		const text = q.trim();
		if (!text) return [];
		const prefix = new RegExp(`^${escapeRegex(text)}`, 'i');
		const words = text
			.split(/\s+/)
			.filter(Boolean)
			.map((word) => new RegExp(`\\b${escapeRegex(word)}`, 'i'));
		const products = await ProductModel.find({ $and: words.map((word) => ({ 'title.en': word })) }, { _id: 1 })
			.limit(50)
			.lean<Array<{ _id: string }>>()
			.exec();
		const facts = await this.aggregateItems(
			{
				$or: [
					{ sku: prefix },
					{ barcode: text },
					{ productId: { $in: products.map((product) => product._id) } },
				],
			},
			[
				{
					$addFields: {
						rank: {
							$switch: {
								branches: [
									{ case: { $eq: ['$p.status', 'live'] }, then: 0 },
									{ case: { $eq: ['$p.status', 'draft'] }, then: 1 },
									{ case: { $eq: ['$p.status', 'disabled'] }, then: 2 },
								],
								default: 3,
							},
						},
					},
				},
				{ $sort: { rank: 1, isBaseVariant: -1, sku: 1 } },
				{ $limit: Math.max(limit * 4, 20) },
			],
		);
		// One row per product for a variable product (the variant grid opens from it), else per variant.
		const seen = new Set<string>();
		const out: StockItemFacts[] = [];
		for (const fact of facts) {
			// Bundles hold no stock of their own (V2, A14): no purchase or stock picker offers them.
			if (fact.productType === 'bundle') continue;
			const exactSku = fact.sku.toLowerCase() === text.toLowerCase() || fact.barcode === text;
			const key = fact.productType === 'variable' && !exactSku ? `p:${fact.productId}` : `v:${fact.variantId}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(fact);
			if (out.length >= limit) break;
		}
		return out;
	}

	async bySku(skus: readonly string[]): Promise<Map<string, StockItemFacts>> {
		if (skus.length === 0) return new Map();
		const facts = await this.aggregateItems({ sku: { $in: [...skus] } });
		return new Map(facts.map((fact) => [fact.sku, fact]));
	}

	async list(filter: Parameters<StockReadRepository['list']>[0]) {
		const match: FilterQuery<AggregateDoc> = filter.at ? { _id: { $in: await variantsAt(filter.at) } } : {};
		if (filter.q) {
			const pattern = new RegExp(escapeRegex(filter.q), 'i');
			const products = await ProductModel.find({ 'title.en': pattern }, { _id: 1 })
				.lean<Array<{ _id: string }>>()
				.exec();
			match.$or = [
				{ sku: pattern },
				{ barcode: filter.q },
				{ productId: { $in: products.map((product) => product._id) } },
			];
		}
		const older = await InventoryCostLayerModel.distinct('variantId', {
			quantityRemaining: { $gt: 0 },
			receivedAt: { $lt: new Date(filter.olderThan) },
			...(filter.at ? placedAt<InventoryCostLayerDoc>(filter.at) : {}),
		}).exec();
		const scope: PipelineStage[] = [
			{ $match: match },
			...(filter.at ? atLocation(filter.at) : []),
			...productLookup,
			{
				$match: {
					'p.type': { $ne: 'bundle' },
					...(filter.categoryId ? { 'p.categoryIds': filter.categoryId } : {}),
				},
			},
			stockFields,
		];
		const conditions: Record<typeof filter.filter, FilterQuery<AggregateDoc>> = {
			all: {},
			low: {
				'stock.tracked': { $ne: false },
				$expr: { $and: [{ $gt: ['$free', 0] }, { $lte: ['$free', '$lowLevel'] }] },
			},
			out: { 'stock.tracked': { $ne: false }, free: { $lte: 0 }, 'p.madeToOrder': { $ne: true } },
			held: { heldUnits: { $gt: 0 } },
			sold_to_ship: { _id: { $in: [...(filter.sold ?? [])] } },
			older_180: { _id: { $in: older } },
		};
		const { skip, limit } = page(filter);
		const [result] = await ProductVariantModel.aggregate<{
			items: ItemRow[];
			total: Array<{ n: number }>;
			low: Array<{ n: number }>;
			out: Array<{ n: number }>;
			held: Array<{ n: number }>;
			older: Array<{ n: number }>;
			sold: Array<{ _id: string; metre: boolean }>;
		}>([
			...scope,
			{
				$facet: {
					items: [
						{ $match: conditions[filter.filter] },
						{ $sort: { sku: 1 } },
						{ $skip: skip },
						{ $limit: limit },
					],
					total: [{ $match: conditions[filter.filter] }, { $count: 'n' }],
					low: [{ $match: conditions.low }, { $count: 'n' }],
					out: [{ $match: conditions.out }, { $count: 'n' }],
					held: [{ $match: conditions.held }, { $count: 'n' }],
					older: [{ $match: conditions.older_180 }, { $count: 'n' }],
					sold: [
						{ $match: conditions.sold_to_ship },
						{ $project: { _id: 1, metre: { $eq: ['$p.soldBy', 'metre'] } } },
					],
				},
			},
		]).exec();
		// A $facet stage always answers exactly one document.
		const items = await this.facts((result as { items: ItemRow[] }).items);
		const n = (rows: Array<{ n: number }> | undefined) => rows?.[0]?.n ?? 0;
		return {
			items,
			total: n(result?.total),
			counts: { low: n(result?.low), out: n(result?.out), held: n(result?.held), older180: n(result?.older) },
			sold: (result as { sold: Array<{ _id: string; metre: boolean }> }).sold.map((row) => ({
				variantId: row._id,
				metre: row.metre,
			})),
		};
	}

	async totals(at?: StockPlaceFilter) {
		const here: PipelineStage[] = at ? [{ $match: { _id: { $in: await variantsAt(at) } } }, ...atLocation(at)] : [];
		const [row] = await ProductVariantModel.aggregate<{
			pieces: number;
			metres: number;
			low: number;
			out: number;
			held: number;
		}>([
			...here,
			...productLookup,
			{ $match: { 'p.type': { $ne: 'bundle' }, 'stock.tracked': { $ne: false } } },
			stockFields,
			{ $addFields: { metre: { $eq: ['$p.soldBy', 'metre'] } } },
			{
				$group: {
					_id: null,
					pieces: { $sum: { $cond: ['$metre', 0, '$onHand'] } },
					metres: { $sum: { $cond: ['$metre', '$onHand', 0] } },
					low: {
						$sum: { $cond: [{ $and: [{ $gt: ['$free', 0] }, { $lte: ['$free', '$lowLevel'] }] }, 1, 0] },
					},
					out: {
						$sum: { $cond: [{ $and: [{ $lte: ['$free', 0] }, { $ne: ['$p.madeToOrder', true] }] }, 1, 0] },
					},
					held: { $sum: { $cond: ['$metre', 0, '$heldUnits'] } },
				},
			},
		]).exec();
		return {
			pieces: row?.pieces ?? 0,
			metresTenths: row?.metres ?? 0,
			low: row?.low ?? 0,
			out: row?.out ?? 0,
			held: row?.held ?? 0,
		};
	}

	private async layerRows(query: QueryFilter<InventoryCostLayerDoc>): Promise<StockLayerRow[]> {
		const docs = await InventoryCostLayerModel.find(query).sort({ receivedAt: 1 }).lean().exec();
		return docs.map((doc) => ({
			id: doc._id,
			variantId: doc.variantId,
			receivedAt: new Date(doc.receivedAt).toISOString(),
			sourceType: doc.sourceType ?? 'purchase_invoice',
			sourceNumber: doc.sourceNumber ?? null,
			purchaseInvoiceId: doc.purchaseInvoiceId ?? null,
			sourceLineId: doc.sourceLineId ?? null,
			entryLineId: boughtOnLine(doc)?.entryLineId ?? null,
			quantityReceived: doc.quantityReceived,
			quantityRemaining: doc.quantityRemaining,
			unitCostINR: doc.unitCostINR,
			inputTaxRatePct: doc.inputTaxRatePct ?? null,
			locationId: doc.locationId ?? null,
		}));
	}

	openLayers(variantIds: readonly string[]) {
		return this.layerRows({ variantId: { $in: [...variantIds] }, quantityRemaining: { $gt: 0 } });
	}

	layersOf(variantId: string) {
		return this.layerRows({ variantId });
	}

	layersForEntry(entryId: string) {
		return this.layerRows({ purchaseInvoiceId: entryId });
	}

	async ledger(filter: Parameters<StockReadRepository['ledger']>[0]) {
		const query: QueryFilter<InventoryLedgerDoc> = {};
		if (filter.variantId) query.variantId = filter.variantId;
		if (filter.source) query.source = filter.source;
		if (filter.actorId) query.actorUserId = filter.actorId;
		if (filter.referenceIds) query.referenceId = { $in: [...filter.referenceIds] };
		if (filter.from || filter.to) {
			query.createdAt = {
				...(filter.from ? { $gte: new Date(filter.from) } : {}),
				...(filter.to ? { $lt: new Date(filter.to) } : {}),
			};
		}
		const { skip, limit } = page(filter);
		const [docs, total] = await Promise.all([
			InventoryLedgerModel.find(query).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean().exec(),
			InventoryLedgerModel.countDocuments(query).exec(),
		]);
		const items: StockLedgerRow[] = docs.map((doc) => ({
			id: doc._id,
			variantId: doc.variantId,
			productId: doc.productId,
			quantityDelta: doc.quantityDelta,
			heldDelta: doc.heldDelta ?? 0,
			balanceAfter: doc.balanceAfter,
			heldAfter: doc.heldAfter ?? 0,
			source: doc.source,
			reasonCode: doc.reasonCode ?? null,
			note: doc.note ?? null,
			referenceType: doc.referenceType ?? null,
			referenceId: doc.referenceId ?? null,
			referenceNumber: doc.referenceNumber ?? null,
			actorUserId: doc.actorUserId ?? null,
			approverUserId: doc.approverUserId ?? null,
			createdAt: new Date(doc.createdAt).toISOString(),
		}));
		return { items, total };
	}

	async soldSince(
		variantIds: readonly string[] | null,
		since: string,
		locationId: string | null = null,
	): Promise<Map<string, number>> {
		const match: FilterQuery<AggregateDoc> = {
			source: { $in: ['order_placed', 'order_cancelled'] },
			createdAt: { $gte: new Date(since) },
		};
		if (variantIds) match.variantId = { $in: [...variantIds] };
		if (locationId) match.locationId = locationId;
		const rows = await InventoryLedgerModel.aggregate<{ _id: string; units: number }>([
			{ $match: match },
			{ $group: { _id: '$variantId', units: { $sum: { $multiply: ['$quantityDelta', -1] } } } },
		]).exec();
		return new Map(rows.map((row) => [row._id, Math.max(0, row.units)]));
	}

	async movedSince(
		variantIds: readonly string[],
		since: string,
		excludeReferenceId: string | null,
		locationId: string | null = null,
		until: ReadonlyMap<string, string> = new Map(),
	): Promise<Map<string, number>> {
		const match: FilterQuery<AggregateDoc> = {
			variantId: { $in: [...variantIds] },
			createdAt: { $gt: new Date(since) },
		};
		if (excludeReferenceId) match.referenceId = { $ne: excludeReferenceId };
		if (locationId) match.locationId = locationId;
		if (until.size) {
			// Audit 2 A-64: each variant up to its own instant (when its count line was counted), the rest to now.
			const moves = await InventoryLedgerModel.aggregate<{
				variantId: string;
				quantityDelta: number;
				createdAt: Date;
				docDate?: string | null;
			}>([{ $match: match }, { $project: { variantId: 1, quantityDelta: 1, createdAt: 1, docDate: 1 } }]).exec();
			const units = new Map<string, number>();
			for (const move of moves) {
				const end = until.get(move.variantId);
				const later = !!end && new Date(move.createdAt).getTime() > new Date(end).getTime();
				// Recorded after the line was counted, of a day before it: the counter had it in hand already.
				if (later && !(move.docDate && move.docDate < istDay(end))) continue;
				units.set(move.variantId, (units.get(move.variantId) ?? 0) + move.quantityDelta);
			}
			return units;
		}
		const rows = await InventoryLedgerModel.aggregate<{ _id: string; units: number }>([
			{ $match: match },
			{ $group: { _id: '$variantId', units: { $sum: '$quantityDelta' } } },
		]).exec();
		return new Map(rows.map((row) => [row._id, row.units]));
	}

	async withMovements(variantIds: readonly string[]): Promise<Set<string>> {
		const ids = await InventoryLedgerModel.distinct('variantId', { variantId: { $in: [...variantIds] } }).exec();
		const stocked = await ProductVariantModel.distinct('_id', {
			_id: { $in: [...variantIds] },
			'stock.quantity': { $ne: 0 },
		}).exec();
		return new Set([...ids.map(String), ...stocked.map(String)]);
	}

	async lastSoldOn(variantIds: readonly string[]): Promise<Map<string, string>> {
		const rows = await InventoryLedgerModel.aggregate<{ _id: string; at: Date }>([
			{ $match: { variantId: { $in: [...variantIds] }, source: 'order_placed' } },
			{ $group: { _id: '$variantId', at: { $max: '$createdAt' } } },
		]).exec();
		return new Map(rows.map((row) => [row._id, istDay(row.at)]));
	}

	async variantsWithLayersBefore(before: string, pageNumber: number, pageSize: number) {
		const rows = await InventoryCostLayerModel.aggregate<{ _id: string; oldest: Date }>([
			{ $match: { quantityRemaining: { $gt: 0 }, receivedAt: { $lt: new Date(before) } } },
			{ $group: { _id: '$variantId', oldest: { $min: '$receivedAt' } } },
			{ $sort: { oldest: 1 } },
		]).exec();
		const skip = (Math.max(pageNumber, 1) - 1) * pageSize;
		return { variantIds: rows.slice(skip, skip + pageSize).map((row) => row._id), total: rows.length };
	}

	/**
	 * Stock value at the end of a day (audit V-11): units that day per variant from the ledger (on hand now less what moved
	 * after), valued at what each cost layer still held that day: its pieces left now plus every draw on it after the day
	 * (`draws`). That is the books' figure, since the books follow the same draws. A variant whose layers were drawn
	 * before draws were kept, and whose layers then don't add up to its units that day, falls back to re-pricing: the
	 * layers received by then, newest first (FIFO keeps the newest pieces), leaving out transfer layers, whose pieces are
	 * the sending layer's own.
	 *
	 * "That day" is read the way the books date things (reviewer R, P5b): each move, layer and draw by its document day
	 * (`docDate`, a draw's `on`), so a March bill posted in April is in 31 March's value as it is in the books' Stock in
	 * hand. Rows recorded before the document day was kept count from the moment they were recorded.
	 */
	async valuationAsOf(
		endOfDay: string,
	): Promise<Array<{ variantId: string; units: number; valueINR: number; uncostedUnits: number }>> {
		const end = new Date(endOfDay);
		const day = istDay(end);
		const sumOf = (draws: unknown) => ({ $sum: { $map: { input: draws, as: 'draw', in: '$$draw.quantity' } } });
		const draws = { $ifNull: ['$draws', []] };
		const drawnAfterTheDay = {
			$cond: [{ $ifNull: ['$$draw.on', false] }, { $gt: ['$$draw.on', day] }, { $gt: ['$$draw.at', end] }],
		};
		const [after, current, layers] = await Promise.all([
			InventoryLedgerModel.aggregate<{ _id: string; units: number }>([
				{ $match: { $or: [{ docDate: { $gt: day } }, { docDate: null, createdAt: { $gt: end } }] } },
				{ $group: { _id: '$variantId', units: { $sum: '$quantityDelta' } } },
			]).exec(),
			ProductVariantModel.find({ 'stock.tracked': { $ne: false } }, { 'stock.quantity': 1 })
				.lean<Array<{ _id: string; stock?: { quantity?: number } }>>()
				.exec(),
			InventoryCostLayerModel.aggregate<LayerOnDay>([
				// Layers as the books had them that day: by their document day, else recorded by its end.
				{ $match: { $or: [{ docDate: { $lte: day } }, { docDate: null, createdAt: { $lte: end } }] } },
				{
					$project: {
						variantId: 1,
						receivedAt: 1,
						quantityReceived: 1,
						quantityRemaining: 1,
						unitCostINR: 1,
						sourceType: 1,
						drawnAfter: sumOf({ $filter: { input: draws, as: 'draw', cond: drawnAfterTheDay } }),
						drawn: sumOf(draws),
					},
				},
			]).exec(),
		]);
		const moved = new Map(after.map((row) => [row._id, row.units]));
		const byVariant = new Map<string, LayerOnDay[]>();
		for (const layer of layers) byVariant.set(layer.variantId, [...(byVariant.get(layer.variantId) ?? []), layer]);
		const newestFirst = (pool: Array<{ quantity: number; unitCostINR: number; receivedAt: Date }>) =>
			pool.sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime());
		const out: Array<{ variantId: string; units: number; valueINR: number; uncostedUnits: number }> = [];
		for (const variant of current) {
			const units = (variant.stock?.quantity ?? 0) - (moved.get(variant._id) ?? 0);
			if (units <= 0) continue;
			const own = byVariant.get(variant._id) ?? [];
			const onDay = own.map((layer) => ({
				quantity: layer.quantityRemaining + layer.drawnAfter,
				unitCostINR: layer.unitCostINR,
				receivedAt: layer.receivedAt,
			}));
			const everyDrawKept = own.every(
				(layer) => layer.quantityReceived - layer.quantityRemaining === layer.drawn,
			);
			const agrees = onDay.reduce((sum, layer) => sum + layer.quantity, 0) === units;
			const pool = newestFirst(
				everyDrawKept || agrees
					? onDay
					: own
							.filter((layer) => layer.sourceType !== 'transfer')
							.map((layer) => ({
								quantity: layer.quantityReceived,
								unitCostINR: layer.unitCostINR,
								receivedAt: layer.receivedAt,
							})),
			);
			let left = units;
			let paise = 0;
			for (const layer of pool) {
				// Layers that add up to the units are the value, all of them. One of them can stand below nought between two
				// days: pieces a count found, sold since, whose place a bill entered later took.
				if (left <= 0 && !agrees) break;
				const take = agrees ? layer.quantity : Math.min(left, layer.quantity);
				paise += Math.round(take * layer.unitCostINR * 100);
				left -= take;
			}
			// Units the layers cannot cover (stock typed in before the ledger) have no cost: say so.
			out.push({ variantId: variant._id, units, valueINR: paise / 100, uncostedUnits: Math.max(0, left) });
		}
		return out;
	}

	async productSkusInCategory(categoryId: string): Promise<string[]> {
		const ids = await ProductModel.distinct('sku', { categoryIds: categoryId }).exec();
		return ids.map(String);
	}

	async variantIdsInScope(scope: { kind: 'all' | 'categories'; categoryIds: readonly string[] }): Promise<string[]> {
		const productQuery: Record<string, unknown> = { type: { $ne: 'bundle' }, status: { $ne: 'discontinued' } };
		if (scope.kind === 'categories') productQuery.categoryIds = { $in: [...scope.categoryIds] };
		const products = await ProductModel.find(productQuery, { _id: 1 }).lean<Array<{ _id: string }>>().exec();
		const ids = await ProductVariantModel.distinct('_id', {
			productId: { $in: products.map((product) => product._id) },
			'stock.tracked': { $ne: false },
		}).exec();
		return ids.map(String);
	}
}
