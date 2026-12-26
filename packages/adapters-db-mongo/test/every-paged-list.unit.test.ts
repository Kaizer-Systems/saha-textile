import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import * as models from '../src/models/index';
import * as repositories from '../src/repositories/index';

/**
 * A list read page by page needs one order to its very end: rows that share a moment, a day or a name stand by their id.
 * Without it MongoDB may answer them in another order for each page, and a row is on two pages while its neighbour is on
 * none.
 *
 * Every repository method that skips rows is called here and what it sends is read; no database is needed. A new one is
 * added below, or the last test says which file it is in.
 */
type Order = Record<string, number>;
type Sent = { model: string; filter: Record<string, unknown>; sort: Order };
type Repository = Record<string, (...asked: readonly unknown[]) => Promise<unknown>>;

const PAGE = { page: 2, pageSize: 20 };
const YEAR = { from: '2026-04-01', to: '2027-03-31', search: '' };

/** Sorted by something each row has alone: no id is needed after it. */
const ALONE = new Set([
	'GovCorrection.number',
	'Coupon.code',
	// One row for a variant at a location, and the location is chosen.
	'LocationStock.variantId',
	'ProductVariant.sku',
	'PettyExpense.number',
]);

/** [the file, the repository, the method, what it is asked]. */
const LISTS: readonly [file: string, repository: string, method: string, asked: unknown[]][] = [
	['accounts-lists.reader', 'MongoAccountsListsReader', 'dayBook', [{ ...YEAR, ...PAGE, chip: 'all' }]],
	['admin-user.repository', 'MongoAdminUserRepository', 'list', [PAGE]],
	['bank-statement.repository', 'MongoBankStatementRepository', 'lines', ['b1', { ...YEAR, ...PAGE, status: null }]],
	['blog.repository', 'MongoBlogPostRepository', 'list', [{ ...PAGE, audience: 'admin' }]],
	['cash.repository', 'MongoCashRepository', 'listSheets', [{ ...YEAR, ...PAGE, chip: 'all' }]],
	['cash.repository', 'MongoCashRepository', 'listPetty', [{ ...YEAR, ...PAGE }]],
	['cash.repository, the same helper', 'MongoCashRepository', 'listClaims', [{ ...YEAR, ...PAGE, chip: 'all' }]],
	['consent.repository', 'MongoConsentRepository', 'listForUser', ['c1', PAGE]],
	['content.repository', 'MongoFaqRepository', 'list', [{ ...PAGE, audience: 'admin' }]],
	['content.repository', 'MongoProductQuestionRepository', 'listAnsweredForProduct', ['p1', PAGE]],
	['content.repository', 'MongoProductQuestionRepository', 'list', [{ ...PAGE, status: 'pending' }]],
	['content.repository', 'MongoReviewRepository', 'listApprovedForProduct', ['p1', PAGE]],
	['content.repository', 'MongoReviewRepository', 'list', [PAGE]],
	['customer.repository', 'MongoCustomerRepository', 'list', [{ ...PAGE, status: 'active' }]],
	['edocs.repository', 'MongoEDocRepository', 'list', [{ ...PAGE, kind: 'einvoice', gstin: 'g' }]],
	['edocs.repository', 'MongoEDocRepository', 'listCalls', [null, 2, 20]],
	['gift-card.repository', 'MongoGiftCardRepository', 'listCards', [{ ...PAGE, search: '', filter: 'all' }]],
	['gift-card.repository', 'MongoGiftCardRepository', 'entriesOfCustomer', ['c1', PAGE]],
	['gov-corrections.repository', 'MongoGovCorrectionRepository', 'list', [{ ...PAGE, filter: 'open', search: '' }]],
	['governance.repository', 'MongoAuditLogRepository', 'list', [PAGE]],
	['governance.repository', 'MongoMessageOutboxRepository', 'list', [PAGE]],
	['inventory.repository', 'MongoInventoryRepository', 'listLedger', [PAGE]],
	['ledger.repository', 'MongoGeneralLedgerRepository', 'listVouchers', [{ ...YEAR, ...PAGE, kinds: [] }]],
	['ledger.repository', 'MongoTaxInvoiceRepository', 'list', [{ ...YEAR, ...PAGE }]],
	['location-use.repository', 'MongoLocationUse', 'stockLines', ['l1', { ...PAGE, orUnplaced: false }]],
	['marketing-consent.repository', 'MongoMarketingConsentRepository', 'listEvents', ['m1', PAGE]],
	['media.repository', 'MongoMediaAssetRepository', 'list', [PAGE]],
	['media.repository', 'MongoMediaAssetRepository', 'browse', [{ ...PAGE, sort: 'name' }]],
	['merchandising.repository', 'MongoProductVariantRepository', 'list', [PAGE]],
	['order.repository', 'MongoOrderRepository', 'listByUser', ['c1', PAGE]],
	['orders-build.repository', 'MongoAdminOrderRepository', 'list', [PAGE, null]],
	['orders-build.repository', 'MongoBusinessRepository', 'list', [{ ...PAGE, role: 'all' }]],
	['orders-build.repository', 'MongoLedgerRepository', 'list', ['b1', 'customer', PAGE]],
	['orders-build.repository', 'MongoCouponRepository', 'list', [{ ...PAGE, filter: 'all' }, new Date(0)]],
	['product-draft.repository', 'MongoProductDraftRepository', 'list', [PAGE]],
	['product-tag.repository', 'MongoProductTagRepository', 'list', [{ ...PAGE, sort: 'name', direction: 'asc' }]],
	['product.repository', 'MongoProductRepository', 'list', [{ ...PAGE, audience: 'public', categoryId: 'k1' }]],
	['purchasing.repository', 'MongoSupplierRepository', 'list', [{ ...PAGE, filter: 'all' }, new Map()]],
	['purchasing.repository', 'MongoPurchaseOrderRepository', 'list', [{ ...PAGE, filter: 'all' }]],
	['purchasing.repository', 'MongoPurchaseEntryRepository', 'list', [{ ...PAGE, filter: 'all' }]],
	['purchasing.repository', 'MongoPurchaseReturnRepository', 'list', [{ ...PAGE, filter: 'all' }]],
	['purchasing.repository', 'MongoStockHoldRepository', 'open', [PAGE]],
	['purchasing.repository', 'MongoAdjustmentRequestRepository', 'list', [{ ...PAGE, status: 'approved' }]],
	['purchasing.repository', 'MongoStockCountRepository', 'list', [{ ...PAGE, filter: 'all' }]],
	['purchasing.repository', 'MongoStockReadRepository', 'list', [{ ...PAGE, filter: 'all' }]],
	['purchasing.repository', 'MongoStockReadRepository', 'ledger', [PAGE]],
	['returns.repository', 'MongoCreditNoteRepository', 'list', [{ ...YEAR, ...PAGE }]],
	['returns.repository', 'MongoRefundVoucherRepository', 'list', [{ ...YEAR, ...PAGE }]],
	['search-term.repository', 'MongoSearchTermRepository', 'list', [PAGE]],
	['self-invoices.repository', 'MongoSelfInvoiceRepository', 'list', [{ ...YEAR, ...PAGE, filter: 'all' }]],
	[
		'self-invoices.repository, the same helper',
		'MongoPaymentVoucherRepository',
		'list',
		[{ ...YEAR, ...PAGE, filter: 'all' }],
	],
	['settlement.repository', 'MongoSettlementRepository', 'list', [{ ...YEAR, ...PAGE, kind: 'gateway' }]],
	['shop-event.repository', 'MongoShopEventRepository', 'list', [PAGE]],
	['transfer.repository', 'MongoTransferRepository', 'list', [{ ...YEAR, ...PAGE, chip: 'all' }]],
	['wallet.repository', 'MongoWalletRepository', 'list', ['c1', PAGE]],
];

const sent: Sent[] = [];

/** The order that stands before a `$skip`, wherever in the pipeline it is. */
const ordersIn = (stages: unknown): Order[] => {
	if (!stages || typeof stages !== 'object') return [];
	if (!Array.isArray(stages)) return Object.values(stages).flatMap(ordersIn);
	const at = stages.findIndex((stage) => typeof stage === 'object' && stage !== null && '$skip' in stage);
	const before = stages.slice(0, Math.max(at, 0)).findLast((stage) => '$sort' in stage);
	return [...(at < 0 ? [] : [(before?.$sort ?? {}) as Order]), ...stages.flatMap(ordersIn)];
};

const send = async ([, repository, method, asked]: (typeof LISTS)[number]): Promise<Sent[]> => {
	sent.length = 0;
	const made = new (repositories as unknown as Record<string, new () => Repository>)[repository]!();
	// Only what is sent matters: an empty answer is more than some of them can read.
	await made[method]!(...asked).catch(() => undefined);
	return sent.filter(({ sort }) => sort);
};

describe('every list that is read page by page', () => {
	beforeAll(() => {
		vi.spyOn(mongoose.Query.prototype, 'exec').mockImplementation(async function (
			this: mongoose.Query<unknown, unknown>,
		) {
			const { skip, sort } = this.getOptions();
			if (skip !== undefined)
				sent.push({ model: this.model.modelName, filter: this.getFilter(), sort: (sort ?? {}) as Order });
			return (this as unknown as { op: string }).op === 'find' ? [] : 0;
		});
		vi.spyOn(mongoose.Aggregate.prototype, 'exec').mockImplementation(async function (
			this: mongoose.Aggregate<unknown[]>,
		) {
			for (const sort of ordersIn(this.pipeline()))
				sent.push({ model: this.model().modelName, filter: {}, sort });
			return [];
		});
		// The day book asks the collection itself.
		vi.spyOn(Object.getPrototypeOf(models.TaxInvoiceModel.collection), 'aggregate').mockImplementation(((
			pipeline: unknown[],
		) => {
			for (const sort of ordersIn(pipeline)) sent.push({ model: 'TaxInvoice', filter: {}, sort });
			return { toArray: async () => [] };
		}) as never);
	});
	afterAll(() => vi.restoreAllMocks());

	it.each(LISTS)('%s: %s.%s has one order to its end', async (...list) => {
		const asked = await send(list);
		expect(asked).toHaveLength(1);
		const [{ model, sort }] = asked as [Sent];
		const last = Object.keys(sort).at(-1);
		expect(last === '_id' || ALONE.has(`${model}.${last}`), `${model} by ${JSON.stringify(sort)}`).toBe(true);
	});

	it('is in the table above', () => {
		const folder = join(__dirname, '../src/repositories');
		const skips = readdirSync(folder)
			.map((file) => [file.replace('.ts', ''), readFileSync(join(folder, file), 'utf8')] as const)
			.map(([file, source]) => [file, source.match(/\.skip\(|\$skip:/g)?.length ?? 0] as const)
			.filter(([, found]) => found);
		const listed = new Map<string, number>();
		// A helper that serves two lists skips in one place.
		for (const [file] of LISTS) if (!file.includes(',')) listed.set(file, (listed.get(file) ?? 0) + 1);
		expect(Object.fromEntries(listed)).toEqual(Object.fromEntries(skips));
	});
});
