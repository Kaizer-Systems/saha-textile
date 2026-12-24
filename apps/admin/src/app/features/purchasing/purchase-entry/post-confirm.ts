import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { billSeenKey } from '@core/purchasing/bill-seen';
import {
	RupeesPipe,
	ShortDatePipe,
	apiProblem,
	purchaseWarningKey,
	requestKey,
} from '@core/purchasing/purchasing-format';
import { PurchasingGateway, type PostPreview } from '@core/purchasing/purchasing.gateway';
import { askBookOn, bookOnOffer } from '@features/accounts/book-on';
import { PluralPipe, translateCount } from '@shared/pipes/language.pipes';

import { warningText } from './entry-lines';
import { linesQuantity } from '../shared/purchasing-labels';

import type { PurchaseEntry } from '@saha-textile/contracts';

/**
 * Post to stock: the confirmation (p09). It states exactly what changes: pieces and SKUs, the
 * number the entry gets, cost added, the due date, the warnings being accepted. One request key
 * per popup, so a second press after a dropped connection never posts twice.
 */
@Component({
	selector: 'app-post-confirm',
	templateUrl: './post-confirm.html',
	imports: [PluralPipe, RupeesPipe, ShortDatePipe, TranslocoModule],
})
export class PostConfirm {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(PurchasingGateway);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);

	readonly entry = signal<PurchaseEntry | null>(null);
	readonly preview = signal<PostPreview | null>(null);
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	private readonly key = requestKey('post');

	/** A refusal in words: the bill already standing as another document, or the message as it came. */
	private problem(error: unknown): string {
		const message = apiProblem(error, this.transloco.translate('purchasing_action_failed'));
		const seen = billSeenKey(message);
		return seen ? this.transloco.translate(seen.key, seen.params) : message;
	}

	readonly intoStock = computed(() => {
		const entry = this.entry();
		if (!entry) return '';
		return linesQuantity(
			entry.lines.map((line) => ({ quantity: line.accepted ?? 0, soldBy: line.soldBy })),
			(key, n) => translateCount(this.transloco, key, n),
			(key, params) => this.transloco.translate(key, params),
			this.transloco.getActiveLang(),
		);
	});
	readonly warningLines = computed(() => {
		const money = (value: number) =>
			new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(
				value,
			);
		const entry = this.entry();
		return (this.preview()?.warnings ?? []).map((warning) => {
			const line = entry?.lines.find((row) => row.lineId === warning.lineId);
			const text = warningText(warning, (key, params) => this.transloco.translate(key, params), money);
			return line ? `${line.sku}: ${text}` : text;
		});
	});

	start(entry: PurchaseEntry, preview: PostPreview): void {
		this.entry.set(entry);
		this.preview.set(preview);
	}

	async post(): Promise<void> {
		const entry = this.entry();
		const preview = this.preview();
		if (!entry || !preview || this.busy()) return;
		this.busy.set(true);
		this.error.set(null);
		const send = (bookOn: string | null) =>
			firstValueFrom(
				this.gateway.post(entry.id, {
					// F-09: the API accepts each warning by code and line, so send the same keys it builds.
					acceptWarningCodes: [...new Set(preview.warnings.map(purchaseWarningKey))],
					requestKey: this.key,
					version: entry.version,
					bookOn,
				}),
			);
		try {
			this.modal.close(await send(null));
		} catch (error) {
			// A-21: the month the goods were received in is shut: "Book it on <day>?" with the first open day. The
			// entry keeps its bill date and its goods-received date; only its entry in the books takes that day.
			const offer = bookOnOffer(error);
			const day = offer ? await askBookOn(this.modals, error) : null;
			if (day) {
				try {
					this.modal.close(await send(day));
					return;
				} catch (again) {
					this.error.set(this.problem(again));
					return;
				}
			}
			this.error.set(offer ? this.transloco.translate(`book_on_declined_${offer.why}`) : this.problem(error));
		} finally {
			this.busy.set(false);
		}
	}
}
