import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	DraftProductDefaultsQuery,
	DraftProductFromLine,
	PurchaseDifferenceQuery,
	PurchaseEntryListQuery,
	PurchaseEntryWrite,
	PurchaseGoodsCheck,
	PurchaseImportRequest,
	PurchaseItemSearchQuery,
	PurchaseItemsByVariantQuery,
	PurchasePost,
	PurchasePostPreviewQuery,
	PurchaseTwoPlaces,
	PurchaseTwoPlacesQuery,
	PurchaseVoid,
	SupplierPaymentReverse,
	SupplierPaymentWrite,
	VariantGridQuery,
	PurchaseImportResult,
	PurchaseEntryListResponse,
	PurchaseEntry,
	PurchaseEntryRead,
	PurchasePlace,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Returns } from '../common/returns.decorator';
import { mayPostWhenClosed } from '../ledger/may-post';
import { API_TAGS } from '../openapi-tags';
import { PurchaseEntriesService } from './purchase-entries.service';
import { PurchaseItemsService } from './purchase-items.service';
import { PurchaseLocations } from './purchase-locations';
import { actorOf } from './purchasing-support';
import { AtPlace, EveryPlaceOnly, NotPlaceBound, PlaceNamed, WithinReach } from '../locations/place.decorator';

/** Items for purchase lines: search, variant grid, spreadsheet import, draft products (p03–p05, p13). */
@ApiTags(API_TAGS.purchases)
@Audience('admin')
@Controller('admin/purchases/items')
export class PurchaseItemsController {
	constructor(private readonly items: PurchaseItemsService) {}

	@NotPlaceBound('searches the catalogue for a purchase form: products are the same at every location')
	@Get('search')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.index')
	@ApiOperation({
		operationId: 'searchPurchaseItems',
		summary: "Find by SKU, name, barcode or the supplier's own code",
	})
	search(@Query(new ZodValidationPipe(PurchaseItemSearchQuery)) query: PurchaseItemSearchQuery) {
		return this.items.search(query);
	}

	@NotPlaceBound('reads catalogue items for a purchase form: products are the same at every location')
	@Get('by-variants')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.index')
	@ApiOperation({
		operationId: 'purchaseItemsByVariant',
		summary: 'Item details for lines that arrive as variant ids (receiving an order)',
	})
	byVariants(@Query(new ZodValidationPipe(PurchaseItemsByVariantQuery)) query: PurchaseItemsByVariantQuery) {
		return this.items.byVariants(query.ids, query.supplierId ?? null);
	}

	@NotPlaceBound('reads a product’s variants for a purchase form: products are the same at every location')
	@Get('products/:productId/variants')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.index')
	@ApiOperation({
		operationId: 'purchaseVariantGrid',
		summary: 'Every colour or size of a product, for the variant grid',
	})
	variants(
		@Param('productId') productId: string,
		@Query(new ZodValidationPipe(VariantGridQuery)) query: VariantGridQuery,
	) {
		return this.items.variantGrid(productId, query.supplierId ?? null);
	}

	@NotPlaceBound('matches the rows of an uploaded file to catalogue items; nothing is saved and no location is read')
	@Post('import')
	@HttpCode(200)
	@RequirePermissions('purchase.create')
	@Returns(PurchaseImportResult)
	@ApiOperation({
		operationId: 'matchPurchaseImport',
		summary: "Match a supplier spreadsheet's rows; only clean rows are ready",
	})
	importRows(@Body(new ZodValidationPipe(PurchaseImportRequest)) body: PurchaseImportRequest) {
		return this.items.importRows(body);
	}

	@NotPlaceBound('the starting values of a draft product: products belong to the company')
	@Get('draft-product-defaults')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.create', 'product.create')
	@ApiOperation({
		operationId: 'draftProductDefaults',
		summary: 'Next SKU, HSN and returnability a draft product would get',
	})
	draftDefaults(@Query(new ZodValidationPipe(DraftProductDefaultsQuery)) query: DraftProductDefaultsQuery) {
		return this.items.draftProductDefaults(query.categoryId);
	}

	@NotPlaceBound('makes a draft product: products belong to the company, not to a location')
	@Post('draft-product')
	@AddsOnce<PurchaseItemsController>('product', ({ items }, { id, body }) =>
		items.draftProduct(id, DraftProductFromLine.parse(body).supplierId),
	)
	@HttpCode(200)
	// ROLES-A change 5: the draft product made from a purchase line carries a selling price, so it is a writer of a price.
	@RequirePermissions('purchase.create', 'product.create', 'product.price')
	@ApiOperation({
		operationId: 'createDraftProductFromLine',
		summary: 'Make a draft product for a new design on the bill',
	})
	draftProduct(
		@Body(new ZodValidationPipe(DraftProductFromLine)) body: DraftProductFromLine,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.items.createDraftProduct(body, actorOf(principal));
	}
}

/**
 * The locations purchase forms offer (brief "Locations, refunds and money from abroad" §1, 2026-12-07): the reader's
 * active locations that hold stock. Anyone who sees or makes purchases reads it, without Settings rights.
 */
@ApiTags(API_TAGS.purchases)
@Audience('admin')
@Controller('admin/purchases/places')
export class PurchasePlacesController {
	constructor(@Inject(PurchaseLocations) private readonly places: Pick<PurchaseLocations, 'forReader'>) {}

	@WithinReach('act')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions([
		'purchase.index',
		'purchase.create',
		'purchase_order.index',
		'purchase_order.create',
		'purchase_return.index',
		'purchase_return.create',
		'setting.index',
	])
	@Returns(PurchasePlace.array())
	@ApiOperation({
		operationId: 'purchasePlaces',
		summary: 'Deliver to, Received at and Sent from: the reader’s locations that hold stock',
	})
	list(@Principal() principal?: AuthenticatedPrincipal) {
		return this.places.forReader(principal);
	}
}

/** Purchase entries: a supplier's bill from draft to stock and payment (p01–p12). */
@ApiTags(API_TAGS.purchases)
@Audience('admin')
@Controller('admin/purchases/entries')
export class PurchaseEntriesController {
	constructor(
		private readonly entries: PurchaseEntriesService,
		// V-19: the list shows the entries received at the reader's locations.
		@Inject(PurchaseLocations) private readonly places: Pick<PurchaseLocations, 'listReach'>,
	) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.index')
	@Returns(PurchaseEntryListResponse)
	@ApiOperation({
		operationId: 'listPurchaseEntries',
		summary: 'Entries with stock and payment status, and the tiles',
	})
	async list(
		@Query(new ZodValidationPipe(PurchaseEntryListQuery)) query: PurchaseEntryListQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.entries.list(query, await this.places.listReach(principal));
	}

	@EveryPlaceOnly('see')
	@Get('differences')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.index')
	@ApiOperation({
		operationId: 'purchaseDifferences',
		summary: 'Posted bill lines whose HSN or GST rate differs from our product, with the reason',
	})
	differences(@Query(new ZodValidationPipe(PurchaseDifferenceQuery)) query: PurchaseDifferenceQuery) {
		return this.entries.differences(query);
	}

	@PlaceNamed('see', 'query', 'locationId', { required: false })
	@Get('two-places')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.create')
	@Returns(PurchaseTwoPlaces.nullable())
	@ApiOperation({
		operationId: 'purchaseTwoPlaces',
		summary:
			'Where a bill of these days would go: its day in the books and the return its GST credit is claimed in',
	})
	twoPlaces(
		@Query(new ZodValidationPipe(PurchaseTwoPlacesQuery)) query: PurchaseTwoPlacesQuery,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.entries.twoPlaces(query, principal);
	}

	@AtPlace('purchaseEntry', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.index')
	@Returns(PurchaseEntryRead)
	@ApiOperation({ operationId: 'getPurchaseEntry', summary: 'One entry; cost and margin only with stock.cost' })
	get(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.entries.get(id, principal);
	}

	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@AtPlace('purchaseOrder', 'see', 'purchaseOrderId', 'body')
	@Post()
	@AddsOnce<PurchaseEntriesController>('purchaseEntry', (entries, { id, principal }) => entries.get(id, principal))
	@HttpCode(200)
	@RequirePermissions('purchase.create')
	@Returns(PurchaseEntry)
	@ApiOperation({ operationId: 'createPurchaseEntry', summary: 'Save a new draft; the same bill twice is refused' })
	create(
		@Body(new ZodValidationPipe(PurchaseEntryWrite)) body: PurchaseEntryWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.entries.create(body, principal);
	}

	@AtPlace('purchaseEntry', 'act')
	@PlaceNamed('act', 'body', 'locationId', { required: false })
	@Put(':id')
	@RequirePermissions('purchase.create')
	@Returns(PurchaseEntry)
	@ApiOperation({
		operationId: 'updatePurchaseEntry',
		summary: 'Save a draft; a stale copy is refused with who changed it',
	})
	update(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseEntryWrite)) body: PurchaseEntryWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.entries.update(id, body, principal);
	}

	@AtPlace('purchaseEntry', 'act')
	@Delete(':id')
	@HttpCode(204)
	@RequirePermissions('purchase.create')
	@ApiOperation({ operationId: 'deletePurchaseEntry', summary: 'Delete a draft (a posted entry is voided instead)' })
	remove(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.entries.remove(id, actorOf(principal));
	}

	@AtPlace('purchaseEntry', 'act')
	@Post(':id/goods-check')
	@HttpCode(200)
	@RequirePermissions('purchase.check')
	@ApiOperation({ operationId: 'checkPurchaseGoods', summary: 'Good, damaged and missing per line' })
	checkGoods(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseGoodsCheck)) body: PurchaseGoodsCheck,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.entries.checkGoods(id, body, principal);
	}

	@AtPlace('purchaseEntry', 'see')
	@Get(':id/post-preview')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.post')
	@ApiOperation({
		operationId: 'previewPurchasePost',
		summary: 'What posting will change, and the warnings to accept',
	})
	postPreview(
		@Param('id') id: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Query(new ZodValidationPipe(PurchasePostPreviewQuery)) query: PurchasePostPreviewQuery = {},
	) {
		return this.entries.postPreview(id, principal, query.counted ? query.counted === 'true' : null);
	}

	@AtPlace('purchaseEntry', 'act')
	@Post(':id/post')
	@HttpCode(200)
	@RequirePermissions('purchase.post')
	@ApiOperation({
		operationId: 'postPurchaseEntry',
		summary: 'Post to stock; the same request key never posts twice',
	})
	post(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchasePost)) body: PurchasePost,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.entries.post(id, body, principal);
	}

	@AtPlace('purchaseEntry', 'act')
	@Post(':id/void')
	@HttpCode(200)
	@RequirePermissions('purchase.void')
	@ApiOperation({ operationId: 'voidPurchaseEntry', summary: 'Void while nothing from it has moved on' })
	void(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseVoid)) body: PurchaseVoid,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.entries.void(id, body, actorOf(principal));
	}

	@AtPlace('purchaseEntry', 'see')
	@Get(':id/payments')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.index')
	@ApiOperation({ operationId: 'listPurchasePayments', summary: 'Payments recorded against the entry' })
	payments(@Param('id') id: string) {
		return this.entries.paymentsFor(id);
	}

	@AtPlace('purchaseEntry', 'act')
	@Post(':id/payments')
	@AddsOnce<PurchaseEntriesController>('supplierPayment', (entries, { params, principal }) =>
		entries.get(String(params['id']), principal),
	)
	@HttpCode(200)
	@RequirePermissions('purchase.payment')
	@Returns(PurchaseEntry)
	@ApiOperation({ operationId: 'recordPurchasePayment', summary: 'Record a full or part payment' })
	recordPayment(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SupplierPaymentWrite)) body: SupplierPaymentWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.entries.recordPayment(id, body, actorOf(principal), undefined, {
			principal,
			mayPostWhenClosed: mayPostWhenClosed(principal),
		});
	}

	@AtPlace('purchaseEntry', 'act')
	@Post(':id/payments/:paymentId/reverse')
	@HttpCode(200)
	@RequirePermissions('purchase.payment')
	@Returns(PurchaseEntry)
	@ApiOperation({ operationId: 'reversePurchasePayment', summary: 'Reverse a payment with a reason' })
	reversePayment(
		@Param('id') id: string,
		@Param('paymentId') paymentId: string,
		@Body(new ZodValidationPipe(SupplierPaymentReverse)) body: SupplierPaymentReverse,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.entries.reversePayment(id, paymentId, body.reason, actorOf(principal));
	}

	@AtPlace('purchaseEntry', 'see')
	@Get(':id/activity')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.index')
	@ApiOperation({ operationId: 'purchaseEntryActivity', summary: 'The audit trail in sentences (p10b)' })
	activity(@Param('id') id: string) {
		return this.entries.activity(id);
	}
}
