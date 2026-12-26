import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { refusalWords } from '@core/accounts/books-refusal';
import { DOCUMENT_FORMATS_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { AuthStore } from '@core/state/auth.store';
import { DocumentFormatService } from '@data-access/services/document-format.service';
import { NotificationService } from '@data-access/services/notification.service';
import { askConfirm } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import { MakeLayoutPopup } from './make-layout-popup';

import type { DocumentFormat, DocumentKind, DocumentOutput } from '@saha-textile/contracts';

export const DOCUMENT_FORMATS_QUERY_KEY = ['document-formats'] as const;

/** A note under the page title (F02) or under one document's table (F03). */
interface Note {
	kind: 'success' | 'warning';
	doc: DocumentKind;
	key: string;
	params: Record<string, string>;
}

/**
 * Settings › Document formats (bundle builder brief F01–F04, approved 2026-11-22): every document in its own table,
 * grouped Sales, Orders and parcels, Purchases, Stock and accounts. Exactly one active format per document:
 * switching one on switches the other off (F02); the active one can't be switched off (F03). Make new layout picks
 * the document and opens its builder (F04).
 */
@Component({
	selector: 'app-document-formats',
	templateUrl: './document-formats.html',
	imports: [PageWrapper, RouterLink, TranslocoModule, HasPermissionDirective, AdminDatePipe, FormsModule],
})
export class DocumentFormatsSettings {
	private readonly service = inject(DocumentFormatService);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly modal = inject(NgbModal);
	private readonly router = inject(Router);
	private readonly auth = inject(AuthStore);

	readonly query = injectQuery(() => ({
		queryKey: DOCUMENT_FORMATS_QUERY_KEY,
		queryFn: () => firstValueFrom(this.service.list()),
	}));
	readonly groups = computed(() => this.query.data()?.groups ?? []);
	readonly loading = computed(() => this.query.isPending());
	readonly canEdit = computed(() => this.auth.permissions().includes('setting.edit'));
	readonly note = signal<Note | null>(null);
	readonly busy = signal<string | null>(null);

	/** Locations brief §9: the statements' group, drawn as one table. */
	isStatement(doc: DocumentKind): boolean {
		return doc === 'profitAndLoss' || doc === 'balanceSheet' || doc === 'plByLocation';
	}

	/** §9: how many formats make the same output (a statement's PDF ones, or its Excel ones). */
	sameOutput(formats: readonly DocumentFormat[], format: DocumentFormat): number {
		return formats.filter((row) => (row.output ?? 'pdf') === (format.output ?? 'pdf')).length;
	}

	docName(doc: DocumentKind): string {
		return this.transloco.translate(`docf_doc_${doc}`);
	}

	/** A switch was clicked: on → this format prints from now on (F02); off → refused with the reason (F03). */
	async toggle(format: DocumentFormat, event: Event): Promise<void> {
		const input = event.target as HTMLInputElement;
		input.checked = format.active;
		if (this.busy()) return;
		this.busy.set(format.id);
		try {
			if (format.active) {
				await firstValueFrom(this.service.switchOff(format.id)).catch((error: unknown) => {
					const { key, params } = refusalWords(
						error,
						DOCUMENT_FORMATS_PAGES.prefix,
						(word, values) => this.transloco.translate(word, values),
						{ named: DOCUMENT_FORMATS_PAGES.named, failed: 'docf_switch_failed' },
					);
					this.note.set({
						kind: 'warning',
						doc: format.doc,
						key,
						params: { ...params, doc: this.docName(format.doc) },
					});
				});
				return;
			}
			const result = await firstValueFrom(this.service.switchOn(format.id));
			this.note.set({
				kind: 'success',
				doc: format.doc,
				key: result.switchedOff ? 'docf_switched' : 'docf_switched_alone',
				params: { doc: this.docName(format.doc), on: result.active.name, off: result.switchedOff?.name ?? '' },
			});
			await this.queryClient.invalidateQueries({ queryKey: DOCUMENT_FORMATS_QUERY_KEY });
		} catch (error) {
			this.refused(error, 'docf_switch_failed');
		} finally {
			this.busy.set(null);
		}
	}

	async duplicate(format: DocumentFormat): Promise<void> {
		const copy = await firstValueFrom(this.service.duplicate(format.id)).catch((error: unknown) =>
			this.refused(error, 'docf_copy_failed'),
		);
		if (!copy) return;
		await this.queryClient.invalidateQueries({ queryKey: DOCUMENT_FORMATS_QUERY_KEY });
		this.notifier.showSuccess(this.transloco.translate('docf_copied', { name: copy.name }));
	}

	/**
	 * Brief 26 N12: delete a format that isn't in use, when its document keeps another (the active one and the last
	 * one are never offered); asked first, as it can't be undone.
	 */
	async remove(format: DocumentFormat): Promise<void> {
		const yes = await askConfirm(this.modal, {
			icon: 'ri-delete-bin-line',
			title: 'docf_delete_title',
			body: 'docf_delete_body',
			params: { name: format.name },
			yes: 'delete',
		});
		if (!yes) return;
		this.busy.set(`delete:${format.id}`);
		try {
			await firstValueFrom(this.service.remove(format.id));
			await this.queryClient.invalidateQueries({ queryKey: DOCUMENT_FORMATS_QUERY_KEY });
			this.notifier.showSuccess(this.transloco.translate('docf_deleted', { name: format.name }));
		} catch (error) {
			this.refused(error, 'docf_delete_failed');
		} finally {
			this.busy.set(null);
		}
	}

	/** Eye: the format with its document's example, opened as a PDF; download saves it. */
	async pdf(format: DocumentFormat, save: boolean): Promise<void> {
		this.busy.set(`pdf:${format.id}`);
		try {
			const blob = await firstValueFrom(this.service.pdf(format.id));
			const url = URL.createObjectURL(blob);
			if (save) {
				const link = document.createElement('a');
				link.href = url;
				link.download = `${format.name} - ${this.docName(format.doc)}.${format.output === 'xlsx' ? 'xlsx' : 'pdf'}`;
				link.click();
			} else if (format.output === 'xlsx') {
				// §9: a workbook can't open in a tab; the eye saves it too.
				const link = document.createElement('a');
				link.href = url;
				link.download = `${format.name} - ${this.docName(format.doc)}.xlsx`;
				link.click();
			} else {
				window.open(url, '_blank', 'noopener');
			}
			setTimeout(() => URL.revokeObjectURL(url), 60_000);
		} catch (error) {
			this.refused(error, 'docf_pdf_failed');
		} finally {
			this.busy.set(null);
		}
	}

	/** Make new layout (F04): the pop-up picks the document and the start; the builder opens on the new layout. */
	async makeNew(): Promise<void> {
		const ref = this.modal.open(MakeLayoutPopup, { centered: true, size: 'lg', windowClass: 'theme-modal' });
		const choice = (await ref.result.catch(() => null)) as {
			doc: DocumentKind;
			from: 'ours' | 'blank';
			name: string;
			output?: DocumentOutput;
		} | null;
		if (!choice) return;
		// Locations brief §9: the format makes a PDF unless a statement's Excel was chosen.
		const made = await firstValueFrom(this.service.create({ ...choice, output: choice.output ?? 'pdf' })).catch(
			(error: unknown) => this.refused(error, 'docf_make_failed'),
		);
		if (!made) return;
		await this.queryClient.invalidateQueries({ queryKey: DOCUMENT_FORMATS_QUERY_KEY });
		await this.router.navigate(['/setting/document-formats', made.id]);
	}

	/** Why the step was refused, else that it `failed`. */
	private refused(error: unknown, failed: string): null {
		this.notifier.showError(pageProblem(error, this.transloco, DOCUMENT_FORMATS_PAGES, failed));
		return null;
	}
}
