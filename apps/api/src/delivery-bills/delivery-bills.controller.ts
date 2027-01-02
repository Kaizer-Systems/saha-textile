import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	BillParcelsImport,
	BillParcelsMode,
	BillParcelsPick,
	BillParcelsQuery,
	BillParcelsReason,
	ShippingMonthQuery,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { DeliveryBillsService } from './delivery-bills.service';
import { ParcelListsService } from './parcel-lists.service';
import { AtPlace, EveryPlaceOnly } from '../locations/place.decorator';

/**
 * Split-charge brief DB1–DB2 and MS1 (approved 30 Nov): a delivery partner's posted bill linked to our parcels, and the
 * month-end shipping page. Linking posts nothing and is part of entering the bill, so it needs expense_bill.create, not
 * the permission to post (Users and Roles round 2).
 */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin')
export class DeliveryBillsController {
	constructor(
		private readonly delivery: DeliveryBillsService,
		private readonly lists: ParcelListsService,
	) {}

	@AtPlace('expenseBill', 'see')
	@Get('expense-bills/:id/parcels')
	@Header('Cache-Control', 'no-store')
	// Users and Roles round 2: a courier bill's parcels are part of entering the bill.
	@RequirePermissions(['accounts.index', 'expense_bill.create'])
	@ApiOperation({
		operationId: 'getBillParcels',
		summary: 'A delivery partner’s bill and a page of the parcels it is linked to',
	})
	view(@Param('id') id: string, @Query(new ZodValidationPipe(BillParcelsQuery)) { page }: BillParcelsQuery) {
		return this.delivery.view(id, page);
	}

	@AtPlace('expenseBill', 'see')
	@Get('expense-bills/:id/parcels/candidates')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['accounts.index', 'expense_bill.create'])
	@ApiOperation({ operationId: 'listBillParcelCandidates', summary: 'Parcels no bill lists yet, to pick by hand' })
	candidates(@Param('id') id: string) {
		return this.delivery.candidates(id);
	}

	@AtPlace('expenseBill', 'act')
	@Post('expense-bills/:id/parcels/import')
	@HttpCode(200)
	@RequirePermissions('expense_bill.create')
	@ApiOperation({
		operationId: 'startBillParcelsImport',
		summary: 'Begin with a partner’s list of any length, to be matched to parcels by tracking number',
	})
	import(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BillParcelsImport)) body: BillParcelsImport,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.lists.start(id, body, principal?.userId ?? null);
	}

	@AtPlace('expenseBill', 'act')
	@Post('expense-bills/:id/parcels/pick')
	@HttpCode(200)
	@RequirePermissions('expense_bill.create')
	@ApiOperation({ operationId: 'pickBillParcels', summary: 'Add parcels to the bill by hand' })
	pick(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BillParcelsPick)) body: BillParcelsPick,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.delivery.pick(id, body, principal?.userId ?? null);
	}

	@AtPlace('expenseBill', 'act')
	@Post('expense-bills/:id/parcels/reason')
	@HttpCode(200)
	@RequirePermissions('expense_bill.create')
	@ApiOperation({ operationId: 'giveBillParcelReason', summary: 'Why a row of the list matches no parcel' })
	reason(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BillParcelsReason)) body: BillParcelsReason,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.delivery.reason(id, body, principal?.userId ?? null);
	}

	@AtPlace('expenseBill', 'act')
	@Post('expense-bills/:id/parcels/mode')
	@HttpCode(200)
	@RequirePermissions('expense_bill.create')
	@ApiOperation({ operationId: 'setBillParcelsMode', summary: 'Keep the bill as one sum, or match its parcels' })
	mode(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BillParcelsMode)) body: BillParcelsMode,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.delivery.mode(id, body, principal?.userId ?? null);
	}

	@EveryPlaceOnly('see')
	@Get('accounts/shipping-month')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'getShippingMonth',
		summary: 'Shipping charged on our invoices against partners’ bills',
	})
	month(@Query(new ZodValidationPipe(ShippingMonthQuery)) query: ShippingMonthQuery) {
		return this.delivery.month(query.month);
	}
}
