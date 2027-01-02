import { Component, inject, input, output } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';

import { money } from '@core/orders/order-format';
import { rupees, shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { ActsAtDirective } from '@shared/directives/acts-at.directive';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';

import type { ChargebackRecovery, OrderPayment, PaymentDispute } from '@saha-textile/contracts';

/** What a dispute block asks the order page to do. */
export interface DisputeAction {
	kind: 'confirm' | 'discard' | 'close' | 'recovery' | 'writeOff' | 'approve' | 'printReceipt' | 'letGo';
	dispute: PaymentDispute;
	/** printReceipt: which payment back. */
	index?: number;
}

/** One fact line of a block: its label key and the words beside it. */
export interface DisputeFact {
	label: string;
	value: string;
}

/** The shortest reason the API takes for letting an order go on; the spec holds it to the contract's. */
export const LET_GO_LEAST = 10;

/**
 * Wallet brief W13–W17 (approved 30 Nov): one block per PayPal dispute or chargeback inside the order's Payments card,
 * in the payment-request block's own markup: a draft to confirm or discard, an open case, how it ended, and what the
 * customer still owes, with payments back and a write-off.
 */
@Component({
	selector: 'app-order-disputes',
	templateUrl: './order-disputes.html',
	imports: [ActsAtDirective, TranslocoModule, HasPermissionDirective],
})
export class OrderDisputes {
	private readonly transloco = inject(TranslocoService);

	readonly disputes = input.required<readonly PaymentDispute[]>();
	readonly payments = input<readonly OrderPayment[]>([]);
	readonly staff = input<ReadonlyMap<string, string>>(new Map());
	readonly canApprove = input(false);
	/** A-46: the disputes that hold the order now, by their id. */
	readonly holding = input<readonly string[]>([]);
	readonly act = output<DisputeAction>();

	private readonly t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);

	pill(dispute: PaymentDispute): string {
		return {
			draft: 'pending',
			open: 'awaiting_for_approval',
			won: 'success',
			lost: 'danger',
			discarded: 'cancelled',
		}[dispute.status];
	}

	title(dispute: PaymentDispute): string {
		return `${this.t(`dsp_what_${dispute.kind}`)} ${dispute.caseId}`;
	}

	/** The block's facts, in the drawn order for its stage. */
	facts(dispute: PaymentDispute): DisputeFact[] {
		const facts: DisputeFact[] = [];
		const add = (label: string, value: string) => facts.push({ label: this.t(label), value });
		const paid = this.payments().find((p) => p.id === dispute.paymentId);
		const disputed = money(dispute.amount, dispute.currency);
		const reason = this.reason(dispute);
		if (dispute.status === 'draft') {
			add(
				'dsp_fact_reported',
				this.t(`dsp_reported_${dispute.source}`, { when: shortDateTime(dispute.createdAt) }),
			);
			add('dsp_fact_reason', reason);
		} else {
			add(
				'dsp_fact_case',
				this.t('dsp_case_line', {
					caseId: dispute.caseId,
					kind: this.t(`dsp_kind_${dispute.kind}`),
					reason,
					date: shortDate(dispute.openedOn),
				}),
			);
		}
		if (dispute.status === 'draft' || dispute.status === 'open')
			add(
				'dsp_fact_disputed',
				!paid || paid.amount === dispute.amount
					? this.t('dsp_disputed_whole', { amount: disputed })
					: this.t('dsp_disputed_part', { amount: disputed, paid: money(paid.amount, paid.currency) }),
			);
		if (dispute.status === 'open' && dispute.heldINR) {
			add(
				'dsp_fact_held',
				this.t(dispute.moneyFrom === 'bank' ? 'dsp_held_bank' : 'dsp_held_balance', {
					amount: rupees(dispute.heldINR),
					unit: money(1, dispute.currency),
					rate: rupees(Math.round((dispute.heldINR / dispute.amount) * 100) / 100),
				}),
			);
			add(
				'dsp_fact_fee',
				dispute.gstInvoice && dispute.feeGstINR
					? this.t('dsp_fee_gst', { fee: rupees(dispute.feeINR), gst: rupees(dispute.feeGstINR) })
					: rupees(dispute.feeINR),
			);
		}
		if ((dispute.status === 'draft' || dispute.status === 'open') && dispute.walletHeldINR > 0)
			add(
				'dsp_fact_wallet',
				this.t(dispute.status === 'draft' ? 'dsp_wallet_held_long' : 'dsp_wallet_held', {
					amount: rupees(dispute.walletHeldINR),
				}),
			);
		if (dispute.status === 'open' && dispute.confirmedAt)
			add('dsp_fact_confirmed', this.by(dispute.confirmedAt, dispute.confirmedBy));
		const discard = dispute.status === 'discarded' && dispute.discards?.at(-1);
		if (discard) add('dsp_fact_discarded', `${this.by(discard.at, discard.by)}: “${discard.reason}”`);
		if (dispute.close) {
			const close = dispute.close;
			add('dsp_fact_closed', this.t(`dsp_closed_${close.outcome}`, { date: shortDate(close.on) }));
			const parts =
				close.outcome === 'won'
					? [['dsp_settled_back', close.backINR] as const]
					: ([
							['dsp_settled_wallet', close.walletINR],
							['dsp_settled_advance', close.advanceINR],
							['dsp_settled_note', close.creditNoteINR],
							['dsp_settled_owed', close.receivableINR],
						] as const);
			add(
				'dsp_fact_settled',
				[...parts, ['dsp_settled_exchange', close.differenceINR] as const]
					.filter(([, amount]) => amount !== 0)
					.map(([key, amount]) => this.t(key, { amount: rupees(Math.abs(amount)) }))
					.join(' · '),
			);
		}
		return facts;
	}

	/**
	 * W18: a payment back with the way it came, where it landed and its reference ("UTR", "Approval code"); one recorded
	 * before W18 (a books ledger picked) keeps its amount and reference only.
	 */
	private paidBack(r: ChargebackRecovery): string {
		const amount = rupees(r.amountINR);
		const receipt = r.receiptNumber ? ` · ${r.receiptNumber}` : '';
		if (!r.method) return this.t('dsp_owed_paid', { amount, reference: r.reference }) + receipt;
		const name = r.methodName;
		const method =
			(name && ((this.transloco.getActiveLang() === 'bn' && name.bn) || name.en)) ||
			this.t(`ord_method_${r.method}`);
		const phrase = r.instrumentName
			? this.t('dsp_owed_paid_into', { amount, method, into: r.instrumentName })
			: this.t('dsp_owed_paid_by', { amount, method });
		const label =
			r.method === 'cash'
				? ''
				: `${this.t(r.method === 'card' ? 'ord_reference_card' : 'ord_reference_bankTransfer')} `;
		return `${phrase} · ${label}${r.reference}${receipt}`;
	}

	/** What a lost case leaves the customer owing: owed, paid back, an approved write-off, and what is left. */
	owed(
		dispute: PaymentDispute,
	): { left: number; lines: string[]; receipts: (number | null)[]; asked: boolean; written: boolean } | null {
		const owedINR = dispute.close?.receivableINR ?? 0;
		if (dispute.status !== 'lost' || owedINR <= 0) return null;
		const paidINR = dispute.recoveries.reduce((sum, r) => sum + r.amountINR, 0);
		const writeOff = dispute.writeOff;
		const written = !!writeOff?.approvedAt;
		// W17 as drawn: "4 Jan 2027: paid ₹2,200 by UPI into HDFC Bank ··4410 · UTR 600412873310".
		const lines = dispute.recoveries.map((r) => `${shortDate(r.on)}: ${this.paidBack(r)}`);
		if (writeOff)
			lines.push(
				written
					? `${shortDate(writeOff.on as string)}: ${this.t('dsp_owed_written', { amount: rupees(writeOff.amountINR) })}`
					: `${shortDateTime(writeOff.requestedAt)}: ${this.t('dsp_owed_asked', {
							amount: rupees(writeOff.amountINR),
							name: this.name(writeOff.requestedBy),
							reason: writeOff.reason,
						})} · ${this.t('dsp_owed_waiting')}`,
			);
		return {
			left:
				Math.round((owedINR - paidINR - (written ? (writeOff as { amountINR: number }).amountINR : 0)) * 100) /
				100,
			lines,
			// Wallet brief v5 (Q21 A): each payment back with a receipt number can print it; the write-off line can't.
			receipts: lines.map((_line, at) => (dispute.recoveries[at]?.receiptNumber ? at : null)),
			asked: !!writeOff && !written,
			written,
		};
	}

	/** Wallet brief v5: ask the order page to print a payment back's receipt. */
	printReceipt(dispute: PaymentDispute, index: number): void {
		this.act.emit({ kind: 'printReceipt', dispute, index });
	}

	/** The gateway's reason in words, or as the gateway gave it. */
	reason(dispute: PaymentDispute): string {
		const key = `dsp_reason_${dispute.gatewayReason}`;
		const words = this.t(key);
		return words === key ? dispute.gatewayReason || '—' : words;
	}

	inr(value: number): string {
		return rupees(value);
	}

	private by(at: string, id: string | null): string {
		return this.t('dsp_by_line', { when: shortDateTime(at), name: this.name(id) });
	}

	private name(id: string | null): string {
		return (id && this.staff().get(id)) || '—';
	}
}
