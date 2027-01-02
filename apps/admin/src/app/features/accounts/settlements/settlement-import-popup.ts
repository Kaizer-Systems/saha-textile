import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { refusalWords, type RefusalWords } from '@core/accounts/books-refusal';
import { PAYMENT_METHOD_KEYS, PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { injectPaymentRoutingQuery } from '@core/fx/fx.gateway';
import { LOCATION_KEYS, LocationsGateway, worksAtRows } from '@core/locations/locations.gateway';
import { money } from '@core/orders/order-format';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { DATE_FORMATS, guessDateFormat } from '@features/accounts/banks/statement-columns';
import { rupees } from '@features/accounts/ledger-helpers';
import { parseCsv } from '@features/purchasing/shared/sheet-rows';

import { PAYOUT_FIELDS, guessPayoutColumns, payoutRows, type PayoutColumns, type PayoutField } from './payout-columns';
import { payoutDifference } from './payout-difference';

import type {
	PaymentProvidersQuery,
	SettlementImportWrite,
	SettlementKind,
	SettlementPreview,
	SettlementRow,
	SettlementRowBeyond,
	StatementDateFormat,
} from '@saha-textile/contracts';

type PreviewPayout = SettlementPreview['payouts'][number];

/** F1: the payout kinds whose provider can take refunds out of a payout; a courier remits cash it collected. */
const TAKES_REFUNDS: ReadonlySet<SettlementKind> = new Set(['gateway', 'card_machine']);

/** Revision 9 (F5): the Payment methods kind whose providers a payout kind comes from. */
const PROVIDER_KIND: Record<SettlementKind, PaymentProvidersQuery['kind']> = {
	gateway: 'gateway',
	card_machine: 'card',
	cod: 'cashOnDelivery',
};

/** The provider a kind starts with, until one is picked; a provider with no row in Payment methods is typed. */
const PROVIDERS: Record<SettlementKind, string> = {
	gateway: 'CCAvenue',
	cod: 'Shiprocket',
	card_machine: 'Card machine',
};

/** The kinds the pop-up offers, in order (revision 6, C2 adds the store's card machine). */
export const SETTLEMENT_KINDS: readonly SettlementKind[] = ['gateway', 'cod', 'card_machine'];

/**
 * Import payout file (accounts brief Q10): the gateway's payout file or the courier's COD remittance file as CSV,
 * its columns matched (guessed from its headings), then each payout checked (rows matched to orders, imported
 * already or not) before it is saved and posted.
 */
@Component({
	selector: 'app-settlement-import-popup',
	templateUrl: './settlement-import-popup.html',
	imports: [TranslocoModule, FormsModule, Select2, Select2OptionDirective],
})
export class SettlementImportPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(SettlementsGateway);
	private readonly banks = inject(BanksGateway);
	private readonly places = inject(LocationsGateway);
	private readonly methods = inject(PaymentMethodsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);

	/** Revision 7, D2: only a payment gateway's file has what it kept back. F1: a courier's has no refunds. */
	readonly fields = computed(() =>
		PAYOUT_FIELDS.filter(
			(f) =>
				(f !== 'keptBack' || this.kind() === 'gateway') &&
				((f !== 'terminalId' && f !== 'cardType') || this.kind() === 'card_machine') &&
				((f !== 'refund' && f !== 'rowType') || this.takesRefunds()),
		),
	);
	/** F1: a gateway's or card machine's payout can carry refunds it took out ("Refund taken"). */
	readonly takesRefunds = computed(() => TAKES_REFUNDS.has(this.kind()));
	readonly dateFormats = DATE_FORMATS;
	readonly accounts = injectQuery(() => ({
		queryKey: BANK_KEYS.list,
		queryFn: () => firstValueFrom(this.banks.list()),
	}));

	/** A card machine belongs to a store: the active locations that sell at a counter. */
	readonly stores = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.places.list()),
	}));
	readonly storeChoices = computed(() => worksAtRows(this.stores.data() ?? []).filter((l) => l.store));
	readonly kinds = SETTLEMENT_KINDS;

	readonly kind = signal<SettlementKind>('gateway');
	readonly locationId = signal('');
	/**
	 * The gateway, provider or courier picked from Settings › Payment methods, which is what a payout is known by; the
	 * name is typed only for one that has no row there. A gateway's file starts at the first gateway.
	 */
	readonly pickedRow = signal<string | null>(null);
	readonly providerList = injectQuery(() => {
		const kind = PROVIDER_KIND[this.kind()];
		return {
			queryKey: PAYMENT_METHOD_KEYS.providers(kind),
			queryFn: () => firstValueFrom(this.methods.providers(kind)),
		};
	});
	/** The providers to pick from; none keeps the typed name and the store. */
	readonly providers = computed(() => this.providerList.data()?.providers ?? []);
	readonly methodRowId = computed(
		() => this.pickedRow() ?? (this.kind() === 'gateway' ? (this.providers()[0]?.id ?? '') : ''),
	);
	readonly providerPicked = computed(() => this.providers().find((p) => p.id === this.methodRowId()) ?? null);
	readonly typedName = signal(PROVIDERS.gateway);
	readonly provider = computed(() => this.providerPicked()?.path.join(' › ') ?? this.typedName());
	/** The box for a name shows where there is no list, and for a gateway's file from a provider that is not on it. */
	readonly typesName = computed(
		() => !this.providers().length || (this.kind() === 'gateway' && !this.providerPicked()),
	);
	readonly bankAccountId = signal('');
	private readonly routing = injectPaymentRoutingQuery();
	/** Revision 8 (E4): the bank the gateway picked pays into now, from Settings › Payment method. */
	readonly gatewayBank = computed(() => {
		const id = this.providerPicked()?.gateway;
		const banks = id ? (this.routing.data()?.settings.paysInto[id] ?? []) : [];
		return banks[banks.length - 1]?.bankAccountId ?? '';
	});
	/** The bank Paid into starts at: the gateway's own (revision 8), or the provider's from Payment methods (revision 9). */
	readonly defaultBank = computed(() => this.gatewayBank() || (this.providerPicked()?.bankAccountId ?? ''));

	/** F5: a provider picked: its name goes on the payout, and its machines are matched by terminal ID. */
	pickProvider(id: string): void {
		const picked = this.providers().find((p) => p.id === id);
		this.pickedRow.set(picked ? id : '');
		// Nothing picked on a gateway's file: another provider's, whose name is typed.
		if (!picked) this.typedName.set(this.kind() === 'gateway' ? '' : PROVIDERS[this.kind()]);
	}

	/** F5's Machines column: how many batches of the payout each machine had. */
	machinesOf(rows: readonly { instrumentId?: string | null }[]): string {
		const names = new Map((this.providerPicked()?.machines ?? []).map((m) => [m.id, m.name]));
		const counts = new Map<string, number>();
		for (const row of rows) {
			const name = row.instrumentId ? names.get(row.instrumentId) : undefined;
			if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
		}
		return [...counts].map(([name, count]) => `${name} (${count})`).join(' · ');
	}

	/** Revision 8 (E4): a payout checked against what its payments should have brought, in words. */
	readonly difference = payoutDifference;
	readonly fileName = signal('');
	readonly table = signal<string[][]>([]);
	readonly headingAt = signal(0);
	readonly columns = signal<PayoutColumns>(guessPayoutColumns([]).columns);
	readonly dateFormat = signal<StatementDateFormat>('DD/MM/YYYY');
	readonly step = signal<'map' | 'check'>('map');
	readonly preview = signal<SettlementPreview | null>(null);
	readonly busy = signal(false);
	readonly problem = signal<RefusalWords | null>(null);

	readonly heading = computed(() => this.table()[this.headingAt()] ?? []);
	readonly read = computed(() => {
		const refunds = this.takesRefunds();
		const columns = {
			...this.columns(),
			keptBack: this.kind() === 'gateway' ? this.columns().keptBack : null,
			refund: refunds ? this.columns().refund : null,
			rowType: refunds ? this.columns().rowType : null,
		};
		return payoutRows(this.table(), this.headingAt(), columns, this.dateFormat(), refunds);
	});
	/** The payouts that can't be taken yet, each with its rows that hold it back ("UTR1 (4, 7), UTR2 (9)"). */
	readonly waiting = computed(() =>
		this.read()
			.waiting.map((payout) => `${payout.payoutReference} (${payout.rows.join(', ')})`)
			.join(', '),
	);
	readonly ready = computed(
		() =>
			!!this.bankAccountId() &&
			this.provider().trim().length >= 2 &&
			this.read().rows.length > 0 &&
			(this.kind() !== 'card_machine' || !!this.locationId() || !!this.methodRowId()),
	);
	/** C-13: payouts chosen to be booked though a row pays its payment beyond what is left of it (their `accept`). */
	readonly accepted = signal<readonly string[]>([]);
	/** The payouts Import would book: not in the books, and chosen when they pay a payment again. */
	readonly fresh = computed(
		() =>
			(this.preview()?.payouts ?? []).filter(
				(p) => !p.already && (!p.accept || this.accepted().includes(p.accept)),
			).length,
	);

	choose(accept: string, chosen: boolean): void {
		this.accepted.update((all) => [...all.filter((one) => one !== accept), ...(chosen ? [accept] : [])]);
	}

	/** C-13: a row's words when it pays more than what is left, each amount in the payment's own currency. */
	beyondWords(beyond: SettlementRowBeyond): { key: string; params: Record<string, string> } {
		const inOwn = (amount: number) => money(amount, beyond.currency);
		const [paid, left, pays, amount] = [beyond.paid, beyond.left, beyond.pays, beyond.amount].map(inOwn) as [
			string,
			string,
			string,
			string,
		];
		const by = beyond.by.map((one) => `${one.provider} ${one.payoutReference}, ${this.day(one.date)}`).join('; ');
		return { key: by ? 'stl_row_beyond' : 'stl_row_beyond_first', params: { amount, paid, left, pays, by } };
	}

	/** The bank Paid into was last filled with by itself (revision 8, E4). */
	private filledBank = '';

	constructor() {
		// Revision 8 (E4): Paid into starts at the gateway's own bank and follows a change of gateway; a bank picked
		// here stays.
		effect(() => {
			const bank = this.defaultBank();
			const chosen = untracked(() => this.bankAccountId());
			if (!chosen || chosen === this.filledBank) this.bankAccountId.set(bank);
			this.filledBank = bank;
		});
	}

	start(kind: SettlementKind): void {
		this.setKind(kind);
	}

	setKind(kind: SettlementKind): void {
		this.kind.set(kind);
		this.pickedRow.set(null);
		this.typedName.set(PROVIDERS[kind]);
	}

	/** Reads the CSV in the browser and guesses its columns and date format from its headings. */
	async readFile(file: File | null | undefined): Promise<void> {
		if (!file) return;
		this.fileName.set(file.name);
		this.problem.set(null);
		this.table.set([]);
		if (!/\.(csv|txt|tsv)$/i.test(file.name)) {
			this.problem.set({ key: 'import_csv_only', params: {} });
			return;
		}
		const rows = parseCsv(await file.text());
		if (!rows.length) {
			this.problem.set({ key: 'bank_import_empty', params: {} });
			return;
		}
		const guess = guessPayoutColumns(rows);
		const date = guess.columns.date;
		this.table.set(rows);
		this.headingAt.set(guess.headingAt);
		this.columns.set(guess.columns);
		this.dateFormat.set(guessDateFormat(date === null ? '' : (rows[guess.headingAt + 1]?.[date] ?? '')));
	}

	setColumn(field: PayoutField, value: string): void {
		this.columns.update((columns) => ({ ...columns, [field]: value === '' ? null : Number(value) }));
	}

	private write(): SettlementImportWrite {
		return {
			kind: this.kind(),
			provider: this.provider().trim(),
			bankAccountId: this.bankAccountId(),
			fileName: this.fileName(),
			rows: this.read().rows,
			locationId: this.kind() === 'card_machine' && !this.methodRowId() ? this.locationId() : null,
			methodRowId: this.methodRowId() || null,
			acceptedPayouts: [...this.accepted()],
		};
	}

	/** Revision 6, C2: a card payout's Matched cell: the card sales of its batches' days, or the days with none. */
	cardMatch(payout: SettlementPreview['payouts'][number]): { key: string; days: string } {
		const all = payout.matched === payout.rows.length;
		const days = [
			...new Set(payout.rows.filter((r) => all || !r.cardSalesPaise).map((r) => this.day(r.salesDate as string))),
		];
		return { key: all ? 'stl_card_sales_of' : 'stl_card_no_sales', days: days.join(', ') };
	}

	async check(): Promise<void> {
		if (!this.ready()) return;
		await this.run(async () => {
			this.accepted.set([]);
			this.preview.set(await firstValueFrom(this.gateway.preview(this.write())));
			this.step.set('check');
		});
	}

	async save(): Promise<void> {
		await this.run(async () => {
			const done = await firstValueFrom(this.gateway.import(this.write()));
			// Closed with its answer first: a success message dismisses every open pop-up, and the page reads its list
			// again only on this one's `true`.
			this.modal.close(true);
			this.notifier.showSuccess(
				this.transloco.translate('stl_saved', { saved: done.saved.length, skipped: done.skipped.length }),
			);
			if (done.unmatched.length)
				this.notifier.showError(
					this.transloco.translate('stl_unmatched_left', { payouts: done.unmatched.join(', ') }),
				);
			if (done.paidBefore.length)
				this.notifier.showError(
					this.transloco.translate('stl_paid_before_left', { payouts: done.paidBefore.join(', ') }),
				);
			if (this.waiting())
				this.notifier.showError(this.transloco.translate('stl_payouts_wait', { payouts: this.waiting() }));
		});
	}

	back(): void {
		this.step.set('map');
	}

	/** F1 check step: the bank the payouts are paid into, by its short name. */
	readonly bankName = computed(
		() => (this.accounts.data()?.items ?? []).find((a) => a.id === this.bankAccountId())?.shortName ?? '—',
	);

	/** F1 check step: a row's money left after its refund taken, what was kept back, its charges and their GST. */
	rowNet(
		row: Pick<SettlementRow, 'grossPaise' | 'refundPaise' | 'keptBackPaise' | 'chargesPaise' | 'gstPaise'>,
	): number {
		return row.grossPaise - (row.refundPaise ?? 0) - row.keptBackPaise - row.chargesPaise - row.gstPaise;
	}

	/** F1 check step: what a row is and what it was matched to, in words, and whether it needs a look. */
	rowWhat(row: SettlementRow): { key: string; params: Record<string, string>; bad: boolean } {
		if (row.refundPaise)
			return row.refundDocument
				? { key: 'stl_row_refund', params: { number: row.refundDocument.number }, bad: false }
				: { key: 'stl_row_refund_none', params: {}, bad: true };
		if (this.kind() === 'card_machine') {
			const days = this.day(row.salesDate as string);
			return row.cardSalesPaise
				? { key: 'stl_card_sales_of', params: { days }, bad: false }
				: { key: 'stl_card_no_sales', params: { days }, bad: true };
		}
		if (!row.paymentId) return { key: 'stl_row_not_matched', params: {}, bad: true };
		const byOrder = row.reference.trim().toLowerCase() === (row.orderNumber ?? '').toLowerCase();
		return { key: byOrder ? 'stl_row_by_order' : 'stl_row_by_gateway', params: {}, bad: false };
	}

	/** F1 phone cards: a row's money as label and value, leaving out a gross a refund row has none of. */
	rowCells(row: SettlementRow): { key: string; value: string }[] {
		return [
			...(row.refundPaise ? [] : [{ key: 'stl_col_gross', value: this.amount(row.grossPaise) }]),
			...(row.refundPaise ? [{ key: 'stl_col_refund', value: this.amount(-row.refundPaise) }] : []),
			...(row.keptBackPaise ? [{ key: 'stl_col_kept_back', value: this.amount(row.keptBackPaise) }] : []),
			{ key: 'stl_col_charges_only', value: this.amount(row.chargesPaise) },
			{ key: 'stl_col_gst', value: this.amount(row.gstPaise) },
			{ key: 'stl_col_row_net', value: this.amount(this.rowNet(row)) },
		];
	}

	/** F1 phone: the payout's money in one line ("gross 7,000.00 · refund taken −480.00 · …"). */
	sumParts(payout: PreviewPayout): { key: string; amount: string }[] {
		return [
			{ key: 'stl_sum_gross', amount: this.amount(payout.grossPaise) },
			...(payout.refundPaise ? [{ key: 'stl_sum_refund', amount: this.amount(-payout.refundPaise) }] : []),
			...(payout.keptBackPaise ? [{ key: 'stl_sum_kept_back', amount: this.amount(payout.keptBackPaise) }] : []),
			{ key: 'stl_sum_charges', amount: this.amount(payout.chargesPaise) },
			{ key: 'stl_sum_gst', amount: this.amount(payout.gstPaise) },
		];
	}

	/** An amount as the payout check writes it: Indian grouping, no rupee sign, a minus sign below nothing. */
	amount(paise: number): string {
		return `${paise < 0 ? '−' : ''}${rupees(paise).slice(1)}`;
	}

	rupees(paise: number): string {
		return rupees(paise);
	}

	day(date: string): string {
		return shortDate(date);
	}

	private async run(work: () => Promise<void>): Promise<void> {
		this.busy.set(true);
		this.problem.set(null);
		try {
			await work();
		} catch (error) {
			this.problem.set(
				refusalWords(error, 'stl_problem_', (key, params) => this.transloco.translate(key, params)),
			);
		} finally {
			this.busy.set(false);
		}
	}
}
