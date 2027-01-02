import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { cashProblem } from '@core/cash/cash-refusal';
import { CashGateway } from '@core/cash/cash.gateway';
import { apiIssueParams, apiIssues } from '@core/purchasing/purchasing-format';
import { askingOverLimit } from '@features/accounts/cash-over-limit';
import { rupees } from '@features/accounts/ledger-helpers';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { askReason } from '@features/purchasing/shared/popups';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { istTime, paiseOf } from './cash-format';

import type { CashBox, PettyExpense, PettyExpenseWrite } from '@saha-textile/contracts';

/**
 * O4: a petty expense paid from a box with its sheet open: head, amount, paid to, what for, the bill when it is over
 * the limit set, and the checks before paying (the cash limit to one payee in a day, above which paying asks for an
 * exception or "paid anyway" (audit A-70), and the open sheet). A GST bill's tax is claimed only when the bill shows our GSTIN; on a head whose credit is usually blocked it stays in
 * the expense unless the person says why it can be claimed (audit A-71). The rates offered are the API's, by the bill's
 * date.
 */
@Component({
	selector: 'app-cash-petty-popup',
	imports: [
		DateBox,
		NumberDirective,
		TranslocoModule,
		FormsModule,
		TitleCaseDirective,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './petty-popup.html',
})
export class CashPettyPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly gateway = inject(CashGateway);
	private readonly transloco = inject(TranslocoService);

	readonly rates = computed(() => this.checks.data()?.gstRates ?? []);
	readonly box = signal<CashBox | null>(null);
	readonly heads = signal<{ id: string; name: string }[]>([]);
	readonly head = signal('');
	readonly amount = signal('');
	readonly paidTo = signal('');
	readonly whatFor = signal('');
	readonly bill = signal<FmPicked | null>(null);
	readonly gstOn = signal(false);
	readonly gstin = signal('');
	readonly supplier = signal('');
	readonly billNumber = signal('');
	readonly billDate = signal('');
	private readonly billDay = viewChild(DateBox);
	readonly rate = signal<number | null>(null);
	/** The bill names our GSTIN; without it no credit is allowed. */
	readonly showsOurGstin = signal(false);
	/** What the person chose; until they do, a head whose credit is usually blocked starts as blocked. */
	private readonly creditChosen = signal<'claim' | 'blocked' | null>(null);
	readonly reason = signal('');
	readonly busy = signal(false);
	readonly problem = signal<{ key: string; params: Record<string, string> } | null>(null);
	readonly inr = (paise: number | undefined) => (paise === undefined ? '—' : rupees(paise));
	readonly time = istTime;

	readonly paise = computed(() => paiseOf(this.amount()));
	readonly checks = injectQuery(() => {
		const box = this.box();
		return {
			queryKey: [
				'cash',
				'petty-check',
				box?.id,
				this.paidTo(),
				this.paise(),
				this.gstOn() ? [this.head(), this.billDate()] : null,
			],
			// Runs only when enabled, so there is a box.
			queryFn: () =>
				firstValueFrom(
					this.gateway.pettyCheck((box as CashBox).id, this.paidTo(), this.paise() ?? 0, {
						...(this.gstOn() && this.head() ? { headLedgerId: this.head() } : {}),
						...(this.gstOn() && this.billDate() ? { billDate: this.billDate() } : {}),
					}),
				),
			enabled: !!box,
			// The last answer stays while a letter typed asks again, so the rate list and the checks don't blink.
			placeholderData: keepPreviousData,
		};
	});
	/** Why the head's credit is usually blocked; null when it isn't. */
	readonly blocked = computed(() => (this.gstOn() ? (this.checks.data()?.creditBlocked ?? null) : null));
	/** Whether the tax is claimed: never without our GSTIN on the bill. */
	readonly credit = computed<'claim' | 'blocked'>(() =>
		this.showsOurGstin() ? (this.creditChosen() ?? (this.blocked() ? 'blocked' : 'claim')) : 'blocked',
	);
	/** A claim on a head whose credit is usually blocked says why. */
	readonly reasonNeeded = computed(() => this.credit() === 'claim' && !!this.blocked());
	readonly ready = computed(() => {
		const checks = this.checks.data();
		const gstReady =
			!this.gstOn() ||
			(/^\d{2}[A-Z0-9]{13}$/.test(this.gstin().toUpperCase()) &&
				!!this.billNumber() &&
				!!this.billDate() &&
				!this.billDay()?.invalid() &&
				this.rate() !== null &&
				(!this.reasonNeeded() || !!this.reason().trim()));
		return (
			!!checks &&
			// Not on the last answer kept on screen while these fields are asked about.
			!this.checks.isPlaceholderData() &&
			checks.sheetOpen &&
			(!checks.billNeeded || !!this.bill()) &&
			!!this.head() &&
			this.paise() !== null &&
			!!this.paidTo().trim() &&
			!!this.whatFor().trim() &&
			gstReady
		);
	});

	use(options: { box: CashBox; heads: { id: string; name: string }[]; today: string }): void {
		this.box.set(options.box);
		this.heads.set(options.heads);
		this.billDate.set(options.today);
	}

	setCredit(credit: 'claim' | 'blocked'): void {
		this.creditChosen.set(credit);
	}

	setRate(rate: number | ''): void {
		this.rate.set(rate === '' ? null : rate);
	}

	async pickBill(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'cash_pick_bill',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.[0]) this.bill.set(picked[0]);
	}

	async pay(): Promise<void> {
		const box = this.box() as CashBox;
		const write: PettyExpenseWrite = {
			boxId: box.id,
			headLedgerId: this.head(),
			amountPaise: this.paise() as number,
			paidTo: this.paidTo().trim(),
			whatFor: this.whatFor().trim(),
			billMediaId: this.bill()?.assetId ?? null,
			gst: this.gstOn()
				? {
						supplierGstin: this.gstin().trim().toUpperCase(),
						supplierName: this.supplier().trim(),
						billNumber: this.billNumber().trim(),
						billDate: this.billDate(),
						// A GST bill is ready only with a rate picked.
						ratePercent: this.rate() as number,
						showsOurGstin: this.showsOurGstin(),
						credit: this.credit(),
						creditReason: this.reasonNeeded() ? this.reason().trim() : '',
					}
				: null,
		};
		this.busy.set(true);
		this.problem.set(null);
		try {
			const paid = await this.payOrSayWhy(write);
			if (paid) this.modal.close(paid);
		} catch (error) {
			this.problem.set(cashProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	/**
	 * Pays. When the same person was already paid the same amount today and no supplier's bill is named, the pop-up names
	 * that payment and asks why this is another one; the reason goes with it. Null when it was closed: nothing is paid.
	 * Cash above the day's limit for one person is asked about first, once for the payment.
	 */
	private async payOrSayWhy(write: PettyExpenseWrite): Promise<PettyExpense | null> {
		const send = askingOverLimit(this.modals, (cashOverLimit, more: Pick<PettyExpenseWrite, 'sameAgainReason'>) =>
			firstValueFrom(this.gateway.pay({ ...write, ...more, cashOverLimit })),
		);
		try {
			return await send({});
		} catch (error) {
			if (apiIssues(error)[0]?.code !== 'petty_same_payment') throw error;
			return (await askReason(this.modals, {
				title: 'petty_same_title',
				body: 'petty_same_body',
				params: {
					number: apiIssueParams(error)['number'],
					payee: write.paidTo,
					amount: rupees(write.amountPaise),
				},
				label: 'reason',
				help: 'petty_same_help',
				confirm: 'petty_same_confirm',
				act: (reason) =>
					send({ sameAgainReason: reason }).catch((again: unknown) => {
						const known = cashProblem(again, this.transloco);
						throw { error: { message: this.transloco.translate(known.key, known.params) } };
					}),
			})) as PettyExpense | null;
		}
	}
}
