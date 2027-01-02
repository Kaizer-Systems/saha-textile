import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AdjustmentDecision,
	AdjustmentRequestListQuery,
	AgeingQuery,
	InventorySettingsWrite,
	ShopDetailsWrite,
	MovementReportQuery,
	OpeningStockCheck,
	OpeningStockPost,
	PurchaseRegisterQuery,
	ReorderToOrders,
	StockAdjustmentWrite,
	StockAlertsSeen,
	StockCountEntry,
	StockCountFinish,
	StockCountPost,
	StockCountListQuery,
	StockCountRecount,
	StockCountStart,
	StockDetailQuery,
	StockHoldListQuery,
	StockHoldsQuery,
	StockListQuery,
	StockPlace,
	ValuationQuery,
	StockListResponse,
	StockVariantDetail,
	AdjustmentPreview,
	AdjustmentResult,
	AdjustmentRequest,
	StockCount,
	OpeningStockCheckResult,
	OpeningStockBooksCheck,
	InventorySettingsView,
	ShopDetailsView,
	ShopDetailsImpact,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Returns } from '../common/returns.decorator';
import { API_TAGS } from '../openapi-tags';
import { InventorySettingsService } from './inventory-settings.service';
import { ShopDetailsService } from './shop-details.service';
import { OpeningStockBooks } from './opening-stock-books';
import { OpeningStockService } from './opening-stock.service';
import { PurchaseLocations } from './purchase-locations';
import { actorOf, canSeeCost, refuse } from './purchasing-support';
import { StockApprovalsService } from './stock-approvals.service';
import { StockCountsService } from './stock-counts.service';
import { StockReportsService } from './stock-reports.service';
import { StockService } from './stock.service';
import { AtPlace, EveryPlaceOnly, NotPlaceBound, PlaceNamed, WithinReach } from '../locations/place.decorator';

/** Stock (i01–i06): All stock, history, cost layers, Adjust, held stock, the bell. */
@ApiTags(API_TAGS.stock)
@Audience('admin')
@Controller('admin/stock')
export class StockController {
	constructor(
		private readonly stock: StockService,
		private readonly approvals: StockApprovalsService,
		// V-19: the approvals list shows requests at the reader's locations.
		@Inject(PurchaseLocations) private readonly places: Pick<PurchaseLocations, 'listReach'>,
	) {}

	@NotPlaceBound(
		'quantities at every location are open to anyone who may see stock (owner, 7 Dec 2026); cost and changes follow where the person works, inside the service',
	)
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock.index')
	@Returns(StockListResponse)
	@ApiOperation({ operationId: 'listStock', summary: 'All stock with tiles; value only with stock.cost' })
	list(
		@Query(new ZodValidationPipe(StockListQuery)) query: StockListQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.stock.list(query, principal);
	}

	@NotPlaceBound('lists the locations that hold stock, each marked with whether the reader works there')
	@Get('places')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions([
		'stock.index',
		'stock.adjust',
		'stock.hold',
		'stock.approve',
		'stock_count.count',
		'stock_count.create',
		'setting.index',
	])
	@Returns(StockPlace.array())
	@ApiOperation({
		operationId: 'stockPlaces',
		summary: 'The stock screens’ locations: every active one that holds stock, marked where the reader works',
	})
	stockPlaces(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.stock.placesForStock(principal);
	}

	@NotPlaceBound('the low-stock bell counts items across the company; an item is the same at every location')
	@Get('alerts')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({
		operationId: 'stockAlerts',
		summary: 'The bell: approvals waiting, my decisions, late orders, bills near the limit',
	})
	alerts(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.stock.alerts(principal);
	}

	@NotPlaceBound('marks the reader’s own bell rows as seen')
	@Post('alerts/seen')
	@HttpCode(204)
	@ApiOperation({ operationId: 'stockAlertsSeen', summary: 'Mark decisions on my own requests as seen' })
	seen(
		@Body(new ZodValidationPipe(StockAlertsSeen)) body: StockAlertsSeen,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.stock.markSeen(body.ids, principal);
	}

	@NotPlaceBound('held quantities at every location are open to anyone who may see stock (owner, 7 Dec 2026)')
	@Get('held')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock.index')
	@ApiOperation({ operationId: 'listHeldStock', summary: 'Held pieces by reason, overdue past the reminder' })
	held(
		@Query(new ZodValidationPipe(StockHoldListQuery)) query: StockHoldListQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.stock.heldList(query, principal);
	}

	@NotPlaceBound(
		'one item’s quantities at every location are open to anyone who may see stock (owner, 7 Dec 2026); cost follows where the person works, inside the service',
	)
	@Get('items/:variantId')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock.index')
	@Returns(StockVariantDetail)
	@ApiOperation({ operationId: 'stockItemDetail', summary: 'Stock history and cost layers of one item' })
	detail(
		@Param('variantId') variantId: string,
		@Query(new ZodValidationPipe(StockDetailQuery)) query: StockDetailQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.stock.detail(variantId, query, principal);
	}

	@NotPlaceBound('one item’s holds at every location are open to anyone who may see stock (owner, 7 Dec 2026)')
	@Get('items/:variantId/holds')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock.index')
	@ApiOperation({ operationId: 'stockItemHolds', summary: 'Open holds on one item, at one location when named' })
	holdsOf(
		@Param('variantId') variantId: string,
		@Query(new ZodValidationPipe(StockHoldsQuery)) query: StockHoldsQuery,
	) {
		return this.stock.holdsOf(variantId, query.locationId ?? null);
	}

	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Post('adjustments/preview')
	@HttpCode(200)
	@RequirePermissions('stock.index')
	@Returns(AdjustmentPreview)
	@ApiOperation({
		operationId: 'previewStockAdjustment',
		summary: 'What a change would do, whether it waits for approval, and why not',
	})
	preview(
		@Body(new ZodValidationPipe(StockAdjustmentWrite)) body: StockAdjustmentWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.stock.preview(body, principal);
	}

	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Post('adjustments')
	@HttpCode(200)
	@RequirePermissions('stock.adjust')
	@Returns(AdjustmentResult)
	@ApiOperation({ operationId: 'adjustStock', summary: 'Write off or add: applies for approvers, else a request' })
	adjust(
		@Body(new ZodValidationPipe(StockAdjustmentWrite)) body: StockAdjustmentWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		if (body.action !== 'remove' && body.action !== 'add') {
			throw refuse('wrong_route', 'Holds and releases go through the holds route.', 'action');
		}
		return this.stock.adjust(body, principal);
	}

	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Post('holds')
	@HttpCode(200)
	@RequirePermissions('stock.hold')
	@Returns(AdjustmentResult)
	@ApiOperation({ operationId: 'holdStock', summary: 'Move to held or release; never needs approval' })
	hold(
		@Body(new ZodValidationPipe(StockAdjustmentWrite)) body: StockAdjustmentWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		if (body.action !== 'hold' && body.action !== 'release') {
			throw refuse('wrong_route', 'Write-offs and additions go through the adjustments route.', 'action');
		}
		return this.stock.adjust(body, principal);
	}

	@WithinReach('see')
	@Get('approvals')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock.approve')
	@ApiOperation({
		operationId: 'listStockApprovals',
		summary: 'Write-offs and count differences waiting, approved or rejected',
	})
	async approvalsList(
		@Query(new ZodValidationPipe(AdjustmentRequestListQuery)) query: AdjustmentRequestListQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.approvals.list(query, principal, await this.places.listReach(principal));
	}

	@AtPlace('adjustmentRequest', 'act')
	@Post('approvals/:id/approve')
	@HttpCode(200)
	@RequirePermissions('stock.approve')
	@Returns(AdjustmentRequest)
	@ApiOperation({ operationId: 'approveStockRequest', summary: 'Approve; nobody decides their own request' })
	approve(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.approvals.approve(id, principal);
	}

	@AtPlace('adjustmentRequest', 'act')
	@Post('approvals/:id/reject')
	@HttpCode(200)
	@RequirePermissions('stock.approve')
	@Returns(AdjustmentRequest)
	@ApiOperation({ operationId: 'rejectStockRequest', summary: 'Reject with a reason the requester sees' })
	reject(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(AdjustmentDecision)) body: AdjustmentDecision,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.approvals.reject(id, body.reason, principal);
	}
}

/** Stock counts (c01–c03, g02). */
@ApiTags(API_TAGS.stock)
@Audience('admin')
@Controller('admin/stock-counts')
export class StockCountsController {
	constructor(
		private readonly counts: StockCountsService,
		// V-19: the list shows counts of the reader's locations and of every location; §2: a count changes stock only
		// where its starter works.
		@Inject(PurchaseLocations)
		private readonly places: Pick<PurchaseLocations, 'listReach' | 'place' | 'stockView'>,
	) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock_count.count')
	@ApiOperation({ operationId: 'listStockCounts', summary: 'Counting, to review, waiting for approval, posted' })
	async list(
		@Query(new ZodValidationPipe(StockCountListQuery)) query: StockCountListQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.counts.list(query, await this.places.listReach(principal));
	}

	@AtPlace('stockCount', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock_count.count')
	@Returns(StockCount)
	@ApiOperation({
		operationId: 'getStockCount',
		summary: 'One count; a blind count hides expected figures from counters',
	})
	get(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.counts.get(id, principal);
	}

	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Post()
	@AddsOnce<StockCountsController>('stockCount', (counts, { id, principal }) => counts.get(id, principal))
	@HttpCode(200)
	@RequirePermissions('stock_count.create')
	@Returns(StockCount)
	@ApiOperation({ operationId: 'startStockCount', summary: 'Start a count; the shop keeps selling' })
	async start(
		@Body(new ZodValidationPipe(StockCountStart)) body: StockCountStart,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		// §2–3 (brief "Locations, refunds and money from abroad"): a count corrects stock where it is taken, so it is taken
		// at one of the starter's locations; every location only by someone who works at every one.
		if (body.locationId) await this.places.place(body.locationId, principal, 'locationId');
		else if (!(await this.places.stockView(null, principal)).everywhere)
			throw refuse('count_place_required', 'Pick one of your locations to count.', 'locationId');
		return this.counts.start(body, actorOf(principal));
	}

	@AtPlace('stockCount', 'actEvery')
	@Post(':id/entries')
	@HttpCode(200)
	@RequirePermissions('stock_count.count')
	@Returns(StockCount)
	@ApiOperation({ operationId: 'enterStockCount', summary: 'Counted figures from one phone or screen' })
	enter(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(StockCountEntry)) body: StockCountEntry,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.counts.enter(id, body, principal);
	}

	@AtPlace('stockCount', 'actEvery')
	@Post(':id/finish')
	@HttpCode(200)
	@RequirePermissions('stock_count.post')
	@Returns(StockCount)
	@ApiOperation({ operationId: 'finishStockCount', summary: 'Counting done; the count goes to review' })
	finish(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(StockCountFinish)) body: StockCountFinish,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.counts.finish(id, actorOf(principal), principal, body);
	}

	@AtPlace('stockCount', 'actEvery')
	@Post(':id/zero-lines')
	@HttpCode(200)
	@RequirePermissions('stock_count.count')
	@Returns(StockCount)
	@ApiOperation({
		operationId: 'confirmStockCountZeroLines',
		summary:
			'None found for the rest: lines with nothing in the books counted as nought, in one logged step (V-17)',
	})
	confirmZeroLines(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.counts.confirmZeroLines(id, principal);
	}

	@AtPlace('stockCount', 'actEvery')
	@Post(':id/recount')
	@HttpCode(200)
	@RequirePermissions('stock_count.post')
	@Returns(StockCount)
	@ApiOperation({ operationId: 'recountStockCount', summary: 'Send differing lines back to the counters' })
	recount(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(StockCountRecount)) body: StockCountRecount,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.counts.recount(id, body.variantIds, actorOf(principal), principal);
	}

	@AtPlace('stockCount', 'actEvery')
	@Post(':id/post')
	@HttpCode(200)
	@RequirePermissions('stock_count.post')
	@Returns(StockCount)
	@ApiOperation({ operationId: 'postStockCount', summary: 'Post the differences, or send them for approval' })
	post(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(StockCountPost)) body: StockCountPost,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.counts.post(id, principal, body);
	}
}

/** Opening stock (o01). */
@ApiTags(API_TAGS.stock)
@Audience('admin')
@Controller('admin/opening-stock')
export class OpeningStockController {
	constructor(
		private readonly opening: OpeningStockService,
		private readonly books: OpeningStockBooks,
	) {}

	@EveryPlaceOnly('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock.opening')
	@ApiOperation({ operationId: 'listOpeningStock', summary: 'Posted opening-stock loads' })
	list(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.opening.list(canSeeCost(principal));
	}

	@EveryPlaceOnly('see')
	@Get('books')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock.opening', 'stock.cost')
	@Returns(OpeningStockBooksCheck)
	@ApiOperation({
		operationId: 'openingStockInBooks',
		summary: 'Opening stock at cost against Stock in hand in the books the day before they start',
	})
	booksCheck() {
		return this.books.check();
	}

	@EveryPlaceOnly('act')
	@Post('check')
	@HttpCode(200)
	@RequirePermissions('stock.opening')
	@Returns(OpeningStockCheckResult)
	@ApiOperation({ operationId: 'checkOpeningStock', summary: 'Ready, cost missing, unknown SKU, already has stock' })
	check(@Body(new ZodValidationPipe(OpeningStockCheck)) body: OpeningStockCheck) {
		return this.opening.check(body.rows);
	}

	@EveryPlaceOnly('act')
	@Post()
	@HttpCode(200)
	@RequirePermissions('stock.opening')
	@ApiOperation({ operationId: 'postOpeningStock', summary: 'Post when every row is ready; once per SKU' })
	post(
		@Body(new ZodValidationPipe(OpeningStockPost)) body: OpeningStockPost,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.opening.post(body.rows, body.requestKey, actorOf(principal));
	}
}

/** Reorder list and reports (i07–i10). */
@ApiTags(API_TAGS.stock)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/stock-reports')
export class StockReportsController {
	constructor(private readonly reports: StockReportsService) {}

	@Get('reorder')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock_report.index')
	@ApiOperation({ operationId: 'reorderList', summary: 'What to reorder and from whom' })
	reorder(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.reports.reorder(principal);
	}

	@EveryPlaceOnly('act')
	@Post('reorder/orders')
	@AddsOnce<StockReportsController>('purchaseOrder', ({ reports }, { added }) =>
		reports.reordered(added.map(({ id }) => id)),
	)
	@HttpCode(200)
	@RequirePermissions('stock_report.index', 'purchase_order.create')
	@ApiOperation({ operationId: 'reorderToOrders', summary: 'Ticked lines become one draft order per supplier' })
	toOrders(
		@Body(new ZodValidationPipe(ReorderToOrders)) body: ReorderToOrders,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.reports.reorderToOrders(body.lines, principal);
	}

	@Get('ageing')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock_report.index')
	@ApiOperation({ operationId: 'stockAgeing', summary: 'Value in age bands, oldest first' })
	ageing(
		@Query(new ZodValidationPipe(AgeingQuery)) query: AgeingQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.reports.ageing(query, principal);
	}

	@Get('valuation')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock_report.index', 'stock.cost')
	@ApiOperation({ operationId: 'stockValuation', summary: 'Stock value at cost on any day' })
	valuation(@Query(new ZodValidationPipe(ValuationQuery)) query: ValuationQuery) {
		return this.reports.valuation(query.asOn, query.groupBy);
	}

	@Get('purchase-register')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock_report.index', 'purchase.index')
	@ApiOperation({ operationId: 'purchaseRegister', summary: 'Posted bills for the CA' })
	register(@Query(new ZodValidationPipe(PurchaseRegisterQuery)) query: PurchaseRegisterQuery) {
		return this.reports.purchaseRegister(query.from, query.to);
	}

	@Get('movements')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock_report.index')
	@ApiOperation({ operationId: 'stockMovements', summary: 'Every stock movement, filtered' })
	movements(@Query(new ZodValidationPipe(MovementReportQuery)) query: MovementReportQuery) {
		return this.reports.movements(query);
	}

	@Get('unpaid-bills')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock_report.index', 'purchase.index')
	@ApiOperation({ operationId: 'unpaidBills', summary: 'Unpaid bills, oldest first, near the 180-day rule' })
	unpaid() {
		return this.reports.unpaidBills();
	}
}

/** Settings › Purchases and stock (x02). */
@ApiTags(API_TAGS.stock)
@Audience('admin')
@NotPlaceBound('Purchases and stock settings are one setting for the whole company')
@Controller('admin/settings/inventory')
export class InventorySettingsController {
	constructor(private readonly settings: InventorySettingsService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	// Settings › Purchases and stock reads it, and so do the purchase entry, purchase order and supplier forms (which
	// steps are on, the default credit days): See purchases, See purchase orders or See suppliers is enough to read it.
	@RequirePermissions(['setting.index', 'purchase.index', 'purchase_order.index', 'supplier.index'])
	@Returns(InventorySettingsView)
	@ApiOperation({ operationId: 'getInventorySettings', summary: 'Purchases and stock settings' })
	get(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.settings.view(principal?.administrator === true);
	}

	@Post()
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@Returns(InventorySettingsView)
	@ApiOperation({ operationId: 'saveInventorySettings', summary: 'Save; every change is audited' })
	async save(
		@Body(new ZodValidationPipe(InventorySettingsWrite)) body: InventorySettingsWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		await this.settings.update(body, actorOf(principal), {
			superAdmin: principal?.administrator === true,
			principal,
		});
		return this.settings.view(principal?.administrator === true);
	}
}

/** Settings › Shop details (X04–X04D, R3-1): read with Settings access, changed with Edit shop details. */
@ApiTags(API_TAGS.settings)
@Audience('admin')
@NotPlaceBound('Shop details are the company’s own')
@Controller('admin/settings/shop-details')
export class ShopDetailsController {
	constructor(private readonly shop: ShopDetailsService) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	// Settings › Shop details reads it, and so do the supplier and business account forms (the shop's own State and
	// GSTIN decide how a party's GSTIN is read): See suppliers or See business accounts is enough to read it.
	@RequirePermissions(['setting.index', 'supplier.index', 'business.index'])
	@Returns(ShopDetailsView)
	@ApiOperation({ operationId: 'getShopDetails', summary: "The shop's name, GSTIN and address on documents" })
	get(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.shop.view(canEditShop(principal));
	}

	@Get('impact')
	@Header('Cache-Control', 'no-store')
	// The form of a GST registration asks it before the home registration takes another GSTIN.
	@RequirePermissions('company.edit')
	@Returns(ShopDetailsImpact)
	@ApiOperation({ operationId: 'shopDetailsImpact', summary: 'What a new GSTIN changes: State and suppliers' })
	impact(@Query('gstin') gstin: string | undefined) {
		return this.shop.impact(gstin ?? '');
	}

	/**
	 * Gated on Settings access, not on the edit permission, so that a refused change reaches the
	 * service and is written to the audit log as an attempt.
	 */
	@Put()
	@RequirePermissions('setting.index')
	@Returns(ShopDetailsView)
	@ApiOperation({ operationId: 'saveShopDetails', summary: 'Save; every change is audited with old and new values' })
	async save(
		@Body(new ZodValidationPipe(ShopDetailsWrite)) body: ShopDetailsWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		await this.shop.update(body, actorOf(principal), { canEdit: canEditShop(principal) });
		return this.shop.view(canEditShop(principal));
	}
}

const canEditShop = (principal: AuthenticatedPrincipal | undefined): boolean =>
	!!principal?.permissions.includes('shop_details.edit');
