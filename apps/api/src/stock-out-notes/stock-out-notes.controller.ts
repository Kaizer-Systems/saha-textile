import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { StockOutInvoiceWrite, StockOutRowWrite } from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { NoteInvoiceService } from './note-invoice.service';
import { StockOutNotesService } from './stock-out-notes.service';

/** The order page's stock-out notes (Order to Invoice brief, pictures 1, 7 and 21). */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/orders/:id/stock-out-notes')
export class StockOutNotesController {
	constructor(
		private readonly notes: StockOutNotesService,
		private readonly invoicing: NoteInvoiceService,
	) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'orderStockOutNotes',
		summary: 'The order’s stock-out notes, one per place it goes from, made for a paid order when first shown',
	})
	list(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.notes.list(id, principal);
	}

	@Put(':noteId/rows/:rowId')
	@HttpCode(200)
	@RequirePermissions('order.update')
	@ApiOperation({ operationId: 'checkStockOutPiece', summary: 'Mark one piece Good or Can’t go, with its reason' })
	check(
		@Param('id') id: string,
		@Param('noteId') noteId: string,
		@Param('rowId') rowId: string,
		@Body(new ZodValidationPipe(StockOutRowWrite)) body: StockOutRowWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.notes.check(id, noteId, rowId, body, principal);
	}

	@Post(':noteId/invoice')
	@HttpCode(200)
	@RequirePermissions('order.update')
	@ApiOperation({
		operationId: 'stockOutNoteInvoice',
		summary: 'Make the tax invoice from a checked stock-out note, for its good pieces only (picture 2)',
	})
	invoice(
		@Param('id') id: string,
		@Param('noteId') noteId: string,
		@Body(new ZodValidationPipe(StockOutInvoiceWrite)) body: StockOutInvoiceWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.invoicing.invoice(id, noteId, body, principal);
	}

	@Get(':noteId/pdf')
	@RequirePermissions('order.update')
	@ApiOperation({
		operationId: 'stockOutNotePdf',
		summary: 'Print the stock-out note (PDF); the first print starts it',
	})
	async pdf(
		@Param('id') id: string,
		@Param('noteId') noteId: string,
		@Res() reply: FastifyReply,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const { number, pdf } = await this.notes.print(id, noteId, principal);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `inline; filename="${number.replace(/\//g, '-')} stock-out note.pdf"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}
}
