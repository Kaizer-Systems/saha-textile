import { DOCUMENT } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import {
	RupeesPipe,
	ShortDatePipe,
	ShortDateTimePipe,
	StockQuantityPipe,
	openPdf,
} from '@core/purchasing/purchasing-format';
import { STOCK_KEYS, StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { askConfirm, askReason } from '@features/purchasing/shared/popups';
import { ScanPopup } from '@features/purchasing/shared/scan-popup';
import { parseQuantity } from '@features/purchasing/shared/variant-grid';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { PluralPipe, pluralKey } from '@shared/pipes/language.pipes';
import { injectLocationReach } from '@shared/util/location-reach';
import { NarrowScreen } from '@shared/util/narrow-screen';

import { countQuantity } from './count-quantity';
import { askCountYear } from './count-year-popup';
import { injectStockPlaces } from './stock-places';

import type { StockCount, StockCountLine, StockCountPost } from '@saha-textile/contracts';

/** A typed count as stock units (pieces, or tenths of a metre); null when empty or unreadable. */
export function countedUnits(text: string, soldBy: 'piece' | 'metre'): number | null {
	const parsed = parseQuantity(text, soldBy);
	return parsed && 'units' in parsed && parsed.units >= 0 ? parsed.units : null;
}

/** Lines with a typed count that differs from what is saved: what "Save counts" sends. */
export function changedEntries(
	lines: readonly StockCountLine[],
	typed: ReadonlyMap<string, { text: string; note: string }>,
): Array<{ variantId: string; counted: number; note: string | null }> {
	const out: Array<{ variantId: string; counted: number; note: string | null }> = [];
	for (const line of lines) {
		const entry = typed.get(line.variantId);
		if (!entry) continue;
		const units = countedUnits(entry.text, line.soldBy);
		if (units === null) continue;
		const note = entry.note.trim() || null;
		if (units !== line.counted || note !== (line.note ?? null))
			out.push({ variantId: line.variantId, counted: units, note });
	}
	return out;
}

/**
 * One stock count (c03, g02). While counting: a big number box per line on a phone, scan to jump,
 * what is not counted yet; blind counts hide the expected figure. In review: expected = at start −
 * sold during, differences valued at cost, recount sends lines back, posting writes count
 * corrections (or waits for someone with Approve write-offs).
 */
@Component({
	selector: 'app-count-page',
	templateUrl: './count-page.html',
	imports: [
		ActsAtDirective,
		NumberDirective,
		FormsModule,
		PageWrapper,
		PluralPipe,
		RouterModule,
		RupeesPipe,
		ShortDatePipe,
		ShortDateTimePipe,
		StockQuantityPipe,
		TranslocoModule,
	],
})
export class CountPage {
	private readonly route = inject(ActivatedRoute);
	private readonly gateway = inject(StockGateway);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	private readonly auth = inject(AuthStore);
	private readonly document = inject(DOCUMENT);
	/** A tablet or a phone, where the table's rows are cards. */
	protected readonly narrow = inject(NarrowScreen);

	readonly count = signal<StockCount | null>(null);
	/** The stock screens' locations, read without Settings rights (brief "Locations, refunds and money from abroad" §2). */
	private readonly places = injectStockPlaces();
	/** SC1: where the count is taken, named in the header beside its number; a count of every location says so. */
	readonly where = computed(() => {
		const id = this.count()?.locationId ?? null;
		return { every: !id, name: this.places.nameOf(id) };
	});
	private readonly reach = injectLocationReach();
	/**
	 * The locations the count belongs to, for greying its actions: its own, or every open location for a count of
	 * every location (the server judges such a count by all of them, and each step needs Works here at each).
	 */
	readonly countedAt = computed(() => this.count()?.locationId ?? this.reach.everyOpen());
	readonly typed = signal<ReadonlyMap<string, { text: string; note: string }>>(new Map());
	readonly recount = signal<ReadonlySet<string>>(new Set());
	readonly busy = signal(false);
	readonly search = signal('');
	readonly highlighted = signal<string | null>(null);
	readonly canPost = computed(() => this.auth.permissions().includes('stock_count.post'));
	readonly canApprove = computed(() => this.auth.permissions().includes('stock.approve'));
	/** A posted count that changed stock, not reversed yet, seen by the super admin (the API decides again). */
	readonly canReverse = computed(() => {
		const count = this.count();
		return (
			!!count &&
			count.status === 'posted' &&
			!count.reversal &&
			count.totals.differences > 0 &&
			this.auth.administrator() &&
			this.canApprove()
		);
	});

	readonly pending = computed(() => changedEntries(this.count()?.lines ?? [], this.typed()));
	readonly notCounted = computed(() =>
		(this.count()?.lines ?? []).filter((line) => line.counted === null || line.recount),
	);
	readonly differing = computed(() => (this.count()?.lines ?? []).filter((line) => (line.difference ?? 0) !== 0));
	readonly shown = computed(() => {
		const q = this.search().trim().toLowerCase();
		const lines = this.count()?.lines ?? [];
		return q
			? lines.filter((line) => line.sku.toLowerCase().includes(q) || line.title.toLowerCase().includes(q))
			: lines;
	});
	readonly progress = computed(() => {
		const count = this.count();
		return count && count.totals.skus ? Math.round((count.totals.counted / count.totals.skus) * 100) : 0;
	});

	constructor() {
		const id = this.route.snapshot.paramMap.get('id');
		if (id) void this.load(id);
	}

	private async load(id: string): Promise<void> {
		try {
			this.set(await firstValueFrom(this.gateway.count(id)));
		} catch (error) {
			this.notifier.showError(purchaseRefusal(error, this.transloco));
		}
	}

	private set(count: StockCount): void {
		this.count.set(count);
		this.typed.set(
			new Map(
				count.lines.map((line) => [
					line.variantId,
					{
						text:
							line.counted === null
								? ''
								: line.soldBy === 'metre'
									? (line.counted / 10).toFixed(1)
									: String(line.counted),
						note: line.note ?? '',
					},
				]),
			),
		);
		this.recount.set(new Set());
	}

	/** What moved after a line was counted, without its sign: the words say in or out. */
	readonly size = Math.abs;

	/** Short, over or net with pieces and metres kept apart. */
	qty(pieces: number, tenths: number): string {
		return countQuantity(this.transloco, pieces, tenths);
	}

	typedOf(line: StockCountLine): { text: string; note: string } {
		return this.typed().get(line.variantId) ?? { text: '', note: '' };
	}

	type(line: StockCountLine, field: 'text' | 'note', value: string): void {
		this.typed.update((map) => new Map(map).set(line.variantId, { ...this.typedOf(line), [field]: value }));
	}

	step(line: StockCountLine, by: number): void {
		const units = countedUnits(this.typedOf(line).text, line.soldBy) ?? 0;
		const next = Math.max(0, units + by * (line.soldBy === 'metre' ? 10 : 1));
		this.type(line, 'text', line.soldBy === 'metre' ? (next / 10).toFixed(1) : String(next));
	}

	async scan(): Promise<void> {
		const popup = this.modals.open(ScanPopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'scan_popup_title',
		});
		const code = ((await popup.result.catch(() => null)) as string | null)?.trim().toUpperCase();
		if (!code) return;
		const line = (this.count()?.lines ?? []).find((row) => row.sku.toUpperCase() === code);
		if (!line) {
			this.notifier.showError(this.transloco.translate('scan_not_in_count', { code }));
			return;
		}
		this.highlighted.set(line.variantId);
		this.search.set('');
		setTimeout(() =>
			this.document
				.getElementById(`count-line-${line.variantId}`)
				?.scrollIntoView({ behavior: 'smooth', block: 'center' }),
		);
	}

	/** The count as the API answered it, shown, with the lists read again and a word that it is done. */
	private acted(count: StockCount, done: string): void {
		this.set(count);
		void this.queryClient.invalidateQueries({ queryKey: STOCK_KEYS.counts });
		void this.queryClient.invalidateQueries({ queryKey: STOCK_KEYS.stock });
		void this.queryClient.invalidateQueries({ queryKey: STOCK_KEYS.approvals });
		this.notifier.showSuccess(this.transloco.translate(done));
	}

	private async act(run: () => Promise<StockCount>, done: string): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		try {
			this.acted(await run(), done);
		} catch (error) {
			this.notifier.showError(purchaseRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	saveCounts(): Promise<void> {
		const count = this.count();
		const lines = this.pending();
		if (!count || !lines.length) return Promise.resolve();
		return this.act(() => firstValueFrom(this.gateway.enterCounts(count.id, { lines })), 'counts_saved');
	}

	/** The count with every typed figure saved; null when one could not be: it stays typed, and nothing else is done. */
	private async saved(): Promise<StockCount | null> {
		if (this.pending().length) await this.saveCounts();
		return this.pending().length ? null : this.count();
	}

	/**
	 * SB-04: the lines with nothing in the books that nobody counted yet, counted as nought in one step after a question
	 * that says how many. A line with stock in the books still needs its figure.
	 */
	async noneFound(): Promise<void> {
		const count = await this.saved();
		if (!count?.emptyLines) return;
		const sure = await askConfirm(this.modals, {
			icon: 'ri-checkbox-multiple-line',
			title: 'count_none_found_title',
			body: pluralKey(this.transloco, 'count_none_found_body', count.emptyLines),
			params: { count: count.emptyLines },
			yes: 'count_none_found_yes',
		});
		if (sure)
			await this.act(() => firstValueFrom(this.gateway.noneFoundForRest(count.id)), 'count_none_found_saved');
	}

	/**
	 * SB-04: how many items are not counted, and why. A year-end count needs the reason, which the API asks for too; any
	 * other may leave it empty. Null when it was closed.
	 */
	private askUncounted<T>(
		count: StockCount,
		left: number,
		confirm: string,
		act: (reason: string) => Promise<T>,
	): Promise<T | null> {
		const needed = !!count.nearYearEnd?.reasonForUncounted;
		return askReason(this.modals, {
			title: pluralKey(this.transloco, 'count_finish_uncounted_title', left),
			body: pluralKey(this.transloco, 'count_finish_uncounted_body', left),
			params: { count: left },
			warns: true,
			label: 'count_uncounted_why',
			help: needed ? 'count_uncounted_year_end' : 'count_uncounted_kept',
			optional: !needed,
			confirm,
			act,
		}) as Promise<T | null>;
	}

	/** Counting done; with items left uncounted it asks about them first. */
	async finish(): Promise<void> {
		const count = await this.saved();
		if (!count) return;
		const left = this.notCounted().length;
		if (!left) return this.act(() => firstValueFrom(this.gateway.finishCount(count.id)), 'count_sent_to_review');
		const finished = await this.askUncounted(count, left, 'count_finish', (reason) =>
			firstValueFrom(this.gateway.finishCount(count.id, reason ? { reason } : {})),
		);
		if (finished) this.acted(finished, 'count_sent_to_review');
	}

	/** The count sheet on its document format; a blind count prints no expected figures for a counter. */
	async printSheet(id: string): Promise<void> {
		const blob = await firstValueFrom(this.gateway.countSheetPdf(id)).catch(() => null);
		if (blob) openPdf(blob);
		else this.notifier.showError(this.transloco.translate('print_failed'));
	}

	toggleRecount(variantId: string): void {
		this.recount.update((set) => {
			const next = new Set(set);
			if (next.has(variantId)) next.delete(variantId);
			else next.add(variantId);
			return next;
		});
	}

	sendBack(): Promise<void> {
		const count = this.count();
		const ids = this.recount().size ? [...this.recount()] : this.differing().map((line) => line.variantId);
		if (!count || !ids.length) return Promise.resolve();
		return this.act(() => firstValueFrom(this.gateway.recount(count.id, ids)), 'count_sent_back');
	}

	/** Turns every difference the count posted round, with the reason; the count stays, marked reversed. */
	async reverse(): Promise<void> {
		const count = this.count();
		if (!count) return;
		const reversed = (await askReason(this.modals, {
			title: 'sa_reverse_title',
			body: 'count_reverse_body',
			params: { number: count.number },
			label: 'sa_reverse_reason',
			confirm: 'sa_reverse',
			confirmClass: 'btn-danger',
			act: (reason) =>
				firstValueFrom(this.gateway.reverseCount(count.id, reason)).catch((error: unknown) => {
					// The pop-up shows the message as it is: hand it the sentence in Reverse's own words.
					throw { error: { message: purchaseRefusal(error, this.transloco, 'count_problem_') } };
				}),
		})) as StockCount | null;
		if (reversed) this.acted(reversed, 'sa_reversed_done');
	}

	/**
	 * Posts the differences, or sends them for approval. SB-05: those of a count taken after an open year's end go to
	 * that year or to the new one, so it is asked first; any other count is posted at once. A year-end count finished
	 * before the reason for its uncounted items was asked is asked for it here, since the API posts none without it.
	 */
	async post(): Promise<void> {
		const count = this.count();
		if (!count) return;
		const done = this.canApprove() ? 'count_posted' : 'count_waiting_approval';
		const near = count.status === 'review' ? count.nearYearEnd : null;
		const left = count.totals.skus - count.totals.counted;
		let why: StockCountPost = {};
		if (near?.reasonForUncounted && left && !count.uncountedReason) {
			const reason = await this.askUncounted(count, left, 'continue', async (given) => given);
			if (!reason) return;
			why = { reason };
		}
		if (!near || near.days <= 0 || !count.totals.differences)
			return this.act(() => firstValueFrom(this.gateway.postCount(count.id, why)), done);
		const posted = await askCountYear(this.modals, {
			near,
			countedOn: count.startedAt,
			approves: this.canApprove(),
			act: (body) => firstValueFrom(this.gateway.postCount(count.id, { ...why, ...body })),
		});
		if (posted) this.acted(posted, done);
	}
}
