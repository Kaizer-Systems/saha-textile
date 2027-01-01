import { Component, computed, effect, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, type ParamMap, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { Select2, Select2OptionDirective } from 'ng-select2-component';

import { attentionTileLine, toOrderTableRow, type OrderTableRow } from '@core/orders/order-format';
import { injectAdminOrdersQuery, orderTablePage } from '@core/orders/orders.gateway';
import { Params } from '@data-access/interfaces/core.interface';
import { ITableClickedAction, ITableColumn, ITableConfig } from '@data-access/interfaces/table.interface';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { Table } from '@shared/ui/table/table';

import type { OrderChannel, OrderListFilter, OrderListQuery, OrderPaymentStatus } from '@saha-textile/contracts';

/** Split shipments v5 § 7.2 (approved 29 Nov): widths matched to what each column holds; Buyer takes the rest. */
const LIST_COLUMNS: ITableColumn[] = [
	{ title: 'ord_col_order', dataField: 'number', holds: 'number', html: true },
	{ title: 'ord_col_date', dataField: 'date', holds: 'moment', html: true },
	{ title: 'ord_col_buyer', dataField: 'buyer', holds: 'person', html: true },
	{ title: 'ord_col_delivers_to', dataField: 'deliversTo', holds: 'label', html: true },
	{ title: 'ord_col_total', dataField: 'total', holds: 'money', align: 'end', html: true },
	{ title: 'ord_col_payment', dataField: 'payment', holds: 'pill', html: true },
	{ title: 'ord_col_status', dataField: 'status', holds: 'pill', html: true },
];

/** Needs attention (ol03): the reason each order waits on staff replaces where it goes and the money. */
const ATTENTION_COLUMNS: ITableColumn[] = [
	{ title: 'ord_col_order', dataField: 'number', holds: 'number', html: true },
	{ title: 'ord_col_date', dataField: 'date', holds: 'moment', html: true },
	{ title: 'ord_col_buyer', dataField: 'buyer', holds: 'person', html: true },
	{ title: 'ord_col_why', dataField: 'why', holds: 'text', html: true },
	{ title: 'ord_col_status', dataField: 'status', holds: 'pill', html: true },
];

/** Open orders show how long pieces have been held and where the money stands (oo01). */
const OPEN_COLUMNS: ITableColumn[] = [
	{ title: 'ord_col_order', dataField: 'number', holds: 'number', html: true },
	{ title: 'ord_col_open_since', dataField: 'openSince', holds: 'moment', html: true },
	{ title: 'ord_col_buyer', dataField: 'buyer', holds: 'person', html: true },
	{ title: 'ord_col_pieces', dataField: 'pieces', holds: 'count', align: 'end' },
	{ title: 'ord_col_goods_so_far', dataField: 'goods', holds: 'money', align: 'end', html: true },
	{ title: 'ord_col_paid', dataField: 'paid', holds: 'money', align: 'end', html: true },
	{ title: 'ord_col_balance', dataField: 'balance', holds: 'money', html: true },
];

/** The narrowing an address can carry: the order date range, one product, one State, one kind of saree. */
export type OrderScope = Partial<
	Pick<OrderListQuery, 'from' | 'to' | 'productId' | 'state' | 'kindId' | 'country' | 'city' | 'postalCode'>
>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The scope an address asks for; a day that is not `YYYY-MM-DD` is ignored. */
export function scopeOf(params: ParamMap): OrderScope {
	const day = (key: string) => (DAY.test(params.get(key) ?? '') ? (params.get(key) as string) : undefined);
	const word = (key: string) => params.get(key)?.trim().slice(0, 64) || undefined;
	const scope = {
		from: day('from'),
		to: day('to'),
		productId: word('productId'),
		state: word('state'),
		kindId: word('kindId'),
		// Insights › the order globe › Open all in Orders: where the orders ship to.
		country: /^[A-Z]{2}(,[A-Z]{2})*$/.test(params.get('country') ?? '')
			? (params.get('country') as string)
			: undefined,
		city: word('city'),
		postalCode: word('postalCode'),
	};
	return Object.fromEntries(Object.entries(scope).filter(([, value]) => value !== undefined));
}

/**
 * Admin › Orders (brief ol02–ol04, oo01; owner 2026-11-20: a date range beside the filters): the
 * four tiles, filters with their counts, payment / buyer / channel choices, the server search and the
 * date range, and a red row for an order waiting for its invoice address.
 */
@Component({
	selector: 'app-order',
	templateUrl: './order.html',
	styleUrls: ['./order.scss'],
	imports: [
		HasPermissionDirective,
		PageWrapper,
		RouterModule,
		Select2,
		Select2OptionDirective,
		Table,
		TranslocoModule,
	],
})
export class Order {
	private readonly router = inject(Router);
	private readonly route = inject(ActivatedRoute);
	private readonly transloco = inject(TranslocoService);

	private readonly table = viewChild(Table);
	readonly filter = signal<OrderListFilter>('all');
	readonly payment = signal<OrderPaymentStatus | ''>('');
	readonly buyerKind = signal<'person' | 'business' | ''>('');
	readonly channel = signal<OrderChannel | ''>('');
	private readonly params = signal<Params>({});
	/**
	 * What an address like `/order?from=…&to=…&productId=…` narrows the list to (Insights › Show these orders): a date
	 * range, one product, one State, one kind. The person can clear it; it is read once, when the page opens.
	 */
	readonly scope = signal<OrderScope>(scopeOf(this.route.snapshot.queryParamMap));
	/** The product's, State's or kind's name as Insights showed it, for the note only. */
	private readonly scopeLabel = (this.route.snapshot.queryParamMap.get('label') ?? '').trim().slice(0, 80);

	readonly query = injectAdminOrdersQuery(() => ({
		filter: this.filter(),
		...this.scope(),
		...(this.payment() ? { payment: this.payment() as OrderPaymentStatus } : {}),
		...(this.buyerKind() ? { buyerKind: this.buyerKind() as 'person' | 'business' } : {}),
		...(this.channel() ? { channel: this.channel() as OrderChannel } : {}),
		...orderTablePage(this.params()),
	}));
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	readonly tiles = computed(() => this.query.data()?.tiles ?? null);
	/** ol02: what the Needs attention tile is made of; "Waiting on staff" when nothing is. */
	readonly attentionLine = computed(() => {
		this.lang();
		return attentionTileLine(this.tiles()?.attentionBy, (key, params) => this.transloco.translate(key, params));
	});
	/** ol04: "1 order matches “4821390761” (the number as it appears in an SMS, without hyphens)." */
	readonly searchLine = computed(() => {
		this.lang();
		const q = typeof this.params()['search'] === 'string' ? String(this.params()['search']).trim() : '';
		const total = this.query.data()?.total;
		if (!q || total === undefined) return null;
		const count = this.transloco.translate(`ord_search_matches_${total === 1 ? 'one' : 'other'}`, {
			count: total,
			q,
		});
		return /^[A-Za-z]{0,3}\d{9,}$/.test(q.replace(/\s/g, ''))
			? `${count} ${this.transloco.translate('ord_search_sms_form')}.`
			: `${count}.`;
	});
	readonly counts = computed<Partial<Record<OrderListFilter, number>>>(() => this.query.data()?.counts ?? {});

	readonly filters: ReadonlyArray<{ key: OrderListFilter; label: string }> = [
		{ key: 'all', label: 'ord_filter_all' },
		{ key: 'needsAttention', label: 'ord_filter_needsAttention' },
		{ key: 'open', label: 'ord_filter_open' },
		{ key: 'awaitingPayment', label: 'ord_filter_awaitingPayment' },
		{ key: 'placed', label: 'ord_filter_placed' },
		{ key: 'processing', label: 'ord_filter_processing' },
		{ key: 'packed', label: 'ord_filter_packed' },
		{ key: 'shipped', label: 'ord_filter_shipped' },
		// Split shipments v5 Q5: two narrower views of Shipped, worked out from the parcels.
		{ key: 'partShipped', label: 'ord_filter_partShipped' },
		{ key: 'partDelivered', label: 'ord_filter_partDelivered' },
		{ key: 'delivered', label: 'ord_filter_delivered' },
		// Every parcel of the order came back or was lost.
		{ key: 'notDelivered', label: 'ord_filter_notDelivered' },
		{ key: 'cancelled', label: 'ord_filter_cancelled' },
	];
	readonly paymentChoices: readonly OrderPaymentStatus[] = [
		'unpaid',
		'request_sent',
		'pending_at_bank',
		'paid',
		'part_paid',
		'paid_ahead',
		'due_on_delivery',
		'on_account',
		'refunded',
		'part_refunded',
	];

	readonly tableConfig = signal<ITableConfig<OrderTableRow>>({
		columns: LIST_COLUMNS,
		rowActions: [
			{ label: 'ord_view_order', actionToPerform: 'view', icon: 'ri-eye-line', permission: 'order.index' },
		],
		data: [],
		total: 0,
	});

	constructor() {
		effect(() => {
			const page = this.query.data();
			const open = this.filter() === 'open';
			const locale = this.transloco.getActiveLang() === 'bn' ? 'bn-IN' : 'en-IN';
			const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
			this.tableConfig.update((config) => ({
				...config,
				columns: open ? OPEN_COLUMNS : this.filter() === 'needsAttention' ? ATTENTION_COLUMNS : LIST_COLUMNS,
				data: page ? page.items.map((row) => toOrderTableRow(row, t, locale)) : [],
				total: page ? page.total : 0,
			}));
		});
	}

	/** The words of the note over the table: the dates, and that one product, State or kind is picked. */
	readonly scopeNote = computed(() => {
		this.lang();
		const scope = this.scope();
		const parts: string[] = [];
		if (scope.from || scope.to)
			parts.push(this.transloco.translate('ord_scope_dates', { from: scope.from ?? '…', to: scope.to ?? '…' }));
		if (scope.productId)
			parts.push(this.transloco.translate('ord_scope_product', { name: this.scopeLabel || scope.productId }));
		if (scope.state)
			parts.push(this.transloco.translate('ord_scope_state', { state: this.scopeLabel || scope.state }));
		if (scope.kindId)
			parts.push(this.transloco.translate('ord_scope_kind', { name: this.scopeLabel || scope.kindId }));
		const place = [scope.postalCode ?? scope.city, scope.country].filter(Boolean).join(', ');
		if (place) parts.push(this.transloco.translate('ins_globe_orders_scope', { place }));
		return parts.length ? parts.join(' · ') : null;
	});

	clearScope(): void {
		this.firstPage();
		this.scope.set({});
	}

	setFilter(filter: OrderListFilter): void {
		this.firstPage();
		this.filter.set(filter);
	}

	setPayment(value: string): void {
		this.firstPage();
		this.payment.set(value as OrderPaymentStatus | '');
	}

	setBuyerKind(value: string): void {
		this.firstPage();
		this.buyerKind.set(value as 'person' | 'business' | '');
	}

	setChannel(value: string): void {
		this.firstPage();
		this.channel.set(value as OrderChannel | '');
	}

	/** A new filter starts at page 1, so the server's page matches what is shown. */
	private firstPage(): void {
		const table = this.table();
		if (table) table.tableData['page'] = 1;
		this.params.update((params) => ({ ...params, page: 1 }));
	}

	onTableChange(data?: Params): void {
		this.params.set({ ...data });
	}

	onAction(action: ITableClickedAction): void {
		if (action.actionToPerform === 'view' && action.data) this.view(action.data as OrderTableRow);
	}

	view(row: OrderTableRow): void {
		void this.router.navigate(['/order/details', row.id]);
	}
}
