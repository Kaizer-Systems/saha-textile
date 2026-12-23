import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Optional, Param, Post, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { LabelSheetRequest } from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { PurchasingPrints } from './purchasing-prints';
import { actorOf } from './purchasing-support';
import { StockPrints } from './stock-prints';
import { AtPlace, EveryPlaceOnly, NotPlaceBound } from '../locations/place.decorator';

const sendPdf = (reply: FastifyReply, file: { fileName: string; data: Uint8Array }) =>
	void reply
		.header('Content-Type', 'application/pdf')
		.header('Content-Disposition', `attachment; filename="${file.fileName}"`)
		.header('Cache-Control', 'no-store')
		.send(Buffer.from(file.data));

/** Printable documents of purchases: goods receipt (p01), debit note and challan (r04), label sheets (l01). */
@ApiTags(API_TAGS.purchases)
@Audience('admin')
@Controller('admin')
export class PurchasingPrintsController {
	constructor(
		private readonly prints: PurchasingPrints,
		// `X | null` compiles to Object, so the class is named for Nest.
		@Optional() @Inject(StockPrints) private readonly stockPrints: StockPrints | null = null,
	) {}

	private get stockDocs(): StockPrints {
		if (!this.stockPrints) throw new NotFoundException();
		return this.stockPrints;
	}

	@AtPlace('stockCount', 'see')
	@Get('stock-counts/:id/sheet-pdf')
	@RequirePermissions('stock_count.count')
	@ApiOperation({
		operationId: 'stockCountSheetPdf',
		summary: 'The stock count sheet; a counter on a blind count gets no expected figures',
	})
	async countSheet(
		@Param('id') id: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Res() reply: FastifyReply,
	) {
		sendPdf(reply, await this.stockDocs.countSheet(id, principal));
	}

	@EveryPlaceOnly('see')
	@Get('opening-stock/:id/pdf')
	@RequirePermissions('stock.opening')
	@ApiOperation({ operationId: 'openingStockPdf', summary: 'One opening-stock load; cost only with stock.cost' })
	async openingStock(
		@Param('id') id: string,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Res() reply: FastifyReply,
	) {
		sendPdf(reply, await this.stockDocs.openingStock(id, principal));
	}

	@AtPlace('purchaseEntry', 'see')
	@Get('purchases/entries/:id/receipt-pdf')
	@RequirePermissions('purchase.index')
	@ApiOperation({
		operationId: 'purchaseEntryReceiptPdf',
		summary: 'The goods receipt: what was counted, good, damaged, missing',
	})
	async receipt(@Param('id') id: string, @Res() reply: FastifyReply) {
		sendPdf(reply, await this.prints.receiptPdf(id));
	}

	@AtPlace('purchaseReturn', 'see')
	@Get('purchase-returns/:id/debit-note-pdf')
	@RequirePermissions('purchase_return.index')
	@ApiOperation({ operationId: 'purchaseReturnDebitNotePdf', summary: 'The debit note of a sent return' })
	async debitNote(@Param('id') id: string, @Res() reply: FastifyReply) {
		sendPdf(reply, await this.prints.returnPdf(id, 'debit-note'));
	}

	@AtPlace('purchaseReturn', 'see')
	@Get('purchase-returns/:id/challan-pdf')
	@RequirePermissions('purchase_return.index')
	@ApiOperation({ operationId: 'purchaseReturnChallanPdf', summary: 'The delivery challan of goods sent back' })
	async challan(@Param('id') id: string, @Res() reply: FastifyReply) {
		sendPdf(reply, await this.prints.returnPdf(id, 'challan'));
	}

	@NotPlaceBound('prints labels for the items the form sends; nothing is read from or written to a location')
	@Post('purchases/labels/pdf')
	@HttpCode(200)
	@RequirePermissions('purchase.index')
	@ApiOperation({
		operationId: 'purchaseLabelSheetPdf',
		summary: 'Barcode labels on A4 sheets, many items per sheet',
	})
	async labels(
		@Body(new ZodValidationPipe(LabelSheetRequest)) body: LabelSheetRequest,
		@Principal() principal: AuthenticatedPrincipal | undefined,
		@Res() reply: FastifyReply,
	) {
		sendPdf(reply, await this.prints.labelsPdf(body, actorOf(principal)));
	}
}
