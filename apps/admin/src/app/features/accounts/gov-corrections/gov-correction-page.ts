import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import {
	GOV_CORRECTION_KEYS,
	GovCorrectionsGateway,
	govCorrectionProblemKey,
} from '@core/accounts/gov-corrections.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { apiProblem } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { bankLedgers } from '../cash-bank-ledgers';
import { toPaise } from '../ledger-helpers';
import { GovCorrectionFormPopup } from './gov-correction-form';
import { dayWords, figure, inr, ORDER_FORMS, periodWords, type Translate } from './gov-correction-words';

import type {
	EditLogEntry,
	GovCorrectionOutcome,
	GovCorrectionPart,
	GovCorrectionPaymentKind,
	GovCorrectionSplit,
	GovCorrectionView,
	Ledger,
} from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

const PARTS: readonly GovCorrectionPart[] = ['taxPaise', 'interestPaise', 'lateFeePaise', 'penaltyPaise'];
const total = (split: GovCorrectionSplit) => PARTS.reduce((sum, part) => sum + split[part], 0);
const minus = (a: GovCorrectionSplit, b: GovCorrectionSplit): GovCorrectionSplit => ({
	taxPaise: Math.max(0, a.taxPaise - b.taxPaise),
	interestPaise: Math.max(0, a.interestPaise - b.interestPaise),
	lateFeePaise: Math.max(0, a.lateFeePaise - b.lateFeePaise),
	penaltyPaise: Math.max(0, a.penaltyPaise - b.penaltyPaise),
});
const rupeesOf = (paise: number) => (paise ? String(paise / 100) : '');
const HISTORY_ICONS: Record<string, string> = {
	'govCorrection.record': 'ri-file-add-line',
	'govCorrection.appeal': 'ri-scales-3-line',
	'govCorrection.correction_filed': 'ri-send-plane-line',
	'govCorrection.closed': 'ri-checkbox-circle-line',
	'govCorrection.edit': 'ri-edit-line',
	'govCorrection.payment': 'ri-bank-line',
	'govCorrection.decision': 'ri-auction-line',
};

/** One row of the history beneath a correction: what happened, when, who, and in words. */
export interface HistoryRow {
	icon: string;
	title: string;
	when: string;
	who: string;
	line: string;
}

/** The history beneath a correction, from its audit log (recorded, appeal filed, paid, decided…), oldest first. */
export function historyRows(entries: readonly EditLogEntry[], view: GovCorrectionView, t: Translate): HistoryRow[] {
	const parts = PARTS.filter((part) => view.demand[part] > 0).map((part) => t(`govc_part_word_${part}`));
	const partsWords =
		parts.length > 1 ? `${parts.slice(0, -1).join(', ')} ${t('govc_and')} ${parts.at(-1)}` : parts.join('');
	return entries.map((entry) => {
		const m = entry.metadata as Record<string, string | number | null | undefined>;
		const action = entry.action;
		let title = action;
		let line = '';
		if (action === 'govCorrection.record') {
			title = t('govc_h_recorded');
			line = m['orderDate']
				? t('govc_h_recorded_order', {
						form: t(`govc_form_${String(m['form'])}`).toLowerCase(),
						date: dayWords(String(m['orderDate'])),
						total: inr(Number(m['totalPaise'])),
						parts: partsWords,
					})
				: t('govc_h_recorded_us', { total: inr(Number(m['totalPaise'])), parts: partsWords });
		} else if (action === 'govCorrection.appeal') {
			title = t('govc_h_appeal');
			line = t('govc_h_appeal_text');
		} else if (action === 'govCorrection.correction_filed' || action === 'govCorrection.closed') {
			title = t(action === 'govCorrection.closed' ? 'govc_h_closed' : 'govc_h_correction_filed');
			line = t('govc_h_status_text', {
				status: t(action === 'govCorrection.closed' ? 'govc_status_closed' : 'govc_status_correction_filed'),
			});
		} else if (action === 'govCorrection.edit') {
			title = t('govc_h_edited');
			line = t('govc_h_edited_text', { fields: entry.diffs.map((d) => t(`govc_field_${d.field}`)).join(', ') });
		} else if (action === 'govCorrection.payment') {
			const kind = String(m['kind']) as GovCorrectionPaymentKind;
			title = t(`govc_h_paid_${kind}`);
			line = t(kind === 'refund' ? 'govc_h_refund_text' : 'govc_h_paid_text', {
				number: m['journalNumber'],
				challan: m['challan'],
			});
		} else if (action === 'govCorrection.decision') {
			title = t('govc_h_decided');
			const left = Number(m['payablePaise']);
			const back = Number(m['refundDuePaise']);
			line = [
				t(`govc_outcome_${String(m['outcome'])}`),
				...(left ? [t('govc_h_left_to_pay', { amount: inr(left) })] : []),
				...(back ? [t('govc_h_to_come_back', { amount: inr(back) })] : []),
			].join('; ');
		}
		return {
			icon: HISTORY_ICONS[action] ?? 'ri-information-line',
			title,
			when: dayWords(String(m['on'] ?? entry.at)),
			who: entry.role ?? entry.who ?? t('govc_h_the_app'),
			line,
		};
	});
}

/**
 * One correction (E7b, picture g2-correction): its number and where it stands, the period it belongs to and who found
 * it, the order, what was wrong and the appeal; the demand part by part; the entries in the open year naming the year
 * they belong to, with the contingent liability while the appeal runs; what Record the decision will do; its history.
 * Add a payment and Record the decision open their popups; Edit opens the correction's form.
 */
@Component({
	selector: 'app-gov-correction-page',
	imports: [DateBox, NumberDirective, PageWrapper, TranslocoModule, FormsModule, RouterLink],
	templateUrl: './gov-correction-page.html',
})
export class GovCorrectionPage {
	private readonly gateway = inject(GovCorrectionsGateway);
	private readonly ledgers = inject(LedgerGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	private modal: NgbModalRef | null = null;

	readonly id = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly parts = PARTS;
	readonly figure = figure;
	readonly inr = inr;
	readonly day = dayWords;
	readonly busy = signal(false);
	readonly banks = signal<Ledger[]>([]);

	readonly correction = injectQuery(() => ({
		queryKey: GOV_CORRECTION_KEYS.one(this.id()),
		queryFn: () => firstValueFrom(this.gateway.get(this.id())),
		enabled: !!this.id(),
	}));

	private readonly t: Translate = (key, params) => this.transloco.translate(key, params);
	readonly may = (permission: string) => this.auth.permissions().includes(permission);

	/** The words the page reads, in the reader's language. */
	readonly words = computed(() => {
		this.lang();
		const c = this.correction.data();
		if (!c) return null;
		const t = this.t;
		const period = periodWords(c, t, false);
		const appealing = c.status === 'under_appeal' && !c.decision;
		const mode: 'appeal' | 'decided' | 'plain' = c.decision ? 'decided' : appealing ? 'appeal' : 'plain';
		const paid = { ...c.figures.settled };
		for (const part of PARTS) paid[part] += c.figures.protest[part];
		const third =
			mode === 'appeal'
				? c.figures.disputed
				: mode === 'decided'
					? (c.decision as NonNullable<GovCorrectionView['decision']>).upheld
					: minus(c.demand, paid);
		const second = mode === 'plain' ? paid : c.figures.protest;
		return {
			status:
				c.status === 'paid'
					? t('govc_status_paid', { form: t(`govc_form_short_${c.form}`) })
					: t(`govc_status_${c.status}`),
			belongsTo: period + (c.yearState ? ` ${t(`govc_year_${c.yearState}`)}` : ''),
			foundBy: c.foundBy === 'us' ? t('govc_found_line_us') : t(`govc_found_line_${c.tax}`),
			order: c.order
				? t('govc_order_text', {
						form: t(`govc_form_${c.form}`),
						date: dayWords(c.order.date),
						reference: c.order.reference,
					})
				: null,
			form: ORDER_FORMS.includes(c.form) ? null : t(`govc_form_${c.form}`),
			appeal: c.appeal ? t('govc_appeal_text', { date: dayWords(c.appeal.filedOn), note: c.appeal.note }) : null,
			mode,
			columns: [
				'govc_demanded',
				mode === 'plain' ? 'govc_paid' : 'govc_paid_under_protest',
				mode === 'appeal'
					? 'govc_left_waiting'
					: mode === 'decided'
						? 'govc_kept_by_decision'
						: 'govc_left_to_pay',
			],
			rows: PARTS.filter((part) => c.demand[part] > 0).map((part) => ({
				label: t(`govc_part_${part}`, { period }),
				demand: c.demand[part],
				second: second[part],
				third: third[part],
			})),
			totals: { demand: total(c.demand), second: total(second), third: total(third) },
			disputedPaise: total(c.figures.disputed),
			period,
			protestPaise: total(c.figures.protest),
			entriesYear: c.entries.at(-1)?.year ?? null,
			history: historyRows(c.history, c, t),
		};
	});

	readonly canEdit = computed(
		() => !!this.correction.data() && !this.correction.data()?.decision && this.may('accounts.post'),
	);
	readonly canPay = computed(() => {
		const c = this.correction.data();
		return !!c && c.status !== 'closed' && this.may('accounts.post') && this.payKinds().length > 0;
	});
	readonly canDecide = computed(() => {
		const c = this.correction.data();
		return !!c && c.status === 'under_appeal' && !c.decision && this.may('accounts.lock');
	});

	/* ---------------------------------- Add a payment ---------------------------------- */

	/** What a payment may be, where the correction stands. */
	readonly payKinds = computed((): GovCorrectionPaymentKind[] => {
		const c = this.correction.data();
		if (!c) return [];
		if (c.decision) return c.figures.payablePaise ? ['settle'] : c.figures.refundDuePaise ? ['refund'] : [];
		return c.status === 'under_appeal' ? ['protest', 'settle'] : ['settle'];
	});
	readonly payKind = signal<GovCorrectionPaymentKind>('settle');
	readonly payParts = signal<Record<GovCorrectionPart, string>>({
		taxPaise: '',
		interestPaise: '',
		lateFeePaise: '',
		penaltyPaise: '',
	});
	readonly payAmount = signal('');
	readonly refundInterest = signal('');
	readonly challan = signal('');
	readonly paidOn = signal('');
	readonly bankId = signal('');
	/** After the decision a payment or refund is one amount; before it, each part. */
	readonly payOneAmount = computed(() => !!this.correction.data()?.decision);
	readonly paySplit = computed((): GovCorrectionSplit => {
		if (this.payOneAmount())
			return { taxPaise: toPaise(this.payAmount()), interestPaise: 0, lateFeePaise: 0, penaltyPaise: 0 };
		const parts = this.payParts();
		return {
			taxPaise: toPaise(parts.taxPaise),
			interestPaise: toPaise(parts.interestPaise),
			lateFeePaise: toPaise(parts.lateFeePaise),
			penaltyPaise: toPaise(parts.penaltyPaise),
		};
	});
	readonly payTotal = computed(() => total(this.paySplit()));
	readonly choosesBank = computed(() => this.banks().length > 1);
	readonly bankName = computed(() => {
		const banks = this.banks();
		return (banks.find((b) => b.id === this.bankId()) ?? banks[0])?.name ?? '';
	});
	readonly canConfirmPay = computed(
		() =>
			!this.busy() &&
			(this.payTotal() > 0 || (this.payKind() === 'refund' && toPaise(this.refundInterest()) > 0)) &&
			!!this.challan().trim() &&
			!!this.paidOn() &&
			(!this.choosesBank() || !!this.bankId()),
	);

	/** Fills each part with what is left for that kind of payment. */
	setPayKind(kind: GovCorrectionPaymentKind): void {
		this.payKind.set(kind);
		const c = this.correction.data() as GovCorrectionView;
		const left =
			kind === 'protest' ? c.figures.disputed : minus(minus(c.demand, c.figures.settled), c.figures.protest);
		this.payParts.set({
			taxPaise: rupeesOf(left.taxPaise),
			interestPaise: rupeesOf(left.interestPaise),
			lateFeePaise: rupeesOf(left.lateFeePaise),
			penaltyPaise: rupeesOf(left.penaltyPaise),
		});
		this.payAmount.set(rupeesOf(kind === 'refund' ? c.figures.refundDuePaise : c.figures.payablePaise));
	}

	setPayPart(part: GovCorrectionPart, value: string): void {
		this.payParts.set({ ...this.payParts(), [part]: value });
	}

	async openPay(template: TemplateRef<unknown>): Promise<void> {
		this.setPayKind(this.payKinds()[0] as GovCorrectionPaymentKind);
		this.refundInterest.set('');
		this.challan.set('');
		this.paidOn.set('');
		this.bankId.set('');
		if (!this.banks().length) this.banks.set(bankLedgers(await firstValueFrom(this.ledgers.chart())));
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	/** A payment comes after the order, and after the decision once there is one. */
	demanded(c: Pick<GovCorrectionView, 'order' | 'decision'>): DateThing[] {
		return [
			{ event: 'assessed', on: c.order?.date ?? null },
			{ event: 'decided', on: c.decision?.decidedOn ?? null },
		];
	}

	/** The decision comes after the appeal. */
	appealed(c: Pick<GovCorrectionView, 'appeal'>): DateThing[] {
		return [{ event: 'appealed', on: c.appeal?.filedOn ?? null }];
	}

	pay(c: GovCorrectionView): Promise<void> {
		return this.run(async () => {
			const saved = await firstValueFrom(
				this.gateway.pay(c.id, {
					kind: this.payKind(),
					split: this.paySplit(),
					refundInterestPaise: toPaise(this.refundInterest()),
					challan: this.challan().trim(),
					paidOn: this.paidOn(),
					bankLedgerId: this.choosesBank() ? this.bankId() : null,
					version: c.version,
				}),
			);
			// The payment just added is the correction's last.
			const added = saved.payments.at(-1) as GovCorrectionView['payments'][number];
			this.notifier.showSuccess(this.t('govc_pay_done', { number: added.journalNumber }));
		});
	}

	/* ---------------------------------- Record the decision ---------------------------------- */

	readonly outcome = signal<GovCorrectionOutcome>('upheld');
	readonly decidedOn = signal('');
	readonly decisionReference = signal('');
	readonly keptParts = signal<Record<GovCorrectionPart, string>>({
		taxPaise: '',
		interestPaise: '',
		lateFeePaise: '',
		penaltyPaise: '',
	});
	/** What the decision keeps, part by part, as chosen. */
	readonly kept = computed((): GovCorrectionSplit => {
		const c = this.correction.data();
		const zero = { taxPaise: 0, interestPaise: 0, lateFeePaise: 0, penaltyPaise: 0 };
		if (!c || this.outcome() === 'won') return zero;
		if (this.outcome() === 'upheld') return minus(c.demand, c.figures.settled);
		const parts = this.keptParts();
		return {
			taxPaise: toPaise(parts.taxPaise),
			interestPaise: toPaise(parts.interestPaise),
			lateFeePaise: toPaise(parts.lateFeePaise),
			penaltyPaise: toPaise(parts.penaltyPaise),
		};
	});
	readonly decisionFigures = computed(() => {
		const keptPaise = total(this.kept());
		const held = this.words()?.protestPaise ?? 0;
		return { keptPaise, held, payable: Math.max(0, keptPaise - held), back: Math.max(0, held - keptPaise) };
	});
	readonly canConfirmDecision = computed(() => !this.busy() && !!this.decidedOn());

	setKeptPart(part: GovCorrectionPart, value: string): void {
		this.keptParts.set({ ...this.keptParts(), [part]: value });
	}

	openDecision(template: TemplateRef<unknown>): void {
		const c = this.correction.data() as GovCorrectionView;
		const disputable = minus(c.demand, c.figures.settled);
		this.outcome.set('upheld');
		this.decidedOn.set('');
		this.decisionReference.set('');
		this.keptParts.set({
			taxPaise: rupeesOf(disputable.taxPaise),
			interestPaise: rupeesOf(disputable.interestPaise),
			lateFeePaise: rupeesOf(disputable.lateFeePaise),
			penaltyPaise: rupeesOf(disputable.penaltyPaise),
		});
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	decide(c: GovCorrectionView): Promise<void> {
		return this.run(async () => {
			await firstValueFrom(
				this.gateway.decide(c.id, {
					outcome: this.outcome(),
					decidedOn: this.decidedOn(),
					reference: this.decisionReference().trim(),
					upheld: this.kept(),
					version: c.version,
				}),
			);
			this.notifier.showSuccess(this.t('govc_decided_done'));
		});
	}

	/* ---------------------------------- Edit ---------------------------------- */

	async edit(c: GovCorrectionView): Promise<void> {
		const popup = this.modals.open(GovCorrectionFormPopup, { centered: true, size: 'lg' });
		await (popup.componentInstance as GovCorrectionFormPopup).start(c);
		if (await popup.result.catch(() => null)) await this.refresh();
	}

	private async refresh(): Promise<void> {
		await this.queryClient.invalidateQueries({ queryKey: GOV_CORRECTION_KEYS.all });
	}

	private async run(work: () => Promise<void>): Promise<void> {
		this.busy.set(true);
		try {
			await work();
			this.modal?.close();
			await this.refresh();
		} catch (error) {
			const message = apiProblem(error, this.t('ord_action_failed'));
			const key = govCorrectionProblemKey(message);
			this.notifier.showError(key ? this.t(key) : message);
		} finally {
			this.busy.set(false);
		}
	}
}
