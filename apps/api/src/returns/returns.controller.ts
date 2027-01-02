import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	CreditNoteCancel,
	CreditNoteDraftWrite,
	CreditNoteIssue,
	CreditNoteListQuery,
	CourierClaimWrite,
	CreditNoteRefundUndoQuery,
	CreditNoteRefundUndoWrite,
	CreditNoteRefundWrite,
	DebitNoteWrite,
	LostParcelWrite,
	PriceAdjustmentWrite,
	ReturnCheck,
	ReturnStart,
	ReturnStep,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';

import { Principal } from '../auth/ownership';
import { datePersonOf } from '../date-rules/date-person';
import { mayPostWhenClosed } from '../ledger/may-post';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
	creditNoteData,
	creditNoteFormat,
	debitNoteData,
	debitNoteFormat,
	returnNoteData,
} from '../documents/credit-note-print';
import { DocumentFormatsService, issuedMoment } from '../documents/document-formats.service';
import { EditLogService } from '../ledger/edit-log';
import { API_TAGS } from '../openapi-tags';
import { ReturnsService } from './returns.service';
import { seeList } from '../locations/location-reach.guard';
import { AtPlace, PlaceNamed, WithinReach } from '../locations/place.decorator';

/** The order page's returns, price adjustments and undelivered parcels (accounts brief B1–B3, B10, B11). */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin')
export class ReturnsController {
	constructor(
		private readonly returns: ReturnsService,
		private readonly formats: DocumentFormatsService,
	) {}

	@AtPlace('order', 'see')
	@Get('orders/:id/returns')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'orderReturns',
		summary: 'What can come back, the windows, and every return and note',
	})
	view(@Param('id') id: string) {
		return this.returns.view(id);
	}

	@AtPlace('order', 'act')
	@Post('orders/:id/returns')
	@AddsOnce<ReturnsController>('orderReturn', ({ returns }, { id }) => returns.getReturn(id))
	// Users and Roles round 2: returns and exchanges have their own permission.
	@RequirePermissions('order.return')
	@ApiOperation({ operationId: 'startReturn', summary: 'Start a return (nothing moves until its credit note)' })
	start(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ReturnStart)) body: ReturnStart,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.start(id, body, principal?.userId ?? null);
	}

	@AtPlace('order', 'act')
	@Post('orders/:id/price-adjustment')
	@AddsOnce<ReturnsController>('creditNote', ({ returns }, { id }) => returns.creditNote(id))
	// Users and Roles round 2: money off after the sale has its own permission.
	@RequirePermissions('order.adjust')
	@ApiOperation({ operationId: 'priceAdjustment', summary: 'A credit note draft for a price agreed lower' })
	priceAdjustment(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PriceAdjustmentWrite)) body: PriceAdjustmentWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.priceAdjustment(id, body, principal?.userId ?? null);
	}

	@AtPlace('order', 'act')
	@Post('orders/:id/parcels/:shipmentId/undelivered')
	@HttpCode(200)
	// Users and Roles round 2: what happened to a parcel is Order, Parcels; it starts a credit note draft.
	@RequirePermissions('order.ship')
	@ApiOperation({ operationId: 'parcelUndelivered', summary: 'A credit note draft for a parcel brought back' })
	undelivered(
		@Param('id') id: string,
		@Param('shipmentId') shipmentId: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.undelivered(id, shipmentId, principal?.userId ?? null);
	}

	@AtPlace('order', 'act')
	@Post('orders/:id/parcels/:shipmentId/lost')
	@HttpCode(200)
	// Users and Roles round 2: what happened to a parcel is Order, Parcels; it starts a credit note draft.
	@RequirePermissions('order.ship')
	@ApiOperation({
		operationId: 'parcelLostInTransit',
		summary: 'A credit note draft for a parcel the courier lost or damaged (CA D14, D14.2)',
	})
	lostInTransit(
		@Param('id') id: string,
		@Param('shipmentId') shipmentId: string,
		@Body(new ZodValidationPipe(LostParcelWrite)) body: LostParcelWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.lostInTransit(id, shipmentId, body, principal?.userId ?? null);
	}

	@AtPlace('orderReturn', 'see')
	@Get('returns/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({ operationId: 'getReturn', summary: 'One return' })
	getReturn(@Param('id') id: string) {
		return this.returns.getReturn(id);
	}

	@AtPlace('orderReturn', 'see')
	@Get('returns/:id/pdf')
	@RequirePermissions('order.index')
	@ApiOperation({ operationId: 'returnNotePdf', summary: 'The return note (B3 Print return note) as a PDF' })
	async returnNotePdf(
		@Param('id') id: string,
		@Res() reply: FastifyReply,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const { entry, invoice } = await this.returns.returnNote(id);
		// Locations brief §9b: the sale's own location (its invoice's), never the printer's.
		const seller = await this.formats.sellerOf({
			doc: 'returnNote',
			id: entry.id,
			locationId: invoice.locationId,
			registrationId: invoice.gstRegistrationId,
			issuedAt: entry.createdAt,
		});
		const data = returnNoteData(entry, invoice, seller);
		const pdf = await this.formats.renderActive('returnNote', data);
		await this.returns.printed('orderReturn', id, principal?.userId ?? null);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `inline; filename="${entry.number.replace(/\//g, '-')} return note.pdf"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}

	@AtPlace('orderReturn', 'act')
	// A-73: the store the pieces were handed in at; whoever marks them Received there works there.
	@PlaceNamed('act', 'body', 'atLocationId', { required: false })
	@Post('returns/:id/step')
	@HttpCode(200)
	@RequirePermissions('order.return')
	@ApiOperation({ operationId: 'returnStep', summary: 'Pickup booked or Received' })
	step(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ReturnStep)) body: ReturnStep,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.step(id, body, principal?.userId ?? null);
	}

	@AtPlace('orderReturn', 'act')
	@Post('returns/:id/check')
	@HttpCode(200)
	@RequirePermissions('order.return')
	@ApiOperation({ operationId: 'returnCheck', summary: 'What happens to each returned piece' })
	check(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ReturnCheck)) body: ReturnCheck,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.check(id, body, principal?.userId ?? null);
	}

	@AtPlace('orderReturn', 'act')
	@Post('returns/:id/credit-note')
	@HttpCode(200)
	@RequirePermissions('order.return')
	@ApiOperation({ operationId: 'returnCreditNote', summary: 'Make the credit note draft from a checked return' })
	creditNoteFromReturn(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.returns.fromReturn(id, principal?.userId ?? null);
	}
}

/** Accounts › credit notes: drafts, Issue, Cancel and debit notes (B4, B5, B8, B9). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts')
export class CreditNotesController {
	constructor(
		private readonly returns: ReturnsService,
		private readonly formats: DocumentFormatsService,
		private readonly editLog: EditLogService,
	) {}

	private async sendPdf(reply: FastifyReply, pdf: Uint8Array, name: string) {
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `inline; filename="${name.replace(/\//g, '-')}.pdf"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}

	@AtPlace('creditNote', 'see')
	@Get('credit-notes/:id/pdf')
	// ROLES-B change 3: an order's credit note opens with See orders too, at the person's locations, so whoever may give money back can reach it.
	@RequirePermissions(['accounts.index', 'order.index'])
	@ApiOperation({ operationId: 'creditNotePdf', summary: 'A credit note as a PDF' })
	async creditNotePdf(
		@Param('id') id: string,
		@Res() reply: FastifyReply,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		// As its page shows it: a draft's kind is the one it would have today (date rules, QG).
		const note = await this.returns.creditNoteView(id);
		const seller = await this.formats.sellerOf({
			doc: 'creditNote',
			id: note.id,
			locationId: note.locationId,
			registrationId: note.gstRegistrationId,
			issuedAt: issuedMoment(note),
			day: note.date,
		});
		const data = creditNoteData(note, seller);
		const pdf = await this.formats.renderActive(creditNoteFormat(note), data);
		await this.returns.printed('creditNote', id, principal?.userId ?? null);
		await this.sendPdf(reply, pdf, data.number);
	}

	@AtPlace('creditNote', 'see')
	@Get('credit-notes/:id/log')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['accounts.index', 'order.index'])
	@ApiOperation({ operationId: 'creditNoteLog', summary: 'A credit note’s edit log (Q11, B5)' })
	async creditNoteLog(@Param('id') id: string) {
		await this.returns.creditNote(id);
		return this.editLog.entries('creditNote', id);
	}

	@AtPlace('debitNote', 'see')
	@Get('debit-notes/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'getDebitNote', summary: 'One debit note' })
	getDebitNote(@Param('id') id: string) {
		return this.returns.debitNoteById(id);
	}

	@AtPlace('debitNote', 'see')
	@Get('debit-notes/:id/pdf')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'debitNotePdf', summary: 'A debit note as a PDF' })
	async debitNotePdf(@Param('id') id: string, @Res() reply: FastifyReply) {
		const note = await this.returns.debitNoteById(id);
		const seller = await this.formats.sellerOf({
			doc: 'debitNote',
			id: note.id,
			locationId: note.locationId,
			registrationId: note.gstRegistrationId,
			issuedAt: note.createdAt,
			day: note.date,
		});
		const data = debitNoteData(note, seller, await this.returns.paymentLineOf(note));
		// An extra charge prints as a supplementary invoice (picture 24), one undoing a commercial note as a commercial note.
		await this.sendPdf(reply, await this.formats.renderActive(debitNoteFormat(note), data), data.number);
	}

	@WithinReach('see')
	@Get('credit-notes')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'listCreditNotes', summary: 'Credit notes in a period' })
	list(
		@Query(new ZodValidationPipe(CreditNoteListQuery)) query: z.infer<typeof CreditNoteListQuery>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		// Audit D-07: the notes of the locations the person may see.
		return this.returns.listCreditNotes({ ...query, locationIds: seeList(principal) });
	}

	@WithinReach('see')
	@Get('credit-notes/kept-for-persons')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'listPersonsKeptCreditNotes',
		summary: 'Notes still kept on account for buyers with no business account (read-only)',
	})
	keptForPersons(@Principal() principal?: AuthenticatedPrincipal) {
		return this.returns.personsKeptNotes(seeList(principal));
	}

	@AtPlace('creditNote', 'see')
	@Get('credit-notes/:id')
	@Header('Cache-Control', 'no-store')
	// ROLES-B change 3: an order's credit note opens with See orders too, at the person's locations.
	@RequirePermissions(['accounts.index', 'order.index'])
	@ApiOperation({ operationId: 'getCreditNote', summary: 'One credit note' })
	get(@Param('id') id: string) {
		return this.returns.creditNoteView(id);
	}

	@AtPlace('creditNote', 'act')
	@Put('credit-notes/:id')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'saveCreditNoteDraft', summary: 'Save a credit note draft' })
	save(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(CreditNoteDraftWrite)) body: CreditNoteDraftWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.saveDraft(id, body, principal?.userId ?? null);
	}

	@AtPlace('creditNote', 'act')
	@Delete('credit-notes/:id')
	@HttpCode(204)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'deleteCreditNoteDraft', summary: 'Delete a credit note draft' })
	async remove(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		await this.returns.deleteDraft(id, principal?.userId ?? null);
	}

	@AtPlace('creditNote', 'act')
	@Post('credit-notes/:id/issue')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'issueCreditNote', summary: 'Issue: the number, stock, the books (one transaction)' })
	issue(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(CreditNoteIssue)) body: CreditNoteIssue,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.issue(id, body.version, principal?.userId ?? null, new Date(), body.commercial);
	}

	@AtPlace('creditNote', 'see')
	@Get('credit-notes/:id/cancel-checks')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'creditNoteCancelChecks', summary: 'Why a credit note may or may not be cancelled' })
	cancelChecks(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.returns.cancelChecks(id, principal);
	}

	@AtPlace('creditNote', 'act')
	@Post('credit-notes/:id/cancel')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'cancelCreditNote',
		summary: 'Cancel an issued credit note (super admin, month open)',
	})
	cancel(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(CreditNoteCancel)) body: CreditNoteCancel,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.cancel(id, body, principal);
	}

	@AtPlace('creditNote', 'see')
	@Get('credit-notes/:id/refund-split')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('refund.action')
	@ApiOperation({
		operationId: 'creditNoteRefundSplit',
		summary: 'How a credit note’s refund splits between the customer’s wallet and the rest',
	})
	refundSplit(@Param('id') id: string) {
		return this.returns.refundSplit(id);
	}

	@AtPlace('creditNote', 'act')
	@Post('credit-notes/:id/refund')
	@HttpCode(200)
	@RequirePermissions('refund.action')
	@ApiOperation({ operationId: 'refundCreditNote', summary: 'Refund an issued credit note now (gateway or by hand)' })
	refund(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(CreditNoteRefundWrite)) body: CreditNoteRefundWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.refund(id, body, principal?.userId ?? null, new Date(), principal);
	}

	@AtPlace('creditNote', 'see')
	@Get('credit-notes/:id/refund-undo')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('refund.action')
	@ApiOperation({
		operationId: 'creditNoteRefundUndoChecks',
		summary: 'What reversing a credit note’s paid refund checks, for a day',
	})
	refundUndoChecks(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(CreditNoteRefundUndoQuery)) query: CreditNoteRefundUndoQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.refundUndoChecks(id, query.on, new Date(), mayPostWhenClosed(principal));
	}

	@AtPlace('creditNote', 'act')
	@Post('credit-notes/:id/refund-undo')
	@HttpCode(200)
	@RequirePermissions('refund.action')
	@ApiOperation({
		operationId: 'creditNoteRefundUndo',
		summary: 'Reverse a credit note’s paid refund: it never went out, or the buyer returned the money',
	})
	undoRefund(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(CreditNoteRefundUndoWrite)) body: CreditNoteRefundUndoWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.undoRefund(
			id,
			body,
			principal?.userId ?? null,
			new Date(),
			datePersonOf(principal),
			principal,
		);
	}

	@AtPlace('creditNote', 'act')
	@Post('credit-notes/:id/courier-claim')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'creditNoteCourierClaim', summary: 'Record what the courier paid for a lost parcel' })
	courierClaim(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(CourierClaimWrite)) body: CourierClaimWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.courierClaim(
			id,
			body,
			principal?.userId ?? null,
			new Date(),
			mayPostWhenClosed(principal),
			principal,
		);
	}

	@AtPlace('creditNote', 'act')
	@Post('credit-notes/:id/debit-note')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'creditNoteDebitNote', summary: 'Undo a credit note with a debit note this month' })
	debitNote(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DebitNoteWrite)) body: DebitNoteWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.returns.debitNote(id, body, principal?.userId ?? null);
	}
}
