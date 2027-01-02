import { z } from 'zod';

import { EnteredINR, FormKey, Id, IsoDateTime } from './common';
import { DetailChange } from './dated-details';
import { DocumentUndo, DocumentUndone, YearMonth } from './ledger';
import { BiometricColumns } from './locations';
import { CashOverLimit, CashOverLimitPick, IsoDate } from './purchasing';

/**
 * Payroll (accounts brief S): employees with their statutory details and salary structure, a month's attendance
 * locked before the run, and the run itself (draft → approved → posted → paid) with each person's pay. Personal numbers
 * (Aadhaar, bank account) are stored as given only on the server and shown masked unless the person may see them whole
 * (decision D29); a payslip keeps the rule version it used.
 */

const Rupees = z.number().nonnegative().max(100_000_000);

export const SalaryStructureWrite = z.object({
	basic: Rupees,
	da: Rupees.default(0),
	hra: Rupees.default(0),
	special: Rupees.default(0),
	conveyance: Rupees.default(0),
	other: Rupees.default(0),
});
export type SalaryStructureWrite = z.infer<typeof SalaryStructureWrite>;

/** Brief 26 SR4: the skill level a State's minimum wages are set by. */
export const SkillLevel = z.enum(['unskilled', 'semi_skilled', 'skilled', 'highly_skilled']);
export type SkillLevel = z.infer<typeof SkillLevel>;

/**
 * Extra-day arrears brief (approved 3 Dec 2026, XA-D1–D5): how a pay rise dated back pays its arrears: on the salary
 * heads only, or also topping up extra working days paid from a day of the old salary.
 */
export const ArrearsOn = z.enum(['heads', 'heads_and_extra_days']);
export type ArrearsOn = z.infer<typeof ArrearsOn>;

/**
 * Brief 26 SR2: one dated salary of a person: the structure from a day, the yearly CTC it was built from (null when
 * from the gross), why, who accepted it, and the month its arrears were paid with (null until then, or none due).
 */
export const SalaryVersion = z.object({
	from: IsoDate,
	structure: SalaryStructureWrite,
	ctcYearINR: Rupees.nullable().default(null),
	reason: z.string().trim().max(300).default(''),
	decrease: z.boolean().default(false),
	acceptedBy: Id.nullable().default(null),
	acceptedAt: IsoDateTime,
	arrearsPaidIn: YearMonth.nullable().default(null),
	/**
	 * The arrears choice made when it was accepted (XA-D4: fixed then), by the one who accepted it; absent when nobody
	 * was asked: no extra day since its date was paid from a day's pay, and its arrears are on the salary heads.
	 */
	arrearsOn: ArrearsOn.optional(),
	/** Who made that choice, named as Users named them then (XA-D4); kept with the choice only. */
	acceptedByName: z.string().max(200).optional(),
});
export type SalaryVersion = z.infer<typeof SalaryVersion>;

/**
 * Brief 25 TX1: an employee's income-tax choice for one financial year and what they declare. Declarations count
 * until the proof month in Payroll rules (January); from then only what has proof. Rupees a year unless named.
 */
export const TaxDeclaration = z.object({
	/** The financial year, `2026-27`. */
	year: z.string().regex(/^\d{4}-\d{2}$/),
	regime: z.enum(['new', 'old']),
	chosenOn: IsoDate.nullable().default(null),
	rentMonthlyINR: Rupees.default(0),
	/** Delhi, Mumbai, Kolkata or Chennai: half of basic and DA, elsewhere 40%, for the rent test. */
	metroCity: z.boolean().default(false),
	/**
	 * Brief 26 TX5: the city the rent is paid in, from the version's list ('' for another city, 40%). A declaration
	 * saved before has none and keeps `metroCity`.
	 */
	rentCity: z.string().trim().max(40).optional(),
	/** Life insurance, ELSS, PPF and the like; the employee's own PF is added by itself. */
	s80cINR: Rupees.default(0),
	/** Section 126 (was 80D): health insurance for self, spouse and children (a declaration's single 80D line before). */
	s80dINR: Rupees.default(0),
	/** TX3: the self group's check-ups; whether the spouse is 60 or over (the employee's own age comes from the date of birth). */
	s126SelfCheckupINR: Rupees.optional(),
	s126SpouseSenior: z.boolean().optional(),
	/** Medical bills of the employee or spouse aged 60 or over with no health insurance, within the self group's limit. */
	s126SelfSeniorMedicalINR: Rupees.optional(),
	/** TX3: parents' health insurance and check-ups, whether a parent is 60 or over, and an uninsured senior's medical bills. */
	s126ParentsINR: Rupees.optional(),
	s126ParentsCheckupINR: Rupees.optional(),
	s126ParentsSenior: z.boolean().optional(),
	s126SeniorMedicalINR: Rupees.optional(),
	homeLoanInterestINR: Rupees.default(0),
	previousSalaryINR: Rupees.default(0),
	previousTdsINR: Rupees.default(0),
	proof: z
		.object({
			rent: z.boolean().default(false),
			s80c: z.boolean().default(false),
			s80d: z.boolean().default(false),
			/** TX3: proof for the parents' group. */
			s126Parents: z.boolean().optional(),
			homeLoan: z.boolean().default(false),
		})
		.default({ rent: false, s80c: false, s80d: false, homeLoan: false }),
});
export type TaxDeclaration = z.infer<typeof TaxDeclaration>;

const LeaveDays = z.number().min(0).max(366);

/**
 * OB1, OB2: an employee's leave on the day they were added to these books, per type: carried from before the type's
 * current year (null when they joined in it), credited this year so far (as worked out, or typed over), and taken.
 */
export const OpeningLeave = z.object({
	typeKey: z.string().trim().min(1).max(6),
	asOf: IsoDate,
	carried: LeaveDays.nullable(),
	credited: LeaveDays,
	/** What the rules worked out, kept beside a typed-over figure for the audit and the "changed from" note. */
	creditedWorkedOut: LeaveDays,
	taken: LeaveDays,
});
export type OpeningLeave = z.infer<typeof OpeningLeave>;

/**
 * GL-1: one month a person was paid by this company before these books start, from the payroll kept then: the salary
 * heads earned, what was deducted, the days paid, and the month's bonus wages with the bonus provided on them (it is in
 * the opening balance of Bonus payable). Rupees.
 */
export const OpeningPayMonth = z
	.object({
		month: YearMonth,
		heads: SalaryStructureWrite,
		paidDays: z.number().min(0).max(31),
		pfINR: Rupees.default(0),
		esiINR: Rupees.default(0),
		ptINR: Rupees.default(0),
		tdsINR: Rupees.default(0),
		bonusWagesINR: Rupees.default(0),
		bonusProvidedINR: Rupees.default(0),
	})
	.refine(
		(m) =>
			m.pfINR + m.esiINR + m.ptINR + m.tdsINR <=
			Object.values(m.heads).reduce((sum, head) => sum + head, 0) + 0.005,
		{ message: 'opening_pay_over_gross', path: ['tdsINR'] },
	);
export type OpeningPayMonth = z.infer<typeof OpeningPayMonth>;

/**
 * GL-1: what this company paid a person earlier in the financial year its books start in, month by month. It is this
 * employer's own pay: the year's tax, the TDS still to deduct, Form 16 and the year's bonus count it with the payrolls
 * run here; a tax declaration's previous employer stays for a real earlier employer. `note` says where it came from.
 */
export const OpeningPay = z.object({
	/** The financial year, `2026-27`. */
	year: z.string().regex(/^\d{4}-\d{2}$/),
	months: z
		.array(OpeningPayMonth)
		.min(1)
		.max(12)
		.refine((months) => new Set(months.map((m) => m.month)).size === months.length, {
			message: 'opening_pay_month_twice',
		}),
	note: z.string().trim().min(3).max(300),
});
export type OpeningPay = z.infer<typeof OpeningPay>;

/**
 * GL-1: what the employee form asks for: the months of the year before the books start (none when they start with the
 * year, or when the day is not set), and the check against the opening balances: what is brought in for everyone, beside
 * Salaries and wages and TDS payable as they stood the day before the books start.
 */
export const OpeningPaySetup = z.object({
	booksStartOn: IsoDate.nullable(),
	year: z.string().nullable(),
	months: z.array(YearMonth),
	broughtIn: z.object({ people: z.number().int(), grossPaise: z.number().int(), tdsPaise: z.number().int() }),
	/** Null for someone who may not see the books. */
	books: z.object({ salariesPaise: z.number().int(), tdsPayablePaise: z.number().int() }).nullable(),
});
export type OpeningPaySetup = z.infer<typeof OpeningPaySetup>;

const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** Brief 26 PN2: a person's own shift, when it differs from their store's (a night shift crosses midnight). */
export const PersonShift = z
	.object({
		start: ClockTime,
		end: ClockTime,
		fullDayHours: z.number().positive().max(24),
		graceMinutes: z.number().int().min(0).max(240).default(0),
		weeklyOff: z.array(z.number().int().min(0).max(6)).max(7).default([0]),
	})
	.refine((s) => s.start !== s.end, { message: 'shift_ends_before_start' });
export type PersonShift = z.infer<typeof PersonShift>;

/** An age for work, in full years, on the joining days the law set it for. */
export const WorkingAge = z.object({ from: IsoDate, to: IsoDate.nullable(), years: z.number().int() });
export type WorkingAge = z.infer<typeof WorkingAge>;

/**
 * `GET /admin/payroll/employees/day-rules`: what the employee form judges a joining day and a birth date by. The ages
 * come from the dated labour data; `own` is the company's youngest age (Settings › Date rules), never below the law's.
 */
export const EmployeeDayRules = z.object({
	/** India's day, by the API's clock. */
	today: IsoDate,
	youngest: z.array(WorkingAge),
	/** From the youngest age to this one a person is an adolescent, whose own rules apply. */
	adult: z.array(WorkingAge),
	/** The age at which somebody stops being a member of the pension scheme (EPS). */
	pensionUntil: z.array(WorkingAge),
	/** The age up to which somebody who puts the pension off may go on paying into the scheme. */
	pensionPutOffUntil: z.array(WorkingAge),
	own: z.number().int().nullable(),
});
export type EmployeeDayRules = z.infer<typeof EmployeeDayRules>;

export const EmployeeWrite = z.object({
	name: z.string().trim().min(2).max(120),
	code: z.string().trim().max(20).default(''),
	/** Printed on the payslip (brief 25 PS2). */
	designation: z.string().trim().max(80).default(''),
	department: z.string().trim().max(80).default(''),
	userId: Id.nullable().default(null),
	locationId: Id,
	joinedOn: IsoDate,
	/** Brief 26 OB-D2: a joining date set from memory (papers not traced), flagged for gratuity and service reports. */
	joinedOnApproximate: z.boolean().optional(),
	leftOn: IsoDate.nullable().default(null),
	pan: z
		.string()
		.trim()
		.toUpperCase()
		.regex(/^([A-Z]{5}[0-9]{4}[A-Z])?$/, { message: 'pan_shape' })
		.default(''),
	/** Twelve digits; kept on the server and shown as its last four. */
	aadhaar: z
		.string()
		.trim()
		.regex(/^(\d{12})?$/, { message: 'aadhaar_shape' })
		.default(''),
	uan: z.string().trim().max(12).default(''),
	esiNumber: z.string().trim().max(17).default(''),
	/** Brief 26 B1: the person's number on the store's biometric machine. */
	machineId: z.string().trim().max(20).optional(),
	/**
	 * The State the person's professional tax follows: their work location's, kept by the server when the person is
	 * saved (owner lock, 12 Dec 2026: never a State assumed); sent only for a location no longer listed.
	 */
	ptState: z
		.string()
		.regex(/^\d{2}$/)
		.optional(),
	/** Brief 26 PT3: read only where a State's rules ask (separate slabs for women). */
	gender: z.enum(['', 'woman', 'man', 'other']).optional(),
	/** PT3: a disability of 40% or more, for a State that exempts it. */
	disability: z.boolean().optional(),
	/** PT3: not charged professional tax for another reason the State exempts; the reason is kept for the return. */
	ptExemptReason: z.string().trim().max(120).optional(),
	/** The regime for a year without its own declaration (the new regime is the default from 2023-24). */
	taxRegime: z.enum(['new', 'old']).default('new'),
	/** For the old regime's age bands (60 and 80). */
	dateOfBirth: IsoDate.nullable().default(null),
	taxDeclarations: z.array(TaxDeclaration).max(20).default([]),
	bankAccount: z.string().trim().max(20).default(''),
	ifsc: z.string().trim().toUpperCase().max(11).default(''),
	pfOn: z.boolean().default(true),
	/**
	 * Whether somebody in PF is also in the pension scheme (EPS), as nearly everybody has to be; absent on a record saved
	 * before it was asked, which reads as in it. With false the whole employer's share goes to their PF.
	 */
	inPensionScheme: z.boolean().optional(),
	/** Somebody past the scheme's age who has put the pension off and goes on paying into the scheme. */
	pensionPutOff: z.boolean().optional(),
	esiOn: z.boolean().default(true),
	structure: SalaryStructureWrite,
	/** Brief 26 SR1: the structure template the pay is split by, and the yearly CTC when it is built from one. */
	templateId: Id.nullable().optional(),
	ctcYearINR: Rupees.nullable().optional(),
	/** SR4: the skill level the State's minimum wages are checked at. */
	skillLevel: SkillLevel.nullable().optional(),
	/** PN2: the person's own shift; none (null or left out) follows their store's shift. */
	shift: PersonShift.nullable().optional(),
	/** Brief 26 N4: the named shift of their location they work (its first when none is picked). */
	shiftKey: z.string().trim().max(8).nullable().optional(),
	/** PN2: the penalty rule set they follow: a set's key, none (null), or the State's default (left out or ''). */
	penaltySet: z.string().trim().max(8).nullable().optional(),
	/** OB1, OB2: leave on the day the person was added, per type. */
	openingLeave: z.array(OpeningLeave).max(20).optional(),
	/** GL-1: pay from this company before these books start, for the year they start in. */
	openingPay: z.array(OpeningPay).max(5).optional(),
	/** An advance still to be recovered, and how much a month (S9). */
	advanceDueINR: z.number().nonnegative().default(0),
	advancePerMonthINR: z.number().nonnegative().default(0),
});
export type EmployeeWrite = z.infer<typeof EmployeeWrite>;
export type EmployeeWriteInput = z.input<typeof EmployeeWrite>;

/**
 * A payment of a year's bonus to one person, kept on their record: a later payment pays only the rest, and the amount
 * is salary of the month it was paid for income tax.
 */
export const BonusPaid = z.object({
	/** The payment, by its form's key: everyone paid with one press shares it. */
	paymentId: FormKey,
	/** The financial year whose bonus it is ("2026-27"). */
	year: z.string().regex(/^\d{4}-\d{2}$/),
	paidOn: IsoDate,
	paise: z.number().int().nonnegative(),
	/** What it took off Bonus payable, which the runs had set aside; the rest was booked as the year's expense. */
	fromPayablePaise: z.number().int().nonnegative(),
	/** It left as cash: counted with the person's cash of the day against the income-tax limit. */
	inCash: z.boolean().optional(),
	/** Audit A-70: the answer for a payment in cash above the day's limit; null within it. */
	cashOverLimit: CashOverLimit.nullable().optional(),
	/** Undone with its reason: it counts nowhere, and stays on the record. */
	undone: DocumentUndone.optional(),
});
export type BonusPaid = z.infer<typeof BonusPaid>;

/** The personal numbers kept sealed under the payroll key. */
export const SealedNumber = z.enum(['aadhaar', 'bankAccount']);
export type SealedNumber = z.infer<typeof SealedNumber>;

export const Employee = EmployeeWrite.extend({
	ptState: z.string().regex(/^\d{2}$/),
	/** Brief 26 WL2: leave types whose opening carried forward above the cap was accepted on the worklist. */
	openingLeaveAccepted: z.array(z.string()).max(20).optional(),
	/**
	 * The part of `advanceDueINR` to be repaid in cash (a cash shortage they agreed to repay so): no payroll takes it,
	 * it is received back or written off under Advances and loans. Kept by the server, never typed.
	 */
	repayInCashINR: z.number().nonnegative().optional(),
	/** R4-10: what they were paid of each year's bonus, written with each payment; never typed. */
	bonusPaid: z.array(BonusPaid).max(200).optional(),
	/** SR2: the dated salaries before the one in `structure` (oldest first); none before revisions began. */
	salaryHistory: z.array(SalaryVersion).max(200).optional(),
	/**
	 * Numbers stored but sealed with another key than this server's: they read back empty and are not lost. Said by the
	 * repository with each read, never stored.
	 */
	unreadable: z.array(SealedNumber).optional(),
	id: Id,
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type Employee = z.infer<typeof Employee>;

/** An employee as the screens show them: the personal numbers masked unless the person may see them whole. */
export const EmployeeView = Employee.extend({
	masked: z.boolean(),
	/** An approved month has used their latest pay change: only another revision changes the pay, never the form. */
	payByRevision: z.boolean().optional(),
});
export type EmployeeView = z.infer<typeof EmployeeView>;

export const EmployeeEdit = EmployeeWrite.extend({
	version: z.number().int().nonnegative(),
	/** What kind of change a new name is; asked when payslips carry the old one. */
	change: DetailChange.nullable().optional(),
});
export type EmployeeEdit = z.infer<typeof EmployeeEdit>;

/**
 * A login the employee form can link a person to: an admin account by its name and email, and the employee it is
 * linked to already (a login is one person's, so that one is not offered to anyone else).
 */
export const EmployeeLoginChoice = z.object({
	userId: Id,
	name: z.string(),
	email: z.string(),
	/** False for an account that is switched off or locked: it can be linked, and cannot sign in until it is on. */
	active: z.boolean(),
	/** Whether they hold `attendance.use` (by role or as an extra): without it My attendance never opens for them. */
	marksAttendance: z.boolean(),
	employeeId: Id.nullable(),
	employeeName: z.string().nullable(),
});
export type EmployeeLoginChoice = z.infer<typeof EmployeeLoginChoice>;

/** S8: a month's paid days per person, locked before the run. */
/** Brief 26 N6: what working an extra day pays: a multiple of a day's pay, a fixed amount, a % of a day's pay. */
export const ExtraDayPay = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('multiple'), times: z.number().min(0.5).max(10) }),
	z.object({ kind: z.literal('fixed'), amountINR: z.number().positive().max(1_000_000) }),
	z.object({ kind: z.literal('percent'), percent: z.number().positive().max(1000) }),
]);
export type ExtraDayPay = z.infer<typeof ExtraDayPay>;

export const AttendanceRow = z.object({
	employeeId: Id,
	paidDays: z.number().min(0).max(31),
	leaveTaken: z.number().min(0).max(31).default(0),
	note: z.string().trim().max(200).default(''),
	/** N6: the extra working days the person worked this month and what each pays (a half day earns half). */
	extraDays: z
		.array(
			z.object({ day: IsoDate, reason: z.string().max(120), pay: ExtraDayPay, share: z.number().min(0).max(1) }),
		)
		.max(62)
		.optional(),
});
export type AttendanceRow = z.infer<typeof AttendanceRow>;

/**
 * F-20 (audit, 12 Dec 2026): a row of a locked month whose paid days or leave differ from what the leave record and the
 * days employed give (`expected…`), for the person locking it to check before the run.
 */
export const AttendanceLeaveDifference = z.object({
	employeeId: Id,
	paidDays: z.number(),
	expectedPaidDays: z.number(),
	leaveTaken: z.number(),
	expectedLeaveTaken: z.number(),
});
export type AttendanceLeaveDifference = z.infer<typeof AttendanceLeaveDifference>;

export const Attendance = z.object({
	month: YearMonth,
	daysInMonth: z.number().int().min(28).max(31),
	rows: z.array(AttendanceRow),
	lockedAt: IsoDateTime.nullable().default(null),
	lockedBy: Id.nullable().default(null),
	version: z.number().int().nonnegative().default(0),
	/** F-20: on the answer to locking the month only (never kept): the rows that differ from the leave record. */
	leaveDifferences: z.array(AttendanceLeaveDifference).optional(),
});
export type Attendance = z.infer<typeof Attendance>;

export const AttendanceWrite = z.object({
	rows: z.array(AttendanceRow).max(2000),
	/**
	 * Never takes the first lock: a month is locked by the daily attendance, with its checks. True on a month that is
	 * not locked is refused (`attendance_lock_on_days`); on a locked month it changes nothing.
	 */
	lock: z.boolean().default(false),
	version: z.number().int().nonnegative(),
});
export type AttendanceWrite = z.infer<typeof AttendanceWrite>;

/**
 * F-20 (audit, 12 Dec 2026): a person paid in a month already run for more days than they were employed in it (joined
 * later or left earlier than the days paid). A month run is never worked out again: the money paid over is recovered.
 */
export const PayrollOverpayment = z.object({
	month: YearMonth,
	employeeId: Id,
	name: z.string(),
	paidDays: z.number(),
	daysEmployed: z.number().int().nonnegative(),
	/** What the run paid the person (net), the most that can be recovered. */
	netPaise: z.number().int(),
	/**
	 * The month's gross and TDS as the run posted them: what Form 16 and the 24Q show for the month, listed for the CA
	 * (a month run is never worked out again; the CA decides any revision of the 24Q and the year's TDS).
	 */
	grossPaise: z.number().int(),
	tdsPaise: z.number().int(),
	/** Already recorded for recovery, in paise; null when not yet. */
	recordedPaise: z.number().int().nullable(),
	/** Left before the month after this one: nothing more is paid to them to recover from. */
	hasLeft: z.boolean(),
});
export type PayrollOverpayment = z.infer<typeof PayrollOverpayment>;

/**
 * F-20: the money paid over for a month already run, recorded for recovery through the staff advance: Staff advance Dr,
 * Salaries and wages Cr, on the day recorded; the payroll then recovers it each month like an advance (within the
 * deduction limit), or, for someone who has left, it stays due from them.
 */
export const OverpaymentRecord = z.object({
	amountINR: EnteredINR.positive().max(10_000_000),
	/** How much each later run recovers; ignored for someone who has left. */
	perMonthINR: EnteredINR.max(10_000_000),
	note: z.string().trim().min(3).max(300),
	/** The employee's version, as every change to the person checks. */
	version: z.number().int().nonnegative(),
});
export type OverpaymentRecord = z.infer<typeof OverpaymentRecord>;

/**
 * F-20: money paid over to someone who has left (no later run recovers it), settled: received back into a bank or cash
 * (Staff advance Cr), or written off with the reason (an expense of its own). Either way it leaves what they owe.
 */
export const OverpaymentSettle = z
	.object({
		how: z.enum(['collected', 'written_off']),
		amountINR: z.number().positive().max(10_000_000),
		on: IsoDate,
		/** The bank or cash ledger the money came into; only when collected. */
		ledgerId: Id.nullable().default(null),
		reason: z.string().trim().min(3).max(300),
		/** The first open day the person accepted, when the day's own month is shut for the entry (the late-document rule). */
		bookOn: IsoDate.nullable().optional(),
		version: z.number().int().nonnegative(),
	})
	.refine((w) => (w.how === 'collected') === !!w.ledgerId, { message: 'overpayment_ledger', path: ['ledgerId'] });
export type OverpaymentSettle = z.infer<typeof OverpaymentSettle>;

/* ------------------------------------------------------------------ brief 26 AT: attendance day by day */

export const DayStatus = z.enum(['present', 'half', 'absent', 'leave', 'weekly_off', 'holiday', 'incomplete']);
export type DayStatus = z.infer<typeof DayStatus>;

/** AT1-AT3: what a change to a day sets: its status, the leave type of a leave day, the in and out times. */
export const DayChange = z.object({
	status: DayStatus,
	leaveKey: z.string().trim().max(6).nullable().default(null),
	inAt: IsoDateTime.nullable().default(null),
	outAt: IsoDateTime.nullable().default(null),
	reason: z.string().trim().min(3).max(300),
	/** L A (section 15): which half of a half day of leave was asked for (the morning's, or the afternoon's). */
	halfOf: z.enum(['first', 'second']).nullable().optional(),
});
export type DayChange = z.infer<typeof DayChange>;

/** AT3: a day's change as the grid sends it, over the day it showed: null for a day not kept yet. An older one is refused. */
export const DayChangeWrite = DayChange.extend({ version: z.number().int().nonnegative().nullable() });
export type DayChangeWrite = z.infer<typeof DayChangeWrite>;

/**
 * AT1-AT3: one person's day. Marked by the person (in and out, the server's time) or set by someone with the right
 * to; a manager's change waits as `pending` until someone with "Approve attendance changes" approves it.
 */
export const AttendanceDay = z.object({
	id: z.string(),
	employeeId: Id,
	day: IsoDate,
	locationId: Id,
	status: DayStatus,
	leaveKey: z.string().nullable().default(null),
	inAt: IsoDateTime.nullable().default(null),
	outAt: IsoDateTime.nullable().default(null),
	lateMinutes: z.number().int().nonnegative().default(0),
	markedBy: Id.nullable().default(null),
	changedBy: Id.nullable().default(null),
	reason: z.string().nullable().default(null),
	/** L A: a half day of leave's half, as it was asked for (or as the mark in shows it). */
	halfOf: z.enum(['first', 'second']).nullable().optional(),
	/** Half a day of leave whose other half was marked for less than half a day's hours: the leave stands, that half is unpaid. */
	halfAbsent: z.boolean().optional(),
	pending: DayChange.extend({ askedBy: Id, askedAt: IsoDateTime }).nullable().default(null),
	version: z.number().int().nonnegative().default(0),
	/** Brief 26 B1: marked from the biometric machine's report (a later upload may replace it). */
	via: z.enum(['biometric']).nullable().optional(),
});
export type AttendanceDay = z.infer<typeof AttendanceDay>;

/**
 * Brief 26 B1: the machine's Excel (or CSV) report for a location's month: previewed first, then confirmed. Days already
 * marked by hand are kept unless `replaceHand`; the columns, once matched, are saved on the location.
 */
export const BiometricUploadWrite = z.object({
	locationId: Id,
	month: YearMonth,
	fileName: z.string().trim().min(1).max(200),
	/** The file, base64: up to about 700 KB, inside the API's 1 MB request limit (a month's report is far smaller). */
	fileBase64: z.string().min(1).max(990_000),
	columns: BiometricColumns.nullable().default(null),
	replaceHand: z.boolean().default(false),
	confirm: z.boolean().default(false),
});
export type BiometricUploadWrite = z.infer<typeof BiometricUploadWrite>;

export const BiometricPreview = z.object({
	/** The report's headings, to match the columns. */
	headings: z.array(z.string()),
	/** The columns used; null until they are matched. */
	columns: BiometricColumns.nullable(),
	people: z.array(
		z.object({
			employeeId: Id,
			name: z.string(),
			machineId: z.string(),
			days: z.number().int().nonnegative(),
			late: z.number().int().nonnegative(),
			problems: z.array(z.object({ day: IsoDate, kind: z.enum(['no_in', 'no_out', 'hand_kept']) })),
		}),
	),
	/** Machine IDs no employee at the location has. */
	unknown: z.array(z.object({ machineId: z.string(), days: z.number().int().nonnegative() })),
	outsideMonth: z.number().int().nonnegative(),
	toMark: z.number().int().nonnegative(),
	/** After Confirm: the days marked. */
	marked: z.number().int().nonnegative(),
});
export type BiometricPreview = z.infer<typeof BiometricPreview>;

/** AT1: asking for leave from My attendance: the type, the days (inclusive), and a half day for a single day. */
export const LeaveAsk = z
	.object({
		leaveKey: z.string().trim().min(1).max(6),
		from: IsoDate,
		to: IsoDate,
		half: z.boolean().default(false),
		reason: z.string().trim().max(300).default(''),
	})
	.refine((a) => a.from <= a.to, { message: 'leave_dates_backwards' })
	.refine((a) => !a.half || a.from === a.to, { message: 'leave_half_one_day' });
export type LeaveAsk = z.infer<typeof LeaveAsk>;

/** K A (section 14): a person's shift as the calendars name it: "Day shift 10:30–19:30". */
export const CalendarShift = z.object({
	key: z.string().nullable(),
	name: z.string(),
	start: z.string(),
	end: z.string(),
	graceMinutes: z.number().int().nonnegative(),
});
export type CalendarShift = z.infer<typeof CalendarShift>;

/** AT2: a store's month: each person's days, and what the lock will count. */
export const AttendanceMonthGrid = z.object({
	month: YearMonth,
	locationId: Id,
	people: z.array(
		z.object({
			employeeId: Id,
			name: z.string(),
			/** The reader's own row: what they change in it waits for somebody else, whatever they may change for others. */
			own: z.boolean().optional(),
			days: z.array(AttendanceDay),
			paidDays: z.number(),
			leaveByType: z.record(z.string(), z.number()),
			withoutPay: z.number(),
			lateMarks: z.number().int(),
			/** Days on the roll nobody marked or set, counted absent at the lock, and which (past days only). */
			unmarked: z.number().int().default(0),
			unmarkedDays: z.array(IsoDate).default([]),
			/** The staff code, shown under the name (payfix G1). */
			code: z.string().optional(),
			/** The person's first and last day on the roll, so days outside it read as not employed. */
			joinedOn: IsoDate.optional(),
			leftOn: IsoDate.nullable().optional(),
			/** K A: the shift the person works and their team, for the week roster and the day's timeline. */
			shift: CalendarShift.optional(),
			department: z.string().optional(),
		}),
	),
	/**
	 * Payfix (T A, bug 2): the day in India the month was counted to. Days after it are upcoming, never unmarked; a
	 * month whose last day has not passed cannot be locked yet.
	 */
	today: IsoDate.optional(),
	/** The oldest day whoever reads it may change (Settings › Date rules); null where nothing limits them. */
	changeFrom: IsoDate.nullable(),
	/**
	 * Payfix (T A, bug 6): the lock is for the whole company's month, so the grid says what still holds it at every
	 * location: days with no answer (past, and still to come), changes waiting and incomplete days. The name is blank
	 * for a store outside the user's charge. Empty once the month is locked.
	 */
	lockBlockers: z
		.array(
			z.object({
				locationId: Id,
				name: z.string(),
				/** Past days nobody answered, and days still to come with no answer yet. */
				unmarked: z.number().int(),
				upcoming: z.number().int(),
				waiting: z.number().int(),
				incomplete: z.number().int(),
			}),
		)
		.default([]),
	/** The store's weekly offs and holidays in the month, which days nobody marked fall back to. */
	offDays: z.array(IsoDate).default([]),
	holidays: z.array(z.object({ day: IsoDate, name: z.string() })).default([]),
	/** Brief 26 N5, N7: days closed by the company (paid as a holiday, or not) and extra working days (N6). */
	closures: z.array(z.object({ day: IsoDate, reason: z.string(), paid: z.boolean() })).default([]),
	extraDays: z.array(z.object({ day: IsoDate, reason: z.string() })).default([]),
	/** The active leave types of the store's State, for setting a leave day (AT3). */
	leaveTypes: z.array(z.object({ key: z.string(), name: z.string() })).default([]),
	lockedAt: IsoDateTime.nullable(),
});
export type AttendanceMonthGrid = z.infer<typeof AttendanceMonthGrid>;

/** AT1: My attendance: the person, their store's shift, today, the month so far, and the leave left by type. */
export const MyAttendance = z.object({
	employeeId: Id,
	name: z.string(),
	locationId: Id,
	locationName: z.string(),
	today: IsoDate,
	shift: z.object({ start: z.string(), end: z.string() }),
	day: AttendanceDay.nullable(),
	/** This month so far: days present (a half day as half), and leave taken by type. */
	present: z.number(),
	leaveByType: z.record(z.string(), z.number()),
	leave: z.array(
		z.object({
			key: z.string(),
			name: z.string(),
			/** Days left; null for a type given on request (maternity) or without pay. */
			left: z.number().nullable(),
			/** Days asked for and still waiting, which the next ask cannot also take (payfix, E-L03). */
			waiting: z.number().default(0),
			halfDays: z.boolean(),
			noticeDays: z.number().int().nullable(),
		}),
	),
	/** Brief 26 PN2: what the penalty rules gave this month so far, warnings included. */
	penalties: z
		.array(z.object({ ruleName: z.string(), on: IsoDate, action: z.object({ kind: z.string() }).passthrough() }))
		.optional(),
});
export type MyAttendance = z.infer<typeof MyAttendance>;

/** Payfix (REQUEST-23): the leave left by type of someone a manager applies leave for, as My attendance shows it. */
export const PersonLeave = z.object({
	employeeId: Id,
	leave: MyAttendance.shape.leave,
});
export type PersonLeave = z.infer<typeof PersonLeave>;

export const PayrollRunStatus = z.enum(['draft', 'approved', 'posted', 'paid']);
export type PayrollRunStatus = z.infer<typeof PayrollRunStatus>;

/** Brief 26 PE2: a line added to a payslip, in any section. */
export const AddedPayslipLine = z.object({
	id: z.string().min(1).max(40),
	kind: z.enum(['taxable', 'exempt', 'reimbursement', 'arrears', 'after_tax', 'before_tax', 'tax_adjustment']),
	name: z.string().trim().min(1).max(80),
	paise: z.number().int().nonnegative().max(1_000_000_000),
	/** One-off lines are never carried into the salary (PE-D3). */
	oneOff: z.boolean().default(true),
});
export type AddedPayslipLine = z.infer<typeof AddedPayslipLine>;

const LinePaise = z.number().int().nonnegative().max(1_000_000_000).optional();

/** PE2: what was changed on a payslip: heads and deductions typed over, lines added, and why. */
export const PayslipEditsInput = z.object({
	heads: z
		.object({
			basic: LinePaise,
			da: LinePaise,
			hra: LinePaise,
			special: LinePaise,
			conveyance: LinePaise,
			other: LinePaise,
		})
		.default({}),
	added: z.array(AddedPayslipLine).max(20).default([]),
	deductions: z
		.object({ pf: LinePaise, esi: LinePaise, pt: LinePaise, tds: LinePaise, advance: LinePaise })
		.default({}),
	reasons: z.record(z.string(), z.string().trim().max(300)).default({}),
});
export type PayslipEditsInput = z.infer<typeof PayslipEditsInput>;
/** PE2: the edits as the page sends them, over the run as it read it: an older one is refused. */
export const PayslipEditsWrite = PayslipEditsInput.extend({ version: z.number().int().nonnegative() });
export type PayslipEditsWrite = z.infer<typeof PayslipEditsWrite>;
export type PayslipEditsWriteInput = z.input<typeof PayslipEditsWrite>;

/** PE4: the people whose edited figures on a published run become their salary. */
export const PayslipKeepFiguresRequest = z.object({ employeeIds: z.array(z.string().min(1)).min(1).max(500) });
export type PayslipKeepFiguresRequest = z.infer<typeof PayslipKeepFiguresRequest>;

/** PE4: whether one person's edited figures became their salary, and why not. */
export const PayslipKeptFigures = z.object({ employeeId: z.string(), ok: z.boolean(), problem: z.string().nullable() });
export type PayslipKeptFigures = z.infer<typeof PayslipKeptFigures>;

/** PE2: the payslip row an edit is for: the run's month (`YYYY-MM`) and the person. */
export const PayslipEditRowParams = z.object({
	month: z.string().regex(/^\d{4}-\d{2}$/),
	employeeId: z.string().min(1),
});
export type PayslipEditRowParams = z.infer<typeof PayslipEditRowParams>;

/** PE2-PE4: a payslip check: a blocking one stops publishing, the rest warn. */
export const PayslipCheck = z.object({
	code: z.enum([
		'net_below_zero',
		'deductions_over_half',
		'pf_below_law',
		'esi_below_law',
		'tds_lowered_without_reason',
		'reason_needed',
		'pt_off_slab',
		'below_minimum_wage',
	]),
	blocking: z.boolean(),
	line: z.string().optional(),
});
export type PayslipCheck = z.infer<typeof PayslipCheck>;

/** What a year's income tax is worked from (paise a year): see `TaxYearInput` in core. */
export const PayrollTaxInput = z.object({
	regime: z.enum(['new', 'old']),
	ageBand: z.enum(['below_60', '60_to_79', '80_plus']),
	salaryPaise: z.number(),
	hraPaise: z.number(),
	basicDaPaise: z.number(),
	pfPaise: z.number(),
	professionalTaxPaise: z.number(),
	rentPaise: z.number(),
	metro: z.boolean(),
	s80cPaise: z.number(),
	s80dPaise: z.number(),
	health: z
		.object({
			selfPaise: z.number(),
			selfCheckupPaise: z.number(),
			selfSenior: z.boolean(),
			parentsPaise: z.number(),
			parentsCheckupPaise: z.number(),
			parentsSenior: z.boolean(),
			seniorMedicalPaise: z.number(),
			selfSeniorMedicalPaise: z.number().optional(),
		})
		.optional(),
	homeLoanInterestPaise: z.number(),
});
export type PayrollTaxInput = z.infer<typeof PayrollTaxInput>;

/** TX: the year's working behind a month's TDS, kept so a payslip shows what the run used. */
export const PayrollRowTax = z.object({
	regime: z.enum(['new', 'old']),
	yearSalaryPaise: z.number().int(),
	deductionsPaise: z.number().int(),
	taxablePaise: z.number().int(),
	yearTaxPaise: z.number().int(),
	deductedBeforePaise: z.number().int(),
	monthsLeft: z.number().int(),
	/**
	 * Payroll documents brief PD2 (approved 2 Dec 2026): the parts of the year's tax, so the payslip names them:
	 * by the slabs, the 87A rebate, the surcharge before and the marginal relief off it, and the cess. Runs made
	 * before kept none of them.
	 */
	slabTaxPaise: z.number().int().optional(),
	rebatePaise: z.number().int().optional(),
	surchargePaise: z.number().int().optional(),
	marginalReliefPaise: z.number().int().optional(),
	cessPaise: z.number().int().optional(),
	/**
	 * What the year was worked from, so a payslip edited on the draft is taxed again on its own pay. Read again from
	 * the person's record and the earlier runs at each Prepare.
	 */
	input: PayrollTaxInput.optional(),
});
export type PayrollRowTax = z.infer<typeof PayrollRowTax>;

/** PE2: the payslip as the rules made it, kept once it is edited, for "By the rules" and the publish pop-ups. */
export const PayslipByRules = z.object({
	headsPaise: z.record(z.string(), z.number().int()),
	grossPaise: z.number().int(),
	pfEmployeePaise: z.number().int(),
	pfEmployerPaise: z.number().int(),
	esiEmployeePaise: z.number().int(),
	esiEmployerPaise: z.number().int(),
	ptPaise: z.number().int(),
	tdsPaise: z.number().int(),
	advancePaise: z.number().int(),
	netPaise: z.number().int(),
	/**
	 * Payfix: the run's PF wages and pension share, so an edit that types no head keeps the run's PF wages and an edit
	 * undone gives both back. Payslips edited before kept neither.
	 */
	pfWagesPaise: z.number().int().optional(),
	epsPaise: z.number().int().optional(),
	/** The wages PF and its pension share were worked on, given back with them when the edits are undone. */
	pfBasePaise: z.number().int().nonnegative().optional(),
	epsWagesPaise: z.number().int().nonnegative().optional(),
	/** The year's working by the rules, given back when the edits are undone. */
	tax: PayrollRowTax.optional(),
});
export type PayslipByRules = z.infer<typeof PayslipByRules>;

/**
 * Which parts of payroll the Sales commission earning counts in (Salesman and commission brief; CA round 4 X1.2), kept
 * as dated payroll rule data in each payroll-rules version, never in the program. X1.2's recommended reading: left out
 * of wages for PF, ESI, bonus and gratuity, except through the rule that adds back anything left out above half of a
 * person's total pay; salary for TDS; inside the gross for professional tax.
 */
export const CommissionEarningCounts = z.object({
	pfWages: z.boolean(),
	esi: z.boolean(),
	bonusWages: z.boolean(),
	gratuityWages: z.boolean(),
	/** The Codes' half-of-pay add-back: wages are never under half the total pay, commission included. */
	halfPayAddBack: z.boolean(),
	tds: z.boolean(),
	pt: z.boolean(),
	/** Where the reading comes from (the law, the CA's answer). */
	source: z.string().trim().max(300).default(''),
});
export type CommissionEarningCounts = z.infer<typeof CommissionEarningCounts>;

/**
 * The month's Sales commission on a payslip (Salesman and commission brief, d3), kept so a reprint never changes: what
 * fell due, the take-backs netted from it, the earning in the gross, a take-back deducted from salary within the limit
 * on deductions when no commission covered it (S7), the entries behind it, and what is still on hold by month.
 */
export const PayrollRowCommission = z.object({
	/** The earning line inside the gross: what fell due less what was taken back from it. */
	earnedPaise: z.number().int().nonnegative(),
	duePaise: z.number().int().nonnegative(),
	/** Taken back from this month's commission. */
	takenBackPaise: z.number().int().nonnegative(),
	/** Taken back as a payslip deduction (no commission to take it from), within the limit on deductions. */
	deductionPaise: z.number().int().nonnegative(),
	/** Left to take back next month (it didn't fit the limit). */
	carriedPaise: z.number().int().nonnegative().default(0),
	/** Taken back but written off: the person has left and the full and final settlement couldn't recover it (S8). */
	writtenOffPaise: z.number().int().nonnegative().default(0),
	entries: z.array(z.object({ entryId: Id, paise: z.number().int() })),
	takeBacks: z.array(z.object({ entryId: Id, paise: z.number().int(), deducted: z.boolean() })),
	/** On hold for later months, by the month each falls due (the payslip's note). */
	onHold: z.array(z.object({ month: YearMonth, paise: z.number().int() })),
	/** The full and final settlement: everything on hold paid now (S8). */
	finalSettlement: z.boolean().default(false),
	counts: CommissionEarningCounts,
	/**
	 * What the commission added to the month's PF wages (when the rules count it as wages, or through the half-of-pay
	 * add-back), so a later revision's arrears are owed against what the salary heads paid, never against commission.
	 */
	pfWagesPaise: z.number().int().nonnegative().default(0),
});
export type PayrollRowCommission = z.infer<typeof PayrollRowCommission>;

/**
 * The sales behind a payslip's Sales commission (Salesman and commission brief, picture d3's small line: "Sales of
 * 2 Feb and 14 Mar (paid after 90 and 60 days), less ₹20.00 taken back for a return"): each sale day once, oldest
 * first; how many days after its sale each fell due, each number once in the same order (a pay date on the sale day
 * is left out); and what was taken back from the month's commission, with how many of those take-backs were for a
 * return and how many for a bill whose salesman was changed.
 */
export const PayslipCommissionSales = z.object({
	saleDays: z.array(IsoDate),
	waitDays: z.array(z.number().int().positive()),
	takenBackPaise: z.number().int().nonnegative(),
	takenBackFor: z.object({
		returns: z.number().int().nonnegative(),
		salesmanChanges: z.number().int().nonnegative(),
	}),
});
export type PayslipCommissionSales = z.infer<typeof PayslipCommissionSales>;

/**
 * What a payslip says of the person beside its figures, as paid ("When a detail changes", 31 Dec 2026): the month's
 * salary by head, the designation, the department, the workplace's name and the leaving date from the run's approval, and
 * the account from the day it was paid, its last four digits only. Copies of the employee's and the location's record,
 * kept as issued on purpose: a raise, a new post, another account, a shop renamed or a person leaving later never changes
 * an old payslip. PAN, UAN, the ESI number and the birth and joining dates are always the ones on the employee's record.
 */
export const PayslipFacts = z.object({
	ratesPaise: z.record(z.string(), z.number().int()),
	designation: z.string(),
	department: z.string(),
	/** What the workplace was called on the month's last day; missing on a run from before it was kept: today's prints. */
	workplace: z.string().optional(),
	/** The leaving date, when it is in that month or before it; else null. Missing like the workplace's name. */
	leftOn: IsoDate.nullable().optional(),
	/** Null for somebody with no account; missing until the run is paid. */
	paidTo: z.object({ account: z.string(), ifsc: z.string() }).nullable().optional(),
});
export type PayslipFacts = z.infer<typeof PayslipFacts>;

/** S5: one person's pay for the month (paise). */
export const PayrollRow = z.object({
	employeeId: Id,
	name: z.string(),
	locationId: Id,
	paidDays: z.number(),
	grossPaise: z.number().int(),
	pfWagesPaise: z.number().int(),
	/**
	 * The PF wages within the ceiling, which this row's PF was worked on: what the payslip, the PF return and the
	 * employer's charges name. A copy of what the payroll rules gave when the draft was prepared, kept as issued on
	 * purpose: a ceiling notified later, or rules put right after the month was approved, never change it. A row made
	 * before it was kept has none and is read with the rules its run used (`rulesFrom`).
	 */
	pfBasePaise: z.number().int().nonnegative().optional(),
	/**
	 * The person's last day in the pension scheme when it ends inside the month, null for somebody in PF who isn't in it
	 * on any day: from then on the whole employer's share is PF, on an edited payslip too. Worked out of the employee's
	 * ticks and birth date and the law's ages: read again each time the draft is prepared, kept as prepared after.
	 */
	pensionTo: IsoDate.nullable().optional(),
	/** The wages of the days in the pension scheme, in the month it ends; the PF return names them. Kept with the row. */
	epsWagesPaise: z.number().int().nonnegative().optional(),
	pfEmployeePaise: z.number().int(),
	pfEmployerPaise: z.number().int(),
	epsPaise: z.number().int(),
	esiEmployeePaise: z.number().int(),
	esiEmployerPaise: z.number().int(),
	ptPaise: z.number().int(),
	tdsPaise: z.number().int(),
	advancePaise: z.number().int(),
	netPaise: z.number().int(),
	/** The State whose professional tax and labour welfare fund applied: the work location's (brief 25 ST2). */
	stateCode: z
		.string()
		.regex(/^\d{2}$/)
		.optional(),
	/**
	 * PT2: what the State's tax period paid the person before this month (the pay professional tax is worked on), kept
	 * where the State taxes the period's actual pay, so a payslip edited on the draft is taxed on the same pay as the
	 * run taxed it. A copy of the earlier runs' rows: read again each time the draft is prepared, kept as prepared after.
	 */
	ptPeriodBeforePaise: z.number().int().nonnegative().optional(),
	/** The labour welfare fund of the person's State in its months (S2), and the month's gratuity provision. */
	lwfEmployeePaise: z.number().int().optional(),
	lwfEmployerPaise: z.number().int().optional(),
	gratuityPaise: z.number().int().optional(),
	/**
	 * Employed for part of the month only: the day they joined, or left, inside it (null for the end that is outside),
	 * so the run says whose pay is for part of the month. A copy of the employee's dates: read again each time the
	 * draft is prepared, kept as prepared after.
	 */
	employed: z.object({ joinedOn: IsoDate.nullable(), leftOn: IsoDate.nullable() }).optional(),
	/** S6: each head paid for the days worked, kept so a reprint never changes. */
	headsPaise: z.record(z.string(), z.number().int()).optional(),
	/**
	 * Brief 26 SR4: arrears of a revision dated back, paid with this month (inside the gross), by the month they are
	 * for, and their PF wages (inside the month's).
	 */
	arrearsPaise: z.number().int().nonnegative().optional(),
	arrearsFor: z.array(z.object({ month: YearMonth, paise: z.number().int() })).optional(),
	arrearsPfWagesPaise: z.number().int().nonnegative().optional(),
	/**
	 * Extra-day arrears (XA): extra working days of earlier months topped up to a day of the salary now in force for
	 * them, paid with this month (inside the gross, not in PF wages), day by day.
	 */
	arrearsExtraPaise: z.number().int().nonnegative().optional(),
	arrearsExtraDays: z.array(z.object({ month: YearMonth, day: IsoDate, paise: z.number().int() })).optional(),
	/** Brief 26 N6: pay for extra working days (inside the gross, not in PF wages), day by day. */
	extraDayPaise: z.number().int().nonnegative().optional(),
	extraDays: z.array(z.object({ day: IsoDate, reason: z.string(), paise: z.number().int() })).optional(),
	/** Brief 26 PE2: an edited payslip: what changed, the payslip by the rules, its checks, and added lines' totals. */
	edits: PayslipEditsInput.optional(),
	byRules: PayslipByRules.optional(),
	checks: z.array(PayslipCheck).optional(),
	otherDeductionsPaise: z.number().int().nonnegative().optional(),
	reimbursementsPaise: z.number().int().nonnegative().optional(),
	/**
	 * Staff expense claims paid back with this salary, beside the wages: in the net, outside the gross. Read again from
	 * the approved claims each time the draft is prepared; the run's approval takes them, and they are kept as taken.
	 */
	claims: z
		.array(
			z.object({
				claimId: Id,
				number: z.string(),
				headName: z.string(),
				/** The place whose books owe the claim: what the posting clears. */
				locationId: Id,
				paise: z.number().int().positive(),
			}),
		)
		.optional(),
	/** Kept at the run's approval and payment; a run from before it was kept has none. */
	onPayslip: PayslipFacts.optional(),
	/** PS-D2: the payslip's number, given when the run is paid; a reprint carries the same one. */
	payslipNo: z.string().optional(),
	/** Audit A-70: the answer for net pay handed over in cash above the day's limit to one person; null within it. */
	cashOverLimit: CashOverLimit.nullable().optional(),
	/** Sales commission (Salesman and commission brief, d3): an earning inside the gross, and any take-back deducted. */
	commission: PayrollRowCommission.optional(),
	/** BN1: the month's bonus wages and the bonus provided on them (when the Act applies and it is provided monthly). */
	bonusWagesPaise: z.number().int().optional(),
	bonusPaise: z.number().int().optional(),
	/**
	 * The full month's salary in force (paise), which ESI cover was judged on: kept so an edited payslip is judged as
	 * the run judged it. Read again from the person's record at each Prepare.
	 */
	monthSalaryPaise: z.number().int().optional(),
	/** TX: the year's working behind this month's TDS (on the pay as edited, for an edited payslip). */
	tax: PayrollRowTax.optional(),
});
export type PayrollRow = z.infer<typeof PayrollRow>;

/** Revision 6, C6: a year a person's Form 16 Part B can be made for: its last month on the payroll is posted. */
export const Form16Year = z.object({
	year: z.string().regex(/^\d{4}-\d{2}$/),
	regime: z.enum(['new', 'old']),
	lastMonth: YearMonth,
});
export type Form16Year = z.infer<typeof Form16Year>;

export const PayrollRun = z.object({
	id: Id,
	month: YearMonth,
	status: PayrollRunStatus,
	rows: z.array(PayrollRow),
	/** The payroll rule version the run used (its `from` day). */
	rulesFrom: IsoDate,
	/** The scheme rule version used (S1), and the employer's EPF admin charges and EDLI for the month. */
	schemesFrom: IsoDate.optional(),
	pfAdminPaise: z.number().int().optional(),
	edliPaise: z.number().int().optional(),
	/** States of people on the run with no rules in the version used (ST1): the run can't be approved. */
	statesMissing: z.array(z.string()).optional(),
	/**
	 * F-20 (audit, 12 Dec 2026): people the locked attendance pays for more days than they were employed in the month (a
	 * leaving date entered after the month was locked): the run can't be approved until the month is put right.
	 */
	paidBeyondEmployment: z.array(Id).optional(),
	/** Owner, 2 Dec 2026: schemes the law applies this month whose Feature switch is off; nothing of them is taken. */
	schemesOff: z.array(z.enum(['pf', 'esi', 'bonus', 'gratuity', 'lwf'])).optional(),
	/**
	 * Every scheme whose Feature switch was off when the run was prepared, whether or not the law applies it this
	 * month: a payslip edited on the draft takes nothing of them, as the run that made it took nothing. A copy of
	 * Settings › Features: it follows its source by being read again each time the draft is prepared, and is kept as
	 * prepared once the run is approved. Missing on a run prepared before it was kept.
	 */
	switchedOff: z.array(z.enum(['pf', 'esi', 'bonus', 'gratuity', 'lwf'])).optional(),
	voucherId: Id.nullable().default(null),
	payVoucherId: Id.nullable().default(null),
	paidOn: IsoDate.nullable().optional(),
	/** The net pay left as cash: counted with each person's cash of the day against the income-tax limit. */
	paidInCash: z.boolean().optional(),
	/**
	 * NB-01: how many times the run's posting was undone. A posting after an undo carries this number in its key, so
	 * it is a new entry that still posts once. Missing on a run never undone: read as 0.
	 */
	postRun: z.number().int().nonnegative().optional(),
	/** NB-01: each undo of the run's posting, oldest first. */
	postingsUndone: z.array(DocumentUndone).optional(),
	approvedBy: Id.nullable().default(null),
	approvedAt: IsoDateTime.nullable().default(null),
	/**
	 * PE4: the people whose edited figures become their salary once the run is posted, as Publish was answered. Kept
	 * with the approval, so a posting refused or made later still does it. How it follows the run: only the names are
	 * kept, the figures are read from the run when they are carried out, and an approved run's figures don't change (a
	 * payslip's edit and Prepare need a draft). It is emptied once Post has carried it out (Mark paid, after a stop in
	 * between), and when the posting is undone.
	 */
	keepFigures: z.array(Id).optional(),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type PayrollRun = z.infer<typeof PayrollRun>;

/** A step's answer: the run, and what became of the figures kept with it. */
export const PayrollStepResult = PayrollRun.extend({ kept: z.array(PayslipKeptFigures).optional() });
export type PayrollStepResult = z.infer<typeof PayrollStepResult>;

/** One person whose payslip would differ if the draft were prepared now: the net pay it holds, and the net pay now. */
export const PayrollRunChange = z.object({
	employeeId: Id,
	name: z.string(),
	/** Null for someone the draft does not hold yet. */
	netPaise: z.number().int().nullable(),
	/** Null for someone the draft holds and a fresh working leaves out. */
	netNowPaise: z.number().int().nullable(),
});
export type PayrollRunChange = z.infer<typeof PayrollRunChange>;

/**
 * A month's run as its page reads it. `outOfDate`, on a draft: something it was worked out from (the attendance, a
 * salary, a leaving date, an advance, a declaration, the rules) has changed since it was prepared, with the people it
 * changes (none when only the run's own figures differ); it is prepared again before it can be approved. Null while
 * the draft is right, and once the run is approved. `postHold`, on a draft: why it couldn't be posted today, as Post
 * would refuse it. Both are worked out each time the run is read, never stored.
 */
export const PayrollRunView = PayrollRun.extend({
	outOfDate: z.array(PayrollRunChange).nullable(),
	postHold: z.object({ code: z.string(), params: z.record(z.string(), z.string()) }).nullable(),
});
export type PayrollRunView = z.infer<typeof PayrollRunView>;

export const PayrollStep = z.object({
	to: z.enum(['approved', 'posted', 'paid']),
	/** Paid: the bank ledger the net pay left from, and the day. */
	bankLedgerId: Id.nullable().default(null),
	paidOn: IsoDate.nullable().default(null),
	/** Paid in cash above the day's limit for someone: the answer for everyone above it (audit A-70). */
	cashOverLimit: CashOverLimitPick.nullable().optional(),
	/** The first open day the person accepted, when the day's own month is shut for the entry (the late-document rule). */
	bookOn: IsoDate.nullable().optional(),
	/**
	 * Approved by Publish (PE1), to be posted at once: refused, with nothing approved, while the month can't be posted.
	 * `keepFigures`: the people whose edited figures become their salary (PE4).
	 */
	publish: z.object({ keepFigures: z.array(Id).max(500) }).optional(),
	version: z.number().int().nonnegative(),
});
export type PayrollStep = z.infer<typeof PayrollStep>;

/** NB-01: undo a posted run's posting (it goes back to approved), over the run's version as read. */
export const PayrollPostingUndo = DocumentUndo.extend({ version: z.number().int().nonnegative() });
export type PayrollPostingUndo = z.infer<typeof PayrollPostingUndo>;

const Pct = z.number().min(0).max(100);
const Paise = z.number().int().nonnegative();
const DueDay = z.number().int().min(1).max(31);

/**
 * Brief 26 LV1, LV2 (approved 2026-11-26): a leave type and its ordered rules, the first whose condition matches
 * applying. Each type runs on its own year: from a month for 1 to 12 months, or from each person's joining day.
 */
export const LeaveRule = z.object({
	when: z
		.object({
			designation: z.string().trim().max(80).optional(),
			department: z.string().trim().max(80).optional(),
		})
		.nullable()
		.optional(),
	year: z.union([
		z.object({ startMonth: z.number().int().min(1).max(12), months: z.number().int().min(1).max(12) }),
		z.object({ fromJoining: z.literal(true) }),
	]),
	credit: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('year_start'), days: LeaveDays }),
		z.object({ kind: z.literal('monthly'), days: z.number().min(0).max(31) }),
		z.object({
			kind: z.literal('per_days_worked'),
			every: z.number().int().min(1).max(366),
			give: z.number().min(0).max(31),
		}),
		z.object({ kind: z.literal('on_request'), days: LeaveDays }),
		z.object({ kind: z.literal('none') }),
	]),
	waitDays: z.number().int().min(0).max(366).nullable().optional(),
	joiners: z.enum(['months_left', 'days_left', 'none']),
	rounding: z.enum(['half', 'whole', 'none']),
	carryMax: LeaveDays.nullable(),
	aboveCap: z.enum(['encash', 'lapse']),
	validity: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('year_end') }),
		z.object({ kind: z.literal('days'), n: z.number().int().min(1).max(3_650) }),
		z.object({ kind: z.literal('months'), n: z.number().int().min(1).max(120) }),
		z.object({ kind: z.literal('never') }),
	]),
	encash: z.object({
		onLeaving: z.boolean(),
		onRequestMax: LeaveDays.nullable(),
		dayPay: z.enum(['month_days', '26', '30']),
	}),
	taking: z.object({
		halfDays: z.boolean(),
		noticeDays: z.number().int().min(0).max(90).nullable(),
		countOffsBetween: z.boolean(),
		canGoNegative: z.boolean(),
	}),
});
export type LeaveRule = z.infer<typeof LeaveRule>;

export const LeaveType = z.object({
	/** Short code shown in attendance (EL, CL, SL). */
	key: z
		.string()
		.trim()
		.toUpperCase()
		.regex(/^[A-Z0-9]{1,6}$/, { message: 'leave_key_shape' }),
	name: z.string().trim().min(2).max(60),
	paid: z.enum(['full', 'half', 'unpaid']),
	active: z.boolean(),
	rules: z.array(LeaveRule).min(1).max(10),
});
export type LeaveType = z.infer<typeof LeaveType>;

/** A slab, and (brief 26 PT1) the one month it charges another amount in, as Maharashtra's ₹300 in February. */
const PtSlab = z.object({
	upToPaise: Paise.nullable(),
	taxPaise: Paise,
	otherMonth: z
		.object({ month: z.number().int().min(1).max(12), taxPaise: Paise })
		.nullable()
		.optional(),
});

/** Brief 26 PT2: a half-yearly or yearly tax on the period's actual pay, or on this month's times six or twelve. */
export const PtBasis = z.enum(['projected', 'actual']);
export type PtBasis = z.infer<typeof PtBasis>;

/** How often a State's professional tax is deducted; `none` for a State without it. */
export const PtFrequency = z.enum(['monthly', 'half_yearly', 'yearly', 'none']);
export type PtFrequency = z.infer<typeof PtFrequency>;

/** Brief 26 SR4: a State's minimum wages a month (paise) by skill level, from its notification's date. */
export const MinimumWagesSet = z.object({
	from: IsoDate,
	levels: z.object({
		unskilled: Paise.optional(),
		semi_skilled: Paise.optional(),
		skilled: Paise.optional(),
		highly_skilled: Paise.optional(),
	}),
});
export type MinimumWagesSet = z.infer<typeof MinimumWagesSet>;

/**
 * A State's minimum-wage notice (developer, 26 Dec 2026): the only part of the rules that may start in a month already
 * paid. A level left out keeps the figure in force before it. One notice a State and starting day: saved again, it
 * replaces the figures.
 */
export const WageNoticeWrite = z.object({
	stateCode: z.string().regex(/^\d{2}$/),
	dated: IsoDate,
	number: z.string().trim().min(1).max(100),
	from: IsoDate,
	levels: MinimumWagesSet.shape.levels.refine((levels) => Object.values(levels).some((paise) => !!paise), {
		message: 'wage_notice_needs_a_level',
	}),
});
export type WageNoticeWrite = z.infer<typeof WageNoticeWrite>;

export const WageNotice = WageNoticeWrite.extend({
	id: Id,
	createdBy: z.string().nullable(),
	createdAt: IsoDateTime,
});
export type WageNotice = z.infer<typeof WageNotice>;

/** Brief 26 LV1, AT2: a holiday of a State, for every store in it (null) or one; it never uses up leave. */
export const Holiday = z.object({
	day: IsoDate,
	name: z.string().trim().min(1).max(80),
	locationId: Id.nullable().default(null),
});
export type Holiday = z.infer<typeof Holiday>;

const HhMm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** Brief 26 AT1: a store's shift: its hours, the hours that make a full day, the minutes of grace, the days off. */
export const StoreShift = z
	.object({
		locationId: Id,
		start: HhMm,
		end: HhMm,
		fullDayHours: z.number().positive().max(24),
		graceMinutes: z.number().int().min(0).max(240).default(0),
		weeklyOff: z.array(z.number().int().min(0).max(6)).max(7).default([0]),
	})
	// Brief 26 PN-D3: a shift may cross midnight (22:00 to 06:00); only a shift of no length is refused.
	.refine((s) => s.start !== s.end, { message: 'shift_ends_before_start' });
export type StoreShift = z.infer<typeof StoreShift>;

/** Brief 26 PN1: what a penalty rule counts, over what span, and what it does. */
export const PenaltyEvent = z.enum(['late', 'early_out', 'short_hours', 'incomplete', 'absent']);
export type PenaltyEvent = z.infer<typeof PenaltyEvent>;
export const PenaltyWindow = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('in_a_row') }),
	z.object({ kind: z.literal('month') }),
	z.object({ kind: z.literal('days'), n: z.number().int().min(2).max(366) }),
	z.object({ kind: z.literal('year') }),
]);
export type PenaltyWindow = z.infer<typeof PenaltyWindow>;
const PenaltyDays = z.number().positive().max(31).multipleOf(0.5);
export const PenaltyAction = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('warning') }),
	z.object({
		kind: z.literal('leave'),
		leaveKey: z.string().trim().min(1).max(6),
		days: PenaltyDays,
		thenWithoutPay: z.boolean().default(true),
	}),
	z.object({ kind: z.literal('without_pay'), days: PenaltyDays }),
]);
export type PenaltyAction = z.infer<typeof PenaltyAction>;
export const PenaltyStep = z.object({
	count: z.number().int().min(1).max(100),
	window: PenaltyWindow,
	action: PenaltyAction,
});
export const PenaltyCondition = z.object({
	field: z.enum(['locationId', 'designation', 'department', 'weekday']),
	values: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
});
export const PenaltyRule = z.object({
	key: z.string().trim().min(1).max(8),
	name: z.string().trim().min(1).max(80),
	active: z.boolean().default(true),
	counts: z.object({
		events: z.array(PenaltyEvent).min(1).max(5),
		minutes: z.number().int().min(0).max(600).default(0),
	}),
	when: z.array(PenaltyCondition).max(10).default([]),
	/** If, then Else if…; Else is nothing. */
	steps: z.array(PenaltyStep).min(1).max(5),
	restart: z.boolean().default(true),
});
export type PenaltyRule = z.infer<typeof PenaltyRule>;
export const PenaltySet = z.object({
	key: z.string().trim().min(1).max(8),
	name: z.string().trim().min(1).max(80),
	isDefault: z.boolean().default(false),
	rules: z
		.array(PenaltyRule)
		.max(20)
		.refine((rules) => new Set(rules.map((r) => r.key)).size === rules.length, {
			message: 'penalty_rule_key_twice',
		}),
});
export type PenaltySet = z.infer<typeof PenaltySet>;

/**
 * One State's professional tax and labour welfare fund (brief 25 ST1). Slabs are on the gross for the period: a
 * month's gross for `monthly`, six times it for `half_yearly` and twelve for `yearly`, deducted in `ptMonths`.
 */
export const StatePayrollRules = z
	.object({
		stateCode: z.string().regex(/^\d{2}$/),
		ptFrequency: PtFrequency.default('monthly'),
		ptSlabs: z.array(PtSlab).max(20).default([]),
		/** PT1: separate slabs for women; null when everyone is on `ptSlabs`. */
		ptWomenSlabs: z.array(PtSlab).max(20).nullable().optional(),
		/** PT2: versions saved before read as `projected`, today's way. */
		ptBasis: PtBasis.optional(),
		/** PT1: the age from which the State stops the tax, and whether a disability of 40% or more frees a person. */
		ptExemptFromAge: z.number().int().min(18).max(120).nullable().optional(),
		ptExemptDisability: z.boolean().optional(),
		/** Brief 26 LV1: the State's leave types, each with its rules; none in versions saved before. */
		leaveTypes: z
			.array(LeaveType)
			.max(20)
			.refine((types) => new Set(types.map((t) => t.key)).size === types.length, { message: 'leave_key_twice' })
			.optional(),
		/** Brief 26 SR4: the State's minimum wages a month by skill level, each set dated by its notification. */
		minimumWages: z.array(MinimumWagesSet).max(100).optional(),
		/** Brief 26 LV1, AT2: the State's holidays, for every store in it (null) or one; none in versions saved before. */
		holidays: z.array(Holiday).max(60).optional(),
		/** Brief 26 PN1, PN2: the State's penalty rule sets; at most one is the default for people with none chosen. */
		penaltySets: z
			.array(PenaltySet)
			.max(10)
			.refine((sets) => new Set(sets.map((x) => x.key)).size === sets.length, {
				message: 'penalty_set_key_twice',
			})
			.refine((sets) => sets.filter((x) => x.isDefault).length <= 1, { message: 'penalty_set_two_defaults' })
			.optional(),
		ptMonths: z.array(z.number().int().min(1).max(12)).max(12).default([]),
		ptDueDay: DueDay.default(21),
		lwfEmployeePaise: Paise.default(0),
		lwfEmployerPaise: Paise.default(0),
		lwfMonths: z.array(z.number().int().min(1).max(12)).max(12).default([]),
		lwfDueDay: DueDay.default(15),
	})
	.refine((s) => s.ptFrequency === 'none' || s.ptSlabs.at(-1)?.upToPaise === null, {
		message: 'pt_last_slab_open',
	})
	.refine((s) => !s.ptWomenSlabs?.length || s.ptWomenSlabs.at(-1)?.upToPaise === null, {
		message: 'pt_last_slab_open',
	})
	.refine((s) => s.ptFrequency === 'none' || s.ptFrequency === 'monthly' || s.ptMonths.length > 0, {
		message: 'pt_months_needed',
	});
export type StatePayrollRules = z.infer<typeof StatePayrollRules>;

const TaxSlab = z.object({ upToPaise: Paise.nullable(), ratePct: Pct });
const TaxSlabs = z
	.array(TaxSlab)
	.min(1)
	.max(12)
	.refine((slabs) => slabs.at(-1)?.upToPaise === null, { message: 'tax_last_slab_open' });
const Surcharge = z.array(z.object({ overPaise: Paise, ratePct: Pct })).max(8);

/**
 * Brief 25 TX2: income tax on salary, both regimes, as a dated part of the rules (marked for the CA's review). Slabs
 * are on taxable income; the rebate (87A) wipes the tax up to its limit (the new regime with marginal relief above).
 */
export const IncomeTaxRules = z.object({
	newSlabs: TaxSlabs,
	newStandardDeductionPaise: Paise,
	newRebateUpToPaise: Paise,
	newSurcharge: Surcharge,
	oldSlabsBelow60: TaxSlabs,
	oldSlabs60To79: TaxSlabs,
	oldSlabs80Plus: TaxSlabs,
	oldStandardDeductionPaise: Paise,
	oldRebateUpToPaise: Paise,
	oldRebateMaxPaise: Paise,
	oldSurcharge: Surcharge,
	cessPct: Pct,
	limit80cPaise: Paise,
	limit80dPaise: Paise,
	limitHomeLoanPaise: Paise,
	/** From this calendar month (1 = January) only declarations with proof count. */
	proofFromMonth: z.number().int().min(1).max(12),
	/** Brief 26 TX4: section 126's limits; versions saved before use the built-in figures. */
	health126: z
		.object({
			selfPaise: Paise,
			selfSeniorPaise: Paise,
			parentsPaise: Paise,
			parentsSeniorPaise: Paise,
			checkupPaise: Paise,
			/**
			 * Medical bills of an uninsured senior count within each group's limit (s.126, the old 80D(2)/(3)): the
			 * employee or spouse aged 60 or over in the self group, a parent in the parents'. Both on unless switched off.
			 */
			selfSeniorMedical: z.boolean().optional(),
			parentsSeniorMedical: z.boolean().optional(),
		})
		.optional(),
	/** TX4: taxable income and tax to the nearest ₹10 (section 516) or the rupee; versions saved before: ₹10. */
	rounding: z.enum(['ten', 'rupee']).optional(),
	/** TX4: cities where rent counts at 50% of basic and DA; versions saved before use the 2026 Rules' eight. */
	rentCities: z.array(z.string().trim().min(2).max(40)).max(40).optional(),
});
export type IncomeTaxRules = z.infer<typeof IncomeTaxRules>;

/**
 * Brief 25 BN1: the Payment of Bonus Act's figures as a dated part of the rules. Bonus wages are basic and DA, at most
 * the ceiling a month (₹7,000 or the State's minimum wage, the higher, as entered); people whose basic and DA pass
 * `eligibleUpToPaise` a month are not covered; the year's bonus is the rate on the wages, at least `minimumPaise`.
 */
export const BonusRules = z.object({
	ratePct: z.number().min(8.33).max(20),
	wageCeilingPaise: Paise,
	eligibleUpToPaise: Paise,
	minimumPaise: Paise,
	/** Provided in each month's posting, or worked out only when the year's bonus is paid. */
	provision: z.enum(['monthly', 'year_end']),
	/** Brief 26 BN2: the law, the wage basis and the qualifying days; absent, they follow the version's date. */
	law: z.enum(['code_on_wages', 'bonus_act']).optional(),
	wageBasis: z.enum(['code', 'basic_da']).optional(),
	minDays: z.number().int().min(1).max(365).optional(),
});
export type BonusRules = z.infer<typeof BonusRules>;

/** BN1: one person's bonus for a year. */
export const BonusYearRow = z.object({
	employeeId: Id,
	name: z.string(),
	wagesPaise: z.number().int(),
	providedPaise: z.number().int(),
	/** Days paid in the year's runs; under 30 earns no bonus (s.8). */
	daysWorked: z.number().nonnegative().default(0),
	/** What the Act asks for on the months posted so far: the rate on the wages, at least the minimum. */
	duePaise: z.number().int(),
	/** Paid already, over every payment of the year's bonus, and what is left to pay. */
	paidPaise: z.number().int(),
	restPaise: z.number().int(),
});
export type BonusYearRow = z.infer<typeof BonusYearRow>;

export const BonusYear = z.object({
	year: z.string(),
	ratePct: z.number(),
	rows: z.array(BonusYearRow),
	providedPaise: z.number().int(),
	duePaise: z.number().int(),
	paidPaise: z.number().int(),
	restPaise: z.number().int(),
	/** The year's last month while its payroll is not posted: the bonus is not worked out in full yet. */
	lastMonthOpen: YearMonth.nullable(),
	/** Something is left for Pay bonus to post: a rest to pay, or, once the year is over, money set aside beyond it. */
	toPay: z.boolean(),
	/** The payments that stand, oldest first, each with its entry. */
	payments: z.array(
		z.object({
			paymentId: FormKey,
			paidOn: IsoDate,
			people: z.number().int(),
			paise: z.number().int(),
			voucherId: Id.nullable(),
		}),
	),
});
export type BonusYear = z.infer<typeof BonusYear>;

/** Pays what is left of a year's bonus: `restPaise` is the total the page showed, refused when it is another by now. */
export const BonusPay = z.object({
	requestKey: FormKey,
	bankLedgerId: Id,
	paidOn: IsoDate,
	restPaise: z.number().int().nonnegative(),
	/** Paid in cash above the day's limit for someone: the answer for everyone above it (audit A-70). */
	cashOverLimit: CashOverLimitPick.nullable().optional(),
});
export type BonusPay = z.infer<typeof BonusPay>;

/** Undoes one payment of a year's bonus, with a reason. */
export const BonusUndo = DocumentUndo.extend({ paymentId: FormKey });
export type BonusUndo = z.infer<typeof BonusUndo>;

/** TX1: one regime's working for a year (paise). */
export const IncomeTaxWorking = z.object({
	regime: z.enum(['new', 'old']),
	salaryPaise: z.number().int(),
	hraExemptPaise: z.number().int(),
	standardDeductionPaise: z.number().int(),
	/** Old regime: 80C (own PF included), 80D and home loan interest within their limits; professional tax. */
	deductionsPaise: z.number().int(),
	professionalTaxPaise: z.number().int(),
	taxablePaise: z.number().int(),
	slabTaxPaise: z.number().int(),
	rebatePaise: z.number().int(),
	surchargePaise: z.number().int(),
	cessPaise: z.number().int(),
	taxPaise: z.number().int(),
	monthlyPaise: z.number().int(),
});
export type IncomeTaxWorking = z.infer<typeof IncomeTaxWorking>;

/** TX1: the year worked both ways for one employee; the run deducts by `regime` only. */
export const IncomeTaxView = z.object({
	year: z.string(),
	regime: z.enum(['new', 'old']),
	ageBand: z.enum(['below_60', '60_to_79', '80_plus']),
	declarationsCount: z.boolean(),
	old: IncomeTaxWorking,
	new: IncomeTaxWorking,
	deductedPaise: z.number().int(),
	monthsLeft: z.number().int(),
});
export type IncomeTaxView = z.infer<typeof IncomeTaxView>;

/** S1: a dated version of the payroll rules; a month uses the version in force on its last day. */
export const PayrollRulesWrite = z.object({
	from: IsoDate,
	note: z.string().trim().max(300).default(''),
	pfRatePct: Pct,
	pfWageCapPaise: Paise,
	epsRatePct: Pct,
	epsCapPaise: Paise,
	esiEmployeePct: Pct,
	esiEmployerPct: Pct,
	esiGrossLimitPaise: Paise,
	ptSlabs: z
		.array(PtSlab)
		.min(1)
		.max(20)
		.refine((slabs) => slabs.at(-1)?.upToPaise === null, { message: 'pt_last_slab_open' }),
	maxDeductionPct: Pct,
	pfAdminPct: Pct,
	pfAdminMinPaise: Paise,
	edliPct: Pct,
	pfHeadcount: z.number().int().positive(),
	esiHeadcount: z.number().int().positive(),
	bonusHeadcount: z.number().int().positive(),
	bonusWarnAt: z.number().int().positive(),
	gratuityHeadcount: z.number().int().positive(),
	gratuityDaysPerYear: z.number().positive().max(60),
	gratuityMonthDays: z.number().int().min(20).max(31),
	lwfEmployeePaise: Paise,
	lwfEmployerPaise: Paise,
	lwfMonths: z.array(z.number().int().min(1).max(12)).max(12),
	pfDueDay: DueDay,
	esiDueDay: DueDay,
	ptDueDay: DueDay,
	lwfDueDay: DueDay,
	/**
	 * Brief 25 ST1: professional tax and the labour welfare fund per State. Empty in versions saved before: the
	 * company-wide figures above are then West Bengal's set.
	 */
	/** TX2: income tax on salary; versions saved before it use the built-in 2026-27 rules. */
	incomeTax: IncomeTaxRules.optional(),
	/**
	 * Brief 26 BN-D3: the pay heads counted as wages for bonus (the Codes' list when absent), and whether PF is worked on
	 * them too (switched on after the CA confirms; basic and DA otherwise).
	 */
	wageHeads: z
		.array(z.enum(['basic', 'da', 'hra', 'conveyance', 'special', 'other']))
		.max(6)
		.optional(),
	pfUsesCodeWages: z.boolean().optional(),
	/** BN1: bonus; versions saved before it use the built-in figures. */
	bonus: BonusRules.optional(),
	/**
	 * Salesman and commission brief (CA X1.2): which parts of payroll each earning that isn't a salary head counts in;
	 * versions saved before it use the built-in reading.
	 */
	earnings: z.object({ salesCommission: CommissionEarningCounts }).optional(),
	/** Brief 26 AT1: each store's shift; a store without one works 10:00-19:00, 8 hours a full day, Sundays off. */
	shifts: z
		.array(StoreShift)
		.max(200)
		.refine((shifts) => new Set(shifts.map((s) => s.locationId)).size === shifts.length, {
			message: 'shift_store_twice',
		})
		.optional(),
	states: z
		.array(StatePayrollRules)
		.max(40)
		.default([])
		.refine((states) => new Set(states.map((s) => s.stateCode)).size === states.length, {
			message: 'state_twice',
		}),
});
export type PayrollRulesWrite = z.infer<typeof PayrollRulesWrite>;
export type PayrollRulesWriteInput = z.input<typeof PayrollRulesWrite>;

/** PT1: asks for the yearly most of professional tax on a day: a new rule version's first day. */
export const PtYearCapQuery = z.object({ on: IsoDate });
export type PtYearCapQuery = z.infer<typeof PtYearCapQuery>;

/** PT1: the most professional tax one person may pay in a year on that day, from RS-LIMITS; null when it holds none. */
export const PtYearCapView = z.object({ capINR: z.number().nonnegative().nullable() });
export type PtYearCapView = z.infer<typeof PtYearCapView>;

export const PayrollRulesVersion = PayrollRulesWrite.extend({
	id: Id,
	/** The built-in starting version, until a person adds one. */
	builtIn: z.boolean().default(false),
	createdBy: Id.nullable().default(null),
	createdAt: IsoDateTime,
});
export type PayrollRulesVersion = z.infer<typeof PayrollRulesVersion>;

export const SalaryHead = z.enum(['basic', 'da', 'hra', 'conveyance', 'special', 'other']);
export type SalaryHead = z.infer<typeof SalaryHead>;

/** S4: one line of a structure template: a % of pay, a fixed amount in rupees, or what is left. */
export const StructureComponentWrite = z.object({
	head: SalaryHead,
	/** Brief 26 SR1: `percent_basic` is a % of Basic; `percent` a % of the pay or, for a CTC structure, of the CTC. */
	how: z.enum(['percent', 'percent_basic', 'fixed', 'rest']),
	value: z.number().nonnegative().max(100_000_000).default(0),
});
export type StructureComponentWrite = z.infer<typeof StructureComponentWrite>;

export const SalaryTemplateWrite = z.object({
	name: z.string().trim().min(2).max(80),
	/** Brief 26 SR1: built from the yearly CTC (the employer's share inside it) or from the month's gross (as before). */
	basis: z.enum(['gross', 'ctc']).optional(),
	examplePayINR: Rupees.default(20_000),
	/** SR1: the example a CTC structure is shown on, a year. */
	exampleCtcYearINR: Rupees.optional(),
	components: z
		.array(StructureComponentWrite)
		.min(1)
		.max(6)
		.refine((c) => new Set(c.map((x) => x.head)).size === c.length, { message: 'structure_head_twice' })
		.refine((c) => c.filter((x) => x.how === 'rest').length <= 1, { message: 'structure_rest_twice' })
		.refine((c) => c.filter((x) => x.how === 'percent').reduce((sum, x) => sum + x.value, 0) <= 100, {
			message: 'structure_over_100',
		}),
});
export type SalaryTemplateWrite = z.infer<typeof SalaryTemplateWrite>;
export type SalaryTemplateWriteInput = z.input<typeof SalaryTemplateWrite>;

/** S4: what a template gives on a monthly pay. */
export const StructurePreviewInput = z.object({
	components: z.array(StructureComponentWrite).min(1).max(6),
	payINR: Rupees,
	/** Brief 26 SR1: `payINR` is the yearly CTC, split with the employer's share inside it. */
	ctc: z.boolean().default(false),
	/**
	 * For a CTC: whether the person the split is for is on PF and on ESI (the ticks of the employee form), so the
	 * employer's share inside the CTC is theirs; on when not said (a structure's own example).
	 */
	pfOn: z.boolean().optional(),
	esiOn: z.boolean().optional(),
});
export type StructurePreviewInput = z.infer<typeof StructurePreviewInput>;
export type StructurePreviewInputValue = z.input<typeof StructurePreviewInput>;

export const StructurePreview = z.object({
	/** Each head in rupees, ready for the employee form. */
	structure: z.record(SalaryHead, z.number()),
	lines: z.array(
		z.object({ head: SalaryHead, inr: z.number(), treatment: z.enum(['yes', 'excluded', 'over_half']) }),
	),
	totalINR: z.number(),
	basicSharePct: z.number(),
	/** Allowances counted as wages because basic and DA are under half (S4's warning). */
	shortfallINR: z.number(),
	/** SR1, from a CTC: the employer's share inside it, the month's CTC, and false when the rest would go below 0. */
	employerINR: z.number().optional(),
	ctcMonthINR: z.number().optional(),
	fits: z.boolean().optional(),
});
export type StructurePreview = z.infer<typeof StructurePreview>;

export const SalaryTemplate = SalaryTemplateWrite.extend({
	id: Id,
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	version: z.number().int().nonnegative(),
});
export type SalaryTemplate = z.infer<typeof SalaryTemplate>;

export const SalaryTemplateEdit = SalaryTemplateWrite.extend({ version: z.number().int().nonnegative() });
export type SalaryTemplateEdit = z.infer<typeof SalaryTemplateEdit>;

/** S2: which schemes apply this month. */
export const SchemeLine = z.object({
	scheme: z.enum(['pf', 'esi', 'bonus', 'gratuity', 'pt', 'lwf']),
	startsAt: z.number().int().nullable(),
	headcount: z.number().int(),
	eligible: z.number().int().nullable(),
	status: z.enum(['applies', 'voluntary', 'soon', 'not_yet', 'switched_off']),
});
export type SchemeLine = z.infer<typeof SchemeLine>;

/** S6: a payslip, worked out from the run it belongs to. */
export const Payslip = z.object({
	month: YearMonth,
	company: z.string(),
	employeeId: Id,
	name: z.string(),
	code: z.string(),
	location: z.string(),
	uan: z.string(),
	daysInMonth: z.number().int(),
	paidDays: z.number(),
	earnings: z.array(z.object({ head: SalaryHead, paise: z.number().int() })),
	/**
	 * Payfix (T A, bug 3): the rest of the gross: arrears, extra day pay and lines added on the edit page (by their
	 * names), so the earnings add up to the gross.
	 */
	otherEarnings: z
		.array(
			z.object({
				key: z.enum(['arrears', 'arrears_extra', 'extra_day', 'added', 'sales_commission']),
				name: z.string(),
				paise: z.number().int(),
			}),
		)
		.default([]),
	/** Lines added as deductions on the edit page, and reimbursements paid beside the wages. */
	otherDeductions: z.array(z.object({ name: z.string(), paise: z.number().int() })).default([]),
	reimbursements: z.array(z.object({ name: z.string(), paise: z.number().int() })).default([]),
	grossPaise: z.number().int(),
	deductions: z.array(
		z.object({
			key: z.enum(['pf', 'esi', 'pt', 'tds', 'lwf', 'advance', 'commission_taken_back']),
			paise: z.number().int(),
			/** PF: the wages it was worked out on. Advance: which recovery of how many. */
			wagesPaise: z.number().int().nullable().default(null),
			/** PF: the rate of those wages it was worked out at, from the payroll rules of the month. */
			ratePct: z.number().nonnegative().optional(),
			recovery: z.object({ n: z.number().int(), of: z.number().int() }).nullable().default(null),
		}),
	),
	totalDeductionsPaise: z.number().int(),
	netPaise: z.number().int(),
	netWords: z.string(),
	paidTo: z.object({ bank: z.string(), last4: z.string() }).nullable(),
	paidOn: IsoDate.nullable(),
	rulesFrom: IsoDate,
	schemesFrom: IsoDate.nullable(),
	status: PayrollRunStatus,
	/** PS/26-27/000124, given when the run is paid (PS4); null before. */
	payslipNo: z.string().nullable().default(null),
	/** Sales commission still on hold for later months, by month (d3's note). */
	commissionOnHold: z.array(z.object({ month: YearMonth, paise: z.number().int() })).optional(),
	/** d3's small line under Sales commission: the sales it was earned on; none on a payslip with no commission paid. */
	commissionSales: PayslipCommissionSales.optional(),
	/**
	 * d3's note, its second sentence: how the month's Sales commission counts for TDS, PF wages and bonus wages, as the
	 * run kept it from the payroll rules in force (a reprint never changes); none on a payslip with no commission.
	 */
	commissionCounts: CommissionEarningCounts.optional(),
});
export type Payslip = z.infer<typeof Payslip>;

export const StatutoryKind = z.enum(['pf', 'esi', 'pt', 'lwf', 'tds']);
export type StatutoryKind = z.infer<typeof StatutoryKind>;

/** S7: one return to file: for a month (a quarter for TDS), when it is due, how much, and whether it is filed. */
export const StatutoryReturn = z.object({
	kind: StatutoryKind,
	/** Professional tax and the welfare fund: the State it is paid to (ST2); null for PF, ESI and TDS. */
	stateCode: z.string().nullable().default(null),
	period: YearMonth,
	periodTo: YearMonth,
	due: IsoDate,
	amountPaise: z.number().int(),
	status: z.enum(['ready', 'later', 'filed']),
	filedOn: IsoDate.nullable(),
	reference: z.string(),
	/** TDS on salary: the return as the law names it for the period ("24Q", "138": RS-TDS-FORMS). Absent without a name. */
	form: z.string().optional(),
	/**
	 * F-19 (audit, 12 Dec 2026): the payment that cleared the payable (PF, ESI, professional tax and the welfare fund;
	 * salary TDS is paid by its challan on TDS payable): the day, the challan or TRRN, and whether it went after the due
	 * day. Absent on TDS rows.
	 */
	paidOn: IsoDate.nullable().optional(),
	/** What its challans have paid of the amount so far (several may pay one return); the last one's reference. */
	paidPaise: z.number().int().nonnegative().optional(),
	paymentReference: z.string().optional(),
	paidLate: z.boolean().optional(),
});
export type StatutoryReturn = z.infer<typeof StatutoryReturn>;

/**
 * F-19 (audit, 12 Dec 2026): a monthly return's money paid to its fund or State: the payable is cleared from a bank
 * on the challan's day. The amount is the return's; interest (PF s.7Q, ESI regulation 31A: 12% a year for each day
 * late) and damages (PF s.14B, ESI regulation 31C) are what the challan or the order shows, each on its own ledger.
 */
export const StatutoryPaymentWrite = z
	.object({
		paidOn: IsoDate,
		/** The challan number, TRRN or CRN the portal gave; one challan is kept once (a second press is refused). */
		reference: z.string().trim().min(1).max(60),
		/**
		 * What this challan pays of the return's amount, at most what is still payable; 0 for a challan of interest or
		 * damages alone (paid later, or on an authority's order).
		 */
		amountINR: z.number().finite().nonnegative().max(100_000_000),
		paidFromLedgerId: Id,
		interestINR: z.number().finite().nonnegative().max(10_000_000).default(0),
		damagesINR: z.number().finite().nonnegative().max(10_000_000).default(0),
		/** The first open day the person accepted, when the day's own month is shut for the entry (the late-document rule). */
		bookOn: IsoDate.nullable().optional(),
		/** Professional tax and the welfare fund: the State paid. */
		stateCode: z
			.string()
			.regex(/^\d{2}$/)
			.nullable()
			.default(null),
	})
	.refine((w) => w.amountINR + w.interestINR + w.damagesINR > 0, { message: 'amount_positive' });
export type StatutoryPaymentWrite = z.infer<typeof StatutoryPaymentWrite>;
export type StatutoryPaymentWriteInput = z.input<typeof StatutoryPaymentWrite>;

/** NB-01: undo a statutory payment recorded wrongly, named by its challan reference (and its State, where paid by State). */
export const StatutoryPaymentUndo = DocumentUndo.extend({
	reference: z.string().trim().min(1).max(60),
	stateCode: z
		.string()
		.regex(/^\d{2}$/)
		.nullable()
		.default(null),
});
export type StatutoryPaymentUndo = z.infer<typeof StatutoryPaymentUndo>;

/**
 * F-19: the employees' own PF and ESI money of a month, when it was due and when it reached the fund. Paid after the
 * due day it is never deductible (s.36(1)(va) with s.2(24)(x); Checkmate Services, SC 2022): the list the tax audit
 * report's clause 20(b) asks for.
 */
export const LateContribution = z.object({
	kind: z.enum(['pf', 'esi']),
	period: YearMonth,
	due: IsoDate,
	employeesSharePaise: z.number().int(),
	paidOn: IsoDate.nullable(),
	/** Days after the due day it was paid (or, unpaid, until today); 0 when on time. */
	daysLate: z.number().int().nonnegative(),
});
export type LateContribution = z.infer<typeof LateContribution>;

export const FinancialYearQuery = z.object({ year: z.string().regex(/^\d{4}-\d{2}$/) });
export type FinancialYearQuery = z.infer<typeof FinancialYearQuery>;

/**
 * V-20 (audit, 12 Dec 2026): every statutory payment or return falling due, in one list for the owner and the
 * accountant: GST returns per GSTIN, TDS payable per month and section, and the payroll returns (PF, ESI, professional
 * tax, the welfare fund, the return of salary TDS). Done ones are left out; `overdue` is past its due day, `soon` within the
 * days asked (7 unless asked), `later` the rest.
 */
export const StatutoryDue = z.object({
	area: z.enum(['gst', 'tds', 'payroll']),
	/** `GSTR-1`, `GSTR-3B`… for GST; `tds_payment` for TDS payable; `pf`, `esi`, `pt`, `lwf`, `tds` for payroll. */
	kind: z.string(),
	/** A month, a quarter's first month (salary TDS) or a financial year (GSTR-9). */
	period: z.string(),
	/** The GSTIN, the TDS section, or the State of professional tax and the welfare fund. */
	of: z.string().nullable(),
	/** TDS on salary: its return as the law names it for the quarter, as on `StatutoryReturn`. */
	form: z.string().optional(),
	due: IsoDate,
	/** Money still owed, in paise; null for a return that is only a filing (GST returns, the return of salary TDS). */
	owedPaise: z.number().int().nullable(),
	status: z.enum(['overdue', 'soon', 'later']),
});
export type StatutoryDue = z.infer<typeof StatutoryDue>;

export const StatutoryDues = z.object({
	rows: z.array(StatutoryDue),
	/**
	 * V-06: TDS has been deducted and the company has no TAN: the month of the first deduction and the last day to
	 * apply by the TDS due-date rules (RS-TDS-DUE, rule 114A; null when no rule covers it). Null when a TAN is set or
	 * nothing was deducted.
	 */
	tanMissing: z.object({ since: YearMonth, applyBy: IsoDate.nullable() }).nullable(),
	/** GSTINs whose due dates could not be read (no RS-DUE rules installed): left out, named here. */
	gstSkipped: z.array(z.string()),
});
export type StatutoryDues = z.infer<typeof StatutoryDues>;

export const StatutoryDuesQuery = z.object({ within: z.coerce.number().int().min(0).max(90).default(7) });
export type StatutoryDuesQuery = z.infer<typeof StatutoryDuesQuery>;

export const StatutoryFiling = z.object({
	filedOn: IsoDate,
	reference: z.string().trim().min(1).max(60),
	/** Professional tax and the welfare fund: the State filed for. */
	stateCode: z
		.string()
		.regex(/^\d{2}$/)
		.nullable()
		.default(null),
});
export type StatutoryFiling = z.infer<typeof StatutoryFiling>;

/** Which State's professional tax or welfare fund file (`?state=19`); none for other returns. */
export const StatutoryStateQuery = z
	.string()
	.regex(/^\d{2}$/)
	.nullable()
	.default(null);

/** A portal file: its name and text (the ECR text, or a CSV). */
export const StatutoryFile = z.object({ fileName: z.string(), text: z.string() });
export type StatutoryFile = z.infer<typeof StatutoryFile>;

/** S9: an advance given to an employee, paid from a cash or bank ledger. */
export const AdvanceGive = z.object({
	amountINR: EnteredINR.positive().max(10_000_000),
	givenOn: IsoDate,
	ledgerId: Id,
	perMonthINR: EnteredINR.max(10_000_000),
	note: z.string().trim().max(200).default(''),
	/** Given in cash above the day's limit to one person: the answer (audit A-70). */
	cashOverLimit: CashOverLimitPick.nullable().optional(),
	/** The first open day the person accepted, when the day's own month is shut for the entry (the late-document rule). */
	bookOn: IsoDate.nullable().optional(),
	version: z.number().int().nonnegative(),
});
export type AdvanceGive = z.infer<typeof AdvanceGive>;

export const PayrollAdvance = z.object({
	id: Id,
	employeeId: Id,
	givenOn: IsoDate,
	amountPaise: z.number().int().positive(),
	ledgerId: Id,
	voucherId: Id,
	note: z.string(),
	/** It left as cash: counted with the person's cash of the day against the income-tax limit. */
	inCash: z.boolean().optional(),
	/** Audit A-70: the answer for an advance in cash above the day's limit; null within it. */
	cashOverLimit: CashOverLimit.nullable().optional(),
	/**
	 * The monthly recovery this advance set and the one before it, kept as they were on purpose: its undo puts the
	 * earlier one back. Missing on an advance given before it was kept.
	 */
	perMonth: z.object({ setINR: z.number().nonnegative(), beforeINR: z.number().nonnegative() }).optional(),
	/** Given by mistake and undone: its entry was turned round and nobody owes it. */
	undone: DocumentUndone.nullable().optional(),
	createdBy: Id.nullable(),
	createdAt: IsoDateTime,
});
export type PayrollAdvance = z.infer<typeof PayrollAdvance>;

export const AdvanceSchedule = z.object({
	employeeId: Id,
	name: z.string(),
	perMonthPaise: z.number().int(),
	leftPaise: z.number().int(),
	/** The part of what is left that is repaid in cash, never through a payroll. */
	inCashPaise: z.number().int(),
	/** The advances that stand. */
	given: z.array(PayrollAdvance),
	/** Those given by mistake and undone; nothing here counts them. */
	undone: z.array(PayrollAdvance),
	rows: z.array(
		z.object({
			month: YearMonth,
			givenPaise: z.number().int(),
			recoveredPaise: z.number().int(),
			leftPaise: z.number().int(),
			how: z.enum(['none', 'payroll', 'planned']),
		}),
	),
});
export type AdvanceSchedule = z.infer<typeof AdvanceSchedule>;

/* ------------------------------------------------------------------ brief 26 SR: revising pay */

/** SR2: the four ways in: a % of the CTC, an amount a month, a new CTC a year, or the heads typed. */
export const RevisionWay = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('percent'), pct: z.number().min(-90).max(500) }),
	z.object({ kind: z.literal('amount'), monthINR: z.number().min(-10_000_000).max(10_000_000) }),
	z.object({ kind: z.literal('ctc'), yearINR: EnteredINR.positive().max(1_000_000_000) }),
	z.object({ kind: z.literal('heads'), structure: SalaryStructureWrite }),
]);
export type RevisionWay = z.infer<typeof RevisionWay>;

/**
 * SR2: a revision asked for: the way in, the day it counts from, the structure it splits by (the person's own when
 * none), heads typed over after, whether the CTC stays locked while they are, why, and (for a decrease) the tick that
 * the person agreed in writing or was given notice.
 */
export const SalaryRevisionInput = z.object({
	way: RevisionWay,
	from: IsoDate,
	templateId: Id.nullable().default(null),
	/** Only the heads typed over (no defaults, so an untouched head is never read as typed at nothing). */
	typed: z
		.object({
			basic: Rupees.optional(),
			da: Rupees.optional(),
			hra: Rupees.optional(),
			special: Rupees.optional(),
			conveyance: Rupees.optional(),
			other: Rupees.optional(),
		})
		.default({}),
	lockCtc: z.boolean().default(true),
	reason: z.string().trim().min(3).max(300),
	agreed: z.boolean().default(false),
	/** XA: asked only when an extra day since `from` was paid from a day's pay; Accept refuses without it then. */
	arrearsOn: ArrearsOn.optional(),
});
export type SalaryRevisionInput = z.infer<typeof SalaryRevisionInput>;
export type SalaryRevisionInputValue = z.input<typeof SalaryRevisionInput>;

const SideINR = z.object({
	structure: SalaryStructureWrite,
	grossINR: z.number(),
	employerINR: z.number(),
	ctcMonthINR: z.number(),
	takeHomeINR: z.number(),
});

/**
 * XA: an extra working day since a rise's date, by day: its rules, what it paid, what a day of the new salary pays on
 * the same rules, and the difference (none for a fixed amount, which never follows the salary).
 */
export const ExtraDayArrears = z.object({
	month: YearMonth,
	day: IsoDate,
	reason: z.string(),
	pays: z.array(ExtraDayPay),
	paidINR: z.number(),
	nextINR: z.number(),
	differenceINR: z.number(),
});
export type ExtraDayArrears = z.infer<typeof ExtraDayArrears>;

/** SR2's breakup: now and new, each head's change, the arrears, and the checks (a blocking one stops Accept). */
export const SalaryRevisionPreview = z.object({
	now: SideINR,
	next: SideINR,
	lines: z.array(z.object({ head: SalaryHead, nowINR: z.number(), nextINR: z.number(), changeINR: z.number() })),
	changePct: z.number(),
	decrease: z.boolean(),
	arrears: z
		.object({
			inr: z.number(),
			months: z.array(z.string()),
			paidIn: z.string(),
			/** XA: extra days since the rise's date, and what topping them up would add; the choice is asked when > 0. */
			extraDays: z.array(ExtraDayArrears).default([]),
			extraINR: z.number().default(0),
		})
		.nullable(),
	checks: z.array(
		z.object({
			/**
			 * `not_after_last`: dated on or before the person's last revision (or joining), so it can't be saved.
			 * `cut_inside_month`, `rise_inside_month`: the day lies inside a month, which is paid whole on the new pay.
			 */
			code: z.enum([
				'not_after_last',
				'cut_inside_month',
				'rise_inside_month',
				'rest_below_zero',
				'below_minimum_wage',
				'decrease_needs_agreement',
				'wages_under_half',
			]),
			blocking: z.boolean(),
			inr: z.number().default(0),
		}),
	),
	/** A day inside a month: what the month is paid whole on the new pay, what its days would give, where else to start. */
	insideMonth: z
		.object({
			from: IsoDate,
			daysBefore: z.number().int().positive(),
			fullINR: z.number(),
			byDaysINR: z.number(),
			starts: z.array(IsoDate),
		})
		.nullable()
		.default(null),
});
export type SalaryRevisionPreview = z.infer<typeof SalaryRevisionPreview>;

/* ------------------------------------------------------------------ brief 26 SR3: increments, many at once */

const IncrementPct = z.number().min(-90).max(500);

const IncrementPlanFields = z.object({
	name: z.string().trim().min(2).max(80),
	kind: z.enum(['rating', 'percent', 'amount']),
	bands: z
		.array(z.object({ rating: z.string().trim().min(1).max(10), pct: IncrementPct }))
		.max(10)
		.refine((b) => new Set(b.map((x) => x.rating)).size === b.length, { message: 'increment_rating_twice' })
		.default([]),
	pct: IncrementPct.default(0),
	amountMonthINR: z.number().min(-10_000_000).max(10_000_000).default(0),
});

/** SR3: a plan for an increment cycle, saved by name and reused: by rating band, the same %, or the same amount. */
export const IncrementPlanWrite = IncrementPlanFields.extend({
	/** The `updatedAt` of the plan of this name as the page has it, null for a new name; an older one is refused. */
	expectedUpdatedAt: IsoDateTime.nullable(),
});
export type IncrementPlanWrite = z.infer<typeof IncrementPlanWrite>;
export type IncrementPlanWriteInput = z.input<typeof IncrementPlanWrite>;

export const IncrementPlan = IncrementPlanFields.extend({ id: Id, updatedAt: IsoDateTime });
export type IncrementPlan = z.infer<typeof IncrementPlan>;

/** SR3: the rows of a cycle, each a revision the same as SR2's, from one day and for one reason. */
export const IncrementRowsInput = z.object({
	from: IsoDate,
	reason: z.string().trim().min(3).max(300),
	/** XA-D2: one arrears choice for the cycle, kept on each row it was asked for. */
	arrearsOn: ArrearsOn.optional(),
	rows: z
		.array(
			z.object({
				employeeId: Id,
				way: RevisionWay,
				rating: z.string().trim().max(10).nullable().default(null),
				/** A person's own day, when the cycle's can't be theirs: they joined, or their pay changed, since. */
				from: IsoDate.optional(),
			}),
		)
		.min(1)
		.max(500),
});
export type IncrementRowsInput = z.infer<typeof IncrementRowsInput>;
export type IncrementRowsInputValue = z.input<typeof IncrementRowsInput>;

/** SR3: each row worked out: the CTC a year now and new, the change a month, and the checks. */
export const IncrementRowPreview = z.object({
	employeeId: Id,
	ctcYearNowINR: z.number(),
	ctcYearNewINR: z.number(),
	changeMonthINR: z.number(),
	changePct: z.number(),
	checks: SalaryRevisionPreview.shape.checks,
	/** XA: the row's arrears on the heads, and its extra days with what topping them up would add. */
	arrearsINR: z.number().default(0),
	extraDays: z.array(ExtraDayArrears).default([]),
	extraINR: z.number().default(0),
	/** XA: the payroll month its arrears go with ("2026-12"), named in the popup's note; empty with no arrears. */
	paidIn: z.string().default(''),
});
export type IncrementRowPreview = z.infer<typeof IncrementRowPreview>;

/** Why a month's difference is paid by hand: no next pay after leaving, or a pay change since that a raise can't pass. */
export const WageByHand = z.object({
	why: z.enum(['left', 'changed']),
	/** The day they left, or the day their present pay starts. */
	on: IsoDate,
	months: z.array(YearMonth),
	inr: z.number(),
});
export type WageByHand = z.infer<typeof WageByHand>;

/**
 * One person below a notice's least pay: basic and DA now and the least, the raise that reaches it (for Increments), what
 * the months already paid owe with the next pay, and what only a payment by hand can settle.
 */
export const WageNoticePerson = z.object({
	employeeId: Id,
	name: z.string(),
	place: z.string(),
	skillLevel: SkillLevel,
	nowINR: z.number(),
	leastINR: z.number(),
	raise: z
		.object({
			from: IsoDate,
			structure: SalaryStructureWrite,
			pct: z.number(),
			moreINR: z.number(),
			months: z.array(YearMonth),
			owedINR: z.number(),
		})
		.nullable(),
	byHand: WageByHand.nullable(),
});
export type WageNoticePerson = z.infer<typeof WageNoticePerson>;

/** A notice against the pay as it stands, before it is saved and after. Saving one raises nobody. */
export const WageNoticeView = z.object({
	id: Id,
	stateCode: z.string(),
	dated: IsoDate,
	number: z.string(),
	from: IsoDate,
	/** The month whose pay the difference goes with; null when no month since the notice's day is paid. */
	paidIn: YearMonth.nullable(),
	months: z.array(YearMonth),
	owedINR: z.number(),
	byHandINR: z.number(),
	people: z.array(WageNoticePerson),
	/** People of the State with no skill level on their form: nothing to compare. */
	unrated: z.array(z.string()),
	/** The number of the notice this one takes the place of; null when the State has none from that day. */
	replaces: z.string().nullable(),
});
export type WageNoticeView = z.infer<typeof WageNoticeView>;

/** SR3: what Accept did with each row: saved, or the refusal. */
export const IncrementRowResult = z.object({ employeeId: Id, ok: z.boolean(), problem: z.string().nullable() });
export type IncrementRowResult = z.infer<typeof IncrementRowResult>;

/** Brief 26 PN3: a correction to a month's penalties: add one, change one's days, or cancel one; always with a reason. */
const CorrectionReason = z.string().trim().min(3).max(300);
export const PenaltyCorrectionWrite = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('add'),
		leaveKey: z.string().trim().min(1).max(6).nullable(),
		days: PenaltyDays,
		reason: CorrectionReason,
	}),
	z.object({
		kind: z.literal('reduce'),
		penaltyId: z.string().min(1).max(40),
		days: z.number().min(0).max(31).multipleOf(0.5),
		reason: CorrectionReason,
	}),
	z.object({ kind: z.literal('cancel'), penaltyId: z.string().min(1).max(40), reason: CorrectionReason }),
]);
export type PenaltyCorrectionWrite = z.infer<typeof PenaltyCorrectionWrite>;

export const PenaltyCorrection = z.object({
	id: z.string(),
	change: PenaltyCorrectionWrite,
	askedBy: Id,
	askedAt: IsoDateTime,
	/** Applied at once by someone who may change days; otherwise waiting for approval (PN-D2). */
	status: z.enum(['applied', 'waiting', 'turned_down']),
	decidedBy: Id.nullable().default(null),
	decidedAt: IsoDateTime.nullable().default(null),
});
export type PenaltyCorrection = z.infer<typeof PenaltyCorrection>;

/** PN3: one person's month of corrections, and what the lock took for penalties (leave by type, days without pay). */
export const PenaltyMonth = z.object({
	id: z.string(),
	employeeId: Id,
	month: YearMonth,
	locationId: Id,
	corrections: z.array(PenaltyCorrection).max(100).default([]),
	taken: z
		// A lock that took no leave keeps an empty record; rows saved before it was kept read as empty (payfix bug 1).
		.object({ leaveByType: z.record(z.string(), z.number()).default({}), withoutPay: z.number().nonnegative() })
		.nullable()
		.default(null),
	/** Brief 26 N6: compensatory days off earned on extra working days, by leave type, kept at the lock. */
	credited: z.record(z.string(), z.number()).default({}),
	version: z.number().int().nonnegative().default(0),
});
export type PenaltyMonth = z.infer<typeof PenaltyMonth>;

/** AT2, N5, PN3: a store's month, read as the grid, the calendar's marks or the penalties. */
export const AttendanceMonthQuery = z.object({ month: YearMonth, locationId: z.string().min(1) });
export type AttendanceMonthQuery = z.infer<typeof AttendanceMonthQuery>;

/** AT3: one person's day, to change, approve or turn down. */
export const AttendanceDayParams = z.object({ employeeId: z.string().min(1), day: IsoDate });
export type AttendanceDayParams = z.infer<typeof AttendanceDayParams>;

/** N6–N8: a day on a location's calendar, to unmark or to mark everyone on. */
export const AttendanceCalendarDayParams = z.object({ locationId: z.string().min(1), day: IsoDate });
export type AttendanceCalendarDayParams = z.infer<typeof AttendanceCalendarDayParams>;

/** PN3: one person's month of penalties, to correct. */
export const AttendancePenaltyParams = z.object({ employeeId: z.string().min(1), month: YearMonth });
export type AttendancePenaltyParams = z.infer<typeof AttendancePenaltyParams>;

/** PN3: a waiting penalty correction, to approve or turn down. */
export const AttendancePenaltyDecisionParams = AttendancePenaltyParams.extend({
	correctionId: z.string().min(1).max(60),
});
export type AttendancePenaltyDecisionParams = z.infer<typeof AttendancePenaltyDecisionParams>;

/** PN3: the Penalties tab: each person at the store with what the rules gave, the corrections, and what is taken. */
export const PenaltyFired = z.object({
	id: z.string(),
	ruleName: z.string(),
	on: IsoDate,
	days: z.array(IsoDate),
	action: PenaltyAction,
});
export const PenaltyMonthView = z.object({
	month: YearMonth,
	locationId: Id,
	lockedAt: IsoDateTime.nullable(),
	/** The last month a penalty may be added to by hand (date rules). */
	addUntil: YearMonth.nullable(),
	leaveTypes: z.array(z.object({ key: z.string(), name: z.string() })),
	people: z.array(
		z.object({
			employeeId: Id,
			name: z.string(),
			/** The reader's own row: a correction to it waits for somebody else. */
			own: z.boolean().optional(),
			setName: z.string().nullable(),
			fired: z.array(PenaltyFired),
			corrections: z.array(PenaltyCorrection),
			taken: z.object({ leaveByType: z.record(z.string(), z.number()), withoutPay: z.number() }),
		}),
	),
});
export type PenaltyMonthView = z.infer<typeof PenaltyMonthView>;

/**
 * Brief 26 N6: one pay rule of an extra working day: what it pays (or a compensatory day off of a leave type) and to
 * whom: everyone at the location, only some, or everyone except some.
 */
export const ExtraDayRule = z.object({
	pay: z.union([
		ExtraDayPay,
		z.object({
			kind: z.literal('comp_off'),
			leaveKey: z.string().trim().min(1).max(6),
			days: z.number().min(0.5).max(3).multipleOf(0.5),
		}),
	]),
	who: z.enum(['all', 'only', 'except']),
	employeeIds: z.array(Id).max(500).default([]),
});
export type ExtraDayRule = z.infer<typeof ExtraDayRule>;

/** N6, N7: a day marked on a location's calendar: an extra working day with its pay rules, or closed by the company. */
export const CalendarDayWrite = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('extra'),
		locationId: Id,
		reason: z.string().trim().min(3).max(120),
		rules: z.array(ExtraDayRule).min(1).max(10),
	}),
	z.object({
		kind: z.literal('closed'),
		/** One location, several or all of them. */
		locationIds: z.array(Id).min(1).max(200),
		reason: z.string().trim().min(3).max(120),
		paid: z.boolean().default(true),
	}),
]);
export type CalendarDayWrite = z.infer<typeof CalendarDayWrite>;

export const CalendarDay = z.object({
	id: z.string(),
	locationId: Id,
	day: IsoDate,
	kind: z.enum(['extra', 'closed']),
	reason: z.string(),
	paid: z.boolean().default(true),
	rules: z.array(ExtraDayRule).default([]),
	by: Id.nullable().default(null),
	at: IsoDateTime,
	version: z.number().int().nonnegative().default(0),
});
export type CalendarDay = z.infer<typeof CalendarDay>;

/** N8: one click for a day nobody (or someone) marked: everyone not yet marked that day gets this status. */
export const MarkEveryone = z.object({
	status: z.enum(['present', 'absent']),
	reason: z.string().trim().min(3).max(300),
});
export type MarkEveryone = z.infer<typeof MarkEveryone>;
