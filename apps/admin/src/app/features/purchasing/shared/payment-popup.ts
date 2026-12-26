import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { EXPENSE_BILL, purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { RupeesPipe, rupees } from '@core/purchasing/purchasing-format';
import { BookOnDeclined, sendOrBookOn } from '@features/accounts/book-on';
import { bankLedgers, cashLedgers } from '@features/accounts/cash-bank-ledgers';
import { askingOverLimit } from '@features/accounts/cash-over-limit';
import { TdsDeduct, amountBeside, tdsWriteOf, type TdsPicked, type TdsWait } from '@features/accounts/tds-deduct';
import { openingProblem } from '@features/business/opening-words';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { PayByLawNotice } from './pay-by-law';

import type { DateFieldId, Ledger, PaymentMode } from '@saha-textile/contracts';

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
	/**
	 * Set on a bill still unpaid when the books started: it is paid through the business's own endpoint, with no TDS
	 * (it was due when the bill was entered in the earlier books).
	 */
	opening?: { businessId: string; version: number };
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
 * voucher (accounts brief D4, decision D5). An expense bill is paid the way its own page pays it, with no proof file;
 * so is a bill still unpaid when the books started.
 * "Paid from" is asked on both kinds whenever the money could have left more than one place: the banks for a transfer,
 * UPI or a cheque; a store's cash box or Cash for cash. Cash above the day's limit for one person asks which exception
 * applies, or that it is paid anyway (audit A-70).
 */
@Component({
	selector: 'app-payment-popup',
	templateUrl: './payment-popup.html',
	imports: [DateBox, NumberDirective, FormsModule, PayByLawNotice, RupeesPipe, TranslocoModule, TdsDeduct],
})
export class PaymentPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly vouchers = inject(SelfInvoicesGateway);
	private readonly expenseBills = inject(ExpenseBillsGateway);
	private readonly openings = inject(PartyOpeningsGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly transloco = inject(TranslocoService);

	readonly bills = signal<readonly PayableBill[]>([]);
	readonly billId = signal<string>('');
	readonly bill = computed(() => this.bills().find((bill) => bill.id === this.billId()) ?? null);
	readonly amount = signal('');
	/** The amount a person typed for this bill; null while it is the one the pop-up filled in. */
	private readonly typed = signal<number | null>(null);
	readonly paidOn = signal('');
	/** Which bill is paid says which days its payment may have: an expense bill's go from the bill's own day. */
	readonly paidOnField = computed((): DateFieldId => {
		const bill = this.bill();
		if (bill?.opening) return 'partyOpeningPayment.paidOn';
		return bill?.expenseBillVersion === undefined ? 'purchasePayment.paidOn' : 'expenseBillPayment.paidOn';
	});
	private readonly dayBox = viewChild(DateBox);
	readonly mode = signal<PaymentMode>('bank_transfer');
	readonly reference = signal('');
	readonly proof = signal<FmPicked | null>(null);
	readonly paidFrom = signal('');
	readonly banks = signal<Ledger[]>([]);
	readonly cash = signal<Ledger[]>([]);
	readonly error = signal<string | null>(null);
	readonly saving = signal(false);
	readonly modes = PAYMENT_MODES;

	/** Only a purchase entry's payment keeps a proof file. */
	readonly takesProof = computed(() => {
		const bill = this.bill();
		return !!bill && bill.expenseBillVersion === undefined && !bill.opening;
	});
	/** Where it can be paid from: the cash ledgers for cash, the banks for every other way. */
	readonly payFrom = computed(() => (this.mode() === 'cash' ? this.cash() : this.banks()));
	/** "Paid from" shows only when it could come from more than one of them. */
	readonly choosesFrom = computed(() => this.payFrom().length > 1);
	/** The ledger picked, when it is one this way of paying can come from. */
	private readonly from = computed(() => this.payFrom().find((ledger) => ledger.id === this.paidFrom())?.id ?? null);
	readonly amountValue = computed(() => parseRupees(this.amount()));
	/** Brief 26 B2: the TDS deducted with this payment; the bill is settled by both. */
	readonly tds = signal<TdsPicked | null>(null);
	/** What a ticked "Deduct TDS" still waits for; nothing is paid until its TDS is known, or the tick is taken off. */
	readonly tdsWait = signal<TdsWait | null>(null);
	readonly amountProblem = computed(() => {
		const value = this.amountValue();
		const bill = this.bill();
		if (!this.amount().trim()) return null;
		if (value === null || value <= 0) return 'payment_amount_invalid';
		if (bill && value + (this.tds()?.amountINR ?? 0) > bill.leftINR + 0.005) return 'payment_amount_over';
		return null;
	});
	/** B2: the share of the bill before GST that what is left to pay settles. */
	readonly tdsBase = computed(() => this.beforeGst(this.bill()?.leftINR ?? 0));
	/** The bill before GST, less what was credited: TDS is worked on no more than this over all of its payments. */
	readonly tdsPaper = computed(() => {
		const bill = this.bill();
		return bill ? this.beforeGst(bill.paidINR + bill.leftINR) : 0;
	});

	/** The share before GST of so much of the bill. */
	private beforeGst(amountINR: number): number {
		const bill = this.bill();
		const share = bill?.taxableINR === undefined ? 1 : bill.taxableINR / bill.totalINR;
		return Math.round(amountINR * share * 100) / 100;
	}

	setAmount(text: string): void {
		this.amount.set(text);
		this.typed.set(parseRupees(text));
	}

	/** B2: TDS chosen: what reaches the payee is what was typed, or what is left less the TDS. */
	pickTds(picked: TdsPicked | null): void {
		this.tds.set(picked);
		const bill = this.bill();
		if (bill) this.amount.set(amountBeside(picked, bill.leftINR, this.typed()));
	}

	start(bills: readonly PayableBill[], billId: string | null = null): void {
		this.bills.set(bills);
		this.choose(billId ?? bills[0]?.id ?? '');
		void this.loadPayFrom();
	}

	/** The banks and the cash it can be paid from; without them the API picks the only bank, or says to choose. */
	private async loadPayFrom(): Promise<void> {
		try {
			const chart = await firstValueFrom(this.ledgers.chart());
			this.banks.set(bankLedgers(chart));
			this.cash.set(cashLedgers(chart));
		} catch {
			// The chart failed to load; paying still works when the books have one bank, and the API says so otherwise.
		}
	}

	/** Choosing a bill fills the amount with what is left on it. */
	choose(id: string): void {
		this.billId.set(id);
		this.typed.set(null);
		const bill = this.bill();
		// A bill whose payee is not known shows no "Deduct TDS": nothing picked for another bill goes with it.
		if (!bill?.supplierId) {
			this.tdsWait.set(null);
			this.tds.set(null);
		}
		if (!bill) this.amount.set('');
		this.pickTds(this.tds());
		this.error.set(null);
	}

	leftText(): string {
		return rupees(this.bill()?.leftINR ?? 0);
	}

	canSave(): boolean {
		return (
			!!this.bill() &&
			!this.saving() &&
			!this.tdsWait() &&
			this.amountValue() !== null &&
			!this.amountProblem() &&
			!!this.paidOn() &&
			!this.dayBox()?.invalid() &&
			(!this.choosesFrom() || !!this.from())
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
		const paid = {
			amountINR: amount,
			paidOn: this.paidOn(),
			mode: this.mode(),
			reference: this.reference().trim() || null,
			paidFromLedgerId: this.choosesFrom() ? this.from() : null,
		};
		const write = { ...paid, tds: tdsWriteOf(this.tds()) };
		const version = bill.expenseBillVersion;
		try {
			// The late-document rule: a payment whose day lies in a shut month is offered the first open day ("Book it
			// on <day>?", saying why); it keeps its own day, only its entry in the books takes the day accepted. Cash above
			// the day's limit for one person is asked about first (audit A-70).
			const send = askingOverLimit(this.modals, async (cashOverLimit, bookOn: string | null) => {
				if (bill.opening) {
					const { businessId, version: openingVersion } = bill.opening;
					const { opening } = await firstValueFrom(
						this.openings.pay(businessId, bill.id, {
							...paid,
							version: openingVersion,
							cashOverLimit,
							bookOn,
						}),
					);
					return opening;
				}
				if (version === undefined) {
					const { entry } = await firstValueFrom(
						this.vouchers.payPurchaseEntry(bill.id, {
							...write,
							proofAssetId: this.proof()?.assetId ?? null,
							cashOverLimit,
							bookOn,
						}),
					);
					return entry;
				}
				const { bill: settled } = await firstValueFrom(
					this.expenseBills.pay(bill.id, {
						...write,
						version,
						cashOverLimit,
						bookOn,
					}),
				);
				return settled;
			});
			this.modal.close(await sendOrBookOn(this.modals, send));
		} catch (error) {
			if (error instanceof BookOnDeclined) {
				this.error.set(this.transloco.translate(error.message));
				return;
			}
			if (bill.opening) {
				this.error.set(openingProblem(this.transloco, error));
				return;
			}
			const own = bill.expenseBillVersion === undefined ? null : EXPENSE_BILL;
			this.error.set(purchaseRefusal(error, this.transloco, own));
		} finally {
			this.saving.set(false);
		}
	}
}
