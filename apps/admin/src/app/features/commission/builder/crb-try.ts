import { Component, DestroyRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { Select2, type Select2Option } from 'ng-select2-component';
import { Subject, catchError, debounceTime, of, switchMap } from 'rxjs';

import { CommissionGateway, commissionProblemKey } from '@core/commission/commission.gateway';
import { ruleRupees } from '@core/commission/plain-words';
import { shortDate } from '@core/purchasing/purchasing-format';
import { blockId } from '@core/shipping/blocks';
import { ShippingGateway } from '@core/shipping/shipping.gateway';
import { AuthStore } from '@core/state/auth.store';
import { CounterSoldBy } from '@features/order/create-order/counter-sold-by';
import { commissionMoney } from '@features/payroll/commission-page';
import { monthLabel } from '@features/payroll/payroll-format';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import type {
	AdminProductRow,
	CommissionRuleSetBody,
	CommissionTestSale,
	CommissionTryLine,
	CommissionTryRequest,
	CommissionTryResult,
	CounterSalesman,
} from '@saha-textile/contracts';

interface TryLine {
	productId: string;
	title: string;
	quantity: number;
}

/** Today in India, `YYYY-MM-DD`. */
const istToday = (now = new Date()) => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * Try it on a sale (picture c1, mark 5): real products at a shop on a sale date, worked out on the server with the
 * blocks as they stand, nothing saved. Each line shows its amount, the rule it took and the payroll month it reaches;
 * then the commission on the whole sale. A sale tried here can be kept as a saved test sale, which must still give its
 * amount before a new version goes live.
 */
@Component({
	selector: 'app-crb-try',
	templateUrl: './crb-try.html',
	imports: [CounterSoldBy, FormsModule, NumberDirective, Select2, TranslocoModule],
})
export class CrbTry {
	private readonly gateway = inject(CommissionGateway);
	private readonly products = inject(ShippingGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly body = input.required<CommissionRuleSetBody>();
	readonly shops = input<Select2Option[]>([]);
	readonly readOnly = input(false);
	/** The blocks have mistakes: nothing can be worked out until they are fixed. */
	readonly blocked = input(false);
	/** No block gives a result yet. */
	readonly pending = input(false);
	readonly saveTestSale = output<CommissionTestSale>();

	/** The shop picked; the first shop until one is. */
	private readonly pickedShop = signal('');
	readonly locationId = computed(() => this.pickedShop() || String(this.shops()[0]?.value ?? ''));
	readonly saleDate = signal(istToday());
	/** The salesman, for the salesman's conditions; the list is the counter's, so it needs the counter's permission. */
	readonly canPickSalesman = computed(() => this.auth.permissions().includes('cash.count'));
	readonly salesman = signal<CounterSalesman | null>(null);
	readonly lines = signal<TryLine[]>([]);
	/** What the product search found last: live products, by name or SKU. */
	private readonly results = signal<AdminProductRow[]>([]);
	readonly productOptions = computed<Select2Option[]>(() =>
		this.results().map((row) => ({ value: row.id, label: `${row.title} · ${row.sku}` })),
	);
	private readonly searches = new Subject<string>();
	readonly outcome = signal<CommissionTryResult | null>(null);
	readonly problem = signal<string | null>(null);
	readonly naming = signal(false);
	readonly saleName = signal('');
	readonly money = commissionMoney;

	readonly request = computed<CommissionTryRequest | null>(() => {
		const lines = this.lines();
		const locationId = this.locationId();
		if (!lines.length || !locationId || !this.saleDate()) return null;
		return {
			body: this.body(),
			locationId,
			saleDate: this.saleDate(),
			employeeId: this.salesman()?.employeeId ?? null,
			lines: lines.map((line) => ({ productId: line.productId, variationId: null, quantity: line.quantity })),
			paidBy: ['cash'],
			buyerHasGstin: false,
		};
	});
	private readonly asks = new Subject<CommissionTryRequest | null>();

	constructor() {
		const sub = this.asks
			.pipe(
				debounceTime(400),
				switchMap((request) =>
					request === null
						? of(null)
						: this.gateway.tryIt(request).pipe(
								catchError((error: unknown) => {
									this.problem.set(commissionProblemKey(error) ?? 'ship_err_general');
									return of(null);
								}),
							),
				),
			)
			.subscribe((result) => {
				if (result) this.problem.set(null);
				this.outcome.set(result);
			});
		const found = this.searches
			.pipe(
				debounceTime(250),
				switchMap((text) => this.products.searchProducts(text).pipe(catchError(() => of(null)))),
			)
			.subscribe((list) => this.results.set(list?.items ?? []));
		inject(DestroyRef).onDestroy(() => {
			sub.unsubscribe();
			found.unsubscribe();
		});
		effect(() => this.asks.next(this.blocked() || this.pending() ? null : this.request()));
		// The first few, so the opened dropdown is not empty before anything is typed.
		this.searches.next('');
	}

	setShop(locationId: string): void {
		if (locationId === this.locationId()) return;
		this.pickedShop.set(locationId);
		// Another shop's staff: the salesman is picked again.
		this.salesman.set(null);
	}

	search(text: string): void {
		this.searches.next(text.trim());
	}

	/** A product picked in the dropdown joins the sale; picked again, its quantity goes up by one. */
	pick(value: unknown): void {
		const row = this.results().find((found) => found.id === value);
		if (!row) return;
		this.lines.update((lines) => {
			const same = lines.find((line) => line.productId === row.id);
			return same
				? lines.map((line) => (line === same ? { ...line, quantity: Math.min(99, line.quantity + 1) } : line))
				: [...lines, { productId: row.id, title: row.title, quantity: 1 }];
		});
	}

	setQuantity(index: number, value: unknown): void {
		const quantity = Math.max(1, Math.min(99, Math.round(Number(value) || 1)));
		this.lines.update((lines) => lines.map((line, i) => (i === index ? { ...line, quantity } : line)));
	}

	removeLine(index: number): void {
		this.lines.update((lines) => lines.filter((_, i) => i !== index));
	}

	/** The server answers line for line, in the order the lines were sent. */
	view(index: number): CommissionTryLine | null {
		const result = this.outcome();
		return result && result.lines.length === this.lines().length ? (result.lines[index] ?? null) : null;
	}

	/** "taxable ₹59,047.62 · band 3 · 2.5%", or why the line earns nothing. */
	subline(view: CommissionTryLine): string {
		const t = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
		const parts = [t('scm_try_taxable', { amount: commissionMoney(view.taxableINR) })];
		if (view.leftOut) parts.push(t(`scm_try_left_out_${view.leftOut}`));
		for (const trace of view.trace) {
			if (trace.band) parts.push(t('scm_rule_band', { band: String(trace.band) }));
			else if (trace.otherwise) parts.push(t('scm_rule_otherwise'));
			if (trace.result === 'percent' && trace.percent !== null) parts.push(`${trace.percent}%`);
			if (trace.result === 'amount' && trace.unitAmountINR !== null) parts.push(ruleRupees(trace.unitAmountINR));
			if (trace.result === 'nothing') parts.push(t('scm_w_nothing'));
			if (trace.result === 'none') parts.push(t('ship_slot_empty'));
		}
		return parts.join(' · ');
	}

	/** "paid 31 Jul 2026 · July 2026 payroll" under a line's amount. */
	paidWords(view: CommissionTryLine): string {
		if (!view.payDate || !view.payrollMonth) return '';
		return this.transloco.translate('scm_try_paid', {
			date: shortDate(view.payDate),
			month: monthLabel(view.payrollMonth, this.transloco.getActiveLang()),
		});
	}

	keep(): void {
		const request = this.request();
		const result = this.outcome();
		const name = this.saleName().trim();
		if (!request || !result || !name) return;
		this.saveTestSale.emit({
			id: blockId('test'),
			name,
			locationId: request.locationId,
			saleDate: request.saleDate,
			employeeId: request.employeeId,
			lines: request.lines,
			expectedINR: result.totalINR,
		});
		this.naming.set(false);
		this.saleName.set('');
	}
}
