import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { claimsOn, pfCeilingParts } from '@saha-textile/core-domain/payroll-rules';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { requestKey, saveBlob, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { sendOrBookOn } from '@features/accounts/book-on';
import { askingOverLimit } from '@features/accounts/cash-over-limit';
import { askUndo } from '@features/accounts/document-undo';
import { rupees } from '@features/accounts/ledger-helpers';
import { askConfirm, askYesNo } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { PeriodPicker } from '@shared/ui/period-picker/period-picker';

import { currentMonth } from './attendance-page';
import { monthChoices, rangeWords } from './attendance-words';
import { yearOf } from './employees-page';
import { monthLabel, payrollRefusal } from './payroll-format';
import { inForce, stateName } from './payroll-rules-page';

import type {
	BonusYear,
	ChartOfAccounts,
	PayrollRow,
	PayrollRun,
	PayrollRunStatus,
	PayrollRunView,
	PayrollStepResult,
} from '@saha-textile/contracts';

export const PAYROLL_STEPS: readonly PayrollRunStatus[] = ['draft', 'approved', 'posted', 'paid'];

/** A step pill's icon: passed, the next one, or still to come. */
export function payrollStepIcon(status: PayrollRunStatus, index: number): string {
	const reached = PAYROLL_STEPS.indexOf(status);
	if (index <= reached) return 'ri-checkbox-circle-line text-success';
	if (index === reached + 1) return 'ri-time-line text-warning';
	return 'ri-checkbox-blank-circle-line text-muted';
}

/** The run's total row: every money column added up (paise). */
export function payrollTotals(rows: readonly PayrollRow[]) {
	const sum = (pick: (r: PayrollRow) => number) => rows.reduce((total, r) => total + pick(r), 0);
	return {
		gross: sum((r) => r.grossPaise),
		pf: sum((r) => r.pfEmployeePaise),
		esi: sum((r) => r.esiEmployeePaise),
		pt: sum((r) => r.ptPaise),
		lwf: sum((r) => r.lwfEmployeePaise ?? 0),
		tds: sum((r) => r.tdsPaise),
		advance: sum((r) => r.advancePaise),
		net: sum((r) => r.netPaise),
	};
}

/** Bank and overdraft accounts: what a payment to a fund, a State or the tax department leaves from. */
export const BANK_GROUPS: readonly string[] = ['bank_accounts', 'bank_od'];

/** The bank and cash ledgers the net pay can leave from; or only the ledgers under the groups named. */
export function payingFrom(
	chart: ChartOfAccounts,
	under: readonly string[] = ['cash_in_hand', ...BANK_GROUPS],
): { id: string; name: string }[] {
	const keys = new Set(under);
	const groups = new Map(chart.groups.map((g) => [g.id, g]));
	const placed = (groupId: string): boolean => {
		const group = groups.get(groupId);
		if (!group) return false;
		return (
			(group.systemKey !== null && keys.has(group.systemKey)) || (group.parentId ? placed(group.parentId) : false)
		);
	};
	return chart.ledgers
		.filter((l) => l.active !== false && placed(l.groupId))
		.map((l) => ({ id: l.id, name: l.name }));
}

/** Payfix (T A, bug 4): the month a link names (`YYYY-MM`), else this month. */
export function monthAsked(asked: string | null): string {
	return asked && /^\d{4}-\d{2}$/.test(asked) ? asked : currentMonth();
}

/**
 * A month's payroll run (accounts brief S5): prepared from locked attendance, approved by someone who may lock the
 * books, posted as one payroll journal per location, then paid from a bank ledger.
 */
@Component({
	selector: 'app-payroll-run-page',
	imports: [
		DateBox,
		PageWrapper,
		TranslocoModule,
		RouterLink,
		HasPermissionDirective,
		PeriodPicker,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './payroll-run-page.html',
})
export class PayrollRunPage {
	private readonly gateway = inject(PayrollGateway);
	private readonly ledger = inject(LedgerGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly modals = inject(NgbModal);
	private readonly auth = inject(AuthStore);

	readonly steps = PAYROLL_STEPS;
	readonly icon = payrollStepIcon;
	readonly money = rupees;
	/** The staff claims a payslip pays back beside the wages, inside its net. */
	readonly claimsOn = claimsOn;
	private readonly route = inject(ActivatedRoute);
	/**
	 * The run's month: the one a link names (payfix, T A bug 4: back from a payslip's edit page, the run being
	 * edited, not this month), else this month.
	 */
	readonly month = signal(monthAsked(this.route.snapshot.queryParamMap.get('month')));
	/** Payfix (REQUEST-24): the months offered in the admin's period picker, a year back and this month. */
	readonly monthChoices = computed(() => monthChoices(currentMonth(), 12, 0));
	readonly monthName = (month: string) => monthLabel(month, this.transloco.getActiveLang());
	/** A day in the admin's words, for a payment already made. */
	readonly dayText = (from: string) => rangeWords(from, from);
	/** The title's month in words, "December 2026" (browser check, 2 Dec). */
	readonly monthWords = computed(() => monthLabel(this.month(), this.transloco.getActiveLang()));
	readonly busy = signal(false);
	readonly bankLedgerId = signal('');
	/** The day the pay left the bank: today by the API's clock, put here by its box; so is the bonus's below. */
	readonly paidOn = signal('');
	readonly run = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.run(this.month()),
		queryFn: () => firstValueFrom(this.gateway.run(this.month())),
		enabled: /^\d{4}-\d{2}$/.test(this.month()),
	}));
	readonly attendance = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.attendance(this.month()),
		queryFn: () => firstValueFrom(this.gateway.attendance(this.month())),
		enabled: /^\d{4}-\d{2}$/.test(this.month()),
	}));
	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledger.chart()),
	}));
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	readonly versions = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.rules,
		queryFn: () => firstValueFrom(this.gateway.rules()),
	}));
	/**
	 * The figures the note under the table names, read from the payroll rules the run used (else those in force at the
	 * month's end): the admin keeps no copy of a legal figure in its words. Null until the rules are read.
	 */
	readonly ruleNote = computed(() => {
		const versions = this.versions.data() ?? [];
		const used = versions.find((v) => v.from === this.run.data()?.rulesFrom);
		const version = used ?? inForce(versions, `${this.month()}-31`);
		if (!version) return null;
		// A month a new PF ceiling starts inside names both, each with its days, once the run was worked out by it.
		const known = versions.filter((v) => v.from <= version.from);
		const [first, second] = pfCeilingParts(this.month(), known).map(
			(part) => `${rupees(part.pfWageCapPaise)} (${rangeWords(part.from, part.to)})`,
		);
		const pfCap = second
			? this.transloco.translate('payroll_rule_note_two_ceilings', { first, second })
			: rupees(version.pfWageCapPaise);
		return { pfCap, esiLimit: rupees(version.esiGrossLimitPaise) };
	});
	readonly banks = computed(() => {
		const chart = this.chart.data();
		return chart ? payingFrom(chart) : [];
	});
	readonly totals = computed(() => payrollTotals(this.run.data()?.rows ?? []));
	/**
	 * The run's Sales commission (Salesman and commission brief): what is inside the gross, and what was taken back as a
	 * deduction. Each column shows only on a run that has it, so a business without commission sees the table as before.
	 */
	readonly commission = computed(() => {
		const rows = this.run.data()?.rows ?? [];
		const earnedPaise = rows.reduce((sum, row) => sum + (row.commission?.earnedPaise ?? 0), 0);
		const deductionPaise = rows.reduce((sum, row) => sum + (row.commission?.deductionPaise ?? 0), 0);
		return { earnedPaise, deductionPaise, any: earnedPaise > 0, deducted: deductionPaise > 0 };
	});

	readonly stateName = stateName;
	/** BN1: the month's financial year, its bonus, and the bank and day it is paid from. */
	readonly bonusYearLabel = computed(() => yearOf(this.month()));
	readonly bonus = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.bonus(this.bonusYearLabel()),
		queryFn: () => firstValueFrom(this.gateway.bonusYear(this.bonusYearLabel())),
		enabled: /^\d{4}-\d{2}$/.test(this.month()),
	}));
	readonly bonusBank = signal('');
	readonly bonusPaidOn = signal('');
	/** People whose rest is more than what the runs set aside for them: the difference is this payment's expense. */
	readonly bonusShort = computed(() =>
		(this.bonus.data()?.rows ?? []).filter((r) => r.restPaise > 0 && r.providedPaise < r.duePaise),
	);
	/** The payment's key: made once and sent with every press, so a double press or a retry pays once. */
	private bonusKey = requestKey('bonus');

	/** PS4: every payslip of the run in one PDF, each on its own page, on the active payslip format. */
	async printPayslips(): Promise<void> {
		try {
			saveBlob(`payslips-${this.month()}.pdf`, await firstValueFrom(this.gateway.payslipsPdf(this.month())));
		} catch (error) {
			this.notifier.showError(this.refusal(error));
		}
	}

	async payBonus(restPaise: number): Promise<void> {
		this.busy.set(true);
		try {
			const write = {
				requestKey: this.bonusKey,
				bankLedgerId: this.bonusBank(),
				paidOn: this.bonusPaidOn(),
				restPaise,
			};
			await askingOverLimit(this.modals, (cashOverLimit) =>
				firstValueFrom(this.gateway.payBonus(this.bonusYearLabel(), { ...write, cashOverLimit })),
			)();
			this.bonusKey = requestKey('bonus');
			this.notifier.showSuccess(this.transloco.translate('payroll_bonus_paid'));
		} catch (error) {
			this.notifier.showError(this.refusal(error));
		} finally {
			this.busy.set(false);
			// Read again after a refusal as well: what is left may be another amount by now.
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
		}
	}

	/** Undoes one payment of the year's bonus, with a reason: what it paid is left to pay again. */
	async undoBonus(payment: BonusYear['payments'][number]): Promise<void> {
		const year = this.bonusYearLabel();
		const done = await askUndo(this.modals, this.transloco, {
			title: 'payroll_bonus_undo_title',
			body: 'payroll_bonus_undo_body',
			params: { amount: this.money(payment.paise), day: this.dayText(payment.paidOn) },
			act: (reason) => firstValueFrom(this.gateway.undoBonus(year, { paymentId: payment.paymentId, reason })),
		});
		if (!done) return;
		await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}

	/** The schemes the law applies this month that are switched off, by their Features names, in a list. */
	schemesOff(run: PayrollRun): string {
		const lang = this.transloco.getActiveLang();
		const names = (run.schemesOff ?? []).map((key) => this.transloco.translate(`feature_${key}`));
		return new Intl.ListFormat(lang, { type: 'conjunction' }).format(names);
	}

	/** F-20: the people a run pays for days before they joined or after they left, by name; it can't be approved. */
	paidBeyond(run: PayrollRun): string {
		const names = (run.paidBeyondEmployment ?? []).flatMap(
			(id) => run.rows.find((row) => row.employeeId === id)?.name ?? [],
		);
		return new Intl.ListFormat(this.transloco.getActiveLang(), { type: 'conjunction' }).format(names);
	}

	/**
	 * The people a draft that is out of date differs for, each with the net pay it holds and the net pay now: "Priya
	 * (₹17,820.00 → ₹5,940.00)", or the name alone when the net stays the same.
	 */
	outOfDate(run: PayrollRunView): string {
		const shown = (paise: number | null) => (paise === null ? '—' : this.money(paise));
		const names = (run.outOfDate ?? []).map((change) =>
			change.netPaise === change.netNowPaise
				? change.name
				: `${change.name} (${shown(change.netPaise)} → ${shown(change.netNowPaise)})`,
		);
		return new Intl.ListFormat(this.transloco.getActiveLang(), { type: 'conjunction' }).format(names);
	}

	/** What holds Approve and Publish: the reasons named above the table, or no one on the run. */
	held(run: PayrollRunView): boolean {
		return (
			!run.rows.length ||
			!!run.outOfDate ||
			!!run.statesMissing?.length ||
			!!run.paidBeyondEmployment?.length ||
			this.blocked(run)
		);
	}

	/** ST1: the States on the run with no payroll rules yet, by name. */
	statesMissing(run: PayrollRun): string {
		return (run.statesMissing ?? []).map(stateName).join(', ');
	}

	locationName(id: string): string {
		return this.locations.data()?.find((l) => l.id === id)?.name ?? '';
	}

	day(iso: string): string {
		return shortDate(iso);
	}

	/** Why a step was refused, in words, with the names and figures the answer gives. */
	private refusal(error: unknown): string {
		return payrollRefusal(error, this.transloco);
	}

	/** PE4: names each person whose edited figures couldn't become their salary, and why. */
	private sayNotKept(run: PayrollStepResult): void {
		for (const f of run.kept ?? [])
			if (!f.ok)
				this.notifier.showError(
					`${run.rows.find((r) => r.employeeId === f.employeeId)?.name ?? f.employeeId}: ${this.refusal(f.problem ?? 'failed')}`,
				);
	}

	private async act(call: () => Promise<PayrollStepResult>, saved: string): Promise<void> {
		this.busy.set(true);
		try {
			this.sayNotKept(await call());
			this.notifier.showSuccess(this.transloco.translate(saved));
		} catch (error) {
			this.notifier.showError(this.refusal(error));
		} finally {
			this.busy.set(false);
			// Read again after a refusal as well: a draft refused as out of date then says whom it differs for.
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
		}
	}

	/** Brief 26 PE-D2: payslips with a blocking check hold Approve and Publish until they are put right. */
	blocked(run: PayrollRun): boolean {
		return run.rows.some((r) => r.checks?.some((c) => c.blocking));
	}

	/**
	 * Brief 26 PE3: each changed line of the edited payslips, by the rules and now: "Priya Test · Basic: ₹6,960.00 →
	 * ₹7,200.00", added lines, and the net.
	 */
	changes(run: PayrollRun): string[] {
		const t = (key: string) => this.transloco.translate(key);
		return run.rows.flatMap((r) => {
			const b = r.byRules;
			if (!r.edits || !b) return [];
			const line = (label: string, before: number, after: number) =>
				before === after ? [] : [`${r.name} · ${label}: ${this.money(before)} → ${this.money(after)}`];
			const heads = [...new Set([...Object.keys(b.headsPaise), ...Object.keys(r.headsPaise ?? {})])];
			return [
				...heads.flatMap((h) => line(t(`payroll_head_${h}`), b.headsPaise[h] ?? 0, r.headsPaise?.[h] ?? 0)),
				...r.edits.added.map(
					(a) => `${r.name} · ${a.name} (${t(`pe_kind_${a.kind}`)}): ${this.money(a.paise)}`,
				),
				...line(t('pe_deduction_pf'), b.pfEmployeePaise, r.pfEmployeePaise),
				...line(t('pe_deduction_esi'), b.esiEmployeePaise, r.esiEmployeePaise),
				...line(t('pe_deduction_pt'), b.ptPaise, r.ptPaise),
				...line(t('pe_deduction_tds'), b.tdsPaise, r.tdsPaise),
				...line(t('pe_deduction_advance'), b.advancePaise, r.advancePaise),
				...line(t('pe_net'), b.netPaise, r.netPaise),
			];
		});
	}

	/**
	 * Brief 26 PE1, PE3, PE4: Publish = Approve and Post together. First whether it can go through now (`notYet`), so
	 * nobody answers for nothing. With edited payslips, then what changed (Cancel goes back with nothing changed), and
	 * whether to keep the new figures as the salary from next month (No posts as edited; Yes posts and keeps them). The
	 * answer goes with the approval: the API keeps it for the posting, whenever that comes.
	 */
	async publish(run: PayrollRun): Promise<void> {
		this.busy.set(true);
		try {
			const notYet = await this.notYet();
			if (notYet) {
				this.notifier.showError(notYet);
				return;
			}
			const keepFigures = await this.figuresToKeep(run);
			if (!keepFigures) return;
			const approved = await firstValueFrom(
				this.gateway.step(this.month(), { to: 'approved', version: run.version, publish: { keepFigures } }),
			);
			this.sayNotKept(
				await firstValueFrom(this.gateway.step(this.month(), { to: 'posted', version: approved.version })),
			);
			this.notifier.showSuccess(this.transloco.translate('pe_published'));
		} catch (error) {
			this.notifier.showError(this.refusal(error));
		} finally {
			this.busy.set(false);
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
		}
	}

	/**
	 * Why Publish can't go through as the month stands at the press, which the page may have read long before: it can't
	 * be posted yet, or the draft has gone out of date, with the people it would change for. Null when it can.
	 */
	private async notYet(): Promise<string | null> {
		const now = await firstValueFrom(this.gateway.run(this.month()));
		if (now?.postHold) return this.refusal({ error: { issues: [now.postHold] } });
		if (!now?.outOfDate) return null;
		const names = this.outOfDate(now);
		const why = this.refusal('payroll_prepare_again');
		return names ? `${why} ${this.transloco.translate('payroll_run_out_of_date_people', { names })}` : why;
	}

	/**
	 * Publish's two questions about the edited payslips: the people whose new figures are kept as their salary (none on
	 * No, or without an edit), or null to go back with nothing changed. Only someone who may edit payroll can keep them.
	 */
	private async figuresToKeep(run: PayrollRun): Promise<string[] | null> {
		const edited = run.rows.filter((r) => r.edits);
		if (!edited.length) return [];
		const agreed = await askConfirm(this.modals, {
			icon: 'ri-file-list-3-line',
			title: 'pe_publish_title',
			body: edited.length === 1 ? 'pe_publish_body_one' : 'pe_publish_body',
			params: { n: edited.length },
			yes: 'pe_ok',
			items: this.changes(run),
		});
		if (!agreed) return null;
		if (!this.auth.permissions().includes('payroll.edit')) return [];
		const keep = await askYesNo(this.modals, {
			icon: 'ri-save-line',
			title: 'pe_keep_title',
			body: 'pe_keep_body',
			yes: 'yes',
			no: 'no',
			items: edited.map((r) => r.name),
		});
		return keep === null ? null : keep ? edited.map((r) => r.employeeId) : [];
	}

	prepare(): Promise<void> {
		return this.act(() => firstValueFrom(this.gateway.prepare(this.month())), 'payroll_run_prepared');
	}

	/** NB-01: a posted run's posting is undone here while it is not paid; the run is approved again. */
	async undoPosting(run: PayrollRun): Promise<void> {
		const done = await askUndo(this.modals, this.transloco, {
			title: 'undo_payroll_title',
			body: 'undo_payroll_body',
			params: { month: run.month },
			act: (reason) => firstValueFrom(this.gateway.undoPosting(this.month(), { reason, version: run.version })),
		});
		if (!done) return;
		await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
		this.notifier.showSuccess(this.transloco.translate('undo_done'));
	}

	step(run: PayrollRun, to: 'approved' | 'posted' | 'paid'): Promise<void> {
		const paid = to === 'paid' ? { bankLedgerId: this.bankLedgerId() || null, paidOn: this.paidOn() || null } : {};
		const send = askingOverLimit(this.modals, (cashOverLimit, bookOn: string | null) =>
			firstValueFrom(
				this.gateway.step(this.month(), {
					to,
					version: run.version,
					...paid,
					...(cashOverLimit ? { cashOverLimit } : {}),
					...(bookOn ? { bookOn } : {}),
				}),
			),
		);
		return this.act(() => sendOrBookOn(this.modals, send), `payroll_run_${to}`);
	}
}
