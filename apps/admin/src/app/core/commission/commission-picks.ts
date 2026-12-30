import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

import { type Select2Option } from 'ng-select2-component';
import { Subject, catchError, debounceTime, of, switchMap } from 'rxjs';

import { PickNames, type PickRow } from '@core/picks/pick-names';
import { AuthStore } from '@core/state/auth.store';

import type { CommissionConditionGroup, CommissionNode, CommissionRuleSetBody } from '@saha-textile/contracts';

/** What a commission rule's condition picks by search: a product, or a sale event. */
export type CommissionPickKind = 'product' | 'saleEvent';

/** The condition field each kind is the value of. */
const FIELD_OF: Readonly<Record<CommissionPickKind, string>> = {
	product: 'line.product',
	saleEvent: 'line.saleEvent',
};
const KINDS: readonly CommissionPickKind[] = ['product', 'saleEvent'];
/** How many a search lists, as the admin's other product pickers do. */
const FOUND = 15;

/** Every product and sale event the conditions of a rule set's blocks name, each once. */
export function commissionPicksIn(body: CommissionRuleSetBody): Record<CommissionPickKind, string[]> {
	const out: Record<CommissionPickKind, Set<string>> = { product: new Set(), saleEvent: new Set() };
	const group = (when: CommissionConditionGroup): void => {
		for (const item of when.items) {
			if (item.kind === 'group') {
				group(item);
				continue;
			}
			const kind = KINDS.find((k) => FIELD_OF[k] === item.field);
			if (!kind) continue;
			const values = Array.isArray(item.value) ? item.value : [item.value];
			for (const value of values) if (typeof value === 'string' && value) out[kind].add(value);
		}
	};
	const node = (n: CommissionNode | null): void => {
		if (!n || n.kind === 'result') return;
		if (n.kind === 'if') {
			group(n.when);
			node(n.then);
		} else for (const band of n.bands) node(band.then);
		node(n.otherwise);
	};
	for (const step of body.steps) node(step.node);
	return { product: [...out.product], saleEvent: [...out.saleEvent] };
}

/**
 * The products and sale events a commission rule's conditions pick from (Salesman and commission brief, picture c2:
 * "Product", "Sale event"). Nobody types an id: each is the theme dropdown with its search box asking the server, by
 * the calls the admin's other product and sale pickers use (the product list by name or SKU, the events list of
 * sales by name). What a rule set already names stays in the list under its own name, read once from the same
 * two lists by its ids (`PickNames`, which the page provides too); one that is gone, or whose name could not be read,
 * says so in words, never as an id. The two lists open for whoever may write commission rules; a reader who may do
 * neither is given no list, and the value box stays a typed one.
 * One of these belongs to one builder page (the page provides it).
 */
@Injectable()
export class CommissionPicks {
	private readonly names = inject(PickNames);
	private readonly auth = inject(AuthStore);

	private readonly may: Record<CommissionPickKind, () => boolean> = {
		// Each list opens for its own See, and for whoever may write commission rules (Edit payroll or Pay payroll),
		// exactly as the two list routes ask on the server.
		product: () => this.holdsAny('product.index', 'payroll.edit', 'payroll.post'),
		saleEvent: () => this.holdsAny('event.index', 'payroll.edit', 'payroll.post'),
	};
	private holdsAny(...codes: string[]): boolean {
		const held = this.auth.permissions();
		return codes.some((code) => held.includes(code));
	}

	private readonly found: Record<CommissionPickKind, ReturnType<typeof signal<readonly PickRow[]>>> = {
		product: signal<readonly PickRow[]>([]),
		saleEvent: signal<readonly PickRow[]>([]),
	};
	private readonly chosen = signal<Record<CommissionPickKind, string[]>>({ product: [], saleEvent: [] });
	private readonly asks: Record<CommissionPickKind, Subject<string>> = {
		product: new Subject<string>(),
		saleEvent: new Subject<string>(),
	};
	/** The list a dropdown is handed: what the search found, with everything the rule set names kept in it. */
	private readonly lists: Record<CommissionPickKind, () => Select2Option[] | null> = {
		product: computed(() => this.listOf('product')),
		saleEvent: computed(() => this.listOf('saleEvent')),
	};

	constructor() {
		const destroy = inject(DestroyRef);
		for (const kind of KINDS) {
			const sub = this.asks[kind]
				.pipe(
					debounceTime(250),
					switchMap((text) => this.names.search(kind, text, FOUND).pipe(catchError(() => of([])))),
				)
				.subscribe((rows) => this.found[kind].set(rows));
			destroy.onDestroy(() => sub.unsubscribe());
			// The first few, so an opened dropdown is not empty before anything is typed.
			if (this.may[kind]()) this.asks[kind].next('');
		}
	}

	private listOf(kind: CommissionPickKind): Select2Option[] | null {
		if (!this.may[kind]()) return null;
		const rows = this.found[kind]();
		const seen = new Set(rows.map((row) => row.id));
		const kept = this.chosen()[kind].filter((id) => !seen.has(id));
		return [...kept, ...rows.map((row) => row.id)].map((id) => ({ value: id, label: this.names.nameOf(kind, id) }));
	}

	/** Whether a condition field's value is picked here, and which kind it is. */
	kindOf(field: string | null): CommissionPickKind | null {
		return KINDS.find((kind) => FIELD_OF[kind] === field) ?? null;
	}

	/** The dropdown's list; null for a reader who may not read these, whose value box stays typed. */
	options(kind: CommissionPickKind): Select2Option[] | null {
		return this.lists[kind]();
	}

	/** The dropdown's search box changed. */
	ask(kind: CommissionPickKind, text: string): void {
		if (this.may[kind]()) this.asks[kind].next(text);
	}

	/**
	 * What a product or sale event the rule set names is called: its name, or in words that it is gone, that its name
	 * could not be read, or that it is being read.
	 */
	nameOf(id: string): string {
		return this.names.nameOf(this.chosen().saleEvent.includes(id) ? 'saleEvent' : 'product', id);
	}

	/** What the rule set's blocks name now: kept in the lists, and each one's name read once. */
	follow(body: CommissionRuleSetBody): void {
		const chosen = commissionPicksIn(body);
		// The same picks as before keep the same lists, so an edit elsewhere in the blocks redraws no dropdown.
		const before = this.chosen();
		if (KINDS.some((kind) => chosen[kind].join('\n') !== before[kind].join('\n'))) this.chosen.set(chosen);
		for (const kind of KINDS) {
			if (this.may[kind]()) this.names.need(kind, chosen[kind]);
			else this.names.leaveNameless(kind, chosen[kind], 'unread');
		}
	}
}
