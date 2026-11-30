import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { PAYMENT_METHOD_KEYS, PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { injectPaymentRoutingQuery } from '@core/fx/fx.gateway';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { apiProblem, shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { DATE_FORMATS, guessDateFormat } from '@features/accounts/banks/statement-columns';
import { rupees } from '@features/accounts/ledger-helpers';
import { parseCsv } from '@features/purchasing/shared/sheet-rows';

import { PAYOUT_FIELDS, guessPayoutColumns, payoutRows, type PayoutColumns, type PayoutField } from './payout-columns';
import { payoutDifference } from './payout-difference';

import type {
	SettlementImportWrite,
	SettlementKind,
	SettlementPreview,
	StatementDateFormat,
} from '@saha-textile/contracts';

/** Revision 9 (F5): the Payment methods kind whose providers a payout kind comes from. */
const PROVIDER_KIND: Partial<Record<SettlementKind, 'card' | 'cashOnDelivery'>> = {
	card_machine: 'card',
	cod: 'cashOnDelivery',
};

/** The provider a kind starts with; any other can be typed (a card machine by its bank's name). */
/** Revision 8 (E4): the gateway a provider's name stands for, as Settings › Payment method keys it. */
const GATEWAY_IDS: Readonly<Record<string, 'ccavenue' | 'paypal' | 'razorpay'>> = {
	ccavenue: 'ccavenue',
	paypal: 'paypal',
	razorpay: 'razorpay',
};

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
	imports: [TranslocoModule, FormsModule],
})
export class SettlementImportPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(SettlementsGateway);
	private readonly banks = inject(BanksGateway);
	private readonly places = inject(LocationsGateway);
	private readonly methods = inject(PaymentMethodsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);

	/** Revision 7, D2: only a payment gateway's file has what it kept back. */
	readonly fields = computed(() =>
		PAYOUT_FIELDS.filter(
			(f) =>
				(f !== 'keptBack' || this.kind() === 'gateway') &&
				((f !== 'terminalId' && f !== 'cardType') || this.kind() === 'card_machine'),
		),
	);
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
	readonly storeChoices = computed(() => (this.stores.data() ?? []).filter((l) => l.active && l.store));
	readonly kinds = SETTLEMENT_KINDS;

	readonly kind = signal<SettlementKind>('gateway');
	readonly locationId = signal('');
	/** Revision 9 (F5): the provider or courier picked from Settings › Payment methods. */
	readonly methodRowId = signal('');
	readonly providerList = injectQuery(() => {
		const kind = PROVIDER_KIND[this.kind()];
		return {
			queryKey: PAYMENT_METHOD_KEYS.providers(kind ?? 'card'),
			// Only fetched for a card machine's or a courier's file (enabled below).
			queryFn: () => firstValueFrom(this.methods.providers(kind as 'card' | 'cashOnDelivery')),
			enabled: !!kind,
		};
	});
	/** The providers to pick from; none (or a gateway file) keeps the typed name and the store. */
	readonly providers = computed(() =>
		PROVIDER_KIND[this.kind()] ? (this.providerList.data()?.providers ?? []) : [],
	);
	readonly providerPicked = computed(() => this.providers().find((p) => p.id === this.methodRowId()) ?? null);
	readonly provider = signal(PROVIDERS.gateway);
	readonly bankAccountId = signal('');
	private readonly routing = injectPaymentRoutingQuery();
	/** Revision 8 (E4): the bank the named gateway pays into now, from Settings › Payment method. */
	readonly gatewayBank = computed(() => {
		const id = this.kind() === 'gateway' ? GATEWAY_IDS[this.provider().trim().toLowerCase()] : undefined;
		const banks = id ? (this.routing.data()?.settings.paysInto[id] ?? []) : [];
		return banks[banks.length - 1]?.bankAccountId ?? '';
	});
	/** The bank Paid into starts at: the gateway's own (revision 8), or the provider's from Payment methods (revision 9). */
	readonly defaultBank = computed(() => this.gatewayBank() || (this.providerPicked()?.bankAccountId ?? ''));

	/** F5: a provider picked: its name goes on the payout, and its machines are matched by terminal ID. */
	pickProvider(id: string): void {
		const picked = this.providers().find((p) => p.id === id);
		this.methodRowId.set(picked ? id : '');
		if (picked) this.provider.set(picked.path.join(' › '));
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
	readonly problem = signal<string | null>(null);

	readonly heading = computed(() => this.table()[this.headingAt()] ?? []);
	readonly read = computed(() => {
		const columns = { ...this.columns(), keptBack: this.kind() === 'gateway' ? this.columns().keptBack : null };
		return payoutRows(this.table(), this.headingAt(), columns, this.dateFormat());
	});
	readonly ready = computed(
		() =>
			!!this.bankAccountId() &&
			this.provider().trim().length >= 2 &&
			this.read().rows.length > 0 &&
			(this.kind() !== 'card_machine' || !!this.locationId() || !!this.methodRowId()),
	);
	readonly fresh = computed(() => (this.preview()?.payouts ?? []).filter((p) => !p.already).length);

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
		this.methodRowId.set('');
		this.provider.set(PROVIDERS[kind]);
	}

	/** Reads the CSV in the browser and guesses its columns and date format from its headings. */
	async readFile(file: File | null | undefined): Promise<void> {
		if (!file) return;
		this.fileName.set(file.name);
		this.problem.set(null);
		this.table.set([]);
		if (!/\.(csv|txt|tsv)$/i.test(file.name)) {
			this.problem.set('import_csv_only');
			return;
		}
		const rows = parseCsv(await file.text());
		if (!rows.length) {
			this.problem.set('bank_import_empty');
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
			this.preview.set(await firstValueFrom(this.gateway.preview(this.write())));
			this.step.set('check');
		});
	}

	async save(): Promise<void> {
		await this.run(async () => {
			const done = await firstValueFrom(this.gateway.import(this.write()));
			this.notifier.showSuccess(
				this.transloco.translate('stl_saved', { saved: done.saved.length, skipped: done.skipped.length }),
			);
			if (done.unmatched.length)
				this.notifier.showError(
					this.transloco.translate('stl_unmatched_left', { payouts: done.unmatched.join(', ') }),
				);
			this.modal.close(true);
		});
	}

	back(): void {
		this.step.set('map');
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
			const [code] = apiProblem(error, 'failed').split(':');
			this.problem.set(`stl_problem_${code}`);
		} finally {
			this.busy.set(false);
		}
	}
}
