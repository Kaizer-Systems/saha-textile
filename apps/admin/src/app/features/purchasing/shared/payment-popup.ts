import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { firstValueFrom } from 'rxjs';

import { booksRefusalKey } from '@core/accounts/books-refusal';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { ExpenseBillsGateway, expenseBillProblemKey } from '@core/purchasing/expense-bills.gateway';
import { RupeesPipe, apiIssueParams, apiProblem, rupees } from '@core/purchasing/purchasing-format';
import { BookOnDeclined, sendOrBookOn } from '@features/accounts/book-on';
import { bankLedgers } from '@features/accounts/cash-bank-ledgers';
import { TdsDeduct, tdsWriteOf, type TdsPicked } from '@features/accounts/tds-deduct';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import type { Ledger, PaymentMode } from '@saha-textile/contracts';

/** A posted bill that still has something to pay, as the popup lists it. */
export interface PayableBill {
	id: string;
	number: string;
	billNumber: string;
	totalINR: number;
	paidINR: number;
	leftINR: number;
	/**
	 * Set on an expense bill (brief 25 EB1): it is paid through its own endpoint, which checks the bill's version and
	 * takes the bank it was paid from. A purchase entry leaves it out.
	 */
	expenseBillVersion?: number;
	/** Brief 26 B2: the payee, for TDS; without it the pop-up offers no TDS. */
	supplierId?: string;
	/** B2: the bill before GST, so TDS is offered on the share of it this payment settles. */
	taxableINR?: number;
}

export const PAYMENT_MODES: readonly PaymentMode[] = ['bank_transfer', 'upi', 'cheque', 'cash'];

/** Rupees as typed ("1,83,750" or "183750.5") → a number, or null when it is not one. */
export function parseRupees(text: string): number | null {
	const cleaned = text.replace(/[₹,\s]/g, '');
	if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
	return Number(cleaned);
}

/**
 * Record a payment against a posted bill (p11), from the purchase entry or from the supplier
 * page (s03), where a bill picker is shown first. Part payments are fine; the entry reads Part
 * paid until the rest is in. No bank account numbers are asked for or kept. Every payment gets its own payment
 * voucher (accounts brief D4, decision D5). An expense bill is paid the way its own page pays it: no proof file, and
 * "Paid from" when a transfer could come from more than one bank.
 */
@Component({
	selector: 'app-payment-popup',
	templateUrl: './payment-popup.html',
	imports: [NumberDirective, FormsModule, RupeesPipe, TranslocoModule, TdsDeduct],
})
export class PaymentPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly vouchers = inject(SelfInvoicesGateway);
	private readonly expenseBills = inject(ExpenseBillsGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly transloco = inject(TranslocoService);

	readonly bills = signal<readonly PayableBill[]>([]);
	readonly billId = signal<string>('');
	readonly bill = computed(() => this.bills().find((bill) => bill.id === this.billId()) ?? null);
	readonly amount = signal('');
	readonly paidOn = signal(istDay(new Date()));
	readonly mode = signal<PaymentMode>('bank_transfer');
	readonly reference = signal('');
	readonly proof = signal<FmPicked | null>(null);
	readonly paidFrom = signal('');
	readonly banks = signal<Ledger[]>([]);
	readonly error = signal<string | null>(null);
	readonly saving = signal(false);
	readonly modes = PAYMENT_MODES;
	readonly today = istDay(new Date());

	readonly isExpenseBill = computed(() => this.bill()?.expenseBillVersion !== undefined);
	/** "Paid from" shows only for an expense bill, when a transfer could come from more than one bank. */
	readonly choosesBank = computed(() => this.isExpenseBill() && this.mode() !== 'cash' && this.banks().length > 1);
	readonly amountValue = computed(() => parseRupees(this.amount()));
	/** Brief 26 B2: the TDS deducted with this payment; the bill is settled by both. */
	readonly tds = signal<TdsPicked | null>(null);
	readonly amountProblem = computed(() => {
		const value = this.amountValue();
		const bill = this.bill();
		if (!this.amount().trim()) return null;
		if (value === null || value <= 0) return 'payment_amount_invalid';
		if (bill && value + (this.tds()?.amountINR ?? 0) > bill.leftINR + 0.005) return 'payment_amount_over';
		return null;
	});
	/** B2: the share of the bill before GST that what is left to pay settles. */
	readonly tdsBase = computed(() => {
		const bill = this.bill();
		if (!bill) return 0;
		const share = bill.taxableINR === undefined ? 1 : bill.taxableINR / bill.totalINR;
		return Math.round(bill.leftINR * share * 100) / 100;
	});

	/** B2: TDS chosen: what reaches the payee is what is left less the TDS. */
	pickTds(picked: TdsPicked | null): void {
		this.tds.set(picked);
		const bill = this.bill();
		if (bill) this.amount.set(String(Math.round((bill.leftINR - (picked?.amountINR ?? 0)) * 100) / 100));
	}

	start(bills: readonly PayableBill[], billId: string | null = null): void {
		this.bills.set(bills);
		this.choose(billId ?? bills[0]?.id ?? '');
		if (bills.some((bill) => bill.expenseBillVersion !== undefined)) void this.loadBanks();
	}

	/** The bank ledgers an expense bill can be paid from; without them the API picks the only bank, or says to choose. */
	private async loadBanks(): Promise<void> {
		try {
			this.banks.set(bankLedgers(await firstValueFrom(this.ledgers.chart())));
		} catch {
			// The chart failed to load; paying still works when the books have one bank, and the API says so otherwise.
		}
	}

	/** Choosing a bill fills the amount with what is left on it. */
	choose(id: string): void {
		this.billId.set(id);
		const bill = this.bill();
		this.amount.set(bill ? String(bill.leftINR) : '');
		this.error.set(null);
	}

	leftText(): string {
		return rupees(this.bill()?.leftINR ?? 0);
	}

	canSave(): boolean {
		return (
			!!this.bill() &&
			!this.saving() &&
			this.amountValue() !== null &&
			!this.amountProblem() &&
			!!this.paidOn() &&
			(!this.choosesBank() || !!this.paidFrom())
		);
	}

	/** Proof: a screenshot or PDF of the transfer, from Media (any file). */
	async pickProof(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'payment_pick_proof',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.[0]) this.proof.set(picked[0]);
	}

	async save(): Promise<void> {
		const bill = this.bill();
		const amount = this.amountValue();
		if (!bill || amount === null || !this.canSave()) return;
		this.saving.set(true);
		this.error.set(null);
		const write = {
			amountINR: amount,
			paidOn: this.paidOn(),
			mode: this.mode(),
			reference: this.reference().trim() || null,
			tds: tdsWriteOf(this.tds()),
		};
		const version = bill.expenseBillVersion;
		try {
			// The late-document rule: a payment whose day lies in a shut month is offered the first open day ("Book it
			// on <day>?", saying why); it keeps its own day, only its entry in the books takes the day accepted.
			const paid = await sendOrBookOn(this.modals, async (bookOn) => {
				if (version === undefined) {
					const { entry } = await firstValueFrom(
						this.vouchers.payPurchaseEntry(bill.id, {
							...write,
							proofAssetId: this.proof()?.assetId ?? null,
							bookOn,
						}),
					);
					return entry;
				}
				const { bill: settled } = await firstValueFrom(
					this.expenseBills.pay(bill.id, {
						...write,
						paidFromLedgerId: this.choosesBank() ? this.paidFrom() : null,
						version,
						bookOn,
					}),
				);
				return settled;
			});
			this.modal.close(paid);
		} catch (error) {
			if (error instanceof BookOnDeclined) {
				this.error.set(this.transloco.translate(error.message));
				return;
			}
			const message = apiProblem(error, this.transloco.translate('purchasing_action_failed'));
			const values = apiIssueParams(error);
			const known =
				bill.expenseBillVersion === undefined
					? booksRefusalKey(message, values)
					: expenseBillProblemKey(message, values);
			this.error.set(known ? this.transloco.translate(known.key, known.params) : message);
		} finally {
			this.saving.set(false);
		}
	}
}
