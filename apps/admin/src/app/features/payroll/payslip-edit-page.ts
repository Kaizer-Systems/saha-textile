import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { monthEnd } from '@saha-textile/core-domain/days';
import {
	keptLinesOf,
	minimumWageShortfall,
	NO_EDITS,
	payslipChecks,
	payslipFromLines,
	pfCeilingParts,
	pfMonthOf,
	ptPersonOf,
	rupeesInWords,
	statePt,
	type StateRules,
} from '@saha-textile/core-domain/payroll-rules';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { unreadOf } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { MadeFrom } from '@shared/util/made-from';

import { rangeWords, weekdayDate } from './attendance-words';
import { monthLabel, payrollRefusal } from './payroll-format';
import { inForce } from './payroll-rules-page';

import type {
	AddedPayslipLine,
	PayrollRow,
	PayslipByRules,
	PayslipEditsInput,
	SalaryVersion,
} from '@saha-textile/contracts';

type Head = 'basic' | 'da' | 'hra' | 'conveyance' | 'special' | 'other';
type Deduction = 'pf' | 'esi' | 'pt' | 'tds' | 'advance';
export const PAYSLIP_HEADS: readonly Head[] = ['basic', 'da', 'hra', 'conveyance', 'special', 'other'];
export const PAYSLIP_DEDUCTIONS: readonly Deduction[] = ['pf', 'esi', 'pt', 'tds', 'advance'];
export const EARNING_KINDS = ['taxable', 'exempt', 'reimbursement', 'arrears'] as const;
export const DEDUCTION_KINDS = ['after_tax', 'before_tax', 'tax_adjustment'] as const;

const EMPTY: PayslipEditsInput = { heads: {}, added: [], deductions: {}, reasons: {} };

/**
 * The payslip as the rules made it: kept on an edited row, else the row itself, with its PF wages, the wages its PF was
 * worked on, its pension and the year its tax was worked on, as the API keeps it at the first edit. Without the year, an
 * edit left the tax as it was.
 */
export function rulesOf(row: PayrollRow): PayslipByRules {
	return (
		row.byRules ?? {
			headsPaise: { ...(row.headsPaise ?? {}) },
			grossPaise: row.grossPaise,
			pfEmployeePaise: row.pfEmployeePaise,
			pfEmployerPaise: row.pfEmployerPaise,
			esiEmployeePaise: row.esiEmployeePaise,
			esiEmployerPaise: row.esiEmployerPaise,
			ptPaise: row.ptPaise,
			tdsPaise: row.tdsPaise,
			advancePaise: row.advancePaise,
			netPaise: row.netPaise,
			pfWagesPaise: row.pfWagesPaise,
			epsPaise: row.epsPaise,
			...(row.pfBasePaise === undefined ? {} : { pfBasePaise: row.pfBasePaise }),
			...(row.epsWagesPaise === undefined ? {} : { epsWagesPaise: row.epsWagesPaise }),
			...(row.tax ? { tax: row.tax } : {}),
		}
	);
}

/** K1 (brief 16.1): a line the run worked out that the edit keeps as it is: its words, and its amount. */
export interface KeptRow {
	id: string;
	/** The word's key, and what goes into it (the date of the pay revision, the extra day). */
	word: string;
	params: Record<string, string>;
	paise: number;
}

/**
 * K1: the day the pay was revised from, for the arrears' row: the earliest revision dated inside the months the
 * arrears are for, else the latest one before them; null when the arrears name no month or no revision is kept.
 * The first version in the history is the pay the person joined on, never a revision.
 */
export function revisedFrom(
	history: readonly Pick<SalaryVersion, 'from'>[] | undefined,
	arrearsFor: readonly { month: string }[] | undefined,
): string | null {
	const months = (arrearsFor ?? []).map((a) => a.month).sort();
	if (!months.length) return null;
	const first = months[0] as string;
	const last = months[months.length - 1] as string;
	const revisions = (history ?? [])
		.slice(1)
		.map((v) => v.from)
		.sort();
	const inside = revisions.filter((from) => from.slice(0, 7) >= first && from.slice(0, 7) <= last);
	return inside[0] ?? revisions.filter((from) => from.slice(0, 7) < first).at(-1) ?? null;
}

/** A date in words kept on one line ("1 Nov 2026"), so a narrow column wraps before it, never inside it. */
const oneLine = (words: string) => words.replaceAll(' ', '\u00a0');
/** "Sun, 20 Dec": an extra working day in the payslip's own month, so without its year. */
const dayOfMonth = (day: string) => oneLine(weekdayDate(day).slice(0, -5));

/**
 * K1: the run's arrears, extra working days and Sales commission, one row each (a day paid by two rules is one row),
 * as read-only earnings. The amounts are the lines the edit keeps (`keptLinesOf`), so the rows always add up to what Worked out
 * live counts. Arrears name the day the pay was revised from when the history says it; extra-day pay kept without
 * its days is one row in the head's own word.
 */
export function keptEarnings(row: PayrollRow, history: readonly Pick<SalaryVersion, 'from'>[] | undefined): KeptRow[] {
	const kept = keptLinesOf(row, undefined);
	const out: KeptRow[] = [];
	// Extra-day arrears brief (XA-D3, 3 Dec 2026): extra days topped up with a rise's arrears are a row of their own,
	// naming the days; the two rows add up to the arrears the edit keeps.
	const extra = row.arrearsExtraPaise ?? 0;
	if (kept.arrearsPaise - extra) {
		const from = revisedFrom(history, row.arrearsFor);
		out.push({
			id: 'arrears',
			word: from ? 'pe_kept_arrears' : 'payroll_head_arrears',
			params: from ? { date: oneLine(rangeWords(from, from)) } : {},
			paise: kept.arrearsPaise - extra,
		});
	}
	if (extra) {
		const days = [...new Set((row.arrearsExtraDays ?? []).map((x) => x.day))].sort().map(dayOfMonth);
		out.push({
			id: 'arrears_extra',
			word: days.length ? 'pe_kept_arrears_extra' : 'payroll_head_arrears_extra',
			params: days.length ? { days: days.join(', ') } : {},
			paise: extra,
		});
	}
	if (kept.extraDayPaise) {
		const days = new Map<string, number>();
		for (const x of row.extraDays ?? []) days.set(x.day, (days.get(x.day) ?? 0) + x.paise);
		if (!days.size)
			out.push({ id: 'extra_day', word: 'att_cal_kind_extra', params: {}, paise: kept.extraDayPaise });
		for (const [day, paise] of [...days].sort(([a], [b]) => a.localeCompare(b)))
			out.push({ id: `extra_${day}`, word: 'pe_kept_extra_day', params: { day: dayOfMonth(day) }, paise });
	}
	// The month's Sales commission is inside the gross as the run worked it out: its own row, so the earnings listed
	// add up to the gross shown.
	if (kept.commission?.paise)
		out.push({ id: 'commission', word: 'payroll_head_sales_commission', params: {}, paise: kept.commission.paise });
	return out;
}

/**
 * Edit payslip (brief 26 PE2, approved 2026-11-26): every line of a draft payslip editable, lines added in any
 * section, and the payslip worked out again on every keystroke by the same rules the run uses (PF, ESI and the
 * State's tax follow the lines typed); each line typed over keeps "By the rules" beside it with ↺ and asks why; the
 * checks show what blocks publishing and what only warns. Saved to the draft run.
 */
@Component({
	selector: 'app-payslip-edit-page',
	imports: [
		NumberDirective,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		RouterLink,
		ReadFailed,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './payslip-edit-page.html',
})
export class PayslipEditPage {
	private readonly gateway = inject(PayrollGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	readonly month = toSignal(this.route.paramMap.pipe(map((p) => p.get('month') ?? '')), { initialValue: '' });
	/** Payfix (G4): the month in words in the title, "November 2026". */
	readonly monthText = computed(() => monthLabel(this.month(), this.transloco.getActiveLang()));
	readonly employeeId = toSignal(this.route.paramMap.pipe(map((p) => p.get('employeeId') ?? '')), {
		initialValue: '',
	});
	readonly money = rupees;
	readonly heads = PAYSLIP_HEADS;
	readonly deductionKeys = PAYSLIP_DEDUCTIONS;
	readonly earningKinds = EARNING_KINDS;
	readonly deductionKinds = DEDUCTION_KINDS;
	readonly busy = signal(false);

	readonly run = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.run(this.month()),
		queryFn: () => firstValueFrom(this.gateway.run(this.month())),
		enabled: !!this.month(),
	}));
	readonly employees = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.employees,
		queryFn: () => firstValueFrom(this.gateway.employees()),
	}));
	readonly versions = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.rules,
		queryFn: () => firstValueFrom(this.gateway.rules()),
	}));

	/** What couldn't be read: without any of the three the payslip can't be worked out, nor its checks. */
	readonly unread = computed(() => unreadOf(this.run, this.employees, this.versions));

	readonly row = computed(() => this.run.data()?.rows.find((r) => r.employeeId === this.employeeId()) ?? null);
	readonly employee = computed(() => this.employees.data()?.find((e) => e.id === this.employeeId()) ?? null);
	private readonly versionsRead = computed(() => this.versions.data() ?? []);
	readonly version = computed(() => inForce(this.versionsRead(), monthEnd(this.month())));
	readonly stateRules = computed(
		() =>
			(this.version()?.states?.find((s) => s.stateCode === this.row()?.stateCode) as unknown as StateRules) ??
			null,
	);
	readonly draft = computed(() => this.run.data()?.status === 'draft');

	/** What is typed: the row's saved edits until changed here. */
	readonly edits = signal<PayslipEditsInput>(EMPTY);
	/** The run they were filled from, by its version: the save names it, and keeps what is typed when it is refused. */
	private readonly made = new MadeFrom<PayslipEditsInput, number>();

	constructor() {
		effect(() => {
			const [run, row] = [this.run.data(), this.row()];
			if (!run || !row) return;
			const saved = row.edits ?? EMPTY;
			const copy = { id: `${run.month}/${row.employeeId}`, updatedAt: run.version };
			if (this.made.fillsWith(copy, saved, untracked(this.edits))) this.edits.set(structuredClone(saved));
		});
	}

	readonly base = computed(() => {
		const row = this.row();
		return row ? rulesOf(row) : null;
	});

	/** K1: the run's arrears and extra working days, read-only under the heads; By the rules = This payslip. */
	readonly kept = computed(() => {
		const row = this.row();
		return row ? keptEarnings(row, this.employee()?.salaryHistory) : [];
	});
	/** K1: the run's labour welfare fund, read-only under the deductions (nothing in the State's other months). */
	readonly keptLwf = computed(() => {
		const row = this.row();
		return row ? keptLinesOf(row, undefined).lwfEmployeePaise : 0;
	});
	/**
	 * The Sales commission taken back from the salary (a return no commission covered), read-only under the
	 * deductions: it is off the net as the run worked it out, so the deductions listed add up to the total shown.
	 */
	readonly keptCommissionBack = computed(() => {
		const row = this.row();
		return row ? (keptLinesOf(row, undefined).commission?.deductionPaise ?? 0) : 0;
	});

	/**
	 * The State's tax on a changed gross, worked as the run works it: on the same period's pay (what the period paid
	 * before this month is kept on the row) and with the leaving month, for a State that taxes the period's actual pay;
	 * the run's own figure while the pay it is worked on is the rules'.
	 */
	private readonly ptFor = (gross: number): number => {
		const base = this.base();
		const e = this.employee();
		const state = this.stateRules();
		const row = this.row();
		const outside = row?.commission && !row.commission.counts.pt ? row.commission.earnedPaise : 0;
		if (base && gross === base.grossPaise - outside) return base.ptPaise;
		if (!state || !e) return 0;
		return statePt(this.month(), gross, state, ptPersonOf(e, this.month()), {
			grossPaise: (row?.ptPeriodBeforePaise ?? 0) + gross,
			leaving: e.leftOn?.slice(0, 7) === this.month(),
		});
	};

	/** The schemes switched off for this run (Settings › Features, as Prepare read them): nothing of them is taken. */
	readonly switchedOff = computed(() => {
		const run = this.run.data();
		return new Set<string>(run?.switchedOff ?? run?.schemesOff ?? []);
	});

	/** Payfix: the payslip worked out as the run works it, the run's arrears, extra-day pay and welfare fund kept. */
	private worked(edits: PayslipEditsInput) {
		const row = this.row();
		const e = this.employee();
		const v = this.version();
		if (!row || !e || !v) return null;
		const base = rulesOf(row);
		return payslipFromLines({
			rulesHeads: Object.fromEntries(PAYSLIP_HEADS.map((h) => [h, base.headsPaise[h] ?? 0])) as Record<
				Head,
				number
			>,
			edits,
			pfOn: e.pfOn && !this.switchedOff().has('pf'),
			esiOn: e.esiOn && !this.switchedOff().has('esi'),
			// The admin's compiler reads the contract's nested fields as optional; the version parsed by the API has them.
			rules: v as unknown as Parameters<typeof payslipFromLines>[0]['rules'],
			// A month a new PF ceiling starts inside is worked in parts, as the run works it.
			...pfMonthOf(pfCeilingParts(this.month(), this.versionsRead()), row.employed, row.pensionTo),
			ptFor: this.ptFor,
			tdsPaise: base.tdsPaise,
			// The year's tax worked again on the pay as edited, by the rules in force.
			tax: (base.tax?.input && v.incomeTax ? { year: base.tax, rules: v.incomeTax } : null) as Parameters<
				typeof payslipFromLines
			>[0]['tax'],
			advancePaise: base.advancePaise,
			kept: keptLinesOf(row, base.pfWagesPaise),
		});
	}

	/** The payslip as typed, and as the rules made it, worked out live. */
	readonly lines = computed(() => this.worked(this.edits()));
	readonly byRules = computed(() => this.worked(NO_EDITS));

	readonly checks = computed(() => {
		const lines = this.lines();
		if (!lines) return [];
		return payslipChecks({
			edited: lines,
			edits: this.edits(),
			ptFor: this.ptFor,
			minimumWageShortfallPaise: minimumWageShortfall(
				lines.heads,
				this.employee()?.skillLevel,
				this.stateRules()?.minimumWages,
				monthEnd(this.month()),
			),
		});
	});
	readonly blocking = computed(() => this.checks().some((c) => c.blocking));
	readonly inWords = computed(() => rupeesInWords((this.lines()?.netPaise ?? 0) / 100));
	readonly deductionsTotal = (l: NonNullable<ReturnType<PayslipEditPage['worked']>>) =>
		l.grossPaise + l.reimbursementsPaise + l.claimsPaise - l.netPaise;

	/** A line by the rules (a head or a deduction), for "By the rules". */
	rule(key: Head | Deduction): number {
		const l = this.byRules();
		if (!l) return 0;
		if ((PAYSLIP_HEADS as readonly string[]).includes(key)) return l.heads[key as Head];
		return {
			pf: l.pfEmployeePaise,
			esi: l.esiEmployeePaise,
			pt: l.ptPaise,
			tds: l.tdsPaise,
			advance: l.advancePaise,
		}[key as Deduction];
	}

	/** A line as it stands on this payslip. */
	now(key: Head | Deduction): number {
		const l = this.lines();
		if (!l) return 0;
		if ((PAYSLIP_HEADS as readonly string[]).includes(key)) return l.heads[key as Head];
		return {
			pf: l.pfEmployeePaise,
			esi: l.esiEmployeePaise,
			pt: l.ptPaise,
			tds: l.tdsPaise,
			advance: l.advancePaise,
		}[key as Deduction];
	}

	typed(key: Head | Deduction): boolean {
		const e = this.edits();
		return (PAYSLIP_HEADS as readonly string[]).includes(key)
			? e.heads[key as Head] !== undefined
			: e.deductions[key as Deduction] !== undefined;
	}

	/** A line typed in rupees; a cleared box goes back to the rules. */
	setLine(key: Head | Deduction, value: unknown): void {
		const paise =
			value === '' || value === null || value === undefined
				? undefined
				: Math.max(0, Math.round(Number(value) * 100) || 0);
		const isHead = (PAYSLIP_HEADS as readonly string[]).includes(key);
		this.edits.update((e) => {
			const group = { ...(isHead ? e.heads : e.deductions) } as Record<string, number | undefined>;
			if (paise === undefined) delete group[key];
			else group[key] = paise;
			return isHead ? { ...e, heads: group } : { ...e, deductions: group };
		});
	}

	/** ↺: back to the rules, and its reason with it. */
	reset(key: Head | Deduction): void {
		this.setLine(key, null);
		this.setReason(key, '');
	}

	setReason(key: string, reason: string): void {
		this.edits.update((e) => {
			const reasons = { ...e.reasons };
			if (reason) reasons[key] = reason;
			else delete reasons[key];
			return { ...e, reasons };
		});
	}

	readonly newKind = signal<AddedPayslipLine['kind']>('taxable');
	readonly newDeductionKind = signal<AddedPayslipLine['kind']>('after_tax');

	addLine(kind: AddedPayslipLine['kind']): void {
		this.edits.update((e) => ({
			...e,
			added: [
				...e.added,
				{ id: `l${Date.now().toString(36)}${e.added.length}`, kind, name: '', paise: 0, oneOff: true },
			],
		}));
	}

	setAdded(id: string, fields: Partial<AddedPayslipLine>): void {
		this.edits.update((e) => ({ ...e, added: e.added.map((l) => (l.id === id ? { ...l, ...fields } : l)) }));
	}

	/** An added line's amount typed in rupees (never below nothing). */
	setAmount(id: string, value: unknown): void {
		this.setAdded(id, { paise: Math.max(0, Math.round(Number(value) * 100) || 0) });
	}

	/** The word for a line a check is about: a head or a deduction. */
	readonly lineWord = (line: string) =>
		(PAYSLIP_HEADS as readonly string[]).includes(line) ? `payroll_head_${line}` : `pe_deduction_${line}`;

	removeAdded(id: string): void {
		this.edits.update((e) => ({ ...e, added: e.added.filter((l) => l.id !== id) }));
	}

	readonly earningLines = computed(() =>
		this.edits().added.filter((l) => (EARNING_KINDS as readonly string[]).includes(l.kind)),
	);
	readonly deductionLines = computed(() =>
		this.edits().added.filter((l) => (DEDUCTION_KINDS as readonly string[]).includes(l.kind)),
	);
	/** An added line needs a name before it is saved. */
	readonly unnamed = computed(() => this.edits().added.some((l) => !l.name.trim()));

	async save(): Promise<void> {
		const version = this.made.expectedUpdatedAt;
		if (version === null) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.editPayslip(this.month(), this.employeeId(), { ...this.edits(), version }),
			);
			this.notifier.showSuccess(this.transloco.translate('pe_saved'));
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
			await this.router.navigate(['/payroll/runs'], { queryParams: { month: this.month() } });
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
