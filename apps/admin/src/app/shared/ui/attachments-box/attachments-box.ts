import { Component, inject, input, output } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';

import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';

import type { AttachmentLink, VoucherAttachment } from '@saha-textile/contracts';

/**
 * A document's files as its own record keeps them, each with its link once the links are read. The links alone are no
 * list to save from: on their way, or unread, they would drop every file the document has.
 */
export const filesOf = (
	kept: readonly VoucherAttachment[] | undefined,
	links: readonly AttachmentLink[] | undefined,
): AttachmentLink[] =>
	(kept ?? []).map((file) => links?.find((link) => link.assetId === file.assetId) ?? { ...file, url: null });

/**
 * Brief 26 revision 10, H6: the files kept with a document (an expense bill, a self-invoice), promoted from the journal
 * voucher form's attachment box and the voucher view's links (DEC-UI-REUSE): each file opens in a new tab, × takes it
 * off, and "Add a file" picks from the media library or this computer (up to 20). Never printed.
 */
@Component({
	selector: 'app-attachments-box',
	imports: [TranslocoModule],
	template: `
		<span class="form-label-title d-block">{{ 'accounts_attach' | transloco }}</span>
		@for (file of files(); track file.assetId) {
			<div class="d-flex align-items-center small gap-2">
				<i class="ri-attachment-2"></i>
				@if (file.url) {
					<a
						class="text-truncate"
						target="_blank"
						rel="noopener"
						[href]="file.url"
					>
						{{ file.name }}
					</a>
				} @else {
					<span class="text-truncate">{{ file.name }}</span>
				}
				@if (!readOnly()) {
					<a
						href="javascript:void(0)"
						[title]="'accounts_remove_attachment' | transloco"
						(click)="remove(file.assetId)"
					>
						<i class="ri-close-line"></i>
					</a>
				}
			</div>
		} @empty {
			<p class="small text-muted mb-1">{{ 'attachments_none' | transloco }}</p>
		}
		@if (!readOnly() && files().length < 20) {
			<a
				href="javascript:void(0)"
				class="text-decoration-underline small"
				[id]="idPrefix() + '_attach'"
				(click)="add()"
			>
				<i class="ri-attachment-2"></i>
				{{ 'accounts_add_file' | transloco }}
			</a>
		}
	`,
})
export class AttachmentsBox {
	private readonly modals = inject(NgbModal);

	readonly files = input<readonly AttachmentLink[]>([]);
	readonly readOnly = input(false);
	readonly idPrefix = input('doc');
	/** The whole new list, for the page to save. */
	readonly changed = output<VoucherAttachment[]>();

	private kept(): VoucherAttachment[] {
		return this.files().map(({ assetId, name }) => ({ assetId, name }));
	}

	/** Files from the media library or this computer, several allowed, none twice. */
	async add(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'accounts_attach_files',
			accept: 'any',
			max: 20,
			already: this.files().length,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (!picked?.length) return;
		const list = this.kept();
		this.changed.emit([
			...list,
			...picked
				.filter((p) => !list.some((a) => a.assetId === p.assetId))
				.map((p) => ({ assetId: p.assetId, name: p.name })),
		]);
	}

	remove(assetId: string): void {
		this.changed.emit(this.kept().filter((a) => a.assetId !== assetId));
	}
}
