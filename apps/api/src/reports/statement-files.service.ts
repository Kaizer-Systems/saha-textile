import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type {
	PlByLocationFileQuery,
	StatementCompany,
	StatementFileFormat,
	StatementFileQuery,
	StatementKind,
} from '@saha-textile/contracts';
import type { AuditLogRepository } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { AUDIT_LOG_REPOSITORY } from '../infra/tokens';
import {
	byLocationDocument,
	statementDocument,
	statementFooter,
	statementHtml,
	statementWorkbook,
	type StatementDocument,
} from './statement-documents';
import { StatementsService } from './statements.service';

const TYPES: Record<StatementFileFormat, string> = {
	pdf: 'application/pdf',
	xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export interface StatementFile {
	fileName: string;
	contentType: string;
	data: Uint8Array;
}

/**
 * Statements brief v2 (owner, 7 Dec 2026): the PDF and Excel buttons. The PDF is a real document printed through the
 * documents' renderer (never the admin page printed); the Excel file a real workbook. Each goes to the edit log as an
 * accounts export, as the Export menu's files do.
 */
@Injectable()
export class StatementFilesService {
	constructor(
		@Inject(StatementsService)
		private readonly statements: Pick<StatementsService, 'statement' | 'plByLocation'>,
		@Inject(DocumentFormatsService) private readonly documents: Pick<DocumentFormatsService, 'renderPage'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
	) {}

	/** A balance sheet or a profit and loss account as on screen (the same choices), with its notes unless asked not. */
	async statement(
		kind: StatementKind,
		format: StatementFileFormat,
		query: StatementFileQuery,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StatementFile> {
		const { notes, ...choices } = query;
		const statement = await this.statements.statement(kind, choices, principal);
		return this.file(statementDocument(statement, notes !== 'no'), format, principal, now);
	}

	/** Profit and loss by location: the top lines, or every line when Show notes is on. */
	async byLocation(
		format: StatementFileFormat,
		query: PlByLocationFileQuery,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StatementFile> {
		const { notes, ...period } = query;
		const report = await this.statements.plByLocation(period, principal);
		const document = byLocationDocument(report, report.company as StatementCompany, notes === 'yes');
		return this.file(document, format, principal, now);
	}

	private async file(
		document: StatementDocument,
		format: StatementFileFormat,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<StatementFile> {
		const data =
			format === 'pdf'
				? await this.documents.renderPage({
						html: (fontFaces) => statementHtml(document, fontFaces),
						title: document.title,
						author: document.company.tradeName,
						landscape: document.landscape,
						footerHtml: statementFooter(document),
					})
				: await statementWorkbook(document);
		const fileName = `${document.fileName}.${format}`;
		await this.audit.append({
			id: `aud_${randomUUID()}`,
			actorUserId: principal?.userId ?? null,
			targetUserId: null,
			audience: 'admin',
			action: 'accounts.export',
			entityType: 'export',
			entityId: fileName,
			severity: 'info',
			retentionTier: 'financial_security',
			diffs: [],
			metadata: { title: document.title, format, rows: document.rows.length, filters: document.unit },
			requestId: null,
			ipHash: null,
			createdAt: now.toISOString(),
		} as never);
		return { fileName, contentType: TYPES[format], data };
	}
}
