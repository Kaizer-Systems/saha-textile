import { NgTemplateOutlet } from '@angular/common';
import { Component, input, model, output } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';

import { ledgerOf, type OwnWay, paidByHand, type RefundRowChoice, wayChoices } from '@core/accounts/refund-choice';
import { rowChoice, type RefundTable, type RefundTableRow } from '@core/accounts/refund-table';
import { tableAmount } from '@core/gift-cards/gift-card-words';

import { BuyerAskedFields } from './buyer-asked-fields';
import { NO_LEDGERS_WORDS, type NoCash, type NoLedgers } from './cash-bank-ledgers';

import type { RefundRowResult } from '@core/accounts/refund-result';
import type { BuyerAskedHow, Ledger, RefundWayHow } from '@saha-textile/contracts';

/** The words of a way that is not the row's own, under "Change" (pictures a2, a3). */
const WAY_WORDS: Record<'bank_transfer' | 'cash' | 'wallet', { label: string; help: string }> = {
	bank_transfer: { label: 'rf_choose_bank_transfer', help: 'rf_own_bank_transfer_help' },
	cash: { label: 'rf_choose_cash', help: 'rf_own_cash_help' },
	wallet: { label: 'rf_choose_wallet_asked', help: 'rf_wallet_asked_help' },
};

/**
 * Brief "Refunds, fees and draft entries" §1 (owner, 16 Dec 2026; R1–R4 approved 18 Dec; pictures a1–a6): the one refund
 * table of Cancel and refund, Cancel pieces still at the shop, Start a return and a credit note's Refund now. One row per
 * payment with where it goes by default in plain words. A rupee row has the purchase bill form's underlined small
 * "Change" link, which opens the row's choices inside its cell: its own way, by bank transfer, in cash, then the buyer's
 * shop wallet if the buyer asked. Gift card, wallet and PayPal rows stay as they are. On phones each row is its own
 * bordered card, as the purchase check screen does.
 */
@Component({
	selector: 'app-refund-ways-table',
	imports: [FormsModule, TranslocoModule, NgTemplateOutlet, BuyerAskedFields],
	templateUrl: './refund-ways-table.html',
})
export class RefundWaysTable {
	readonly table = input.required<RefundTable>();
	/** Cash ledgers ("Cash in hand") and bank ledgers ("HDFC Bank") money paid by hand leaves from. */
	readonly cashLedgers = input<readonly Ledger[]>([]);
	readonly bankLedgers = input<readonly Ledger[]>([]);
	/** Once they were read: what to say where a way has no account to pay from, in place of an empty list. */
	readonly noLedgers = input<NoLedgers | null>(null);
	/** The same for cash, when that is another reason than for the banks. */
	readonly noCash = input<NoCash | null>(null);
	/** The order has a customer account, so the buyer's shop wallet is offered (R4). */
	readonly walletAskable = input(false);
	/** Start a return: nothing is paid yet, so a way asks for no ledger or reference (typed at Refund now). */
	readonly planOnly = input(false);
	/** Keeps the fields' ids apart when more than one popup is on the page. */
	readonly prefix = input('rf');
	/**
	 * B7-RF3 (owner, 22 Dec 2026; picture r7-rf3-result): once Cancel and refund has been answered, each row's result in
	 * the table's order. The last column reads "Result" with each voucher's pill and words, and Back what went back.
	 */
	readonly results = input<readonly RefundRowResult[] | null>(null);
	/** A row's "Open RF/…" link: the voucher to open. */
	readonly openVoucher = output<string>();
	/** Each rupee row's choice, by payment; a row not in it goes back its own way. */
	readonly choices = model<Readonly<Record<string, RefundRowChoice>>>({});
	/** The table's amounts as the pictures write them, without ₹ ("3,000.00"). */
	readonly plain = tableAmount;

	/** What went back of a row: its result once answered, else what the table plans. */
	back(row: RefundTableRow, index: number): number {
		return this.results()?.[index]?.backINR ?? row.backINR;
	}

	choiceOf(row: RefundTableRow): RefundRowChoice {
		return rowChoice(row, this.choices());
	}

	ways(row: RefundTableRow): RefundWayHow[] {
		return wayChoices(row.own as OwnWay, this.walletAskable());
	}

	/** A choice's words: the row's own way as the row says it, the others from the list. */
	label(row: RefundTableRow, how: RefundWayHow): { own: boolean; label: string; help: string } {
		if (how === row.own) return { own: true, label: row.label, help: row.openHelp };
		const words = WAY_WORDS[how as keyof typeof WAY_WORDS];
		return { own: false, label: words.label, help: words.help };
	}

	/** The ledgers a way pays from: cash ledgers for cash, our bank accounts for the others. */
	ledgersFor(how: RefundWayHow): readonly Ledger[] {
		return how === 'cash' ? this.cashLedgers() : this.bankLedgers();
	}

	/** The words where a way has no account to pay from; null while there is one, or while they are being read. */
	noneFor(how: RefundWayHow): string | null {
		const why = (how === 'cash' && this.noCash()) || this.noLedgers();
		return why && !this.ledgersFor(how).length ? NO_LEDGERS_WORDS[why] : null;
	}

	/** The ledger shown picked: the one chosen, else the first of its kind (as drawn: "HDFC Bank", "Cash in hand"). */
	ledgerShown(row: RefundTableRow): string {
		return ledgerOf(this.choiceOf(row), { cash: this.cashLedgers(), bank: this.bankLedgers() });
	}

	/** The fields a way asks for while it is picked: none at Start a return, except the buyer's request. */
	asks(how: RefundWayHow): 'reference' | 'ledger' | 'asked' | null {
		if (how === 'wallet') return 'asked';
		if (this.planOnly() || how === 'gateway') return null;
		return paidByHand(how) ? 'ledger' : 'reference';
	}

	/** The reference's label: the machine's refund reference, a cash receipt or note, or a UTR. */
	referenceLabel(how: RefundWayHow): string {
		if (how === 'card_machine') return 'rf_machine_reference';
		return how === 'cash' ? 'rf_receipt_or_note' : 'cn_refund_reference';
	}

	private set(row: RefundTableRow, patch: Partial<RefundRowChoice>): void {
		this.choices.update((all) => ({ ...all, [row.paymentId]: { ...this.choiceOf(row), ...patch } }));
	}

	change(row: RefundTableRow): void {
		this.set(row, { open: true });
	}

	pick(row: RefundTableRow, how: RefundWayHow): void {
		// Another way pays from another kind of ledger: its first one shows picked again.
		this.set(row, { how, ledgerId: '' });
	}

	setLedger(row: RefundTableRow, ledgerId: string): void {
		this.set(row, { ledgerId });
	}

	setReference(row: RefundTableRow, reference: string): void {
		this.set(row, { reference });
	}

	setAskedHow(row: RefundTableRow, askedHow: BuyerAskedHow | ''): void {
		this.set(row, { askedHow });
	}

	setAskedWords(row: RefundTableRow, askedWords: string): void {
		this.set(row, { askedWords });
	}

	/** Ids kept apart per layout (the table, and the cards on a phone) and per row. */
	id(layout: string, row: RefundTableRow, field: string): string {
		return `${this.prefix()}_${layout}_${row.paymentId}_${field}`;
	}
}
