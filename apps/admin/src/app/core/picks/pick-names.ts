import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { LIST_IDS_MAX } from '@saha-textile/contracts/values';
import { type Observable, catchError, map, of, shareReplay, tap, throwError } from 'rxjs';

import { runtimeConfig } from '@core/config/runtime-config';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';

import type {
	AdminProductList,
	AdminProductRow,
	AdminShopEventListResponse,
	BusinessBuyerOption,
	BuyerName,
	CustomerBuyerOption,
} from '@saha-textile/contracts';

/** What a form picks by search and keeps by its id. */
export type PickKind = 'product' | 'saleEvent' | 'customer' | 'business';

/** One that was found: its id, what it is called, and a product's own row for the lists that offer only some. */
export interface PickRow {
	readonly id: string;
	readonly name: string;
	/** A product's SKU, for the lists that show it beside the name. */
	readonly code: string | null;
	readonly product: AdminProductRow | null;
}

/** Where one kind is read, by its ids and by a search. The read by ids asks for the right the search asks for. */
interface PickSource {
	readonly path: string;
	/** What stands for one that was deleted since it was picked, or a buyer who can't order any more. */
	readonly gone: string;
	readonly search: (text: string, size: number) => Record<string, string | number>;
	readonly rows: (answer: unknown) => PickRow[];
	/**
	 * The buyers' lists find by what is typed, so nothing is listed before that; by ids they answer every one of them at
	 * once with its name alone. The other lists answer a page of whole rows.
	 */
	readonly buyers?: true;
}

const row = (id: string, name: string, code: string | null = null, product: AdminProductRow | null = null) => ({
	id,
	name,
	code,
	product,
});
/** The most a buyers' search lists. */
const BUYERS_FOUND = 25;

const SOURCES: Readonly<Record<PickKind, PickSource>> = {
	product: {
		path: 'catalog/products',
		gone: 'scm_pick_gone_product',
		search: (search, pageSize) => ({ search, pageSize }),
		rows: (answer) => (answer as AdminProductList).items.map((item) => row(item.id, item.title, item.sku, item)),
	},
	saleEvent: {
		path: 'events',
		gone: 'scm_pick_gone_sale_event',
		search: (search, pageSize) => ({ type: 'sale', search, pageSize }),
		rows: (answer) => (answer as AdminShopEventListResponse).items.map((event) => row(event.id, event.name)),
	},
	customer: {
		path: 'orders/customers',
		gone: 'pick_gone_customer',
		search: (q, limit) => ({ q, limit: Math.min(limit, BUYERS_FOUND) }),
		rows: (answer) => (answer as CustomerBuyerOption[]).map((buyer) => row(buyer.id, buyer.name)),
		buyers: true,
	},
	business: {
		path: 'businesses/buyers',
		gone: 'pick_gone_business',
		search: (q, limit) => ({ q, limit: Math.min(limit, BUYERS_FOUND) }),
		rows: (answer) =>
			(answer as BusinessBuyerOption[]).map((buyer) => row(buyer.id, buyer.tradeName || buyer.legalName)),
		buyers: true,
	},
};

const keyOf = (kind: PickKind, id: string): string => `${kind} ${id}`;

/**
 * What a form's saved picks are called. A form stores ids; a list shows only its first page or what a search found, so
 * a name taken from there is missing for whatever stands further down, and a picker that has no entry for a saved id
 * drops it at the next pick. Here every saved id is known: those no search has shown yet are read together, once, by
 * their ids, and one that is gone, or whose name could not be read, says so in words, never as an id.
 *
 * One of these belongs to one page (the page provides it), so a name is as fresh as the page. A name is only shown
 * here: what is saved is the id.
 */
@Injectable()
export class PickNames {
	private readonly http = inject(HttpClient);
	private readonly transloco = inject(TranslocoService);

	private readonly known = signal<ReadonlyMap<string, PickRow>>(new Map());
	/** Why an id has no name to show: it is gone, or it could not be read. */
	private readonly nameless = signal<ReadonlyMap<string, 'gone' | 'unread'>>(new Map());
	/** Ids asked for already, so each is read once. */
	private readonly asked = new Set<string>();
	/** Ids asked for in this same moment, by every box of the page, read together. */
	private readonly waiting = new Map<PickKind, string[]>();
	/** The lists before anything is typed, one for all the boxes of a page that show the same. */
	private readonly first = new Map<string, Observable<PickRow[]>>();

	/** What a search finds, the first few before anything is typed. A search that is refused says so as every read does. */
	search(kind: PickKind, text: string, size: number): Observable<PickRow[]> {
		const source = SOURCES[kind];
		const typed = text.trim();
		if (!typed && source.buyers) return of([]);
		const key = `${kind} ${size}`;
		const kept = typed ? undefined : this.first.get(key);
		if (kept) return kept;
		const found = this.http
			.get<unknown>(`${runtimeConfig.apiUrl}/admin/${source.path}`, { params: source.search(typed, size) })
			.pipe(
				map(source.rows),
				tap((rows) => this.learn(kind, rows)),
			);
		if (typed) return found;
		const shared = found.pipe(
			catchError((error: unknown) => {
				this.first.delete(key);
				return throwError(() => error);
			}),
			shareReplay({ bufferSize: 1, refCount: false }),
		);
		this.first.set(key, shared);
		return shared;
	}

	/** These are saved picks: the names not known yet are read, together with what other boxes ask for now. */
	need(kind: PickKind, ids: readonly string[]): void {
		const unknown = ids.filter((id) => {
			const key = keyOf(kind, id);
			return !this.known().has(key) && !this.asked.has(key) && !!this.asked.add(key);
		});
		if (!unknown.length) return;
		if (!this.waiting.size) queueMicrotask(() => this.readWaiting());
		this.waiting.set(kind, [...(this.waiting.get(kind) ?? []), ...unknown]);
	}

	private readWaiting(): void {
		const waiting = [...this.waiting];
		this.waiting.clear();
		for (const [kind, ids] of waiting)
			for (let at = 0; at < ids.length; at += LIST_IDS_MAX) this.read(kind, ids.slice(at, at + LIST_IDS_MAX));
	}

	private read(kind: PickKind, ids: readonly string[]): void {
		const source = SOURCES[kind];
		this.http
			.get<unknown>(`${runtimeConfig.apiUrl}/admin/${source.path}`, {
				...PAGE_EXPLAINS_ERRORS,
				params: { ids: ids.join(','), ...(source.buyers ? {} : { pageSize: LIST_IDS_MAX }) },
			})
			.pipe(
				map((answer) =>
					source.buyers ? (answer as BuyerName[]).map(({ id, name }) => row(id, name)) : source.rows(answer),
				),
				catchError(() => of(null)),
			)
			.subscribe((rows) => {
				if (!rows) return this.leaveNameless(kind, ids, 'unread');
				this.learn(kind, rows);
				const there = new Set(rows.map((one) => one.id));
				this.leaveNameless(
					kind,
					ids.filter((id) => !there.has(id)),
					'gone',
				);
			});
	}

	private learn(kind: PickKind, rows: readonly PickRow[]): void {
		this.known.update((known) => new Map([...known, ...rows.map((one) => [keyOf(kind, one.id), one] as const)]));
	}

	/** These ids have no name to show, and why. */
	leaveNameless(kind: PickKind, ids: readonly string[], why: 'gone' | 'unread'): void {
		for (const id of ids) this.asked.add(keyOf(kind, id));
		if (ids.length)
			this.nameless.update((map) => new Map([...map, ...ids.map((id) => [keyOf(kind, id), why] as const)]));
	}

	/** The row of one that was found or read. */
	rowOf(kind: PickKind, id: string): PickRow | null {
		return this.known().get(keyOf(kind, id)) ?? null;
	}

	/** Its name (a product's with its SKU, unless `bare`), or in words that it is gone, not read, or being read. */
	nameOf(kind: PickKind, id: string, bare = false): string {
		const found = this.rowOf(kind, id);
		if (found) return found.code && !bare ? `${found.name} · ${found.code}` : found.name;
		const why = this.nameless().get(keyOf(kind, id));
		return this.transloco.translate(
			why === 'gone' ? SOURCES[kind].gone : why === 'unread' ? 'scm_pick_name_unread' : 'loading',
		);
	}

	/** Whether the name of any of these could not be read. */
	anyUnread(kind: PickKind, ids: readonly string[]): boolean {
		return ids.some((id) => !this.rowOf(kind, id) && this.nameless().get(keyOf(kind, id)) === 'unread');
	}
}
