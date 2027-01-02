import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { PAPER_BOOK_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { PAPER_BOOK_KEYS, PaperBooksGateway } from '@core/orders/paper-books.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import type { PaperBookRow } from '@saha-textile/contracts';

/**
 * The paper invoice books, under the number series (date rules, version 2, approved 26 Dec 2026, pictures 1 and 2): each
 * book's leaves, its shop and how many are used, cancelled, missing and not used yet. The Administrator role adds a book
 * and changes it; its numbers stay as they are once a leaf is entered. Everyone else reads.
 */
@Component({
	selector: 'app-paper-books',
	templateUrl: './paper-books.html',
	imports: [TranslocoModule, FormsModule, RouterModule, Select2, NgTemplateOutlet],
})
export class PaperBooks {
	private readonly gateway = inject(PaperBooksGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly query = injectQuery(() => ({
		queryKey: PAPER_BOOK_KEYS.list,
		queryFn: () => firstValueFrom(this.gateway.list()),
	}));
	readonly busy = signal(false);

	/** The book being changed; null while a new one is added. */
	readonly editing = signal<PaperBookRow | null>(null);
	readonly locationId = signal('');
	readonly prefix = signal('');
	readonly first = signal('');
	readonly last = signal('');
	private modal: NgbModalRef | null = null;

	/** The shops the book may belong to: once a leaf is entered, only those with the GSTIN printed on it. */
	private readonly shops = computed(() => {
		const book = this.editing();
		return (this.query.data()?.shops ?? []).filter((shop) => !book?.started || shop.gstin === book.gstin);
	});
	readonly shopData = computed(() => this.shops().map((shop) => ({ value: shop.locationId, label: shop.name })));
	readonly gstin = computed(() => this.shops().find((shop) => shop.locationId === this.locationId())?.gstin ?? null);
	/** The first and the last number as they will be printed; null until all three boxes are filled. */
	readonly numbers = computed(() => {
		const [prefix, first, last] = [this.prefix(), this.first(), this.last()].map((text) => text.trim());
		return prefix && first && last
			? { first: `${prefix.toUpperCase()}${first}`, last: `${prefix.toUpperCase()}${last}` }
			: null;
	});

	open(template: TemplateRef<unknown>, book: PaperBookRow | null): void {
		this.editing.set(book);
		this.locationId.set(book?.locationId ?? this.shops()[0]?.locationId ?? '');
		this.prefix.set(book?.prefix ?? '');
		this.first.set(book?.first ?? '');
		this.last.set(book?.last ?? '');
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	pickShop(event: Pick<Select2UpdateEvent, 'value'>): void {
		this.locationId.set(String(event.value ?? ''));
	}

	async save(): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		const book = this.editing();
		try {
			await firstValueFrom(
				this.gateway.save(book?.id ?? null, {
					locationId: this.locationId(),
					prefix: this.prefix(),
					first: this.first(),
					last: this.last(),
					revision: book?.revision ?? null,
				}),
			);
			this.notifier.showSuccess(this.transloco.translate('pbk_saved'));
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(pageProblem(error, this.transloco, PAPER_BOOK_PAGES));
		} finally {
			this.busy.set(false);
			// Also after a refusal: someone else may have changed the book, or entered its first leaf.
			await this.queryClient.invalidateQueries({ queryKey: PAPER_BOOK_KEYS.list });
		}
	}
}
