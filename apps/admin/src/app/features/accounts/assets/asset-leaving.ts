import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { GST_STATES } from '@saha-textile/core-domain/company';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { ASSET_KEYS, AssetsGateway } from '@core/accounts/assets.gateway';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { BookOnDeclined, sendOrBookOn } from '@features/accounts/book-on';
import { ledgersToPayFrom } from '@features/accounts/cash-bank-ledgers';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { askConfirm } from '@features/purchasing/shared/popups';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { translatedOptions } from '@shared/ui/select/translated-options';

import { assetProblem } from './asset-problem';

import type { AssetDisposalInput, ChartOfAccounts, FixedAsset } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

/** The GST choice for a sale without GST: no rate, so no tax invoice. */
const NO_GST = '';

/** The ledgers an asset entered by mistake can move to: an expense open to hand postings, or Prepaid expenses. */
export function costLedgers(chart: ChartOfAccounts | undefined): { value: string; label: string }[] {
	return (chart?.ledgers ?? [])
		.filter(
			(l) =>
				l.active &&
				((l.nature === 'expense' && l.handPosting) ||
					l.systemKey === 'prepaid_expenses' ||
					l.roles.includes('prepaid_expenses')),
		)
		.map((l) => ({ value: l.id, label: l.name }))
		.sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * How an asset leaves the register: sold, scrapped or given away (posted to the books, with the figures shown first and
 * an undo), or taken out because it was entered as an asset by mistake.
 */
@Component({
	selector: 'app-asset-leaving',
	imports: [
		DateBox,
		FormsModule,
		HasPermissionDirective,
		NgTemplateOutlet,
		NumberDirective,
		RouterLink,
		Select2,
		TranslocoModule,
	],
	templateUrl: './asset-leaving.html',
})
export class AssetLeaving {
	private readonly gateway = inject(AssetsGateway);
	private readonly bills = inject(ExpenseBillsGateway);
	private readonly ledger = inject(LedgerGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly modals = inject(NgbModal);
	private readonly queries = inject(QueryClient);

	readonly asset = input.required<FixedAsset>();
	readonly money = rupees;
	readonly busy = signal(false);

	/** It leaves, or is moved out, on or after the day it was put to use; the credit note comes after the sale. */
	readonly inUse = computed((): DateThing[] => [{ event: 'put_to_use', on: this.asset().putToUseOn }]);
	readonly sold = computed((): DateThing[] => [{ event: 'sold', on: this.asset().disposedOn }]);

	readonly on = signal('');
	readonly price = signal(0);
	readonly receivedIn = signal('');
	readonly gstRate = signal<string>(NO_GST);
	readonly invoiceNumber = signal('');
	readonly buyerName = signal('');
	readonly buyerGstin = signal('');
	readonly stateCode = signal('');
	readonly hsn = signal('');
	readonly extraCgst = signal(0);
	readonly extraSgst = signal(0);
	readonly extraIgst = signal(0);
	readonly voucherNumber = signal('');

	readonly noteNumber = signal('');
	readonly noteOn = signal('');
	readonly noteWhy = signal('');

	readonly mistakeOn = signal('');
	readonly mistakeLedger = signal('');
	readonly mistakeWhy = signal('');

	/** Marked disposed while a disposal posted nothing: posted now, or its journal is named. */
	readonly unposted = computed(() => this.asset().status === 'disposed' && !this.asset().disposal);
	readonly canLeave = computed(() => this.asset().status === 'active' || this.unposted());

	private readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledger.chart()),
		enabled: this.canLeave(),
	}));
	private readonly ownLedgers = computed(() => ledgersToPayFrom(this.chart.data()));
	/** Where the price may go: a bank, or cash but no cash box of a location the person doesn't work at (R4-18). */
	readonly moneyLedgers = computed(() => this.ownLedgers().payFrom.map((l) => ({ value: l.id, label: l.name })));
	/** There is none, because every cash box is at such a location. */
	readonly noBoxHere = computed(() => this.ownLedgers().cashElsewhere && !this.moneyLedgers().length);
	readonly costLedgers = computed(() => costLedgers(this.chart.data()));
	private readonly rates = injectQuery(() => ({
		queryKey: ['gst-rates', this.on()],
		queryFn: () => firstValueFrom(this.bills.gstRates(this.on())),
		enabled: this.canLeave() && !!this.on(),
	}));
	readonly rateOptions = translatedOptions(() => [
		{ value: NO_GST, key: 'assets_no_gst' },
		...(this.rates.data()?.rates ?? [])
			.filter((rate) => rate > 0)
			.map((rate) => ({
				value: String(rate),
				label: `${rate}%`,
			})),
	]);
	readonly stateOptions = GST_STATES.filter((s) => !s.retired).map((s) => ({ value: s.code, label: s.name }));

	/** The disposal as typed, or null while a box it needs is still empty. */
	readonly write = computed<AssetDisposalInput | null>(() => {
		const priced = this.price() > 0;
		const taxed = priced && this.gstRate() !== NO_GST;
		if (!this.on() || (priced && !this.receivedIn())) return null;
		if (
			taxed &&
			(!this.invoiceNumber().trim() ||
				this.buyerName().trim().length < 2 ||
				!this.stateCode() ||
				!/^\d{4}(\d{2}){0,2}$/.test(this.hsn().trim()))
		)
			return null;
		const extra = taxed && this.extraCgst() + this.extraSgst() + this.extraIgst() > 0;
		return {
			on: this.on(),
			proceedsINR: this.price(),
			receivedInLedgerId: priced ? this.receivedIn() : null,
			sale: taxed
				? {
						invoiceNumber: this.invoiceNumber().trim(),
						buyerName: this.buyerName().trim(),
						buyerGstin: this.buyerGstin().trim().toUpperCase() || null,
						stateCode: this.stateCode(),
						hsn: this.hsn().trim(),
						gstRatePct: Number(this.gstRate()),
					}
				: null,
			extraGst: extra
				? { cgstINR: this.extraCgst(), sgstINR: this.extraSgst(), igstINR: this.extraIgst() }
				: null,
			version: this.asset().version,
		};
	});
	readonly preview = injectQuery(() => ({
		queryKey: ASSET_KEYS.disposal(this.asset().id, JSON.stringify(this.write())),
		queryFn: () =>
			firstValueFrom(this.gateway.disposalFigures(this.asset().id, this.write() as AssetDisposalInput)),
		enabled: this.canLeave() && !!this.write(),
		retry: false,
	}));
	/** The figures shown: the disposal's own once posted, else the preview of what is typed. */
	readonly figures = computed(() => this.asset().disposal?.figures ?? (this.write() ? this.preview.data() : null));

	constructor() {
		effect(() => {
			// One marked disposed before keeps the day it was given.
			const asset = this.asset();
			if (asset.status === 'disposed' && !asset.disposal && asset.disposedOn) {
				this.on.set(asset.disposedOn);
				this.price.set(asset.disposalINR ?? 0);
			}
		});
	}

	day(date: string): string {
		return shortDate(date);
	}

	pick(target: 'receivedIn' | 'gstRate' | 'stateCode' | 'mistakeLedger', event: Select2UpdateEvent): void {
		this[target].set(String(event.value ?? ''));
	}

	/** A refusal of the figures or of a posting, in words. */
	problem(error: unknown): string {
		return error instanceof BookOnDeclined
			? this.transloco.translate(error.message)
			: assetProblem(this.transloco, error);
	}

	private async run(work: () => Promise<unknown>, done: string): Promise<void> {
		this.busy.set(true);
		try {
			await work();
			this.notifier.showSuccess(this.transloco.translate(done));
			await this.queries.invalidateQueries({ queryKey: ASSET_KEYS.all });
		} catch (error) {
			this.notifier.showError(this.problem(error));
		} finally {
			this.busy.set(false);
		}
	}

	async dispose(): Promise<void> {
		const write = this.write();
		if (!write) return;
		await this.run(
			() =>
				sendOrBookOn(this.modals, (bookOn) =>
					firstValueFrom(this.gateway.dispose(this.asset().id, { ...write, bookOn })),
				),
			'assets_disposed',
		);
	}

	async journalled(): Promise<void> {
		const { id, version } = this.asset();
		await this.run(
			() =>
				firstValueFrom(
					this.gateway.disposalJournalled(id, { voucherNumber: this.voucherNumber().trim(), version }),
				),
			'assets_disposed',
		);
	}

	async undo(): Promise<void> {
		const { id, tag, version, disposal } = this.asset();
		const done = await askUndo(this.modals, this.transloco, {
			title: 'assets_undo_title',
			body: disposal?.sale
				? 'assets_undo_body_sale'
				: disposal?.voucherId
					? 'assets_undo_body'
					: 'assets_undo_body_journal',
			...(disposal?.sale ? { help: 'assets_undo_help_sale' } : {}),
			params: { tag, number: disposal?.journalNumber ?? '' },
			act: (reason) => firstValueFrom(this.gateway.undoDisposal(id, { reason, version })),
		});
		if (!done) return;
		this.notifier.showSuccess(this.transloco.translate('assets_undone'));
		await this.queries.invalidateQueries({ queryKey: ASSET_KEYS.all });
	}

	/** The sale taken back with the credit note given to the buyer; asked first, since it can't be undone. */
	async creditNote(): Promise<void> {
		const { id, tag, version, disposal } = this.asset();
		const number = this.noteNumber().trim();
		const yes = await askConfirm(this.modals, {
			icon: 'ri-arrow-go-back-line',
			title: 'assets_note_title',
			body: 'assets_note_confirm',
			params: { tag, number, amount: rupees(disposal?.figures?.receivedPaise ?? 0) },
			yes: 'assets_note_save',
		});
		if (!yes) return;
		const write = { number, on: this.noteOn(), reason: this.noteWhy().trim(), version };
		await this.run(
			() =>
				sendOrBookOn(this.modals, (bookOn) =>
					firstValueFrom(this.gateway.saleCreditNote(id, { ...write, bookOn })),
				),
			'assets_note_done',
		);
	}

	async correct(): Promise<void> {
		const { id, tag, version, costINR } = this.asset();
		const ledger = this.costLedgers().find((l) => l.value === this.mistakeLedger());
		if (!ledger) return;
		const yes = await askConfirm(this.modals, {
			icon: 'ri-arrow-left-right-line',
			title: 'assets_mistake_title',
			body: 'assets_mistake_confirm',
			params: { tag, amount: rupees(costINR * 100), ledger: ledger.label },
			yes: 'assets_mistake_move',
		});
		if (!yes) return;
		const write = {
			on: this.mistakeOn(),
			ledgerId: this.mistakeLedger(),
			reason: this.mistakeWhy().trim(),
			version,
		};
		await this.run(
			() => sendOrBookOn(this.modals, (bookOn) => firstValueFrom(this.gateway.correct(id, { ...write, bookOn }))),
			'assets_mistake_done',
		);
	}
}
