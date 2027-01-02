import { Component, computed, effect, inject, signal, viewChild, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import {
	HEALTH_126_2026,
	RENT_CITIES_2026,
	adolescentUnder,
	ageOnDay,
	birthDateNeeded,
	creditSoFar,
	employeeDays,
	healthByGroup,
	leaveYearOn,
	pfCeilingSince,
	reachedAge,
	ruleFor,
	type LeaveType as CoreLeaveType,
} from '@saha-textile/core-domain/payroll-rules';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { DateRulesGateway } from '@core/date-rules/date-rules.gateway';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { saveBlob, shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DetailChanges } from '@shared/components/detail-change/detail-changes';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { TimeBox } from '@shared/ui/time-box/time-box';

import { currentMonth } from './attendance-page';
import { OpeningPayTable, openingPayKept, openingPayReady } from './opening-pay-table';
import { payrollRefusal } from './payroll-format';
import { inForce } from './payroll-rules-page';
import { RevisePayPopup } from './revise-pay-popup';

import type {
	EmployeeView,
	EmployeeWriteInput,
	IncomeTaxView,
	SalaryStructureWrite,
	StatePayrollRules,
	TaxDeclaration,
} from '@saha-textile/contracts';

export const STRUCTURE_HEADS = ['basic', 'da', 'hra', 'special', 'conveyance', 'other'] as const;

/** A structure's monthly total, and whether basic and DA reach half of it (the Labour Codes' wage rule, S4). */
export function structureCheck(s: SalaryStructureWrite): { total: number; basicShare: number; meetsHalf: boolean } {
	const total = STRUCTURE_HEADS.reduce((sum, head) => sum + (s[head] ?? 0), 0);
	const basicShare = total ? Math.round(((s.basic + s.da) / total) * 1000) / 10 : 0;
	return { total, basicShare, meetsHalf: !total || s.basic + s.da >= total / 2 };
}

/**
 * A rules version's leave type as the core reads it. The API parsed it against the contract, so it is complete; the
 * admin's compiler only reads the contract's nested fields as optional.
 */
export function asCoreLeaveType(type: NonNullable<StatePayrollRules['leaveTypes']>[number]): CoreLeaveType {
	return type as unknown as CoreLeaveType;
}

/** TX5: the rent picker's stand-in for a declaration saved before cities, ticked "metro city". */
export const METRO_BEFORE = '__metro_before';

/** TX3: the section 126 amounts a declaration holds, in rupees a year. */
export type HealthField =
	| 's80dINR'
	| 's126SelfCheckupINR'
	| 's126SelfSeniorMedicalINR'
	| 's126ParentsINR'
	| 's126ParentsCheckupINR'
	| 's126SeniorMedicalINR';
const blank = (): EmployeeWriteInput => ({
	name: '',
	code: '',
	designation: '',
	department: '',
	locationId: '',
	// The box fills it in: India's today by the API's clock.
	joinedOn: '',
	pan: '',
	aadhaar: '',
	uan: '',
	esiNumber: '',
	// Owner lock (12 Dec 2026): the State professional tax follows is the work location's, kept by the API on save.
	gender: '',
	disability: false,
	ptExemptReason: '',
	taxRegime: 'new',
	dateOfBirth: null,
	taxDeclarations: [],
	bankAccount: '',
	ifsc: '',
	pfOn: true,
	esiOn: true,
	structure: { basic: 0, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
});

/** The financial year a month falls in: `2027-01` → `2026-27`. */
export function yearOf(month: string): string {
	const y = Number(month.slice(0, 4));
	const start = Number(month.slice(5, 7)) >= 4 ? y : y - 1;
	return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** A year's declaration as a new one starts: nothing declared, the regime the person is on. */
export function newDeclaration(year: string, regime: 'new' | 'old'): TaxDeclaration {
	return {
		year,
		regime,
		chosenOn: null,
		rentMonthlyINR: 0,
		metroCity: false,
		s80cINR: 0,
		s80dINR: 0,
		homeLoanInterestINR: 0,
		previousSalaryINR: 0,
		previousTdsINR: 0,
		proof: { rent: false, s80c: false, s80d: false, homeLoan: false },
	};
}

/** TX1's comparison rows: each line of the working, old and new side by side. */
export const TAX_ROWS = [
	'salaryPaise',
	'hraExemptPaise',
	'standardDeductionPaise',
	'deductionsPaise',
	'professionalTaxPaise',
	'taxablePaise',
	'slabTaxPaise',
	'rebatePaise',
	'surchargePaise',
	'cessPaise',
	'taxPaise',
	'monthlyPaise',
] as const;

/** The editable fields of an employee, as the form holds them. */
export function employeeWrite(e: EmployeeView): EmployeeWriteInput {
	return {
		name: e.name,
		code: e.code,
		designation: e.designation,
		department: e.department,
		userId: e.userId,
		locationId: e.locationId,
		joinedOn: e.joinedOn,
		leftOn: e.leftOn,
		pan: e.pan,
		aadhaar: e.aadhaar,
		uan: e.uan,
		esiNumber: e.esiNumber,
		machineId: e.machineId ?? '',
		ptState: e.ptState,
		gender: e.gender ?? '',
		disability: e.disability ?? false,
		ptExemptReason: e.ptExemptReason ?? '',
		taxRegime: e.taxRegime,
		dateOfBirth: e.dateOfBirth,
		taxDeclarations: e.taxDeclarations.map((d) => ({ ...d, proof: { ...d.proof } })),
		bankAccount: e.bankAccount,
		ifsc: e.ifsc,
		pfOn: e.pfOn,
		...(e.inPensionScheme === undefined ? {} : { inPensionScheme: e.inPensionScheme }),
		...(e.pensionPutOff === undefined ? {} : { pensionPutOff: e.pensionPutOff }),
		esiOn: e.esiOn,
		structure: { ...e.structure },
		advanceDueINR: e.advanceDueINR,
		advancePerMonthINR: e.advancePerMonthINR,
		...(e.joinedOnApproximate ? { joinedOnApproximate: true } : {}),
		// Brief 26 SR: the structure, CTC and skill level, carried as saved.
		...(e.templateId ? { templateId: e.templateId } : {}),
		...(e.ctcYearINR ? { ctcYearINR: e.ctcYearINR } : {}),
		...(e.skillLevel ? { skillLevel: e.skillLevel } : {}),
		// Brief 26 PN2: the person's own shift and penalty rule set, carried as saved.
		...(e.shift ? { shift: { ...e.shift, weeklyOff: [...e.shift.weeklyOff] } } : {}),
		...(e.penaltySet !== undefined ? { penaltySet: e.penaltySet } : {}),
		...(e.shiftKey ? { shiftKey: e.shiftKey } : {}),
		...(e.openingLeave?.length ? { openingLeave: e.openingLeave.map((o) => ({ ...o })) } : {}),
		// GL-1: pay from before the books start, carried as saved.
		...(e.openingPay?.length
			? {
					openingPay: e.openingPay.map((o) => ({
						...o,
						months: o.months.map((m) => ({ ...m, heads: { ...m.heads } })),
					})),
				}
			: {}),
	};
}

/**
 * Employees (accounts brief S3, S4): each person's statutory details and salary structure, with the half-the-pay wage
 * rule checked; Aadhaar and bank numbers come back masked unless the person may lock the books.
 */
@Component({
	selector: 'app-employees-page',
	imports: [
		PageWrapper,
		TranslocoModule,
		FormsModule,
		RouterLink,
		HasPermissionDirective,
		TitleCaseDirective,
		Select2,
		Select2OptionDirective,
		OpeningPayTable,
		DateBox,
		TimeBox,
		ReadFailed,
	],
	templateUrl: './employees-page.html',
})
export class EmployeesPage {
	private readonly gateway = inject(PayrollGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly dateRules = inject(DateRulesGateway);
	private readonly modals = inject(NgbModal);
	private readonly changes = inject(DetailChanges);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	readonly heads = STRUCTURE_HEADS;
	readonly check = structureCheck;
	readonly employees = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.employees,
		queryFn: () => firstValueFrom(this.gateway.employees()),
	}));
	private readonly route = inject(ActivatedRoute);
	private readonly employeeModal = viewChild<TemplateRef<unknown>>('employeeModal');
	/** Brief 26 WL1: a worklist row's person, opened once the staff are read. */
	private readonly wanted = signal(this.route.snapshot?.queryParamMap?.get('employeeId') ?? '');
	private readonly openWanted = effect(() => {
		const e = this.employees.data()?.find((x) => x.id === this.wanted());
		const template = this.employeeModal();
		if (!e || !template) return;
		this.wanted.set('');
		this.open(template, e);
	});

	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	readonly schemes = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.schemes(currentMonth()),
		queryFn: () => firstValueFrom(this.gateway.schemes(currentMonth())),
	}));
	readonly templates = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.structures,
		queryFn: () => firstValueFrom(this.gateway.structures()),
	}));
	readonly templateId = signal('');
	readonly templatePay = signal(0);
	readonly editing = signal<EmployeeView | null>(null);
	/** The form was opened: its Login list is read then, and only by someone who may change employees. */
	readonly formOpened = signal(false);
	readonly logins = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.logins,
		queryFn: () => firstValueFrom(this.gateway.employeeLogins()),
		enabled: this.formOpened(),
	}));
	/**
	 * The Login list: no login, then every account by its name and email. An account linked to another employee is
	 * shown with that person's name and cannot be picked (a login is one person's; the server refuses it as well). A
	 * login saved on the person that the list does not hold stays offered, so opening the form never drops it. One that
	 * is switched off says so.
	 */
	readonly loginOptions = computed<Select2Option[]>(() => {
		const mine = this.editing()?.id ?? null;
		const choices = this.logins.data() ?? [];
		const current = this.form().userId ?? null;
		const kept = current && !choices.some((c) => c.userId === current) ? [{ value: current, label: current }] : [];
		return [
			{ value: '', label: this.transloco.translate('payroll_emp_login_none') },
			...kept,
			...choices.map((c) => {
				const named = c.email ? `${c.name} · ${c.email}` : c.name;
				const login = c.active ? named : this.transloco.translate('payroll_emp_login_off', { login: named });
				const other = c.employeeId && c.employeeId !== mine ? c.employeeName : null;
				return {
					value: c.userId,
					label: other
						? this.transloco.translate('payroll_emp_login_linked', { login, employee: other })
						: login,
					disabled: !!other,
				};
			}),
		];
	});
	/** IB-6: why the picked login would not open My attendance: it is switched off, or it may not mark its own days. */
	readonly loginNote = computed(() => {
		const picked = this.logins.data()?.find((c) => c.userId === this.form().userId);
		if (!picked) return null;
		if (!picked.active) return 'payroll_emp_login_off_note';
		return picked.marksAttendance ? null : 'payroll_emp_login_no_mark_note';
	});
	/** GL-1: the months before the books start to bring this company's own pay in for, read when the form is opened. */
	readonly openingPay = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.openingPay,
		queryFn: () => firstValueFrom(this.gateway.openingPay()),
		enabled: this.formOpened(),
	}));
	readonly openingPayReady = computed(() => openingPayReady(this.form().openingPay));
	/** TX1: this financial year, its declaration in the form, and the saved year worked both ways. */
	readonly taxYear = yearOf(currentMonth());
	readonly metroBefore = METRO_BEFORE;
	/** The ages for work, by the law's dates, and India's day: read when the form is opened. */
	private readonly dayRules = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.employeeDayRules,
		queryFn: () => firstValueFrom(this.dateRules.employeeDayRules()),
		enabled: this.formOpened(),
	}));
	/** The day leave is worked out to (the day the person is added). A read that fails leaves this computer's day. */
	readonly today = computed(() => this.dayRules.data()?.today ?? todayInIndia());
	/** What the person's days say about one another, for the boxes of this form: the API's check goes by the same. */
	readonly near = computed(() => employeeDays(this.formDays(), this.ages(), this.today()));
	private readonly ages = computed(() => this.dayRules.data() ?? { youngest: [], adult: [], own: null });
	private readonly formDays = computed(() => {
		const { joinedOn, leftOn, dateOfBirth } = this.form();
		return { joinedOn, leftOn: leftOn ?? null, dateOfBirth: dateOfBirth ?? null };
	});
	/** The adult age in the law, for somebody who joins before it. */
	readonly adolescentUnder = computed(() => adolescentUnder(this.formDays(), this.ages()));
	/** A joining day set now, with no birth date to check an age by. */
	readonly ageUnknown = computed(() => {
		const { joinedOn, dateOfBirth } = this.formDays();
		return !!joinedOn && !dateOfBirth && joinedOn !== this.editing()?.joinedOn && !!this.ages().youngest.length;
	});
	/** The day this year's regime was chosen on, as saved. */
	readonly savedChoice = computed(
		() => this.editing()?.taxDeclarations.find((d) => d.year === this.taxYear)?.chosenOn ?? null,
	);
	/** TX3: section 126's rows, each group's proof and "Counts" spanning its rows. */
	readonly healthRows = [
		{ key: 'health_self', field: 's80dINR', group: 'self', proof: 's80d', groupStart: true, rows: 3 },
		{
			key: 'health_self_checkup',
			field: 's126SelfCheckupINR',
			group: 'self',
			proof: 's80d',
			groupStart: false,
			rows: 0,
		},
		{
			key: 'health_self_senior_medical',
			field: 's126SelfSeniorMedicalINR',
			group: 'self',
			proof: 's80d',
			groupStart: false,
			rows: 0,
		},
		{
			key: 'health_parents',
			field: 's126ParentsINR',
			group: 'parents',
			proof: 's126Parents',
			groupStart: true,
			rows: 3,
		},
		{
			key: 'health_parents_checkup',
			field: 's126ParentsCheckupINR',
			group: 'parents',
			proof: 's126Parents',
			groupStart: false,
			rows: 0,
		},
		{
			key: 'health_senior_medical',
			field: 's126SeniorMedicalINR',
			group: 'parents',
			proof: 's126Parents',
			groupStart: false,
			rows: 0,
		},
	] as const;
	/** Brief 26 PT3: the genders a State's PT may ask about (women's slabs). */
	readonly genders = ['woman', 'man', 'other'] as const;
	readonly taxRows = TAX_ROWS;
	readonly declaration = computed(() => this.form().taxDeclarations?.find((d) => d.year === this.taxYear) ?? null);
	readonly taxView = signal<IncomeTaxView | null>(null);
	readonly money = rupees;
	/** The old regime's declarations after rent: what each is called, its amount field and its proof. */
	readonly declared = [
		{ key: 's80c', field: 's80cINR', proof: 's80c' },
		{ key: 'home_loan', field: 'homeLoanInterestINR', proof: 'homeLoan' },
		{ key: 'previous_salary', field: 'previousSalaryINR', proof: null },
		{ key: 'previous_tds', field: 'previousTdsINR', proof: null },
	] as const;

	amount(field: (typeof this.declared)[number]['field']): number {
		return this.declaration()?.[field] ?? 0;
	}

	setAmount(field: (typeof this.declared)[number]['field'], value: number): void {
		this.setDeclaration({ [field]: this.atLeastNothing(value) });
	}

	/** A typed amount never below nothing (a blank or a minus reads as 0), as the API's rupee amounts require. */
	atLeastNothing(value: unknown): number {
		return Math.max(0, Number(value) || 0);
	}

	proven(key: keyof TaxDeclaration['proof']): boolean {
		return !!this.declaration()?.proof[key];
	}

	/** Brief 26 TX3, TX5: the rules in force today, for the rent cities and section 126's limits. */
	readonly rules = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.rules,
		queryFn: () => firstValueFrom(this.gateway.rules()),
	}));
	private readonly taxRules = computed(() => inForce(this.rules.data() ?? [], todayInIndia())?.incomeTax ?? null);
	readonly rentCities = computed(() => this.taxRules()?.rentCities ?? RENT_CITIES_2026);

	/* ------------------------------------------------------------------ brief 26 PN2: shift and penalty rules */

	readonly weekdays = [0, 1, 2, 3, 4, 5, 6] as const;
	private readonly rulesToday = computed(() => inForce(this.rules.data() ?? [], todayInIndia()));
	/**
	 * What the sentences about the pension scheme name: the ages of the labour law's dated values, the PF ceiling and the
	 * day it came by the payroll rules, and whether the tick for a pension put off is asked: of somebody who has reached
	 * the scheme's age, while the law lets anybody put it off. Null until a rule names the scheme's age.
	 */
	readonly pensionLaw = computed(() => {
		const today = this.today();
		const ages = this.dayRules.data();
		const ceiling = pfCeilingSince(this.rules.data() ?? [], today);
		const age = ages ? ageOnDay(ages.pensionUntil, today) : null;
		if (!ages || !ceiling || age === null) return null;
		const last = ageOnDay(ages.pensionPutOffUntil, today);
		return {
			age,
			last,
			putOff: last !== null && reachedAge(this.formDays().dateOfBirth, age, today),
			day: shortDate(ceiling.from),
			cap: `₹${(ceiling.capPaise / 100).toLocaleString('en-IN')}`,
		};
	});
	/** PN2: the shift of the store the person works at (the default one until it is set). */
	readonly storeShift = computed(() => {
		const locationId = this.form().locationId;
		const first = this.locationShifts()[0];
		if (first) return { ...first, weeklyOff: [0] };
		return (
			this.rulesToday()?.shifts?.find((sh) => sh.locationId === locationId) ?? {
				start: '10:00',
				end: '19:00',
				fullDayHours: 8,
				graceMinutes: 0,
				weeklyOff: [0],
			}
		);
	});
	/** PN2: the penalty rule sets of the State the person's store is in. */
	readonly penaltySets = computed(() => {
		const stateCode = this.locations.data()?.find((l) => l.id === this.form().locationId)?.stateCode;
		return this.rulesToday()?.states?.find((st) => st.stateCode === stateCode)?.penaltySets ?? [];
	});
	readonly defaultPenaltySet = computed(() => this.penaltySets().find((set) => set.isDefault) ?? null);

	/** N4: the named shifts at the person's location. */
	readonly locationShifts = computed(
		() => this.locations.data()?.find((l) => l.id === this.form().locationId)?.shifts ?? [],
	);

	/** N4: which shift: 'store' (the location's first), a named shift's key, or 'own' times. */
	shiftChoice(): string {
		const f = this.form();
		return f.shift ? 'own' : (f.shiftKey ?? 'store');
	}

	setShiftChoice(value: string): void {
		if (value === 'own') this.setOwnShift(true);
		else {
			this.setOwnShift(false);
			this.patch({ shiftKey: value === 'store' ? null : value });
		}
	}

	/** PN2: their own times (starting from the store's), or back to the store's shift. */
	setOwnShift(own: boolean): void {
		const { start, end, fullDayHours, graceMinutes, weeklyOff } = this.storeShift();
		this.patch({ shift: own ? { start, end, fullDayHours, graceMinutes, weeklyOff: [...weeklyOff] } : null });
	}

	patchShift(fields: { start?: string; end?: string; fullDayHours?: unknown; graceMinutes?: unknown }): void {
		const shift = this.form().shift;
		if (!shift) return;
		this.patch({
			shift: {
				...shift,
				...(fields.start ? { start: fields.start } : {}),
				...(fields.end ? { end: fields.end } : {}),
				...(fields.fullDayHours === undefined
					? {}
					: { fullDayHours: Math.min(24, Math.max(0.5, Number(fields.fullDayHours) || 0)) }),
				...(fields.graceMinutes === undefined
					? {}
					: { graceMinutes: Math.min(240, Math.max(0, Math.round(Number(fields.graceMinutes) || 0))) }),
			},
		});
	}

	toggleShiftOff(weekday: number): void {
		const shift = this.form().shift;
		if (!shift) return;
		const off = shift.weeklyOff ?? [];
		this.patch({
			shift: {
				...shift,
				weeklyOff: off.includes(weekday) ? off.filter((d) => d !== weekday) : [...off, weekday].sort(),
			},
		});
	}

	/** PN2: the set picked: '' for the State's default, '__none' for none, else a set's key. */
	penaltyChoice(): string {
		const chosen = this.form().penaltySet;
		return chosen === null ? '__none' : (chosen ?? '');
	}

	setPenaltyChoice(value: string): void {
		this.patch({ penaltySet: value === '__none' ? null : value });
	}

	/** TX5: the rent city as picked; a declaration saved before shows its yes/no as "a metro city". */
	readonly rentCityValue = computed(() => {
		const d = this.declaration();
		if (d?.rentCity !== undefined) return d.rentCity;
		return d?.metroCity ? METRO_BEFORE : '';
	});

	pickRentCity(value: string): void {
		if (value !== METRO_BEFORE) this.setDeclaration({ rentCity: value });
	}

	/** TX3: section 126's amounts on this year's declaration (rupees). */
	healthAmount(field: HealthField): number {
		return this.declaration()?.[field] ?? 0;
	}

	setHealthAmount(field: HealthField, value: unknown): void {
		this.setDeclaration({ [field]: this.atLeastNothing(value) });
	}

	/** TX3: the family is senior by the employee's own age at the year's end, or the spouse's as ticked. */
	readonly selfSeniorByAge = computed(() => {
		const dob = this.form().dateOfBirth;
		return (
			!!dob &&
			Number(this.taxYear.slice(0, 4)) + 1 - Number(dob.slice(0, 4)) - (dob.slice(5) > '04-01' ? 1 : 0) >= 60
		);
	});

	/** TX3's "Counts": each group's deduction against its limit, worked out as the run does. */
	readonly healthCounts = computed(() => {
		const d = this.declaration();
		const p = (rupee: number | undefined) => Math.round((rupee ?? 0) * 100);
		const g = healthByGroup(
			{
				selfPaise: p(d?.s80dINR),
				selfCheckupPaise: p(d?.s126SelfCheckupINR),
				selfSenior: this.selfSeniorByAge() || !!d?.s126SpouseSenior,
				parentsPaise: p(d?.s126ParentsINR),
				parentsCheckupPaise: p(d?.s126ParentsCheckupINR),
				parentsSenior: !!d?.s126ParentsSenior,
				seniorMedicalPaise: p(d?.s126SeniorMedicalINR),
				selfSeniorMedicalPaise: p(d?.s126SelfSeniorMedicalINR),
			},
			{ health126: this.taxRules()?.health126 ?? HEALTH_126_2026 },
		);
		return {
			self: { counted: rupees(g.selfPaise), limit: rupees(g.selfLimitPaise) },
			parents: { counted: rupees(g.parentsPaise), limit: rupees(g.parentsLimitPaise) },
		};
	});
	readonly form = signal<EmployeeWriteInput>(blank());
	readonly busy = signal(false);
	private modal: NgbModalRef | null = null;

	day(date: string): string {
		return shortDate(date);
	}

	locationName(id: string): string {
		return this.locations.data()?.find((l) => l.id === id)?.name ?? '';
	}

	/** SR4: the skill levels a State's minimum wages are set by. */
	readonly skillLevels = ['unskilled', 'semi_skilled', 'skilled', 'highly_skilled'] as const;

	/** SR2: revise a person's pay in its own pop-up. */
	revise(employee: EmployeeView): void {
		const popup = this.modals.open(RevisePayPopup, { centered: true, size: 'xl' });
		(popup.componentInstance as RevisePayPopup).start(employee);
	}

	/** SR2: the day of the person's latest revision, when they have one (the first salary has no letter). */
	lastRevision(employee: EmployeeView): string | null {
		const [, ...later] = employee.salaryHistory ?? [];
		return later.at(-1)?.from ?? null;
	}

	/** SR2: download the letter of the person's latest revision. */
	/** Brief 26 N12: the person whose letters are listed, and the letters kept as issued. */
	readonly lettersOf = signal<EmployeeView | null>(null);
	readonly issued = injectQuery(() => ({
		queryKey: [...PAYROLL_KEYS.all, 'letters', this.lettersOf()?.id ?? ''],
		queryFn: () => firstValueFrom(this.gateway.revisionLetters(this.lettersOf()?.id ?? '')),
		enabled: !!this.lettersOf(),
	}));
	/** N12: each revision after the first salary, newest first, with how its letter was issued when it was. */
	readonly letterRows = computed(() => {
		const [, ...later] = this.lettersOf()?.salaryHistory ?? [];
		return [...later].reverse().map((v) => ({
			from: v.from,
			issued: (this.issued.data() ?? []).find((d) => d.ref === v.from) ?? null,
			// Extra-day arrears brief (XA-D4): the arrears choice made at Accept, by whom and when; none when not asked.
			arrears: v.arrearsOn ? { on: v.arrearsOn, who: v.acceptedByName ?? '', day: this.day(v.acceptedAt) } : null,
		}));
	});

	/** N12: the person's revision letters, in a pop-up. */
	openLetters(template: TemplateRef<unknown>, employee: EmployeeView): void {
		this.lettersOf.set(employee);
		this.modals.open(template, { centered: true });
	}

	/** Revision 6, C6: the person whose Form 16 Part B years are listed, and those years. */
	readonly form16Of = signal<EmployeeView | null>(null);
	readonly form16Years = injectQuery(() => ({
		queryKey: [...PAYROLL_KEYS.all, 'form16', this.form16Of()?.id ?? ''],
		queryFn: () => firstValueFrom(this.gateway.form16Years(this.form16Of()?.id ?? '')),
		enabled: !!this.form16Of(),
	}));

	/** C6: the years a person's Form 16 Part B can be made for, in a pop-up. */
	openForm16(template: TemplateRef<unknown>, employee: EmployeeView): void {
		this.form16Of.set(employee);
		this.modals.open(template, { centered: true });
	}

	async form16(employee: EmployeeView, year: string): Promise<void> {
		try {
			saveBlob(`form16-part-b-${year}.pdf`, await firstValueFrom(this.gateway.form16Pdf(employee.id, year)));
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		}
	}

	async letter(employee: EmployeeView, from: string): Promise<void> {
		try {
			saveBlob(
				`revision-letter-${from}.pdf`,
				await firstValueFrom(this.gateway.revisionLetterPdf(employee.id, from)),
			);
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		}
	}

	open(template: TemplateRef<unknown>, employee: EmployeeView | null): void {
		this.editing.set(employee);
		this.bornAsked.set(false);
		this.taxView.set(null);
		if (employee) {
			this.form.set(employeeWrite(employee));
		} else this.form.set({ ...blank(), locationId: this.locations.data()?.find((l) => l.active)?.id ?? '' });
		this.formOpened.set(true);
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	/** Change this year's declaration, starting one from the person's regime when there is none. */
	setDeclaration(fields: Partial<TaxDeclaration>): void {
		this.form.update((f) => {
			const all = f.taxDeclarations ?? [];
			const now = all.find((d) => d.year === this.taxYear) ?? newDeclaration(this.taxYear, f.taxRegime ?? 'new');
			const next = { ...now, ...fields };
			return {
				...f,
				taxRegime: next.regime,
				taxDeclarations: [...all.filter((d) => d.year !== this.taxYear), next],
			};
		});
	}

	setProof(key: keyof TaxDeclaration['proof'], value: boolean): void {
		const p = this.declaration()?.proof;
		const proof = {
			rent: !!p?.rent,
			s80c: !!p?.s80c,
			s80d: !!p?.s80d,
			s126Parents: !!p?.s126Parents,
			homeLoan: !!p?.homeLoan,
		};
		this.setDeclaration({ proof: { ...proof, [key]: value } });
	}

	async workOut(): Promise<void> {
		const editing = this.editing();
		if (!editing) return;
		try {
			this.taxView.set(await firstValueFrom(this.gateway.incomeTax(editing.id, currentMonth())));
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		}
	}

	patch(fields: Partial<EmployeeWriteInput>): void {
		this.form.update((f) => ({ ...f, ...fields }));
	}

	/** A head typed by hand: the yearly CTC on file no longer gives these heads, so it is let go. */
	patchStructure(head: (typeof STRUCTURE_HEADS)[number], value: number): void {
		this.form.update((f) => ({ ...f, structure: { ...f.structure, [head]: value }, ctcYearINR: null }));
	}

	/** The structure picked in Apply a structure, and whether it is built from the yearly CTC. */
	readonly template = computed(() => this.templates.data()?.find((t) => t.id === this.templateId()) ?? null);
	readonly templateFromCtc = computed(() => this.template()?.basis === 'ctc');

	/**
	 * S4, SR1: fill the structure from a template on the amount typed. A structure built from the month's gross splits
	 * the monthly pay typed. One built from the yearly CTC splits the CTC typed with the employer's PF, ESI and gratuity
	 * inside it, for the person's own PF and ESI ticks, as Salary structures shows it and a revision works it; the
	 * person then keeps the structure and the CTC, and a CTC the heads do not fit in is refused. A split of the month's
	 * gross ends a CTC on file.
	 */
	async applyTemplate(): Promise<void> {
		const template = this.template();
		if (!template) return;
		const ctc = this.templateFromCtc();
		const { pfOn, esiOn } = this.form();
		try {
			const preview = await firstValueFrom(
				this.gateway.previewStructure({
					components: template.components,
					payINR: this.templatePay(),
					...(ctc ? { ctc, pfOn, esiOn } : {}),
				}),
			);
			if (preview.fits === false) {
				this.notifier.showError(this.transloco.translate('rev_check_rest_below_zero'));
				return;
			}
			this.form.update((f) => ({
				...f,
				structure: { ...f.structure, ...preview.structure },
				...(ctc ? { templateId: template.id, ctcYearINR: this.templatePay() } : { ctcYearINR: null }),
			}));
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		}
	}

	/**
	 * Brief 26 OB1, OB2: the leave on the day the person is added, per active leave type of their work location's
	 * State in the rules in force: carried from before the type's current year (shut for someone who joined in it, and
	 * absent for a type that lapses at its year's end), credited so far (worked out by the type's rules, editable),
	 * taken so far, and the balance.
	 */
	readonly openingRows = computed(() => {
		const f = this.form();
		const today = this.today();
		const state = this.locations.data()?.find((l) => l.id === f.locationId)?.stateCode;
		const version = inForce(this.rules.data() ?? [], today);
		const types = (version?.states?.find((st) => st.stateCode === state)?.leaveTypes ?? []).filter((t) => t.active);
		return types.flatMap((type) => {
			const rule = ruleFor(asCoreLeaveType(type), { designation: f.designation, department: f.department });
			if (!rule || !f.joinedOn) return [];
			// The balance is as on the day the person was added: an edit keeps that day.
			const saved = f.openingLeave?.find((o) => o.typeKey === type.key);
			const asOf = saved?.asOf ?? today;
			const year = leaveYearOn(rule.year, asOf, f.joinedOn);
			const workedOut = creditSoFar(rule, { joinedOn: f.joinedOn, asOf });
			const lapses = rule.carryMax === 0 && rule.validity.kind === 'year_end';
			const carriedOpen = f.joinedOn < year.start && !lapses;
			const carried = carriedOpen ? (saved?.carried ?? 0) : null;
			// A credit typed over the worked-out one stays; one left as worked out follows the joining date and rules.
			const credited = saved && saved.credited !== saved.creditedWorkedOut ? saved.credited : workedOut;
			const taken = saved?.taken ?? 0;
			return [
				{
					key: type.key,
					name: type.name,
					asOf,
					yearStart: year.start,
					carriedOpen,
					lapses,
					carried,
					credited,
					workedOut,
					changed: credited !== workedOut,
					taken,
					balance: Math.round(((carried ?? 0) + credited - taken) * 100) / 100,
				},
			];
		});
	});

	/** OB1, OB2: change one figure of one type's opening leave (never below nothing). */
	setOpening(key: string, field: 'carried' | 'credited' | 'taken', value: unknown): void {
		const row = this.openingRows().find((r) => r.key === key);
		if (!row) return;
		const days = this.atLeastNothing(value);
		const next = {
			typeKey: key,
			asOf: row.asOf,
			carried: row.carriedOpen ? (field === 'carried' ? days : row.carried) : null,
			credited: field === 'credited' ? days : row.credited,
			creditedWorkedOut: row.workedOut,
			taken: field === 'taken' ? days : row.taken,
		};
		this.form.update((f) => ({
			...f,
			openingLeave: [...(f.openingLeave ?? []).filter((o) => o.typeKey !== key), next],
		}));
	}

	/** OB1: back to the worked-out figure. */
	resetCredited(key: string): void {
		const row = this.openingRows().find((r) => r.key === key);
		if (row) this.setOpening(key, 'credited', row.workedOut);
	}

	/**
	 * Every type's opening leave as shown, the untouched ones at their worked-out figures; and the pay from before the
	 * books start, its empty months left out (sent whenever it was opened with some, so clearing it is saved too).
	 */
	private withOpening(): EmployeeWriteInput {
		const { openingPay, ...rest } = this.form();
		const form = openingPay ? { ...rest, openingPay: openingPayKept(openingPay) } : rest;
		const rows = this.openingRows();
		if (!rows.length) return form;
		return {
			...form,
			openingLeave: rows.map((r) => ({
				typeKey: r.key,
				asOf: r.asOf,
				carried: r.carried,
				credited: r.credited,
				creditedWorkedOut: r.workedOut,
				taken: r.taken,
			})),
		};
	}

	/** Save was pressed without the birth date the pay run needs to end the pension share. */
	private readonly bornAsked = signal(false);
	readonly bornNeeded = computed(() => this.bornAsked() && birthDateNeeded(this.form()));

	async save(): Promise<void> {
		if (birthDateNeeded(this.form())) {
			this.bornAsked.set(true);
			document.getElementById('emp_dob')?.focus();
			return;
		}
		this.busy.set(true);
		try {
			const editing = this.editing();
			const write = this.withOpening();
			const done = editing
				? await this.changes.save(
						{
							subject: { kind: 'employee', id: editing.id },
							was: { name: editing.name },
							is: { name: write.name },
						},
						(change) =>
							firstValueFrom(
								this.gateway.updateEmployee(editing.id, {
									...write,
									version: editing.version,
									...(change ? { change } : {}),
								}),
							),
						// The window takes the form's place, and Cancel leads back to it.
						this.modal ?? undefined,
					)
				: await firstValueFrom(this.gateway.createEmployee(write));
			if (!done) return;
			this.notifier.showSuccess(this.transloco.translate('payroll_employee_saved'));
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
