import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import {
	gstStateName,
	type PayrollRulesVersion,
	type PayrollRun,
	type PtYearCapView,
	type PayrollRulesWrite,
	type CommissionEarningCounts,
	type StatePayrollRules,
} from '@saha-textile/contracts';
import {
	BONUS_2026,
	bonusRulesOn,
	CODE_ON_WAGES_FROM,
	INCOME_TAX_2026,
	PAYROLL_RULES_2026,
	PAYROLL_SCHEMES_2026,
	NO_PENSION_LAW,
	PAYROLL_STATES_2026,
	PF_WAGE_CEILINGS,
	pfCeilingParts,
	ptYearMost,
	RENT_CITIES_2026,
	rulesInUse,
	rulesInUseCode,
	SALES_COMMISSION_COUNTS_2026,
	stateRulesOf,
	monthEnd,
	istDay,
	monthPlus,
	wagesWithNotices,
	type AuditLogRepository,
	type CalendarDayRepository,
	type EmployeeRepository,
	type LocationRepository,
	type BonusRules,
	type StoreShift,
	type IncomeTaxRules,
	type PayrollRules,
	type PayrollRulesRepository,
	type PayrollRunRepository,
	type PayrollSchemes,
	type PensionLaw,
	type PfCeilingPart,
	type ShopDetailsRepository,
	type StateRules,
	type TransactionManagerPort,
	type WageNoticeRepository,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { RuleUseRegistry } from '../accounts-templates/rule-use-registry';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { holidayFacts, rulesFromFacts } from '../date-rules/records-payroll';
import {
	AUDIT_LOG_REPOSITORY,
	CALENDAR_DAY_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RULES_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	TRANSACTION_MANAGER,
	WAGE_NOTICE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LABOUR_SET, labourRuleUseSource, pensionLawOn } from './pension-law';

const refuse = (code: string, params?: Record<string, number>) =>
	new BadRequestException(accountsRefusal(code, params));

/** The built-in 2026-27 income-tax rules as a version holds them (TX2). */
export const BUILT_IN_INCOME_TAX: NonNullable<PayrollRulesVersion['incomeTax']> = {
	...INCOME_TAX_2026,
	newSlabs: INCOME_TAX_2026.newSlabs.map((s) => ({ ...s })),
	newSurcharge: INCOME_TAX_2026.newSurcharge.map((t) => ({ ...t })),
	oldSlabsBelow60: INCOME_TAX_2026.oldSlabsBelow60.map((s) => ({ ...s })),
	oldSlabs60To79: INCOME_TAX_2026.oldSlabs60To79.map((s) => ({ ...s })),
	oldSlabs80Plus: INCOME_TAX_2026.oldSlabs80Plus.map((s) => ({ ...s })),
	oldSurcharge: INCOME_TAX_2026.oldSurcharge.map((t) => ({ ...t })),
	rentCities: [...RENT_CITIES_2026],
};

/** The first built-in version: the 2026 pay rules and schemes, until a later one or the company's own (S1). */
export const BUILT_IN_PAYROLL_RULES: PayrollRulesVersion = {
	...PAYROLL_RULES_2026,
	...PAYROLL_SCHEMES_2026,
	ptSlabs: [...PAYROLL_RULES_2026.ptSlabs],
	lwfMonths: [...PAYROLL_SCHEMES_2026.lwfMonths],
	// Owner lock (12 Dec 2026): the built-in professional tax and welfare fund are a State's set (State-keyed data).
	states: PAYROLL_STATES_2026.map((st) => ({
		stateCode: st.stateCode,
		ptFrequency: st.ptFrequency,
		ptSlabs: st.ptSlabs.map((slab) => ({ ...slab })),
		ptMonths: [...st.ptMonths],
		ptDueDay: st.ptDueDay,
		lwfEmployeePaise: st.lwfEmployeePaise,
		lwfEmployerPaise: st.lwfEmployerPaise,
		lwfMonths: [...st.lwfMonths],
		lwfDueDay: st.lwfDueDay,
	})),
	incomeTax: BUILT_IN_INCOME_TAX,
	bonus: { ...BONUS_2026 },
	// Salesman and commission brief (CA round 4 X1.2): which parts of payroll the Sales commission earning counts in.
	earnings: { salesCommission: { ...SALES_COMMISSION_COUNTS_2026 } },
	from: PAYROLL_RULES_2026.from,
	note: '',
	id: 'prs_built_in',
	builtIn: true,
	createdBy: null,
	createdAt: '2026-04-01T00:00:00.000Z',
};

/**
 * Every built-in version, oldest first: the first one, and one from the day of each PF wage ceiling notified since
 * (dated law data, each with its source), with the other figures of the version before it.
 */
export const BUILT_IN_VERSIONS: readonly PayrollRulesVersion[] = PF_WAGE_CEILINGS.reduce<PayrollRulesVersion[]>(
	(versions, { source, ...ceiling }) => [
		...versions,
		{
			...(versions.at(-1) as PayrollRulesVersion),
			...ceiling,
			note: source,
			id: `prs_built_in_${ceiling.from}`,
			createdAt: `${ceiling.from}T00:00:00.000Z`,
		},
	],
	[BUILT_IN_PAYROLL_RULES],
);

/** The first day the built-in rules cover: the start of FY 2025-26 (audit V-07). */
export const BUILT_IN_RULES_START = '2025-04-01';

/**
 * Audit V-07: the built-in rules as they stood on a day. From 1 Apr 2026 the built-in version in force; before it the
 * same figures (PF, ESI, PT and the Finance Act 2025 income tax did not change through FY 2025-26) with that day's
 * bonus law: the Payment of Bonus Act on basic and DA until 20 Nov 2025, the Code on Wages from 21 Nov 2025.
 */
export function builtInRulesOn(day: string): PayrollRulesVersion {
	const inForce = BUILT_IN_VERSIONS.filter((v) => v.from <= day).at(-1);
	if (inForce) return inForce;
	const code = day >= CODE_ON_WAGES_FROM;
	const from = code ? CODE_ON_WAGES_FROM : BUILT_IN_RULES_START;
	return {
		...BUILT_IN_PAYROLL_RULES,
		from,
		id: `prs_built_in_${from}`,
		bonus: { ...BONUS_2026, law: code ? 'code_on_wages' : 'bonus_act', wageBasis: code ? 'code' : 'basic_da' },
	};
}

/**
 * A stored version split into the month's pay rules, the scheme rules and each State's set (brief 25 ST1). A version
 * saved before States were kept has its company-wide figures as the home State's set (`homeState`, from the company's
 * GST registration), never a fixed State's.
 */
export function rulesOf(
	v: PayrollRulesVersion,
	homeState: string | null = null,
): {
	pay: PayrollRules;
	schemes: PayrollSchemes;
	states: StateRules[];
	incomeTax: IncomeTaxRules;
	bonus: BonusRules;
	/** Which parts of payroll each earning that isn't a salary head counts in (dated rule data, CA X1.2). */
	earnings: { salesCommission: CommissionEarningCounts };
	shifts: StoreShift[];
	/** The month's PF ceilings when one starts inside it (`PayrollRulesService.forMonth`); none otherwise. */
	pfCeilings: PfCeilingPart[];
	/** What the labour law says of the pension scheme on the month's last day (`PayrollRulesService.forMonth`). */
	pension: PensionLaw;
	from: string;
} {
	return {
		from: v.from,
		pfCeilings: [],
		pension: NO_PENSION_LAW,
		// Brief 26 AT1: each store's shift; a store without one works the default shift.
		shifts: v.shifts ?? [],
		states: stateRulesOf(v, homeState),
		// TX2: a version saved before income tax was part of the rules uses the built-in 2026-27 rules.
		incomeTax: v.incomeTax ?? BUILT_IN_INCOME_TAX,
		// BN1: likewise the built-in bonus figures; brief 26 BN-D2: the law and wage basis follow the version's date.
		bonus: bonusRulesOn(v.bonus ?? BONUS_2026, v.from),
		// A version saved before Sales commission was an earning uses the built-in reading.
		earnings: v.earnings ?? { salesCommission: SALES_COMMISSION_COUNTS_2026 },
		pay: {
			from: v.from,
			pfRatePct: v.pfRatePct,
			pfWageCapPaise: v.pfWageCapPaise,
			epsRatePct: v.epsRatePct,
			epsCapPaise: v.epsCapPaise,
			esiEmployeePct: v.esiEmployeePct,
			esiEmployerPct: v.esiEmployerPct,
			esiGrossLimitPaise: v.esiGrossLimitPaise,
			ptSlabs: v.ptSlabs,
			maxDeductionPct: v.maxDeductionPct,
			// Brief 26 BN-D3: the heads counted as wages, and PF on them once switched on.
			...(v.wageHeads ? { wageHeads: v.wageHeads } : {}),
			...(v.pfUsesCodeWages ? { pfUsesCodeWages: true } : {}),
		},
		schemes: {
			from: v.from,
			pfAdminPct: v.pfAdminPct,
			pfAdminMinPaise: v.pfAdminMinPaise,
			edliPct: v.edliPct,
			pfHeadcount: v.pfHeadcount,
			esiHeadcount: v.esiHeadcount,
			bonusHeadcount: v.bonusHeadcount,
			bonusWarnAt: v.bonusWarnAt,
			gratuityHeadcount: v.gratuityHeadcount,
			gratuityDaysPerYear: v.gratuityDaysPerYear,
			gratuityMonthDays: v.gratuityMonthDays,
			lwfEmployeePaise: v.lwfEmployeePaise,
			lwfEmployerPaise: v.lwfEmployerPaise,
			lwfMonths: v.lwfMonths,
			pfDueDay: v.pfDueDay,
			esiDueDay: v.esiDueDay,
			ptDueDay: v.ptDueDay,
			lwfDueDay: v.lwfDueDay,
		},
	};
}

/**
 * Settings › Payroll rules (accounts brief S1). Each version is dated; a month uses the version in force on its last
 * day, and only the PF wage ceiling is read by the day when it changes inside the month (`pfCeilings`). A new version
 * can't start on or before a month whose payroll is already approved, posted or paid, and what such a month prints is
 * read from its own rows and the version it used (`usedBy`), so a law change never alters it.
 */
@Injectable()
export class PayrollRulesService {
	constructor(
		@Inject(PAYROLL_RULES_REPOSITORY) private readonly store: PayrollRulesRepository,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** Brief 26 B8: who and what still uses a leave type or a penalty rule set. */
		@Optional()
		@Inject(EMPLOYEE_REPOSITORY)
		private readonly employees: Pick<EmployeeRepository, 'list'> | null = null,
		@Optional()
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'list'> | null = null,
		@Optional()
		@Inject(CALENDAR_DAY_REPOSITORY)
		private readonly calendar: Pick<CalendarDayRepository, 'month'> | null = null,
		/** Owner lock (12 Dec 2026): the home State an older version's company-wide figures stand for. */
		@Optional()
		@Inject(SHOP_DETAILS_REPOSITORY)
		private readonly shop: Pick<ShopDetailsRepository, 'get'> | null = null,
		/** The Constitution's yearly most for professional tax (RS-LIMITS), and the pension scheme's age (RS-LABOUR). */
		@Optional()
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<
			AccountsTemplatesService,
			'limitOn' | 'ruleSetEntries' | 'installedRuleSet'
		> | null = null,
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/** The States' minimum-wage notices: they may start in a month already paid, where no version may. */
		@Inject(WAGE_NOTICE_REPOSITORY) private readonly notices: Pick<WageNoticeRepository, 'list'> | null = null,
		/** Where a newer labour law version finds the payrolls that read it; the app always wires it. */
		@Inject(RuleUseRegistry) ruleUses: Pick<RuleUseRegistry, 'register'> | null = null,
	) {
		if (templates) ruleUses?.register(labourRuleUseSource(runs, templates));
	}

	/** The company's home State: its GST registration's (the shop's GSTIN's first two digits); null until one is saved. */
	private async homeState(): Promise<string | null> {
		const code = (await this.shop?.get())?.gstin?.trim().slice(0, 2) ?? '';
		return gstStateName(code) ? code : null;
	}

	/**
	 * B8: a version may not switch off a leave type or drop a penalty set still in use (against the version in force
	 * before it starts): refused with the first one found, naming what uses it.
	 */
	private async stillUsed(write: PayrollRulesWrite, now: Date): Promise<void> {
		if (!this.employees || !this.locations) return;
		const before = (await this.list()).filter((v) => v.from < write.from).at(-1) ?? BUILT_IN_PAYROLL_RULES;
		const today = istDay(now);
		const [people, places] = await Promise.all([this.employees.list(), this.locations.list()]);
		const stateOf = new Map(places.map((l) => [l.id, l.stateCode]));
		const month = today.slice(0, 7);
		const days = this.calendar
			? [...(await this.calendar.month(month)), ...(await this.calendar.month(monthPlus(month, 1)))]
			: [];
		const uses = rulesInUse(before.states, write.states, {
			people: people
				.filter((e) => !e.leftOn || e.leftOn >= today)
				.map((e) => ({
					name: e.name,
					stateCode: stateOf.get(e.locationId) ?? e.ptState,
					penaltySet: e.penaltySet ?? null,
					openingKeys: (e.openingLeave ?? []).map((o) => o.typeKey),
				})),
			compOff: days
				.filter((d) => d.kind === 'extra' && d.day >= today)
				.flatMap((d) =>
					d.rules.flatMap((r) =>
						r.pay.kind === 'comp_off'
							? [{ stateCode: stateOf.get(d.locationId) ?? '', leaveKey: r.pay.leaveKey }]
							: [],
					),
				),
		});
		const [first] = uses;
		if (first) throw new ConflictException(accountsRefusal(rulesInUseCode(first)));
	}

	/**
	 * What lays the States' minimum-wage notices into a version saved before them, and into every built-in one. A version
	 * the company saved after a notice is a copy of the one before and holds it already, so what it says of that day stands.
	 */
	private async noticesLaidIn(without?: string): Promise<(version: PayrollRulesVersion) => PayrollRulesVersion> {
		const notices = ((await this.notices?.list()) ?? []).filter(({ id }) => id !== without);
		return (version) => ({
			...version,
			states: version.states.map((state) => {
				const since = notices.filter(
					(n) => n.stateCode === state.stateCode && (version.builtIn || n.createdAt > version.createdAt),
				);
				return since.length ? { ...state, minimumWages: wagesWithNotices(state.minimumWages, since) } : state;
			}),
		});
	}

	/**
	 * Every version, oldest first. The built-in ones stand only until the company's own first version (audit R-03): one
	 * starting on or after that day is never in force and is left out, so it can't take over from the company's own
	 * rules (and their leave types) on its date. Minimum-wage notices are laid in, all but one that is about to be
	 * replaced.
	 */
	async list(withoutNotice?: string): Promise<PayrollRulesVersion[]> {
		const stored = (await this.store.list()).sort((a, b) => a.from.localeCompare(b.from));
		const [first] = stored;
		const versions = [...BUILT_IN_VERSIONS.filter((v) => !first || v.from < first.from), ...stored];
		const home = await this.homeState();
		const withNotices = await this.noticesLaidIn(withoutNotice);
		// TX2: a version saved before income tax was part of the rules shows (and uses) the built-in rules; one saved
		// before States were kept shows its figures as the home State's set (owner lock: never a fixed State).
		return versions.map((v) =>
			withNotices({
				...v,
				states: v.states?.length ? v.states : (rulesOf(v, home).states as StatePayrollRules[]),
				incomeTax: v.incomeTax ?? BUILT_IN_INCOME_TAX,
				bonus: v.bonus ?? { ...BONUS_2026 },
				earnings: v.earnings ?? { salesCommission: { ...SALES_COMMISSION_COUNTS_2026 } },
			}),
		);
	}

	/**
	 * The rules in force on a month's last day; before every version, the built-in rules as they stood then (V-07). With
	 * them, the month's PF ceilings when a new one starts inside it: those of every version in force in the month; and
	 * the pension scheme's ages, from the labour law rule set.
	 */
	async forMonth(month: string): Promise<ReturnType<typeof rulesOf>> {
		const [start, end] = [`${month}-01`, monthEnd(month)];
		const versions = await this.list();
		const inForce =
			versions.filter((v) => v.from <= end).at(-1) ?? (await this.noticesLaidIn())(builtInRulesOn(end));
		const fromStart = versions.some((v) => v.from <= start) ? versions : [builtInRulesOn(start), ...versions];
		return {
			...rulesOf(inForce),
			pfCeilings: pfCeilingParts(month, fromStart),
			pension: pensionLawOn((await this.templates?.ruleSetEntries(LABOUR_SET)) ?? [], end),
		};
	}

	/**
	 * The rules an approved month used, by the first day its run keeps (`rulesFrom`): what its payslips, its PF return
	 * and its posting are read with, whatever is in force for the month since.
	 */
	async usedBy({ rulesFrom }: Pick<PayrollRun, 'rulesFrom'>): Promise<ReturnType<typeof rulesOf>> {
		return rulesOf((await this.list()).find((v) => v.from === rulesFrom) ?? builtInRulesOn(rulesFrom));
	}

	/**
	 * The days inside a new version: a holiday lies in the time the version is for, up to the end of next year, and a wage
	 * notice may be of any day. A version starts as a copy of the one before, so a holiday some version already has for
	 * the State passes; each other day is asked about once.
	 */
	private async daysInside(write: PayrollRulesWrite, principal: AuthenticatedPrincipal | undefined, now: Date) {
		const holidays = (states: readonly StatePayrollRules[]) =>
			states.flatMap(({ stateCode, holidays }, i) =>
				(holidays ?? []).map(({ day }, j) => ({
					key: `${stateCode} ${day}`,
					day,
					path: `states.${i}.holidays.${j}.day`,
				})),
			);
		const held = new Set((await this.list()).flatMap(({ states }) => holidays(states).map(({ key }) => key)));
		const record = holidayFacts(write.from);
		for (const { key, day, path } of holidays(write.states)) {
			if (held.has(key)) continue;
			held.add(key);
			await checkDay(this.dates, 'payrollRules.holiday', day, principal, { record, now, path });
		}
		const notices = new Map<string, string>();
		write.states.forEach(({ minimumWages }, i) =>
			minimumWages?.forEach(({ from }, j) => {
				if (!notices.has(from)) notices.set(from, `states.${i}.minimumWages.${j}.from`);
			}),
		);
		for (const [day, path] of notices)
			await checkDay(this.dates, 'payrollRules.wagesFrom', day, principal, { now, path });
	}

	/** PT1: the yearly most of professional tax RS-LIMITS holds on a day; null when no such rule is installed. */
	async ptYearCap(day: string): Promise<PtYearCapView> {
		return { capINR: (await this.templates?.limitOn('professional_tax_year_cap', day)) ?? null };
	}

	async add(write: PayrollRulesWrite, principal: AuthenticatedPrincipal | undefined, now = new Date()) {
		await checkDay(this.dates, 'payrollRules.from', write.from, principal, {
			record: rulesFromFacts(await this.runs.list()),
			now,
		});
		await this.daysInside(write, principal, now);
		// Brief 26 PT1: no State's professional tax may pass the Constitution's yearly most (Article 276(2)), as RS-LIMITS
		// holds it for the version's first day; with no such rule installed nothing is guessed.
		const { capINR } = await this.ptYearCap(write.from);
		if (capINR === null) throw refuse('pt_year_cap_not_installed');
		if (write.states.some((st) => ptYearMost(st) > Math.round(capINR * 100)))
			throw refuse('pt_over_year_cap', { capINR });
		await this.stillUsed(write, now);
		const version: PayrollRulesVersion = {
			...write,
			id: `prs_${write.from}`,
			builtIn: false,
			createdBy: principal?.userId ?? null,
			createdAt: now.toISOString(),
		};
		try {
			await this.transactions.withTransaction(async (context) => {
				await this.store.insert(version, context);
				await this.audit.append(
					{
						id: `aud_${randomUUID()}`,
						actorUserId: version.createdBy,
						targetUserId: null,
						audience: 'admin',
						action: 'payroll.rules.add',
						entityType: 'payrollRules',
						entityId: version.id,
						severity: 'info',
						retentionTier: 'financial_security',
						diffs: [],
						metadata: { from: version.from },
						requestId: null,
						ipHash: null,
						userAgentHash: null,
						createdAt: version.createdAt,
					},
					context,
				);
			});
		} catch (error) {
			if (error instanceof Error && error.message === 'payroll_rules_from_taken')
				throw new ConflictException(accountsRefusal('payroll_rules_from_taken'));
			throw error;
		}
		return version;
	}
}
