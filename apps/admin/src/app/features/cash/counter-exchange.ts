import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { partOfInvoiceLine, returnTaken } from '@saha-textile/core-domain/order-rules';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { lostWords, refusalCode } from '@core/accounts/books-refusal';
import { counterProblem, counterProblemKey, unpricedReason } from '@core/counter/counter-refusal';
import { COUNTER_KEYS, CounterGateway } from '@core/counter/counter.gateway';
import { money } from '@core/orders/order-format';
import { apiProblem, openPdf, requestKey, shortDate, StockQuantityPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { CounterSoldBy } from '@features/order/create-order/counter-sold-by';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import type {
	AdminCartLine,
	CounterExchangeWrite,
	CounterPaymentMethod,
	CounterSalesman,
	ReturnReason,
} from '@saha-textile/contracts';

/** What can come back from the bill, with the screen's own choices. */
interface BackRow {
	lineId: string;
	sku: string;
	title: string;
	left: number;
	/** Pieces, or fabric counted in tenths of a metre (MTR). */
	unit: 'PCS' | 'MTR';
	/** The invoice line: what comes back is worth its part of the line's own total, as the credit note gives. */
	invoiced: { quantity: number; totalINR: number };
	/** Sold as not returnable: it comes back only for a fault (damaged, the wrong item, not as described). */
	faultOnly: boolean;
	/** Some are left, and the returns desk takes them back for the reason chosen. */
	returnable: boolean;
}

/** An item scanned to go out instead. */
interface OutRow {
	key: string;
	productId: string;
	variationId: string | null;
	sku: string;
	title: string;
	/** Pieces, or tenths of a metre for fabric. */
	quantity: number;
	soldBy: 'piece' | 'metre';
}

export const EXCHANGE_REASONS: readonly ReturnReason[] = [
	'size_or_fit',
	'changed_mind',
	'not_as_described',
	'wrong_item',
	'damaged_on_arrival',
	'other',
];
const round2 = (value: number) => Math.round(value * 100) / 100;
let counter = 0;

/**
 * Exchange at the counter (accounts brief P3): find the bill, pick what comes back and where it goes, scan what goes
 * out instead. The credit note, the new tax invoice and the cash move together; money given back is cash from the
 * till, money the buyer pays may be cash, UPI or card. What goes out is a new bill, so it names its salesman
 * (Salesman and commission brief): the old bill's to start with, and it can be changed.
 *
 * Who may (Users and Roles, 23 Dec 2026): the page and its reads ask for the cash sheet permission; the exchange
 * itself also asks for Returns and exchanges, and for Give money back when the buyer gets money back. The button is
 * offered only to someone the server will accept, with a line saying what is missing, and is greyed on a bill of a
 * location the person can only look at.
 */
@Component({
	selector: 'app-counter-exchange',
	templateUrl: './counter-exchange.html',
	imports: [
		ActsAtDirective,
		CounterSoldBy,
		NumberDirective,
		TranslocoModule,
		FormsModule,
		PageWrapper,
		StockQuantityPipe,
		ReadFailed,
		Select2,
		Select2OptionDirective,
	],
})
export class CounterExchangePage {
	private readonly gateway = inject(CounterGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly auth = inject(AuthStore);

	/** `POST /admin/counter/sales/:orderId/exchange` asks for Returns and exchanges beside the cash sheet. */
	readonly mayExchange = computed(() => this.auth.permissions().includes('order.return'));
	/** An exchange that hands money back also needs Give money back (the server checks it in the service). */
	readonly mayGiveBack = computed(() => this.auth.permissions().includes('refund.action'));

	readonly orderId = toSignal(this.route.paramMap.pipe(map((p) => p.get('orderId'))), { initialValue: null });
	readonly bill = injectQuery(() => ({
		queryKey: COUNTER_KEYS.bill(this.orderId() ?? ''),
		queryFn: () => firstValueFrom(this.gateway.bill(this.orderId() as string)),
		enabled: !!this.orderId(),
	}));
	readonly reasons = EXCHANGE_REASONS;

	readonly number = signal('');
	readonly back = signal<Record<string, { quantity: number; goes: 'stock' | 'damaged' }>>({});
	readonly out = signal<OutRow[]>([]);
	readonly code = signal('');
	readonly reason = signal<ReturnReason>('size_or_fit');
	readonly settle = signal<CounterPaymentMethod>('cash');
	readonly reference = signal('');
	readonly busy = signal(false);
	/** The exchange's own key, sent with every press and kept until the exchange is made. */
	private exchangeKey = requestKey('counter-exchange');
	/** The new bill's salesman as picked here; `undefined` until someone is picked or cleared: the old bill's. */
	readonly pickedSalesman = signal<CounterSalesman | null | undefined>(undefined);
	readonly salesman = computed<CounterSalesman | null>(() => {
		const picked = this.pickedSalesman();
		if (picked !== undefined) return picked;
		const old = this.bill.data()?.salesman;
		return old ? { employeeId: old.employeeId, name: old.name, code: old.code, designation: '' } : null;
	});
	readonly problem = signal<{ key: string; params: Record<string, string> } | null>(null);

	readonly rows = computed<BackRow[]>(() =>
		(this.bill.data()?.lines ?? []).map((line) => ({
			lineId: line.lineId,
			sku: line.sku,
			title: line.title,
			left: line.bought - line.returnedBefore,
			unit: line.unit,
			invoiced: line.invoiced,
			faultOnly: !line.returnable,
			returnable: returnTaken(line.returnable, this.reason()) && line.bought > line.returnedBefore,
		})),
	);
	readonly backINR = computed(() => round2(this.rows().reduce((sum, row) => sum + this.backWorth(row), 0)));
	readonly quote = injectQuery(() => {
		const bill = this.bill.data();
		const lines = this.out().map((row) => ({
			productId: row.productId,
			variationId: row.variationId,
			quantity: row.quantity,
			scanned: true,
		}));
		const write = bill && lines.length ? { locationId: bill.locationId, lines } : null;
		return {
			queryKey: COUNTER_KEYS.quote(write),
			queryFn: () => firstValueFrom(this.gateway.quote(write as never)),
			enabled: !!write,
		};
	});
	/** Why the new items have no price, when the API said so. */
	readonly unpriced = computed(() => unpricedReason(this.quote.error(), this.transloco));
	/** Null while the new items' price isn't there: being worked out, or not read. */
	readonly outINR = computed(() => (this.out().length ? (this.quote.data()?.totalINR ?? null) : 0));
	/** Positive: the buyer pays it; negative: given back in cash; null until the new items have their price. */
	readonly differenceINR = computed(() => {
		const out = this.outINR();
		return out === null ? null : round2(out - this.backINR());
	});
	/** What the buyer pays, and what they are given back: nothing of either until the difference is known. */
	readonly buyerPaysINR = computed(() => Math.max(0, this.differenceINR() ?? 0));
	readonly givenBackINR = computed(() => Math.max(0, -(this.differenceINR() ?? 0)));
	/** What the till takes in for the new items: the part paid by UPI or card stays out of it. */
	readonly tillInINR = computed(() =>
		this.buyerPaysINR() && this.settle() !== 'cash' ? this.backINR() : this.outINR(),
	);
	/** Money goes back to the buyer and the person may not give money back: the server would refuse the exchange. */
	readonly moneyBackRefused = computed(() => this.givenBackINR() > 0 && !this.mayGiveBack());
	readonly canExchange = computed(
		() =>
			this.mayExchange() &&
			!this.moneyBackRefused() &&
			!this.busy() &&
			this.backINR() > 0 &&
			// What goes out is a new bill: it waits for its price and for who sold it.
			(!this.out().length ||
				(!this.quote.isFetching() && !!this.quote.data()?.lines.length && !!this.salesman())) &&
			(!this.buyerPaysINR() || this.settle() === 'cash' || this.reference().trim().length > 0),
	);

	rupees(amount: number | null): string {
		return amount === null ? '—' : money(amount, 'INR');
	}

	date(value: string | null): string {
		return shortDate(value);
	}

	/** Find a bill by its order number or tax invoice number. */
	async find(): Promise<void> {
		const typed = this.number().trim();
		if (!typed) return;
		this.problem.set(null);
		try {
			const { orderId } = await firstValueFrom(this.gateway.find(typed));
			await this.router.navigate(['/cash/exchange', orderId]);
		} catch (error) {
			this.problem.set(this.refused(error));
		}
	}

	/** What the picked part of a line gives back. */
	backWorth(row: BackRow): number {
		return partOfInvoiceLine(row.invoiced, this.back()[row.lineId]?.quantity ?? 0);
	}

	/** Fabric is kept in tenths of a metre: its box and limit read in metres; pieces as they are. */
	perShown(row: Pick<BackRow, 'unit'>): number {
		return row.unit === 'MTR' ? 10 : 1;
	}

	setBack(row: BackRow, quantity: number): void {
		const current = this.back()[row.lineId];
		const typed = Number(quantity) || 0;
		const units = row.unit === 'MTR' ? Math.round(typed * 10) : Math.floor(typed);
		const clamped = Math.max(0, Math.min(row.left, units));
		this.back.update((all) => ({ ...all, [row.lineId]: { quantity: clamped, goes: current?.goes ?? 'stock' } }));
	}

	/** Another reason: pieces that can't come back for it are no longer picked. */
	setReason(reason: ReturnReason): void {
		this.reason.set(reason);
		const kept = new Set(this.rows().flatMap((row) => (row.returnable ? [row.lineId] : [])));
		this.back.update((all) => Object.fromEntries(Object.entries(all).filter(([lineId]) => kept.has(lineId))));
	}

	setGoes(row: BackRow, goes: 'stock' | 'damaged'): void {
		const current = this.back()[row.lineId];
		this.back.update((all) => ({ ...all, [row.lineId]: { quantity: current?.quantity ?? 0, goes } }));
	}

	/** Scan what goes out instead; the same item again adds to its line. */
	async scan(): Promise<void> {
		const code = this.code().trim();
		if (!code) return;
		this.problem.set(null);
		try {
			const found = await firstValueFrom(this.gateway.scan(code));
			const same = this.out().find((r) => r.productId === found.productId && r.variationId === found.variationId);
			const step = found.soldBy === 'metre' ? 10 : 1;
			if (same)
				this.out.update((rows) => rows.map((r) => (r === same ? { ...r, quantity: r.quantity + step } : r)));
			else
				this.out.update((rows) => [
					...rows,
					{
						key: `x${++counter}`,
						productId: found.productId,
						variationId: found.variationId,
						sku: found.sku,
						title: found.title,
						quantity: step,
						soldBy: found.soldBy,
					},
				]);
			this.code.set('');
		} catch (error) {
			this.problem.set(lostWords(error) ?? counterProblemKey(apiProblem(error, 'counter_code_unknown')));
		}
	}

	removeOut(key: string): void {
		this.out.update((rows) => rows.filter((r) => r.key !== key));
	}

	/** The price of a line going out, as the quote priced it. */
	outValue(index: number): number | null {
		const lines = this.quote.data()?.lines ?? [];
		return lines.length === this.out().length && index < lines.length
			? (lines[index] as AdminCartLine).lineTotalINR
			: null;
	}

	/** The new sale's invoice on the roll; the exchange stands if the print fails. */
	private async printSale(orderId: string): Promise<void> {
		try {
			openPdf(await firstValueFrom(this.gateway.print(orderId, 'roll80')));
		} catch {
			this.notifier.showError(this.transloco.translate('counter_print_failed'));
		}
	}

	async exchange(): Promise<void> {
		const orderId = this.orderId();
		const outINR = this.outINR();
		if (!orderId || outINR === null || !this.canExchange()) return;
		const salesman = this.out().length ? this.salesman() : null;
		const write: CounterExchangeWrite = {
			back: this.rows().flatMap((row) => {
				const pick = this.back()[row.lineId];
				return pick && pick.quantity > 0
					? [{ lineId: row.lineId, quantity: pick.quantity, goes: pick.goes }]
					: [];
			}),
			out: this.out().map((row) => ({
				productId: row.productId,
				variationId: row.variationId,
				quantity: row.quantity,
				scanned: true,
			})),
			reason: this.reason(),
			settle: this.buyerPaysINR() ? this.settle() : 'cash',
			reference: this.reference().trim(),
			expectedBackINR: this.backINR(),
			expectedOutINR: outINR,
			...(salesman ? { salesmanEmployeeId: salesman.employeeId } : {}),
			requestKey: this.exchangeKey,
		};
		this.busy.set(true);
		this.problem.set(null);
		try {
			const done = await firstValueFrom(this.gateway.exchange(orderId, write));
			this.exchangeKey = requestKey('counter-exchange');
			this.notifier.showSuccess(
				this.transloco.translate('counter_exchanged', {
					note: done.creditNoteNumber,
					invoice: done.sale?.invoiceNumber ?? '—',
				}),
			);
			if (done.sale) await this.printSale(done.sale.orderId);
			this.back.set({});
			this.out.set([]);
			this.pickedSalesman.set(undefined);
			await this.router.navigate(['/cash/exchange']);
		} catch (error) {
			// Told that an earlier press went through with other pieces: what is exchanged next is another exchange, from
			// the bill as it stands now.
			if (refusalCode(error) === 'counter_exchange_already_made') {
				this.exchangeKey = requestKey('counter-exchange');
				void this.bill.refetch();
			}
			this.problem.set(this.refused(error));
		} finally {
			this.busy.set(false);
		}
	}

	private readonly refused = (error: unknown) =>
		counterProblem(error, (key, params) => this.transloco.translate(key, params));
}
