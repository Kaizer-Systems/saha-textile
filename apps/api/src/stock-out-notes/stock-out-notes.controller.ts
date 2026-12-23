import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { StockOutCloseWrite, StockOutInvoiceWrite, StockOutRowWrite } from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { NoteInvoiceService } from './note-invoice.service';
import { StockOutNotesService } from './stock-out-notes.service';
import { AtPlace } from '../locations/place.decorator';

/**
 * The order page's stock-out notes (Order to Invoice brief, pictures 1, 7 and 21). OS-27 (Users and Roles round 2):
 * printing and marking a piece need Order › Check pieces; making the tax invoice, or closing a note with nothing to
 * invoice, needs Order › Make the tax invoice. Each step is also checked against the note's own place in its service.
 */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/orders/:id/stock-out-notes')
export class StockOutNotesController {
	constructor(
		private readonly notes: StockOutNotesService,
		private readonly invoicing: NoteInvoiceService,
	) {}

	@AtPlace('order', 'see')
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

	@AtPlace('stockOutNote', 'act', 'noteId')
	@Put(':noteId/rows/:rowId')
	@HttpCode(200)
	@RequirePermissions('order.check')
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

	@AtPlace('stockOutNote', 'act', 'noteId')
	@Post(':noteId/invoice')
	@HttpCode(200)
	@RequirePermissions('order.invoice')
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

	@AtPlace('stockOutNote', 'act', 'noteId')
	@Post(':noteId/close')
	@HttpCode(200)
	@RequirePermissions('order.invoice')
	@ApiOperation({
		operationId: 'stockOutNoteClose',
		summary:
			'Close a checked stock-out note none of whose pieces can go: no invoice, the pieces left out and held (OS-06)',
	})
	close(
		@Param('id') id: string,
		@Param('noteId') noteId: string,
		@Body(new ZodValidationPipe(StockOutCloseWrite)) body: StockOutCloseWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.invoicing.close(id, noteId, body, principal);
	}

	@AtPlace('stockOutNote', 'act', 'noteId')
	@Get(':noteId/pdf')
	@RequirePermissions('order.check')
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
