import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	DocumentFormatCreate,
	DocumentFormatPreview,
	DocumentFormatWrite,
	DocumentSignatureUpload,
	DocumentSignatureUse,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { DocumentFormatsService } from './document-formats.service';
import { DocumentSignaturesService } from './document-signatures.service';
import { NotPlaceBound } from '../locations/place.decorator';
import { AddsOnce } from '../common/once/adds-once.decorator';

/** Settings › Document formats and the format builder (bundle builder brief F01–F05, approved 2026-11-22). */
@ApiTags(API_TAGS.settings)
@Audience('admin')
@NotPlaceBound('document formats and signatures are settings of the whole company')
@Controller('admin/document-formats')
export class DocumentFormatsController {
	constructor(
		readonly formats: DocumentFormatsService,
		readonly signatures: DocumentSignaturesService,
	) {}

	@Get('signatures')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'listDocumentSignatures',
		summary: 'Signatures saved for formats, with the formats using each',
	})
	signatureList(@Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.signatures.list(principal);
	}

	@Post('signatures')
	@AddsOnce<DocumentFormatsController>('documentSignature', ({ signatures }, { id, principal }) =>
		signatures.saved(id, principal),
	)
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'saveDocumentSignature',
		summary: 'Save the picker’s cut as a signature (super admin)',
	})
	saveSignature(
		@Body(new ZodValidationPipe(DocumentSignatureUpload)) body: DocumentSignatureUpload,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.signatures.save(body, principal);
	}

	@Put(':id/signature')
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'useDocumentSignature',
		summary: 'Stamp a saved signature on a format, or take it off',
	})
	useSignature(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DocumentSignatureUse)) body: DocumentSignatureUse,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.signatures.use(id, body, principal);
	}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'listDocumentFormats',
		summary: 'Every document with its formats and what it may show',
	})
	list() {
		return this.formats.view();
	}

	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'getDocumentFormat', summary: 'One format, as the builder opens it' })
	one(@Param('id') id: string) {
		return this.formats.one(id);
	}

	@Post()
	@AddsOnce<DocumentFormatsController>('documentFormat', ({ formats }, { id }) => formats.one(id))
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'createDocumentFormat', summary: 'Make new layout: from our format or blank' })
	create(
		@Body(new ZodValidationPipe(DocumentFormatCreate)) body: DocumentFormatCreate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.formats.create(body, principal?.userId ?? 'admin');
	}

	@Put(':id')
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'saveDocumentFormat', summary: 'Save a format after its document’s checks' })
	save(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DocumentFormatWrite)) body: DocumentFormatWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.formats.update(id, body, principal?.userId ?? 'admin');
	}

	@Post(':id/duplicate')
	@AddsOnce<DocumentFormatsController>('documentFormat', ({ formats }, { id }) => formats.one(id))
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({ operationId: 'duplicateDocumentFormat', summary: 'Copy a format, switched off' })
	duplicate(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal) {
		return this.formats.duplicate(id, principal?.userId ?? 'admin');
	}

	@Post(':id/switch-on')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'switchDocumentFormatOn',
		summary: 'Use this format; the document’s other one goes off',
	})
	switchOn(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal) {
		return this.formats.switchOn(id, principal?.userId ?? 'admin');
	}

	@Post(':id/switch-off')
	@HttpCode(200)
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'switchDocumentFormatOff',
		summary: 'Always refused with the reason: one active format per document',
	})
	switchOff(@Param('id') id: string) {
		return this.formats.switchOff(id);
	}

	@Delete(':id')
	@RequirePermissions('setting.edit')
	@ApiOperation({
		operationId: 'deleteDocumentFormat',
		summary: 'Delete a format not in use, when the document keeps another',
	})
	remove(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		return this.formats.remove(id, principal?.userId ?? 'admin');
	}

	@Post(':id/preview')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('setting.index')
	@ApiOperation({
		operationId: 'previewDocumentFormat',
		summary: 'The builder’s live preview: unsaved blocks drawn with the example (HTML)',
	})
	async preview(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DocumentFormatPreview)) body: DocumentFormatPreview,
		@Res() reply: FastifyReply,
	) {
		const html = await this.formats.previewHtml(id, body);
		void reply.header('Content-Type', 'text/html; charset=utf-8').header('Cache-Control', 'no-store').send(html);
	}

	@Get(':id/pdf')
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'documentFormatPdf', summary: 'The saved format with the example, as a PDF' })
	async pdf(@Param('id') id: string, @Res() reply: FastifyReply) {
		this.send(reply, await this.formats.previewPdf(id, null));
	}

	@Post(':id/pdf')
	@HttpCode(200)
	@RequirePermissions('setting.index')
	@ApiOperation({ operationId: 'documentFormatDraftPdf', summary: 'Preview PDF: unsaved blocks with the example' })
	async draftPdf(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(DocumentFormatPreview)) body: DocumentFormatPreview,
		@Res() reply: FastifyReply,
	) {
		this.send(reply, await this.formats.previewPdf(id, body));
	}

	/** §9: a statement's Excel format previews as the workbook itself, saved rather than opened. */
	private send(reply: FastifyReply, file: { fileName: string; data: Uint8Array; contentType: string }): void {
		const how = file.contentType === 'application/pdf' ? 'inline' : 'attachment';
		void reply
			.header('Content-Type', file.contentType)
			.header('Content-Disposition', `${how}; filename="${file.fileName.replace(/[^\w .()-]/g, '')}"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(file.data));
	}
}
