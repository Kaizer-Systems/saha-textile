import { isPlatformBrowser } from '@angular/common';
import {
	Component,
	DestroyRef,
	PLATFORM_ID,
	computed,
	effect,
	forwardRef,
	inject,
	input,
	model,
	signal,
	untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { type ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { Select2, type Select2Option } from 'ng-select2-component';
import { Subject, catchError, debounceTime, of, switchMap } from 'rxjs';

import { type PickKind, PickNames, type PickRow } from '@core/picks/pick-names';
import { picksAfter, samePicks } from '@core/picks/picks-after';

/** How long typing rests before the list is searched. */
const SEARCH_PAUSE_MS = 250;
/** What stands for a product without a photo. */
const NO_PICTURE = 'assets/images/product.png';

/**
 * The box that picks products, customers or businesses by search, the same in every form that keeps their ids. A form
 * control's value, or `[chosen]` with `(chosenChange)`: the ids, in the order they were picked.
 *
 * **What was saved stays.** The list is the first few or what a search found, always with everything chosen in it under
 * its own name (`PickNames`, which the page provides), so nothing that was picked is ever missing from the picker: out
 * of stock, live already, hidden, deleted, or not among what a search finds. Only a press takes a pick out; the box
 * reports nothing by itself. When a name could not be read, its chip says so and the box is closed until the page is
 * opened again; the ids stay in the form as they were.
 */
@Component({
	selector: 'app-pick-box',
	templateUrl: './pick-box.html',
	imports: [Select2, TranslocoModule],
	host: { class: 'd-block' },
	providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PickBox), multi: true }],
})
export class PickBox implements ControlValueAccessor {
	private readonly names = inject(PickNames);
	readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

	readonly boxId = input.required<string>();
	readonly kind = input<PickKind>('product');
	readonly chosen = model<readonly string[]>([]);
	/** Which of the found ones can be picked here. What is chosen stays, whatever this says. */
	readonly offers = input<(row: PickRow) => boolean>(() => true);
	/** How many are listed. */
	readonly shows = input(15);
	/** Whether a product's name comes with its SKU. */
	readonly codes = input(true);
	/** Photos beside the names: nowhere, in the list alone, or on the chips too. */
	readonly pictures = input<'none' | 'list' | 'all'>('none');
	readonly placeholder = input('select_product');
	/** The words when nothing is found. */
	readonly nothing = input('no_data_found');
	readonly locked = input(false);

	private readonly shut = signal(false);
	private readonly found = signal<readonly PickRow[]>([]);
	private readonly asks = new Subject<string>();

	/** What the search found, after whatever is chosen and not among it. */
	readonly options = computed<Select2Option[]>(() => {
		const kind = this.kind();
		const offers = this.offers();
		const rows = this.found().filter(offers);
		const seen = new Set(rows.map((row) => row.id));
		return [...this.chosen().filter((id) => !seen.has(id)), ...rows.map((row) => row.id)].map((id) => {
			const name = this.names.nameOf(kind, id, !this.codes());
			const product = this.names.rowOf(kind, id)?.product;
			return {
				value: id,
				label: name,
				data: { name, image: product ? (product.thumbnailUrl ?? NO_PICTURE) : null },
			};
		});
	});
	readonly value = computed(() => [...this.chosen()], { equal: samePicks });
	readonly closed = computed(() => this.locked() || this.shut() || this.names.anyUnread(this.kind(), this.chosen()));

	constructor() {
		this.asks
			.pipe(
				debounceTime(SEARCH_PAUSE_MS),
				switchMap((text) =>
					this.names.search(this.kind(), text, this.shows()).pipe(catchError(() => of<PickRow[]>([]))),
				),
				takeUntilDestroyed(inject(DestroyRef)),
			)
			.subscribe((rows) => this.found.set(rows));
		effect(() => this.names.need(this.kind(), this.chosen()));
		// The first few, so an opened list is not empty before anything is typed; of the other kind once that is asked for.
		effect(() => {
			this.kind();
			untracked(() => {
				this.found.set([]);
				this.ask('');
			});
		});
	}

	ask(text: string): void {
		if (this.isBrowser) this.asks.next(text);
	}

	/** The picker reports what it holds: only what a person added or took out changes the picks. */
	pick(reported: unknown): void {
		const listed = this.options().map((option) => String(option.value));
		const after = picksAfter(this.chosen(), listed, reported);
		if (samePicks(after, this.chosen())) return;
		this.chosen.set(after);
		this.tell(after);
	}

	// ── In a reactive form ────────────────────────────────────────────────────

	private tell: (ids: string[]) => void = () => undefined;

	writeValue(value: unknown): void {
		this.chosen.set((Array.isArray(value) ? value : []).map(String).filter(Boolean));
	}

	registerOnChange(tell: (ids: string[]) => void): void {
		this.tell = tell;
	}

	registerOnTouched(): void {
		// A picker is never "touched and left empty": no form asks for that.
	}

	setDisabledState(shut: boolean): void {
		this.shut.set(shut);
	}
}
