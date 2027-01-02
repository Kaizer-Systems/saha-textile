import { Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { DOCUMENT_FORMATS_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { DocumentFormatService } from '@data-access/services/document-format.service';
import { NotificationService } from '@data-access/services/notification.service';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { SignatureCut, type SignatureCutResult } from '@shared/ui/signature-cut/signature-cut';

import { SavedSignatures } from './saved-signatures';

import type {
	DocumentBlock,
	DocumentBlockSpec,
	DocumentFormat,
	DocumentKind,
	DocumentSignatureView,
} from '@saha-textile/contracts';

export const DOCUMENT_SIGNATURES_QUERY_KEY = ['document-signatures'] as const;

/** The places a signature image stamps over (PD-D8): the authorised signatory's line. */
const SIGNATORY_FIELDS = ['signature', 'signatory'];
/** Size on paper (PD-D12): 3 : 1, in millimetres on A4 and A5. */
export const SIGNATURE_SIZES = [
	{ key: 'small', mm: '36 × 12' },
	{ key: 'standard', mm: '45 × 15' },
	{ key: 'large', mm: '54 × 18' },
] as const;

/**
 * The signature block's settings (payroll documents brief PD6, revisions 5–6, approved 2 Dec 2026). A document with an
 * authorised signatory place has the switch "Signed by an authorised signatory": on, the signatory's name and
 * designation, the signature image (Upload signature, Use a saved signature, Remove: a super admin only) and its size
 * on paper; off, the computer-made line with its tick and words. A document with lines signed by hand has no switch
 * and no image. A new or changed format is saved before a signature is stamped on it.
 */
@Component({
	selector: 'app-signature-panel',
	templateUrl: './signature-panel.html',
	imports: [FormsModule, TranslocoModule, TitleCaseDirective, Select2, Select2OptionDirective],
	// The saved signature on clear paper: squares show what is clear, as in the picker.
	styles: `
		.docf-sig-thumb {
			width: 150px;
			height: 50px;
			object-fit: contain;
			border: 1px solid var(--bs-border-color);
			border-radius: 6px;
			background: conic-gradient(#e6e6e6 25%, #fff 0 50%, #e6e6e6 0 75%, #fff 0) 0 0 / 10px 10px;
		}
	`,
})
export class SignaturePanel {
	private readonly service = inject(DocumentFormatService);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly block = input.required<DocumentBlock>();
	readonly spec = input.required<DocumentBlockSpec>();
	readonly doc = input.required<DocumentKind>();
	readonly formatId = input.required<string>();
	/** The heading's name, for "For K.R. Marketing" over a seller's signature line. */
	readonly sellerName = input('');
	/** Unsaved changes: the format is saved before a signature is stamped on it. */
	readonly dirty = input(false);
	/** The words the computer-made line prints when the format leaves them empty. */
	readonly defaultLine = input('');

	readonly changed = output<Partial<DocumentBlock>>();
	/** The format as saved after a signature was stamped or taken off. */
	readonly stamped = output<DocumentFormat>();

	readonly sizes = SIGNATURE_SIZES;

	private readonly listQuery = injectQuery(() => ({
		queryKey: DOCUMENT_SIGNATURES_QUERY_KEY,
		queryFn: () => firstValueFrom(this.service.signatures()),
	}));

	/** The authorised signatory's field this document has, if any. */
	readonly place = computed(() => this.spec().fields.find((field) => SIGNATORY_FIELDS.includes(field)) ?? null);
	readonly signed = computed(() => {
		const place = this.place();
		return !!place && this.block().fields.includes(place);
	});
	readonly lockedSigned = computed(() => {
		const place = this.place();
		return !!place && this.spec().lockedFields.includes(place);
	});
	/** Lines signed by hand, and the declaration: ticks as before. */
	readonly otherFields = computed(() =>
		this.spec().fields.filter((field) => field !== 'computerMade' && !SIGNATORY_FIELDS.includes(field)),
	);
	readonly lineOn = computed(() => this.block().fields.includes('computerMade'));
	readonly mayChange = computed(() => this.listQuery.data()?.mayChange === true);
	readonly current = computed<DocumentSignatureView | null>(
		() => this.listQuery.data()?.signatures.find((row) => row.id === this.block().signatureId) ?? null,
	);

	has(field: string): boolean {
		return this.block().fields.includes(field);
	}

	locked(field: string): boolean {
		return this.spec().lockedFields.includes(field);
	}

	/** A tick on or off; on goes back to its place in the document's own order. */
	tick(field: string, on: boolean): void {
		if (this.locked(field)) return;
		const chosen = new Set(this.block().fields);
		if (on) chosen.add(field);
		else chosen.delete(field);
		this.changed.emit({ fields: this.spec().fields.filter((name) => chosen.has(name)) });
	}

	setSigned(on: boolean): void {
		const place = this.place();
		if (place) this.tick(place, on);
	}

	set(part: 'signatoryName' | 'signatoryTitle' | 'computerMadeText', value: string): void {
		if ((this.block()[part] ?? '') !== value) this.changed.emit({ [part]: value });
	}

	setSize(value: string): void {
		this.changed.emit({ signatureSize: value as DocumentBlock['signatureSize'] });
	}

	private who(): string {
		return [this.block().signatoryName, this.block().signatoryTitle].filter(Boolean).join(' · ');
	}

	/** Upload signature: the picked file opens in the picker; only the confirmed cut is saved and stamped. */
	async upload(event: Event): Promise<void> {
		const target = event.target as HTMLInputElement;
		const file = target.files?.[0];
		target.value = '';
		if (!file) return;
		const popup = this.modals.open(SignatureCut, {
			size: 'xl',
			centered: true,
			scrollable: true,
			ariaLabelledBy: 'signature_cut_title',
		});
		const cut = popup.componentInstance as SignatureCut;
		void cut.begin({
			file,
			forLine: this.place() === 'signature' && this.sellerName() ? `For ${this.sellerName()}` : '',
			who: this.who(),
		});
		const result = (await popup.result.catch(() => null)) as SignatureCutResult | null;
		if (!result) return;
		try {
			const saved = await firstValueFrom(
				this.service.saveSignature({
					png: result.png,
					name: this.block().signatoryName ?? '',
					title: this.block().signatoryTitle ?? '',
				}),
			);
			await this.stamp(saved.id);
		} catch (error) {
			this.refused(error);
		}
	}

	/** Use a saved signature: the format points at the same file; the name and designation fill in. */
	async useSaved(): Promise<void> {
		const popup = this.modals.open(SavedSignatures, {
			size: 'lg',
			centered: true,
			scrollable: true,
			ariaLabelledBy: 'saved_signatures_title',
		});
		(popup.componentInstance as SavedSignatures).signatures.set(this.listQuery.data()?.signatures ?? []);
		const picked = (await popup.result.catch(() => null)) as DocumentSignatureView | null;
		if (!picked) return;
		try {
			await this.stamp(picked.id);
			this.changed.emit({ signatoryName: picked.name, signatoryTitle: picked.title });
		} catch (error) {
			this.refused(error);
		}
	}

	/** Remove: off this format only; the saved file stays for the formats and documents that use it. */
	async remove(): Promise<void> {
		try {
			await this.stamp(null);
		} catch (error) {
			this.refused(error);
		}
	}

	private refused(error: unknown): void {
		this.notifier.showError(pageProblem(error, this.transloco, DOCUMENT_FORMATS_PAGES, 'docf_sig_failed'));
	}

	private async stamp(signatureId: string | null): Promise<void> {
		const format = await firstValueFrom(
			this.service.useSignature(this.formatId(), { blockId: this.block().id, signatureId }),
		);
		await this.queryClient.invalidateQueries({ queryKey: DOCUMENT_SIGNATURES_QUERY_KEY });
		this.stamped.emit(format);
	}
}
