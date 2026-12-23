import { Body, Controller, Get, Header, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	LocationStockQuery,
	TransferBackWrite,
	TransferCancelWrite,
	TransferDecisionWrite,
	TransferEWayBillWrite,
	TransferListQuery,
	TransferPackWrite,
	TransferReceiveWrite,
	TransferRequestWrite,
	TransferUndoChecks,
	TransferUndoChecksQuery,
	TransferUndoWrite,
	LocationStockView,
	TransferList,
	TransferView,
	StockTransfer,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Returns } from '../common/returns.decorator';
import { API_TAGS } from '../openapi-tags';
import { TransfersService } from './transfers.service';
import { AtPlace, NotPlaceBound, PlaceNamed, WithinReach } from '../locations/place.decorator';

/** Stock transfers between locations (accounts brief N1–N8). */
@ApiTags(API_TAGS.stock)
@Audience('admin')
@Controller('admin/transfers')
export class TransfersController {
	constructor(private readonly transfers: TransfersService) {}

	@NotPlaceBound(
		'quantities at every location are open to anyone who may see stock (owner, 7 Dec 2026), so that a transfer can be asked for',
	)
	@Get('stock')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('transfer.index')
	@Returns(LocationStockView)
	@ApiOperation({
		operationId: 'stockByLocation',
		summary: "Each item's stock at each location, and in transit (N1)",
	})
	stock(
		@Query(new ZodValidationPipe(LocationStockQuery)) query: LocationStockQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.stockByLocation(query, principal);
	}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('transfer.index')
	@Returns(TransferList)
	@ApiOperation({ operationId: 'transfers', summary: 'Transfers to and from the locations in reach (N3)' })
	list(
		@Query(new ZodValidationPipe(TransferListQuery)) query: TransferListQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.list(query, principal);
	}

	@AtPlace('transfer', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('transfer.index')
	@Returns(TransferView)
	@ApiOperation({ operationId: 'transfer', summary: 'A transfer and what this person may do with it now (N4)' })
	view(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.transfers.view(id, principal);
	}

	@PlaceNamed('act', 'body', 'toLocationId')
	@Post()
	@RequirePermissions('transfer.create')
	@Returns(StockTransfer, 201)
	@ApiOperation({ operationId: 'transferRequest', summary: 'Ask another location for stock (N2)' })
	request(
		@Body(new ZodValidationPipe(TransferRequestWrite)) body: TransferRequestWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.request(body, principal);
	}

	@PlaceNamed('act', 'body', 'fromLocationId')
	@Post('send')
	@RequirePermissions('transfer.manage')
	@Returns(StockTransfer, 201)
	@ApiOperation({
		operationId: 'transferSend',
		summary: 'Send stock without being asked: kept at once, packing starts (revision 6, C1)',
	})
	send(
		@Body(new ZodValidationPipe(TransferRequestWrite)) body: TransferRequestWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.send(body, principal);
	}

	@AtPlace('transfer', 'act')
	@Post(':id/decide')
	@RequirePermissions('transfer.manage')
	@Returns(StockTransfer, 201)
	@ApiOperation({ operationId: 'transferDecide', summary: 'Approve (keep the pieces) or reject at the sender' })
	decide(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(TransferDecisionWrite)) body: TransferDecisionWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.decide(id, body, principal);
	}

	@AtPlace('transfer', 'act')
	@Post(':id/pack')
	@RequirePermissions('transfer.manage')
	@Returns(StockTransfer, 201)
	@ApiOperation({ operationId: 'transferPack', summary: 'Save the stock-out checklist, or dispatch it (N5)' })
	pack(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(TransferPackWrite)) body: TransferPackWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.pack(id, body, principal);
	}

	@AtPlace('transfer', 'act')
	@Post(':id/e-way-bill')
	@RequirePermissions('transfer.manage')
	@Returns(StockTransfer, 201)
	@ApiOperation({
		operationId: 'transferEWayBill',
		summary: 'A new e-way bill for goods on their way with none, as packing takes it (e-way bill actions EW6C)',
	})
	eWayBill(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(TransferEWayBillWrite)) body: TransferEWayBillWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.enterEWayBill(id, body, principal);
	}

	@AtPlace('transfer', 'act')
	@Post(':id/receive')
	@RequirePermissions('transfer.manage')
	@Returns(StockTransfer, 201)
	@ApiOperation({ operationId: 'transferReceive', summary: 'Receive what arrived on the stock-in checklist (N6)' })
	receive(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(TransferReceiveWrite)) body: TransferReceiveWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.receive(id, body, principal);
	}

	@AtPlace('transfer', 'act')
	@Post(':id/cancel')
	@RequirePermissions('transfer.manage')
	@Returns(StockTransfer, 201)
	@ApiOperation({ operationId: 'transferCancel', summary: 'Cancel a transfer before it leaves' })
	cancel(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(TransferCancelWrite)) body: TransferCancelWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.cancel(id, body, principal);
	}

	@AtPlace('transfer', 'see')
	@Get(':id/undo')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('transfer.manage')
	@Returns(TransferUndoChecks)
	@ApiOperation({
		operationId: 'transferUndoChecks',
		summary: 'What cancelling a transfer in transit checks, for a day (B7-ED5)',
	})
	undoChecks(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(TransferUndoChecksQuery)) query: TransferUndoChecksQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.undoChecks(id, query.on, principal);
	}

	@AtPlace('transfer', 'act')
	@Post(':id/undo')
	@RequirePermissions('transfer.manage')
	@Returns(StockTransfer, 201)
	@ApiOperation({
		operationId: 'transferUndo',
		summary: 'Cancel a transfer in transit: the goods never left, or came back to the sender (B7-ED5)',
	})
	undo(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(TransferUndoWrite)) body: TransferUndoWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.undo(id, body, principal);
	}

	@AtPlace('transfer', 'act')
	@Post(':id/back')
	@RequirePermissions('transfer.manage')
	@Returns(StockTransfer, 201)
	@ApiOperation({
		operationId: 'transferBack',
		summary: "Send a received transfer's pieces back as a new transfer the other way (B7-ED5)",
	})
	back(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(TransferBackWrite)) body: TransferBackWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.transfers.sendBack(id, body, principal);
	}

	@AtPlace('transfer', 'see')
	@Get(':id/print')
	@RequirePermissions('transfer.index')
	@ApiOperation({
		operationId: 'transferPrint',
		summary: 'The delivery challan, or the branch invoice to another GSTIN (PDF)',
	})
	async print(@Param('id') id: string, @Res() reply: FastifyReply, @Principal() principal?: AuthenticatedPrincipal) {
		const pdf = await this.transfers.print(id, principal);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `inline; filename="${pdf.fileName}"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf.bytes));
	}
}
