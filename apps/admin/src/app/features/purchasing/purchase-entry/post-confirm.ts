import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { RupeesPipe, ShortDatePipe, purchaseWarningKey, requestKey } from '@core/purchasing/purchasing-format';
import { PurchasingGateway, type PostPreview } from '@core/purchasing/purchasing.gateway';
import { askBookOn, bookOnOffer } from '@features/accounts/book-on';
import { PluralPipe, translateCount } from '@shared/pipes/language.pipes';

import { warningText } from './entry-lines';
import { linesQuantity } from '../shared/purchasing-labels';

import type { PurchaseCountMet, PurchaseEntry } from '@saha-textile/contracts';

type SoldBy = PurchaseCountMet['soldBy'];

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

	private readonly counted = signal<boolean | null>(null);

	/** The bill's good units, line by line. */
	private readonly good = computed(() =>
		(this.entry()?.lines ?? []).map((line) => ({
			variantId: line.variantId,
			quantity: line.accepted ?? 0,
			soldBy: line.soldBy,
		})),
	);
	readonly intoStock = computed(() => (this.good().length ? this.words(this.good()) : ''));
	private readonly met = computed(() => this.preview()?.counts ?? []);

	/** What a stock count had of these goods already, so the bill doesn't bring it in again; null with nothing. */
	readonly already = computed(() => {
		const taken = this.met().filter((met) => met.takes);
		return taken.length ? this.words(taken.map(({ takes, soldBy }) => ({ quantity: takes, soldBy }))) : null;
	});
	/** What comes into stock now, and on how many SKUs; null when a stock count had all of it. */
	readonly goesUp = computed(() => {
		const up = new Map<string, { quantity: number; soldBy: SoldBy }>();
		const taken = this.met().map(({ variantId, takes, soldBy }) => ({ variantId, quantity: -takes, soldBy }));
		for (const { variantId, quantity, soldBy } of [...this.good(), ...taken])
			up.set(variantId, { quantity: (up.get(variantId)?.quantity ?? 0) + quantity, soldBy });
		const items = [...up.values()];
		const skus = items.filter((item) => item.quantity > 0).length;
		return skus || !this.already() ? { skus, what: this.words(items) } : null;
	});
	/** The stock counts these goods met: what each found over, and what of the bill it had or didn't see. */
	readonly counts = computed(() => {
		const counts = new Map<string, { number: string; day: string; met: PurchaseCountMet[] }>();
		for (const row of this.met()) {
			const key = `${row.number}|${row.day}`;
			const count = counts.get(key) ?? { number: row.number, day: row.day, met: [] };
			count.met.push(row);
			counts.set(key, count);
		}
		return [...counts.values()].map(({ number, day, met }) => {
			const of = (what: 'found' | 'takes' | 'unseen') =>
				met.filter((row) => row[what]).map((row) => ({ quantity: row[what], soldBy: row.soldBy }));
			const found = of('found');
			const pieces = found.every((row) => row.soldBy === 'piece');
			return {
				number,
				day,
				said: !found.length ? 'pc_count_none' : pieces ? 'pc_count_found' : 'pc_count_found_qty',
				found: found.reduce((sum, row) => sum + row.quantity, 0),
				over: this.words(found),
				taken: of('takes').length ? this.words(of('takes')) : null,
				unseen: of('unseen').length ? this.words(of('unseen')) : null,
				skus: met
					.filter((row) => row.unseen)
					.map((row) => row.sku)
					.join(', '),
			};
		});
	});
	/** The counts' gain on what they had, turned back; nothing for a reader who doesn't see cost. */
	readonly gainBack = computed(() => this.met().reduce((sum, met) => sum + (met.gainINR ?? 0), 0));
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

	/** `counted`: what the person answered for goods that came on the day of a stock count, if they were asked. */
	start(entry: PurchaseEntry, preview: PostPreview, counted: boolean | null = null): void {
		this.entry.set(entry);
		this.preview.set(preview);
		this.counted.set(counted);
	}

	private words(lines: ReadonlyArray<{ quantity: number; soldBy: SoldBy }>): string {
		return linesQuantity(
			lines,
			(key, n) => translateCount(this.transloco, key, n),
			(key, params) => this.transloco.translate(key, params),
			this.transloco.getActiveLang(),
		);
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
					counted: this.counted(),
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
					this.error.set(purchaseRefusal(again, this.transloco));
					return;
				}
			}
			this.error.set(
				offer
					? this.transloco.translate(`book_on_declined_${offer.why}`)
					: purchaseRefusal(error, this.transloco),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
