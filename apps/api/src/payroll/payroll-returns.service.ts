import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import type {
	Payslip,
	PayrollRow,
	PayrollRun,
	SchemeLine,
	StatutoryFile,
	StatutoryFiling,
	StatutoryKind,
	StatutoryReturn,
	TaxRuleEntry,
} from '@saha-textile/contracts';
import {
	SALARY_HEADS,
	GST_STATES,
	bonusPaidIn,
	broughtInMonths,
	csvText,
	ecrFile,
	financialYearOf,
	esicFile,
	grossFor,
	incomeTaxDeducted,
	ifscBank,
	payslipHeads,
	pfBaseOf,
	rupeesInWords,
	schemeLines,
	stateDue,
	stateRulesFor,
	statutoryDue,
	structureTotal,
	TDS_DUE_RULE_SET,
	TDS_FORM_SET,
	tdsDueOn,
	tdsFormOn,
	tdsReturnPeriod,
	daysInMonth,
	istDay,
	monthEnd,
	type CompanyRepository,
	type EmployeeRepository,
	type LocationRepository,
	type PayrollRunRepository,
	type StatutoryFilingRepository,
	type StatutoryPaymentRecord,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	COMPANY_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	STATUTORY_FILING_REPOSITORY,
} from '../infra/tokens';
import { changedFields, NO_SETTINGS_LOG, SettingsLog, type SettingsSteps } from '../infra/settings-log';
import { CommissionPayrollService } from '../commission/commission-payroll.service';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { statutoryFiledFacts } from '../date-rules/records-payroll';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { factsOnPayslip, salaryOfMonth, salaryPaise } from '../documents/payslip-facts';
import { payslipData, pfChargesShare } from '../documents/payslip-print';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { PayrollAdvancesService } from './payroll-advances.service';
import { PayrollRulesService } from './payroll-rules.service';
import { switchedOffSchemes } from './switched-off';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const whole = (p: number) => Math.round(p / 100);
const istMonth = (now: Date) => istDay(now).slice(0, 7);
const sum = <T>(rows: readonly T[], pick: (r: T) => number) => rows.reduce((s, r) => s + pick(r), 0);
/** The payslip whose details are asked for, at the place the run paid the person at. */
const payslipRef = (run: PayrollRun, row: PayrollRow) => ({
	doc: 'payslip' as const,
	id: `${run.month}:${row.employeeId}`,
	// Locations brief §9b: a payslip prints the person's work location, the one of the month it pays.
	locationId: row.locationId,
	// A month still being prepared has no payslips yet: what is printed before its approval is a draft.
	issuedAt: run.status === 'draft' ? null : (run.approvedAt ?? run.createdAt),
});

/** What each monthly return collects from a run's rows (paise). */
const MONTHLY: Record<Exclude<StatutoryKind, 'tds'>, (rows: readonly PayrollRow[], run: PayrollRun) => number> = {
	pf: (rows, run) =>
		sum(rows, (r) => r.pfEmployeePaise + r.pfEmployerPaise) + (run.pfAdminPaise ?? 0) + (run.edliPaise ?? 0),
	esi: (rows) => sum(rows, (r) => r.esiEmployeePaise + r.esiEmployerPaise),
	pt: (rows) => sum(rows, (r) => r.ptPaise),
	lwf: (rows) => sum(rows, (r) => (r.lwfEmployeePaise ?? 0) + (r.lwfEmployerPaise ?? 0)),
};
/** What the return of TDS on salary is called for a period, by its last month; undefined where the rules name none. */
const salaryForm = (forms: readonly TaxRuleEntry[], lastMonth: string) =>
	tdsFormOn(forms, '24Q', monthEnd(lastMonth))?.code;
const perState = (kind: StatutoryKind) => kind === 'pt' || kind === 'lwf';
/**
 * A filing's key: professional tax and the welfare fund are filed per State. A filing kept before States were kept
 * has none (key ending in `:`): it stands for its month's return when that month has only one State.
 */
const filingKey = (kind: StatutoryKind, period: string, stateCode: string | null) =>
	perState(kind) ? `${kind}:${period}:${stateCode ?? ''}` : `${kind}:${period}`;

/**
 * Payslips (S6), which schemes apply (S2) and the statutory returns (S7): PF ECR, ESI, professional tax and the labour
 * welfare fund each month, TDS on salary each quarter; each with its due day, its portal file and a filed mark.
 */
@Injectable()
export class PayrollReturnsService {
	constructor(
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list' | 'get'>,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list'>,
		@Inject(STATUTORY_FILING_REPOSITORY) private readonly filings: StatutoryFilingRepository,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'get'>,
		@Inject(PayrollRulesService) private readonly rules: Pick<PayrollRulesService, 'forMonth' | 'usedBy'>,
		@Inject(PayrollAdvancesService) private readonly advances: Pick<PayrollAdvancesService, 'schedule'>,
		@Inject(DocumentFormatsService)
		private readonly formats: Pick<
			DocumentFormatsService,
			'seller' | 'sellerOf' | 'shownOf' | 'renderActiveCopies'
		>,
		// Owner, 2 Dec 2026: a scheme switched off in Settings › Features reads "Switched off" in the schemes table.
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getFeatures'> | null = null,
		/** Owner lock (12 Dec 2026): the salary TDS return's due day is the TDS due-date rules' (RS-TDS-DUE), never a date in code. */
		@Optional()
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		/**
		 * Salesman and commission brief, picture d3: the sales behind a payslip's Sales commission line. Not optional
		 * where the app wires it; services built by hand in tests leave it out, and their payslips have no such line.
		 */
		@Inject(CommissionPayrollService)
		private readonly commission: Pick<CommissionPayrollService, 'salesBehind'> | null = null,
		/** The date rules: the day a return was filed. The app always wires it. */
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check'> | null = null,
		/** The edit log; a service made by hand writes none, and the app always wires it. */
		@Inject(SettingsLog) private readonly log: SettingsSteps = NO_SETTINGS_LOG,
	) {}

	/**
	 * Owner lock (12 Dec 2026): every installed TDS due-date rule (RS-TDS-DUE); each applies by its own dates to the
	 * period it is for.
	 */
	private tdsRules(): Promise<TaxRuleEntry[]> {
		return this.ruleSet(TDS_DUE_RULE_SET);
	}

	/** What the TDS statements are called, each name by its own dates (RS-TDS-FORMS). */
	private tdsForms(): Promise<TaxRuleEntry[]> {
		return this.ruleSet(TDS_FORM_SET);
	}

	private async ruleSet(code: string): Promise<TaxRuleEntry[]> {
		return (await this.templates?.ruleSetEntries(code)) ?? [];
	}

	/** The period a month's salary TDS is returned for (a quarter under today's rules), by the TDS return rules. */
	private async returnPeriod(month: string, rules?: readonly TaxRuleEntry[]): Promise<{ from: string; to: string }> {
		const period = tdsReturnPeriod(rules ?? (await this.tdsRules()), month);
		if (!period) throw refuse('tds_due_dates_not_installed');
		return period;
	}

	/**
	 * A row's State: the one its run saved, else (runs before States were kept) the State of the location it was paid
	 * at, never a fixed State. Null when neither is known.
	 */
	private async stateOfRows(rows: readonly PayrollRow[]): Promise<(r: PayrollRow) => string | null> {
		const missing = [...new Set(rows.filter((r) => !r.stateCode).map((r) => r.locationId))];
		const located = new Map<string, string | null>();
		for (const id of missing) located.set(id, (await this.locations.get(id))?.stateCode ?? null);
		return (r) => r.stateCode ?? located.get(r.locationId) ?? null;
	}

	/**
	 * PS4: one person's payslip, or every payslip of the run each on its own page, in the active payslip format. The
	 * year to date adds their earlier runs of the financial year that are posted or paid: a run still being worked on or
	 * waiting to be posted is no pay yet.
	 */
	async payslipsPdf(month: string, employeeId: string | null): Promise<{ fileName: string; data: Uint8Array }> {
		const run = await this.postedRun(month);
		const rows = employeeId ? run.rows.filter((r) => r.employeeId === employeeId) : run.rows;
		const [first] = rows;
		if (!first) throw new NotFoundException(accountsRefusal('payslip_not_found'));
		const year = financialYearOf(month);
		const fyStart = `${year.slice(0, 4)}-04`;
		const runs = (await this.runs.list()).filter((r) => r.status === 'posted' || r.status === 'paid');
		const earlier = runs.filter((r) => r.month >= fyStart && r.month < month);
		const people = new Map((await this.employees.list()).map((e) => [e.id, e]));
		// Owner lock (12 Dec 2026): the State its run saved, else its location's; never a fixed State.
		const stateOfRow = await this.stateOfRows(rows);
		// GL-1: the pay brought in from before the books start is part of the year to date.
		const broughtIn = (employeeId: string) => {
			const e = people.get(employeeId);
			if (!e) return [];
			return broughtInMonths(e, runs)
				.filter((m) => m.month >= fyStart && m.month < month)
				.map((m) => m.row);
		};
		const page = async (row: PayrollRow) => {
			const state = stateOfRow(row);
			const seller = await this.formats.sellerOf(payslipRef(run, row));
			return payslipData({
				seller,
				month,
				year,
				row,
				earlier: [
					...broughtIn(row.employeeId),
					...earlier.flatMap((r) => r.rows.filter((x) => x.employeeId === row.employeeId)),
				],
				employee: people.get(row.employeeId) ?? null,
				locationName: (await this.locations.get(row.locationId))?.name ?? '',
				stateName: state ? (GST_STATES.find((s) => s.code === state)?.name ?? state) : '',
				daysInMonth: daysInMonth(month),
				paidOn: run.paidOn ?? null,
				rulesFrom: run.rulesFrom,
				pfChargesPaise: pfChargesShare(run, row),
			});
		};
		const head = await page(first);
		const rest = await Promise.all(rows.slice(1).map(page));
		return {
			fileName: employeeId
				? `payslip-${month}-${first.name.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`
				: `payslips-${month}.pdf`,
			data: await this.formats.renderActiveCopies('payslip', [head, ...rest]),
		};
	}

	/** S2: the schemes for a month, from who is on the roll and what they earn. */
	async schemes(month: string): Promise<SchemeLine[]> {
		const { pay, schemes } = await this.rules.forMonth(month);
		const start = `${month}-01`;
		const end = monthEnd(month);
		const onRoll = (await this.employees.list()).filter(
			(e) => e.joinedOn <= end && (!e.leftOn || e.leftOn >= start),
		);
		const esiEligible = onRoll.filter((e) => structureTotal(salaryPaise(e.structure)) <= pay.esiGrossLimitPaise);
		return schemeLines(
			{
				headcount: onRoll.length,
				esiEligible: esiEligible.length,
				pfOnAny: onRoll.some((e) => e.pfOn),
				esiOnAny: esiEligible.some((e) => e.esiOn),
			},
			schemes,
			await switchedOffSchemes(this.company),
		);
	}

	private async postedRun(month: string): Promise<PayrollRun> {
		const run = await this.runs.get(month);
		if (!run) throw new NotFoundException(accountsRefusal('payroll_run_not_found'));
		return run;
	}

	/** S6: one person's payslip from a run; the heads come from the run so a reprint never changes. */
	async payslip(month: string, employeeId: string): Promise<Payslip> {
		const run = await this.postedRun(month);
		const row = run.rows.find((r) => r.employeeId === employeeId);
		if (!row) throw new NotFoundException(accountsRefusal('payslip_not_found'));
		const employee = (await this.employees.list()).find((e) => e.id === employeeId);
		// As the run was worked out, whatever the rules of the month say since.
		const { pay } = await this.rules.usedBy(run);
		const days = daysInMonth(month);
		const location = await this.locations.get(row.locationId);
		const facts = factsOnPayslip(row, employee ?? null, month, location?.name ?? '');
		const heads =
			row.headsPaise ??
			(employee ? payslipHeads(salaryOfMonth(employee, month), days, row.paidDays, row.grossPaise) : {});
		// The same names as its PDF; looking at it on the screen keeps no copy of them.
		const { legalName, tradeName } = await this.formats.shownOf(payslipRef(run, row));
		const schedule = row.advancePaise ? await this.advances.schedule(employeeId) : null;
		const recoveries = schedule?.rows.filter((r) => r.recoveredPaise > 0) ?? [];
		const n = recoveries.findIndex((r) => r.month === month) + 1;
		const deductions: Payslip['deductions'] = [
			{
				key: 'pf' as const,
				paise: row.pfEmployeePaise,
				wagesPaise: pfBaseOf(row, pay),
				ratePct: pay.pfRatePct,
				recovery: null,
			},
			{ key: 'esi' as const, paise: row.esiEmployeePaise, wagesPaise: null, recovery: null },
			{ key: 'pt' as const, paise: row.ptPaise, wagesPaise: null, recovery: null },
			{ key: 'tds' as const, paise: row.tdsPaise, wagesPaise: null, recovery: null },
			{ key: 'lwf' as const, paise: row.lwfEmployeePaise ?? 0, wagesPaise: null, recovery: null },
			{
				key: 'advance' as const,
				paise: row.advancePaise,
				wagesPaise: null,
				recovery: n > 0 ? { n, of: recoveries.length } : null,
			},
			// Sales commission taken back from salary: no commission this month covered it (S7).
			{
				key: 'commission_taken_back' as const,
				paise: row.commission?.deductionPaise ?? 0,
				wagesPaise: null,
				recovery: null,
			},
		].filter((d) => d.paise > 0);
		// Payfix (T A, bug 3): lines added on the edit page, by their sections, so the payslip adds up to its gross
		// and net. Arrears and extra day pay are in the gross of every payslip, an edited one too (payfix: an edit
		// keeps the lines the run worked out).
		const added = row.edits?.added ?? [];
		const addedOf = (kinds: readonly string[]) =>
			added.filter((l) => kinds.includes(l.kind)).map((l) => ({ name: l.name, paise: l.paise }));
		const otherEarnings: Payslip['otherEarnings'] = [
			...(row.arrearsPaise ? [{ key: 'arrears' as const, name: '', paise: row.arrearsPaise }] : []),
			...(row.arrearsExtraPaise
				? [{ key: 'arrears_extra' as const, name: '', paise: row.arrearsExtraPaise }]
				: []),
			...(row.extraDayPaise ? [{ key: 'extra_day' as const, name: '', paise: row.extraDayPaise }] : []),
			// d3: the month's Sales commission, less what was taken back from it.
			...(row.commission?.earnedPaise
				? [{ key: 'sales_commission' as const, name: 'Sales commission', paise: row.commission.earnedPaise }]
				: []),
			...addedOf(['taxable', 'exempt', 'arrears']).map((l) => ({ key: 'added' as const, ...l })),
		];
		const otherDeductions = addedOf(['after_tax', 'before_tax', 'tax_adjustment']);
		const total = deductions.reduce((s, d) => s + d.paise, 0) + otherDeductions.reduce((s, d) => s + d.paise, 0);
		return {
			month,
			company: legalName || tradeName,
			employeeId,
			name: row.name,
			code: employee?.code ?? '',
			location: facts.workplace,
			uan: employee?.uan ?? '',
			daysInMonth: days,
			paidDays: row.paidDays,
			earnings: SALARY_HEADS.filter((h) => (heads[h] ?? 0) > 0).map((h) => ({
				head: h,
				paise: heads[h] as number,
			})),
			otherEarnings,
			otherDeductions,
			reimbursements: [
				...addedOf(['reimbursement']),
				// Staff claims paid back with this salary, by number, beside the wages.
				...(row.claims ?? []).map((c) => ({ name: `${c.headName} · ${c.number}`, paise: c.paise })),
			],
			grossPaise: row.grossPaise,
			deductions,
			totalDeductionsPaise: total,
			netPaise: row.netPaise,
			netWords: rupeesInWords(row.netPaise / 100),
			paidTo: facts.paidTo && {
				bank: ifscBank(facts.paidTo.ifsc) ?? facts.paidTo.ifsc,
				last4: facts.paidTo.account.slice(-4),
			},
			paidOn: run.paidOn ?? null,
			rulesFrom: run.rulesFrom,
			schemesFrom: run.schemesFrom ?? null,
			status: run.status,
			payslipNo: row.payslipNo ?? null,
			// d3's note: what is still on hold for later months, as the run saw it (a reprint never changes).
			...(row.commission?.onHold.length ? { commissionOnHold: row.commission.onHold } : {}),
			// d3's small line and the note's second sentence: the sales behind the commission paid, and how the run's
			// rules counted it.
			...(row.commission?.entries.length && this.commission
				? { commissionSales: await this.commission.salesBehind(employeeId, row.commission) }
				: {}),
			...(row.commission ? { commissionCounts: row.commission.counts } : {}),
		};
	}

	/** S7: every return from posted payrolls, monthly ones and TDS by quarter, filed or not, by due day. */
	async returns(now = new Date()): Promise<StatutoryReturn[]> {
		const runs = (await this.runs.list()).filter((r) => r.status === 'posted' || r.status === 'paid');
		const filed = new Map(
			(await this.filings.list()).map((f) => [filingKey(f.kind, f.period, f.stateCode ?? null), f]),
		);
		// F-19 (audit, 12 Dec 2026): each monthly return's payment, when it has one.
		// F-19: each monthly return's payments, oldest first: several challans may pay one return (arrears, interest).
		const paid = new Map<string, StatutoryPaymentRecord[]>();
		for (const p of [...(await this.filings.payments())].sort((a, b) => a.paidOn.localeCompare(b.paidOn))) {
			const key = filingKey(p.kind, p.period, p.stateCode);
			paid.set(key, [...(paid.get(key) ?? []), p]);
		}
		const out: StatutoryReturn[] = [];
		const row = (
			kind: StatutoryKind,
			period: string,
			periodTo: string,
			due: string,
			amount: number,
			over: boolean,
			stateCode: string | null = null,
			alone = true,
			form?: string,
		) => {
			// A filing or payment kept with no State stands for the month's only State.
			const kept = <T>(found: Map<string, T>) =>
				found.get(filingKey(kind, period, stateCode)) ??
				(perState(kind) && alone ? found.get(filingKey(kind, period, null)) : undefined);
			const filing = kept(filed);
			const payments = kept(paid) ?? [];
			const paidPaise = sum(payments, (p) => p.amountPaise);
			// Paid on the day the challans reached the return's amount; the last challan names the payment.
			let reached = 0;
			const full = payments.find((p) => (reached += p.amountPaise) >= amount);
			out.push({
				kind,
				stateCode,
				period,
				periodTo,
				due,
				amountPaise: amount,
				status: filing ? 'filed' : over ? 'ready' : 'later',
				filedOn: filing?.filedOn ?? null,
				reference: filing?.reference ?? '',
				...(form ? { form } : {}),
				// Salary TDS is paid by its challan on TDS payable, not here.
				...(kind === 'tds'
					? {}
					: {
							paidOn: full?.paidOn ?? null,
							paidPaise,
							paymentReference: payments.at(-1)?.reference ?? '',
							paidLate: !!full && full.paidOn > due,
						}),
			});
		};
		for (const run of runs) {
			const { schemes, states } = await this.rules.forMonth(run.month);
			const stateOfRow = await this.stateOfRows(run.rows);
			for (const kind of ['pf', 'esi'] as const) {
				const amount = MONTHLY[kind](run.rows, run);
				if (amount > 0) row(kind, run.month, run.month, statutoryDue(kind, run.month, schemes), amount, true);
			}
			// ST2: professional tax and the welfare fund go to each State, on its own day (the State's own rules).
			const inStates = [...new Set(run.rows.map(stateOfRow))].sort();
			for (const kind of ['pt', 'lwf'] as const) {
				const owed = inStates
					.map((stateCode) => ({
						stateCode,
						amount: MONTHLY[kind](
							run.rows.filter((r) => stateOfRow(r) === stateCode),
							run,
						),
					}))
					.filter((x) => x.amount > 0);
				for (const { stateCode, amount } of owed) {
					const rules = stateCode ? stateRulesFor(states, stateCode) : null;
					const due = rules ? stateDue(kind, run.month, rules) : statutoryDue(kind, run.month, schemes);
					row(kind, run.month, run.month, due, amount, true, stateCode, owed.length === 1);
				}
			}
		}
		const dueRules = runs.length ? await this.tdsRules() : [];
		const quarters = new Map<string, { q: { from: string; to: string }; runs: PayrollRun[] }>();
		for (const run of runs) {
			const q = await this.returnPeriod(run.month, dueRules);
			quarters.set(q.from, { q, runs: [...(quarters.get(q.from)?.runs ?? []), run] });
		}
		const current = istMonth(now);
		const forms = quarters.size ? await this.tdsForms() : [];
		for (const { q, runs: inQuarter } of quarters.values()) {
			// The return's day by the rule in force for the quarter's last month (the period it is for).
			const due = tdsDueOn(dueRules, 'TDS-RETURN', q.to);
			if (!due) throw refuse('tds_due_dates_not_installed');
			row(
				'tds',
				q.from,
				q.to,
				due,
				// The TDS lines and the tax adjustments added to payslips: both were credited to TDS payable.
				sum(
					inQuarter.flatMap((r) => r.rows),
					incomeTaxDeducted,
				),
				q.to < current,
				null,
				true,
				salaryForm(forms, q.to),
			);
		}
		// By due day, kind, then State: one key per return (due days are fixed-width, and no kind starts another).
		const order = (r: StatutoryReturn) => `${r.due}|${r.kind}|${r.stateCode ?? ''}`;
		return out.sort((a, b) => order(a).localeCompare(order(b)));
	}

	/** S7: the file a portal takes for a return; professional tax and the welfare fund for one State. */
	async file(kind: StatutoryKind, period: string, stateCode: string | null = null): Promise<StatutoryFile> {
		const people = new Map((await this.employees.list()).map((e) => [e.id, e]));
		const who = (r: PayrollRow) => people.get(r.employeeId);
		if (kind === 'tds') {
			const q = await this.returnPeriod(period);
			const runs = (await this.runs.list()).filter(
				(r) => r.month >= q.from && r.month <= q.to && (r.status === 'posted' || r.status === 'paid'),
			);
			const lines = runs
				.sort((a, b) => a.month.localeCompare(b.month))
				.flatMap((run) =>
					run.rows
						.filter((r) => incomeTaxDeducted(r) > 0)
						.map((r) => [
							who(r)?.pan ?? '',
							r.name,
							run.month,
							run.paidOn ?? '',
							// Salary as the month's rules count it (Sales commission only when they say so), with the
							// bonus the person was paid in the month.
							whole(grossFor('tds', r) + bonusPaidIn(who(r) ?? {}, run.month, run.month)),
							whole(incomeTaxDeducted(r)),
						]),
				);
			const form = salaryForm(await this.tdsForms(), q.to);
			return {
				fileName: `${form ? `Form-${form}` : 'Salary-TDS'}-${q.from}-to-${q.to}.csv`,
				text: csvText(['PAN', 'Employee', 'Month', 'Paid on', 'Salary paid', 'TDS deducted'], lines),
			};
		}
		const run = await this.postedRun(period);
		if (run.status !== 'posted' && run.status !== 'paid') throw refuse('payroll_not_posted');
		if (kind === 'pf') {
			const { pay } = await this.rules.usedBy(run);
			const days = daysInMonth(period);
			return {
				fileName: `ECR-${period}.txt`,
				text: ecrFile(
					run.rows
						.filter((r) => r.pfEmployeePaise > 0)
						.map((r) => {
							const wages = pfBaseOf(r, pay);
							return {
								uan: who(r)?.uan ?? '',
								name: r.name,
								grossPaise: r.grossPaise,
								epfWagesPaise: wages,
								// In the month the scheme ends for somebody, the wages of their days in it.
								epsWagesPaise: r.epsWagesPaise ?? (r.epsPaise ? wages : 0),
								edliWagesPaise: wages,
								employeePaise: r.pfEmployeePaise,
								epsPaise: r.epsPaise,
								employerDiffPaise: r.pfEmployerPaise - r.epsPaise,
								ncpDays: Math.max(0, days - r.paidDays),
								refundPaise: 0,
							};
						}),
				),
			};
		}
		if (kind === 'esi') {
			const start = `${period}-01`;
			return {
				fileName: `ESIC-${period}.csv`,
				text: esicFile(
					run.rows
						.filter((r) => r.esiEmployeePaise > 0)
						.map((r) => {
							const leftOn = who(r)?.leftOn ?? null;
							return {
								ipNumber: who(r)?.esiNumber ?? '',
								name: r.name,
								paidDays: r.paidDays,
								// The wages the contribution was worked on: Sales commission only as the rules count it.
								grossPaise: grossFor('esi', r),
								leftOn: leftOn && leftOn >= start ? leftOn : null,
							};
						}),
				),
			};
		}
		// The State asked for, else the month's only State; with several, which one must be said.
		const stateOfRow = await this.stateOfRows(run.rows);
		const states = [...new Set(run.rows.map(stateOfRow))];
		if (!stateCode && states.length > 1) throw refuse('statutory_state_needed');
		const state = stateCode ?? (states[0] as string | null);
		const inState = run.rows.filter((r) => stateOfRow(r) === state);
		const name = (prefix: string) => [prefix, state, period].filter(Boolean).join('-');
		if (kind === 'pt')
			return {
				fileName: `${name('PT')}.csv`,
				text: csvText(
					['Employee', 'PAN', 'Gross salary', 'Professional tax'],
					inState
						.filter((r) => r.ptPaise > 0)
						.map((r) => [r.name, who(r)?.pan ?? '', whole(grossFor('pt', r)), whole(r.ptPaise)]),
				),
			};
		return {
			fileName: `${name('LWF')}.csv`,
			text: csvText(
				['Employee', 'Employee share', 'Employer share'],
				inState
					.filter((r) => (r.lwfEmployeePaise ?? 0) > 0)
					.map((r) => [r.name, whole(r.lwfEmployeePaise as number), whole(r.lwfEmployerPaise ?? 0)]),
			),
		};
	}

	/** S7 Mark filed: once per return, after it is ready, on a day from its last one to today. */
	async markFiled(
		kind: StatutoryKind,
		period: string,
		write: StatutoryFiling,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StatutoryReturn> {
		// The State named, else the month's only return of the kind; several need one named (never a fixed State).
		const ofPeriod = (await this.returns(now)).filter((r) => r.kind === kind && r.period === period);
		if (perState(kind) && !write.stateCode && ofPeriod.length > 1) throw refuse('statutory_state_needed');
		const found = ofPeriod.find((r) => !perState(kind) || !write.stateCode || r.stateCode === write.stateCode);
		if (!found) throw new NotFoundException(accountsRefusal('statutory_return_not_found'));
		const state = found.stateCode;
		if (found.status === 'filed') throw new ConflictException(accountsRefusal('statutory_already_filed'));
		if (found.status === 'later') throw refuse('statutory_not_due_yet');
		await this.dates?.check('payroll.statutoryFiledOn', write.filedOn, {
			person: datePersonOf(principal),
			record: statutoryFiledFacts(found.periodTo),
			now,
			path: 'filedOn',
		});
		const by = principal?.userId ?? null;
		const { filedOn, reference } = write;
		return this.log
			.step<StatutoryReturn>(
				{ action: 'payroll.statutory.filed', entityType: 'statutoryReturn', by, retentionTier: 'books' },
				async (context) => {
					await this.filings.insert(
						{ kind, period, stateCode: state, filedOn, reference, filedBy: by, filedAt: now.toISOString() },
						context,
					);
					return {
						result: { ...found, status: 'filed', filedOn, reference },
						entityId: filingKey(kind, period, state),
						// The trail names the return by its kind and the last month it is for.
						metadata: { kind, period, stateCode: state, month: found.periodTo.slice(0, 7) },
						diffs: changedFields(null, { filedOn, reference }),
					};
				},
			)
			.catch((error: unknown) => {
				if (error instanceof Error && error.message === 'statutory_already_filed')
					throw new ConflictException(accountsRefusal('statutory_already_filed'));
				throw error;
			});
	}
}
