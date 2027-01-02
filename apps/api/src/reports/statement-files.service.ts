import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type {
	DocumentBlock,
	DocumentOutput,
	PlByLocationFileQuery,
	StatementCompany,
	StatementFileFormat,
	StatementFileQuery,
	StatementKind,
} from '@saha-textile/contracts';
import { istDay, type AuditLogRepository } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { DocumentFormatsService } from '../documents/document-formats.service';
import type { StatementPrinter } from '../documents/statement-printer';
import { AUDIT_LOG_REPOSITORY } from '../infra/tokens';
import {
	byLocationDocument,
	sheetLook,
	sheetPreviewHtml,
	statementBook,
	statementDocument,
	statementFooter,
	statementHtml,
	type StatementDocKind,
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

/** A statement's screen kind as its document kind in Settings › Document formats (§9). */
const DOC_OF: Record<StatementKind, StatementDocKind> = { profitLoss: 'profitAndLoss', balanceSheet: 'balanceSheet' };

/**
 * Statements brief v2 (owner, 7 Dec 2026): the PDF and Excel buttons. The PDF is a real document printed through the
 * documents' renderer (never the admin page printed); the Excel file a real workbook. Each goes to the edit log as an
 * accounts export, as the Export menu's files do. Locations brief §9 (9.1, approved 7 Dec 2026): each is drawn with
 * the statement's active format of its kind (PDF or Excel) from Settings › Document formats, and the builder's preview
 * draws a format being made with the real statement.
 */
@Injectable()
export class StatementFilesService implements StatementPrinter {
	constructor(
		@Inject(StatementsService)
		private readonly statements: Pick<StatementsService, 'statement' | 'plByLocation' | 'financialYear'>,
		@Inject(DocumentFormatsService)
		private readonly documents: Pick<DocumentFormatsService, 'renderPage' | 'activeFormatOf'>,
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
		const layout = await this.documents.activeFormatOf(DOC_OF[kind], format);
		return this.file(statementDocument(statement, notes !== 'no'), format, layout.blocks, principal, now);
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
		const layout = await this.documents.activeFormatOf('plByLocation', format);
		return this.file(document, format, layout.blocks, principal, now);
	}

	/**
	 * §9: the builder's preview of a statement's format: the real statement (this financial year to today; a balance
	 * sheet as at today), the whole business, with its notes. HTML for the frame, or the file itself.
	 */
	async preview(
		doc: StatementDocKind,
		output: DocumentOutput,
		blocks: readonly DocumentBlock[],
	): Promise<{ html: string; file: () => Promise<StatementFile> }> {
		const document =
			doc === 'plByLocation'
				? await this.previewByLocation()
				: statementDocument(
						await this.statements.statement(
							doc === 'balanceSheet' ? 'balanceSheet' : 'profitLoss',
							{},
							undefined,
						),
						true,
					);
		const html =
			output === 'pdf'
				? statementHtml(document, '', blocks, true)
				: sheetPreviewHtml(statementBook(document, blocks), sheetLook(doc, blocks));
		return { html, file: () => this.draw(document, output, blocks) };
	}

	/** This financial year to today, the year as Settings › Company sets it (owner lock, 12 Dec 2026). */
	private async previewByLocation(): Promise<StatementDocument> {
		const today = istDay(new Date());
		const { from } = await this.statements.financialYear(today);
		const report = await this.statements.plByLocation({ from, to: today }, undefined);
		return byLocationDocument(report, report.company as StatementCompany, false);
	}

	private async draw(
		document: StatementDocument,
		format: StatementFileFormat,
		blocks: readonly DocumentBlock[],
	): Promise<StatementFile> {
		const data =
			format === 'pdf'
				? await this.documents.renderPage({
						html: (fontFaces) => statementHtml(document, fontFaces, blocks),
						kind: 'financialStatement',
						title: document.title,
						author: document.company.tradeName,
						landscape: document.landscape,
						footerHtml: statementFooter(document, blocks),
					})
				: new Uint8Array(await statementBook(document, blocks).xlsx.writeBuffer());
		return { fileName: `${document.fileName}.${format}`, contentType: TYPES[format], data };
	}

	private async file(
		document: StatementDocument,
		format: StatementFileFormat,
		blocks: readonly DocumentBlock[],
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<StatementFile> {
		const file = await this.draw(document, format, blocks);
		await this.audit.append({
			id: `aud_${randomUUID()}`,
			actorUserId: principal?.userId ?? null,
			targetUserId: null,
			audience: 'admin',
			action: 'accounts.export',
			entityType: 'export',
			entityId: file.fileName,
			severity: 'info',
			retentionTier: 'financial_security',
			diffs: [],
			metadata: { title: document.title, format, rows: document.rows.length, filters: document.unit },
			requestId: null,
			ipHash: null,
			createdAt: now.toISOString(),
		} as never);
		return file;
	}
}
