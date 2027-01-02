import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	PurchaseItemSearchQuery,
	PurchaseOrderClose,
	PurchaseOrderListQuery,
	PurchaseOrderSend,
	PurchaseOrderUpdate,
	PurchaseOrderWrite,
	PurchaseReceiveDraft,
	PurchaseOrderListResponse,
	PurchaseOrder,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Returns } from '../common/returns.decorator';
import { API_TAGS } from '../openapi-tags';
import { PurchaseItemsService } from './purchase-items.service';
import { PurchaseLocations } from './purchase-locations';
import { PurchaseOrdersService } from './purchase-orders.service';
import { actorOf } from './purchasing-support';
import { AtPlace, NotPlaceBound, PlaceNamed, WithinReach } from '../locations/place.decorator';

/** Purchase orders (po01–po05). */
@ApiTags(API_TAGS.purchases)
@Audience('admin')
@Controller('admin/purchase-orders')
export class PurchaseOrdersController {
	constructor(
		private readonly orders: PurchaseOrdersService,
		private readonly items: PurchaseItemsService,
		// V-19: the list shows the orders delivering to the reader's locations.
		@Inject(PurchaseLocations) private readonly places: Pick<PurchaseLocations, 'listReach'>,
	) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_order.index')
	@Returns(PurchaseOrderListResponse)
	@ApiOperation({ operationId: 'listPurchaseOrders', summary: 'Orders with late badges and filter counts' })
	async list(
		@Query(new ZodValidationPipe(PurchaseOrderListQuery)) query: PurchaseOrderListQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.orders.list(query, await this.places.listReach(principal));
	}

	@NotPlaceBound('searches the catalogue for a purchase order: products are the same at every location')
	@Get('items/search')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_order.create')
	@ApiOperation({
		operationId: 'searchPurchaseOrderItems',
		summary: "Find by SKU, name, barcode or the supplier's own code",
	})
	search(@Query(new ZodValidationPipe(PurchaseItemSearchQuery)) query: PurchaseItemSearchQuery) {
		return this.items.search(query);
	}

	@AtPlace('purchaseOrder', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_order.index')
	@Returns(PurchaseOrder)
	@ApiOperation({ operationId: 'getPurchaseOrder', summary: 'One order: ordered, received and still to come' })
	get(@Param('id') id: string) {
		return this.orders.get(id);
	}

	@AtPlace('purchaseOrder', 'see')
	@Get(':id/activity')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase_order.index')
	@ApiOperation({ operationId: 'purchaseOrderActivity', summary: 'The audit trail in sentences' })
	activity(@Param('id') id: string) {
		return this.orders.activity(id);
	}

	@AtPlace('purchaseOrder', 'see')
	@Get(':id/receive-draft')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('purchase.create')
	@Returns(PurchaseReceiveDraft)
	@ApiOperation({
		operationId: 'purchaseOrderReceiveDraft',
		summary: 'A purchase entry filled with what is still to come',
	})
	receiveDraft(@Param('id') id: string) {
		return this.orders.receiveDraft(id);
	}

	@AtPlace('purchaseOrder', 'see')
	@Get(':id/pdf')
	@RequirePermissions('purchase_order.index')
	@ApiOperation({ operationId: 'purchaseOrderPdf', summary: 'The order as a PDF (vendor invoice template)' })
	async pdf(@Param('id') id: string, @Res() reply: FastifyReply) {
		const file = await this.orders.pdf(id);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `attachment; filename="${file.fileName}"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(file.data));
	}

	@PlaceNamed('act', 'body', 'deliverToLocationId')
	@Post()
	@AddsOnce<PurchaseOrdersController>('purchaseOrder', (orders, { id }) => orders.get(id))
	@HttpCode(200)
	@RequirePermissions('purchase_order.create')
	@Returns(PurchaseOrder)
	@ApiOperation({ operationId: 'createPurchaseOrder', summary: 'A new draft order with its number' })
	create(
		@Body(new ZodValidationPipe(PurchaseOrderWrite)) body: PurchaseOrderWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.orders.create(body, actorOf(principal), principal ?? null);
	}

	@AtPlace('purchaseOrder', 'act')
	@PlaceNamed('act', 'body', 'deliverToLocationId')
	@Put(':id')
	@RequirePermissions('purchase_order.create')
	@Returns(PurchaseOrder)
	@ApiOperation({ operationId: 'updatePurchaseOrder', summary: 'Change a draft order' })
	update(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseOrderUpdate)) body: PurchaseOrderUpdate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.orders.update(id, body, actorOf(principal), principal ?? null);
	}

	@AtPlace('purchaseOrder', 'act')
	@Delete(':id')
	@HttpCode(204)
	@RequirePermissions('purchase_order.create')
	@ApiOperation({ operationId: 'deletePurchaseOrder', summary: 'Delete a draft order' })
	remove(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.orders.remove(id, actorOf(principal));
	}

	@AtPlace('purchaseOrder', 'act')
	@Post(':id/copy')
	@AddsOnce<PurchaseOrdersController>('purchaseOrder', (orders, { id }) => orders.get(id))
	@HttpCode(200)
	@RequirePermissions('purchase_order.create')
	@Returns(PurchaseOrder)
	@ApiOperation({ operationId: 'copyPurchaseOrder', summary: 'Copy as a new draft' })
	copy(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.orders.copy(id, actorOf(principal));
	}

	@AtPlace('purchaseOrder', 'act')
	@Post(':id/send')
	@AddsOnce<PurchaseOrdersController>('purchaseOrderMail', ({ orders }, { params }) => orders.get(String(params.id)))
	@HttpCode(200)
	@RequirePermissions('purchase_order.send')
	@Returns(PurchaseOrder)
	@ApiOperation({ operationId: 'sendPurchaseOrder', summary: 'Email with the PDF, or mark sent after a download' })
	send(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseOrderSend)) body: PurchaseOrderSend,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.orders.send(id, body, actorOf(principal));
	}

	@AtPlace('purchaseOrder', 'act')
	@Post(':id/close')
	@HttpCode(200)
	@RequirePermissions('purchase_order.cancel')
	@Returns(PurchaseOrder)
	@ApiOperation({ operationId: 'closePurchaseOrderShort', summary: 'Close with what is short' })
	close(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseOrderClose)) body: PurchaseOrderClose,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.orders.closeShort(id, body.reason, actorOf(principal));
	}

	@AtPlace('purchaseOrder', 'act')
	@Post(':id/cancel')
	@HttpCode(200)
	@RequirePermissions('purchase_order.cancel')
	@Returns(PurchaseOrder)
	@ApiOperation({ operationId: 'cancelPurchaseOrder', summary: 'Cancel before anything is received' })
	cancel(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PurchaseOrderClose)) body: PurchaseOrderClose,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.orders.cancel(id, body.reason, actorOf(principal));
	}
}
