import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	BillParcelsMode,
	BillParcelsPick,
	BillParcelsReason,
	BillParcelsUpload,
	ShippingMonthQuery,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { DeliveryBillsService } from './delivery-bills.service';

/**
 * Split-charge brief DB1–DB2 and MS1 (approved 30 Nov): a delivery partner's posted bill linked to our parcels, and the
 * month-end shipping page. Linking posts nothing, so it needs accounts.edit, not accounts.post.
 */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin')
export class DeliveryBillsController {
	constructor(private readonly delivery: DeliveryBillsService) {}

	@Get('expense-bills/:id/parcels')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'getBillParcels',
		summary: 'A delivery partner’s bill and the parcels it is linked to',
	})
	view(@Param('id') id: string) {
		return this.delivery.view(id);
	}

	@Get('expense-bills/:id/parcels/candidates')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'listBillParcelCandidates', summary: 'Parcels no bill lists yet, to pick by hand' })
	candidates(@Param('id') id: string) {
		return this.delivery.candidates(id);
	}

	@Post('expense-bills/:id/parcels/upload')
	@HttpCode(200)
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'uploadBillParcels',
		summary: 'Match the partner’s list to parcels by tracking number',
	})
	upload(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BillParcelsUpload)) body: BillParcelsUpload,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.delivery.upload(id, body, principal?.userId ?? null);
	}

	@Post('expense-bills/:id/parcels/pick')
	@HttpCode(200)
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'pickBillParcels', summary: 'Add parcels to the bill by hand' })
	pick(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BillParcelsPick)) body: BillParcelsPick,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.delivery.pick(id, body, principal?.userId ?? null);
	}

	@Post('expense-bills/:id/parcels/reason')
	@HttpCode(200)
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'giveBillParcelReason', summary: 'Why a row of the list matches no parcel' })
	reason(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BillParcelsReason)) body: BillParcelsReason,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.delivery.reason(id, body, principal?.userId ?? null);
	}

	@Post('expense-bills/:id/parcels/mode')
	@HttpCode(200)
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'setBillParcelsMode', summary: 'Keep the bill as one sum, or match its parcels' })
	mode(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BillParcelsMode)) body: BillParcelsMode,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.delivery.mode(id, body, principal?.userId ?? null);
	}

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
