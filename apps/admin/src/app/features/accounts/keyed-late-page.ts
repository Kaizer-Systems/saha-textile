import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink, type Params } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { istDay } from '@saha-textile/core-domain/days';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { refusalWords } from '@core/accounts/books-refusal';
import { documentLink } from '@core/accounts/document-pages';
import { KEYED_LATE_KEYS, KeyedLateGateway, type KeyedLateAsk } from '@core/accounts/keyed-late.gateway';
import { everyItem } from '@core/lists/every-row';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { escapeHtml, nameLines, pill, rupees, shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { ACCOUNTS_PRESETS, PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';
import { Table } from '@shared/ui/table/table';

import { accountsHint, accountsRange } from './accounts-period';

import type { ITableClickedAction, ITableConfig } from '@data-access/interfaces/table.interface';
import type { KeyedLateChip, KeyedLateRow } from '@saha-textile/contracts';

/** The contract's `KeyedLateChip`, repeated because this app takes only types from it; the spec fails if they differ. */
export const KEYED_LATE_CHIPS: readonly KeyedLateChip[] = [
	'to_look_at',
	'delivery',
	'money',
	'stock',
	'supplierBills',
	'journals',
	'seen',
	'all',
];

/** What has a word of its own: a parcel's two steps, an entry turned round, and the four kinds typed by hand. */
const WHAT: Readonly<Record<string, string>> = {
	shipped: 'kl_what_shipped',
	delivered: 'kl_what_delivered',
	reversal: 'accounts_reversal',
	journal: 'accounts_kind_journal',
	receipt: 'accounts_kind_receipt',
	payment: 'accounts_kind_payment',
	contra: 'accounts_kind_contra',
};

/** The word for what was keyed: its own, or the document's name as the voucher's page says it. */
export const whatKey = (what: string): string => WHAT[what] ?? `accounts_doc_${what}`;

/**
 * Where a line opens: a parcel's order; a document's own page when it has one; else its entry in the books. A document
 * whose page can't be opened by its id opens by its entry too, which names the page.
 */
export function lateLink(row: Pick<KeyedLateRow, 'kind' | 'what' | 'documentId' | 'voucherId'>): string[] | null {
	if (row.kind === 'delivery') return ['/order', 'details', row.documentId];
	// A fee invoice is saved before its bill, so the line has no entry; the provider's page lists it.
	if (row.what === 'feeInvoice') return ['/accounts/settlements'];
	const page = row.documentId ? documentLink({ type: row.what, id: row.documentId }) : null;
	return page?.length === 2 || !row.voucherId ? page : ['/accounts/vouchers', row.voucherId];
}

const STATUS: Readonly<Record<KeyedLateRow['status'], string>> = {
	to_look_at: 'kl_chip_to_look_at',
	seen: 'kl_seen',
	undone: 'kl_undone',
};

interface LateTableRow {
	id: string;
	status: KeyedLateRow['status'];
	row: KeyedLateRow;
	[cell: string]: unknown;
}

/**
 * Accounts › Keyed late: every entry keyed more days after it happened than the levels in Settings › Date rules, and
 * every parcel that left before its invoice, for the accountant to look at once. Nothing is refused or changed here:
 * Seen takes a line off the list to look at, and an entry undone since leaves it by itself.
 */
@Component({
	selector: 'app-keyed-late-page',
	imports: [PageWrapper, TranslocoModule, RouterLink, Select2, PeriodPicker, Table, ExportMenu],
	templateUrl: './keyed-late-page.html',
})
export class KeyedLatePage {
	private readonly gateway = inject(KeyedLateGateway);
	private readonly places = inject(LocationsGateway);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly queries = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly auth = inject(AuthStore);

	readonly table = viewChild(Table);
	readonly chips = KEYED_LATE_CHIPS;
	readonly presets = ACCOUNTS_PRESETS;
	readonly hint = accountsHint;
	readonly chip = signal<KeyedLateChip>('to_look_at');
	readonly location = signal('');
	readonly range = signal(accountsRange({ period: 'last_30_days' }));
	readonly busy = signal(false);
	private readonly params = signal<Params>({});
	readonly canSee = computed(() => this.auth.permissions().includes('accounts.post'));
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });

	readonly query = computed((): KeyedLateAsk => {
		const search = typeof this.params()['search'] === 'string' ? String(this.params()['search']).trim() : '';
		return {
			...this.range(),
			chip: this.chip(),
			...(this.location() ? { location: this.location() } : {}),
			...(search ? { search } : {}),
			page: Number(this.params()['page']) || 1,
			pageSize: Math.min(Number(this.params()['paginate']) || 30, 100),
		};
	});
	readonly list = injectQuery(() => ({
		queryKey: KEYED_LATE_KEYS.list(this.query()),
		queryFn: () => firstValueFrom(this.gateway.list(this.query())),
	}));
	/** The locations the person sees; the server lists no others. */
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.places.list()),
	}));
	readonly counts = computed(() => this.list.data()?.counts);
	readonly placeOptions = computed((): Select2Data => {
		this.lang();
		return [
			{ value: '', label: this.t('al_every_location') },
			...(this.locations.data() ?? []).map((place) => ({ value: place.id, label: place.name })),
		];
	});

	private readonly t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	readonly tableConfig = computed((): ITableConfig<LateTableRow> => {
		this.lang();
		const page = this.list.data();
		return {
			compact: true,
			columns: [
				{ title: 'kl_keyed_on', dataField: 'keyedText', holds: 'moment' },
				{ title: 'kl_happened_on', dataField: 'happenedText', holds: 'date' },
				{ title: 'kl_days_late', dataField: 'daysLate', holds: 'count', align: 'end' },
				{ title: 'kl_what', dataField: 'whatHtml', holds: 'text', html: true },
				{ title: 'kl_party', dataField: 'partyHtml', holds: 'person', html: true },
				{ title: 'amount', dataField: 'amountText', holds: 'money', align: 'end' },
				{ title: 'location', dataField: 'placeText', holds: 'label' },
				{ title: 'kl_keyed_by', dataField: 'byHtml', holds: 'person', html: true },
				{ title: 'kl_books_on', dataField: 'booksText', holds: 'date' },
			],
			rowActions: [
				{ label: 'al_view', actionToPerform: 'view', icon: 'ri-eye-line', permission: 'accounts.index' },
				{
					label: 'kl_seen',
					actionToPerform: 'seen',
					icon: 'ri-check-double-line',
					permission: 'accounts.post',
					rowStatuses: ['to_look_at'],
				},
			],
			bulkActions: [
				{
					label: 'kl_seen',
					actionToPerform: 'seen_picked',
					icon: 'ri-check-double-line',
					permission: 'accounts.post',
					direct: true,
				},
			],
			bulkDelete: false,
			// As many as the API marks at once.
			maxPicks: 100,
			pickView: ({ row }) => ({
				title: row.number,
				detail: [this.t(whatKey(row.what)), this.t('kl_days', { n: row.daysLate })].join(' · '),
			}),
			data: (page?.items ?? []).map((row) => ({
				id: row.id,
				status: row.status,
				row,
				keyedText: shortDateTime(row.keyedAt),
				happenedText: shortDate(row.happenedOn),
				daysLate: String(row.daysLate),
				whatHtml: `${escapeHtml(this.t(whatKey(row.what)))} <span class="theme-color">${escapeHtml(row.number)}</span>${this.notes(row)}`,
				partyHtml: nameLines(row.party ?? '—'),
				amountText: rupees(row.amountINR),
				placeText: row.place ?? '—',
				byHtml: `${nameLines(row.by ?? '—')}<small class="d-block text-muted">${escapeHtml(row.role)}</small>`,
				booksText: shortDate(row.booksOn),
			})),
			total: page?.total ?? 0,
		};
	});

	/** What stands under a line: left before its invoice, why, seen by whom, undone since. */
	private notes(row: KeyedLateRow): string {
		const words: string[] = [];
		if (row.beforeInvoice) words.push(this.beforeInvoice(row.beforeInvoice));
		if (row.reason) words.push(this.t('kl_reason', { reason: row.reason }));
		if (row.status === 'seen')
			words.push(this.t('kl_seen_by', { name: row.seenBy ?? '—', date: shortDate(row.seenAt) }));
		const lines = words.map((line) => `<small class="d-block text-muted">${escapeHtml(line)}</small>`).join('');
		return row.status === 'undone' ? `${lines}${pill('cancelled', this.t('kl_undone'))}` : lines;
	}

	private beforeInvoice({ invoices, taxINR }: NonNullable<KeyedLateRow['beforeInvoice']>): string {
		return this.t('kl_before_invoice', {
			invoices: invoices.map(({ number, date }) => `${number}, ${shortDate(date)}`).join('; '),
			tax: rupees(taxINR),
		});
	}

	private fromFirstPage(): void {
		this.params.update((params) => ({ ...params, page: 1 }));
	}

	setChip(chip: KeyedLateChip): void {
		this.chip.set(chip);
		this.fromFirstPage();
	}

	setLocation({ value }: Pick<Select2UpdateEvent, 'value'>): void {
		this.location.set(String(value));
		this.fromFirstPage();
	}

	setPeriod(choice: PeriodChoice): void {
		this.range.set(accountsRange(choice));
		this.fromFirstPage();
	}

	onTableChange(params?: Params): void {
		this.params.set({ ...params });
	}

	open({ row }: LateTableRow): void {
		const link = lateLink(row);
		if (link) void this.router.navigate(link);
	}

	async onAction({ actionToPerform, data }: ITableClickedAction): Promise<void> {
		if (actionToPerform === 'seen_picked') await this.see(data as string[]);
		else if (actionToPerform === 'seen') await this.see([(data as LateTableRow).id]);
		else if (actionToPerform === 'view') this.open(data as LateTableRow);
	}

	/** One look for every line named; the list and the menu's number are read again. */
	private async see(ids: readonly string[]): Promise<void> {
		if (this.busy()) return;
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.seen(ids));
			this.table()?.dropPicks(ids);
			await this.queries.invalidateQueries({ queryKey: KEYED_LATE_KEYS.all });
		} catch (error) {
			const { key, params } = refusalWords(error, 'kl_problem_', this.t, { failed: 'purchasing_action_failed' });
			this.notifier.showError(this.t(key, params));
		} finally {
			this.busy.set(false);
		}
	}

	/** EX1: every line of the chip, period, location and search. */
	readonly exportSource = async (): Promise<ExportSource> => {
		const query = this.query();
		const { from, to } = query;
		const rows = await everyItem<KeyedLateRow>((page) => this.gateway.list({ ...query, page, pageSize: 100 }), {
			waits: true,
		});
		return {
			fileName: `keyed-late-${from}-${to}`,
			title: this.t('accounts_keyed_late'),
			header: [
				'kl_keyed_on',
				'kl_happened_on',
				'kl_days_late',
				'kl_what',
				'kl_number',
				'kl_party',
				'amount',
				'location',
				'kl_keyed_by',
				'kl_books_on',
				'status',
				'note',
			].map((key) => this.t(key)),
			rows: rows.map((row) => [
				shortDateTime(row.keyedAt),
				row.happenedOn,
				String(row.daysLate),
				this.t(whatKey(row.what)),
				row.number,
				row.party ?? '',
				row.amountINR === null ? '' : String(row.amountINR),
				row.place ?? '',
				[row.by, row.role].filter(Boolean).join(', '),
				row.booksOn ?? '',
				this.t(STATUS[row.status]),
				[row.beforeInvoice ? this.beforeInvoice(row.beforeInvoice) : '', row.reason]
					.filter(Boolean)
					.join(' · '),
			]),
			filters: [{ label: this.t('al_period'), period: { from, to } }],
			days: rows.map((row) => istDay(row.keyedAt)),
			area: 'accounts',
		};
	};
}
