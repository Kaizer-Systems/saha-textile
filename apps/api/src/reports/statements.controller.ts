import { Controller, Get, Header, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AgeingSide,
	AuditReportQuery,
	OutstandingAgeingQuery,
	PeriodQuery,
	PlByLocationFileQuery,
	PlByLocationQuery,
	StatementFileFormat,
	StatementFileQuery,
	StatementKind,
	StatementQuery,
} from '@saha-textile/contracts';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { BooksReportsService } from './books-reports.service';
import { StatementFilesService, type StatementFile } from './statement-files.service';
import { StatementsService } from './statements.service';
import { EveryPlaceOnly } from '../locations/place.decorator';

/** A statement's file to the browser: the PDF opens in a tab, the workbook downloads (the admin decides). */
function send(reply: FastifyReply, file: StatementFile): void {
	void reply
		.header('Content-Type', file.contentType)
		.header('Content-Disposition', `attachment; filename="${file.fileName}"`)
		.header('Cache-Control', 'no-store')
		.send(Buffer.from(file.data));
}

/** The financial statements (U2, U3), outstanding with ageing (U5) and the audit report (U8). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@EveryPlaceOnly('see')
@Controller('admin/accounts/reports')
export class StatementsController {
	constructor(
		private readonly statements: StatementsService,
		private readonly books: BooksReportsService,
		private readonly files: StatementFilesService,
	) {}

	@Get('ageing/:side')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'reportAgeing', summary: 'Customer or supplier outstanding with ageing (U5)' })
	ageing(
		@Param('side', new ZodValidationPipe(AgeingSide)) side: AgeingSide,
		@Query(new ZodValidationPipe(OutstandingAgeingQuery)) query: OutstandingAgeingQuery,
	) {
		return this.books.ageing(side, query);
	}

	@Get('audit')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.lock')
	@ApiOperation({ operationId: 'reportAudit', summary: 'Every change across the books in a period (U8)' })
	audit(@Query(new ZodValidationPipe(AuditReportQuery)) query: AuditReportQuery) {
		return this.books.auditReport(query);
	}

	@Get('cash-flow')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'reportCashFlow', summary: 'Cash flow for a period, indirect method' })
	cashFlow(
		@Query(new ZodValidationPipe(PeriodQuery)) query: PeriodQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.statements.cashFlow(query, principal);
	}

	@Get('ratios')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'reportRatios', summary: 'The usual ratios for a period' })
	ratios(
		@Query(new ZodValidationPipe(PeriodQuery)) query: PeriodQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.statements.ratios(query, principal);
	}

	@Get('pl-by-location')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'reportPlByLocation', summary: 'Profit and loss for a period by location (U3)' })
	plByLocation(
		@Query(new ZodValidationPipe(PlByLocationQuery)) query: PlByLocationQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.statements.plByLocation(query, principal);
	}

	@Get('pl-by-location/:format')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'reportPlByLocationFile',
		summary: 'Profit and loss by location as a PDF or an Excel file (statements brief v2)',
	})
	async plByLocationFile(
		@Param('format', new ZodValidationPipe(StatementFileFormat)) format: StatementFileFormat,
		@Query(new ZodValidationPipe(PlByLocationFileQuery)) query: PlByLocationFileQuery,
		@Res() reply: FastifyReply,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		send(reply, await this.files.byLocation(format, query, principal));
	}

	@Get('statements/:kind/:format')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'reportStatementFile',
		summary: 'A balance sheet or profit and loss as a PDF or an Excel file (statements brief v2)',
	})
	async statementFile(
		@Param('kind', new ZodValidationPipe(StatementKind)) kind: StatementKind,
		@Param('format', new ZodValidationPipe(StatementFileFormat)) format: StatementFileFormat,
		@Query(new ZodValidationPipe(StatementFileQuery)) query: StatementFileQuery,
		@Res() reply: FastifyReply,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		send(reply, await this.files.statement(kind, format, query, principal));
	}

	@Get('statements/:kind')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'reportStatement',
		summary: 'Balance sheet as at a day or profit and loss for a period (U2, statements brief v2)',
	})
	statement(
		@Param('kind', new ZodValidationPipe(StatementKind)) kind: StatementKind,
		@Query(new ZodValidationPipe(StatementQuery)) query: StatementQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.statements.statement(kind, query, principal);
	}
}
