import { computed, effect, inject, signal } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { counterProblem } from '@core/counter/counter-refusal';
import { COUNTER_KEYS, CounterGateway } from '@core/counter/counter.gateway';
import { PAPER_BOOK_KEYS, PaperBooksGateway } from '@core/orders/paper-books.gateway';

import { rupeesTyped } from './counter-payment';

import type { CounterPaperLeaf, CounterQuoteWrite } from '@saha-textile/contracts';

/** How long the typing rests before the server is asked: a number half typed is another leaf. */
const REST_MS = 400;

/** What is typed of the leaf so far. */
interface Typed {
	/** Once its book, number and day are all there. */
	leaf: CounterPaperLeaf | null;
	/** What the leaf says for a whole line, by the line's key. */
	prices: Readonly<Record<string, number>>;
}
const equal = (a: Typed, b: Typed) => JSON.stringify(a) === JSON.stringify(b);

/**
 * "From a paper book" at the counter (date rules, version 2, picture 3, approved 26 Dec 2026): a sale written by hand
 * while the system was down. The leaf's number and day are the invoice's own, and its prices stand in place of today's.
 * The server says whether the leaf may be entered and where it goes. `CounterDesk` holds one, tells it the counter's
 * shop and whether counter mode is on, and prices, sells and is paid as for any bill.
 */
export class CounterLeaf {
	private readonly booksGateway = inject(PaperBooksGateway);
	private readonly gateway = inject(CounterGateway);
	private readonly transloco = inject(TranslocoService);

	/** The switch as the person left it. */
	readonly wanted = signal(false);
	readonly bookId = signal<string | null>(null);
	/** As typed, with or without its zeros. */
	readonly leaf = signal('');
	readonly day = signal('');
	/** The day's box takes the day; where it doesn't, the box itself says why. */
	readonly dayStands = signal(false);
	readonly prices = signal<Readonly<Record<string, string>>>({});

	constructor(
		private readonly shop: () => string | null,
		private readonly counterOn: () => boolean,
	) {
		effect((onCleanup) => {
			const typed = this.typed();
			const timer = setTimeout(() => this.sent.set(typed), REST_MS);
			onCleanup(() => clearTimeout(timer));
		});
	}

	private readonly list = injectQuery(() => ({
		queryKey: PAPER_BOOK_KEYS.list,
		queryFn: () => firstValueFrom(this.booksGateway.list()),
		enabled: this.counterOn(),
	}));
	/** The shop of the book chosen: a link to a missing leaf opens the counter there. */
	readonly bookShop = computed(
		() => this.list.data()?.books.find((book) => book.id === this.bookId())?.locationId ?? null,
	);
	/** This shop's books. Without one there is nothing to enter, so the switch isn't offered. */
	readonly books = computed(() => (this.list.data()?.books ?? []).filter((book) => book.locationId === this.shop()));
	readonly on = computed(() => this.wanted() && this.counterOn() && this.books().length > 0);
	/** The book chosen, else the shop's only one. */
	readonly book = computed(() => {
		const books = this.books();
		return books.find((book) => book.id === this.bookId()) ?? (books.length === 1 ? books[0] : undefined);
	});
	/** The invoice's number as the book prints it; empty until a leaf is typed. */
	readonly number = computed(() => {
		const [book, leaf] = [this.book(), this.leaf()];
		return book && leaf ? `${book.prefix}${String(Number(leaf)).padStart(book.first.length, '0')}` : '';
	});

	private readonly typed = computed<Typed>(
		() => {
			const [book, leaf, day] = [this.book(), this.leaf(), this.day()];
			const prices = Object.entries(this.prices()).flatMap(([key, text]) => {
				const amount = text.trim() ? rupeesTyped(text) : null;
				return amount === null ? [] : [[key, amount] as const];
			});
			return {
				leaf: this.on() && book && leaf && day && this.dayStands() ? { bookId: book.id, leaf, day } : null,
				prices: Object.fromEntries(prices),
			};
		},
		{ equal },
	);
	/** The same once the typing rested: what the server is asked about. */
	private readonly sent = signal<Typed>({ leaf: null, prices: {} }, { equal });

	private readonly asked = computed<CounterQuoteWrite | null>(() => {
		const [locationId, { leaf }] = [this.shop(), this.sent()];
		return locationId && leaf ? { locationId, lines: [], paper: leaf } : null;
	});
	/** Whether the leaf may be entered, asked by itself: a refused one leaves the bill's lines priced as they were. */
	private readonly answer = injectQuery(() => ({
		queryKey: COUNTER_KEYS.quote(this.asked()),
		queryFn: () => firstValueFrom(this.gateway.leaf(this.asked() as CounterQuoteWrite)),
		enabled: !!this.asked(),
		retry: false,
	}));
	/** Why the leaf can't be entered, in words; null while it can, or isn't known yet. */
	readonly problem = computed(() => {
		const error = this.asked() && this.answer.error();
		return error ? counterProblem(error, (key, params) => this.transloco.translate(key, params)) : null;
	});
	/** Where the server says the leaf goes, before any item is on the bill. */
	readonly plan = computed(() => (this.asked() && this.answer.data()?.paper) || null);
	/** The leaf the server took, for the bill's quote and its sale. */
	readonly taken = computed(() => (this.plan() ? this.sent().leaf : null));
	/** Nothing typed is still on its way to the server. */
	readonly settled = computed(() => equal(this.typed(), this.sent()));

	/** The line's price as the server is asked with it; undefined until one is typed, and for any other sale. */
	priceOf(key: string): number | undefined {
		return this.on() ? this.sent().prices[key] : undefined;
	}

	setPrice(key: string, text: string): void {
		this.prices.update((prices) => ({ ...prices, [key]: text }));
	}

	/** "Enter this leaf" on the book's own page. */
	open(bookId: string, leaf: string): void {
		this.wanted.set(true);
		this.bookId.set(bookId);
		this.leaf.set(leaf);
	}

	/** Entered: the next leaf is mostly of the same book, and always has a number, a day and prices of its own. */
	next(): void {
		this.leaf.set('');
		this.day.set('');
		this.prices.set({});
		// Not after the typing's rest: the server would be asked about the leaf it has just taken.
		this.sent.set(this.typed());
	}
}
