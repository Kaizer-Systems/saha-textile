import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import {
	Attendance,
	AttendanceDay,
	CalendarDay,
	Employee,
	IssuedDocument,
	PayrollAdvance,
	PayrollRulesVersion,
	PenaltyMonth,
	PayrollRun,
	IncrementPlan,
	SalaryTemplate,
	WageNotice,
} from '@saha-textile/contracts';
import type { SealedNumber } from '@saha-textile/contracts';
import type {
	AttendanceDayRepository,
	AttendanceRepository,
	CalendarDayRepository,
	EmployeeRepository,
	IssuedDocumentRepository,
	PayrollAdvanceRepository,
	PayrollRulesRepository,
	PenaltyMonthRepository,
	PayrollRunRepository,
	IncrementPlanRepository,
	SalaryTemplateRepository,
	StatutoryFilingRecord,
	StatutoryFilingRepository,
	StatutoryPaymentRecord,
	TransactionContext,
	WageNoticeRepository,
} from '@saha-textile/core-domain';

import {
	AttendanceDayModel,
	CalendarDayModel,
	EmployeeModel,
	IssuedDocumentModel,
	PayrollAdvanceModel,
	PayrollAttendanceModel,
	PayrollRulesModel,
	PayrollRunModel,
	PenaltyMonthModel,
	IncrementPlanModel,
	SalaryTemplateModel,
	StatutoryFilingModel,
	StatutoryPaymentModel,
	WageNoticeModel,
} from '../models/bank.model';
import type { AggregateDoc } from '../models/purchasing.model';
import { sessionFrom } from '../transaction-manager';

type Sealed = { iv: string; tag: string; data: string };

const seal = (key: Buffer, text: string): Sealed => {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', key, iv);
	const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
	return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
};

const open = (key: Buffer, sealed: Sealed): string | null => {
	try {
		const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
		decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
		return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
	} catch {
		return null;
	}
};

const duplicate = (code: string) => (error: { code?: number }) => {
	throw error.code === 11000 ? new Error(code, { cause: error }) : error;
};

/**
 * Employees in MongoDB (`employees`). Aadhaar and the bank account are sealed with `PAYROLL_PII_KEY` (AES-256-GCM, a
 * fresh IV per write, decision D29); without the key they can't be saved, and read back empty. A save never replaces
 * a stored number its key cannot open with that empty value.
 */
export class MongoEmployeeRepository implements EmployeeRepository {
	private readonly key: Buffer | null;

	constructor(key?: Uint8Array | null) {
		if (key && key.length !== 32) throw new Error('PAYROLL_PII_KEY must be 32 bytes');
		this.key = key ? Buffer.from(key) : null;
	}

	private toDoc(employee: Employee) {
		const { id, aadhaar, bankAccount, unreadable: _said, ...rest } = employee;
		if ((aadhaar || bankAccount) && !this.key) throw new Error('payroll_pii_key_missing');
		const key = this.key as Buffer;
		return {
			_id: id,
			...rest,
			aadhaarSealed: aadhaar ? seal(key, aadhaar) : null,
			bankSealed: bankAccount ? seal(key, bankAccount) : null,
		};
	}

	private fromDoc(doc: AggregateDoc): Employee {
		const { _id, aadhaarSealed, bankSealed, ...rest } = doc as AggregateDoc & {
			aadhaarSealed?: Sealed | null;
			bankSealed?: Sealed | null;
		};
		const read = (sealed: Sealed | null | undefined) => (sealed && this.key ? (open(this.key, sealed) ?? '') : '');
		const personal = { aadhaar: read(aadhaarSealed), bankAccount: read(bankSealed) };
		return Employee.parse({ ...rest, id: _id, ...personal, ...this.unreadable({ aadhaarSealed, bankSealed }) });
	}

	async list(): Promise<Employee[]> {
		const docs = await EmployeeModel.find({}).sort({ name: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map((doc) => this.fromDoc(doc));
	}

	async get(id: string, context?: TransactionContext): Promise<Employee | null> {
		const doc = await EmployeeModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? this.fromDoc(doc) : null;
	}

	/**
	 * The login is already linked to another employee: the unique key on the login refused the write (`once-per.ts`),
	 * which is how two saves at the same moment end with one link.
	 */
	private static loginTaken(error: unknown): never {
		const refused = error as { code?: number; keyPattern?: Record<string, unknown> };
		if (refused.code === 11000 && refused.keyPattern && 'userId' in refused.keyPattern)
			throw new Error('employee_login_taken', { cause: error });
		throw error;
	}

	async insert(employee: Employee, context?: TransactionContext): Promise<void> {
		await EmployeeModel.create([this.toDoc(employee)], { session: sessionFrom(context) }).catch(
			MongoEmployeeRepository.loginTaken,
		);
	}

	/**
	 * Which stored numbers this key does not open (there is no key, or they were sealed with another), as the employee
	 * says it: they read back empty. Nothing when each one opens.
	 */
	private unreadable(stored: {
		aadhaarSealed?: Sealed | null | undefined;
		bankSealed?: Sealed | null | undefined;
	}): Pick<Employee, 'unreadable'> {
		const shut = (sealed: Sealed | null | undefined) => !!sealed && (!this.key || open(this.key, sealed) === null);
		const numbers: SealedNumber[] = [
			...(shut(stored.aadhaarSealed) ? (['aadhaar'] as const) : []),
			...(shut(stored.bankSealed) ? (['bankAccount'] as const) : []),
		];
		return numbers.length ? { unreadable: numbers } : {};
	}

	/**
	 * Saves over the version read. A number this key does not open read back empty without anyone emptying it, so it
	 * stays as it is stored and opens again with its own key; one that opens and comes back empty was cleared by a person.
	 */
	async save(employee: Employee, expectedVersion: number, context?: TransactionContext): Promise<Employee> {
		const { _id, aadhaarSealed, bankSealed, ...rest } = this.toDoc(employee);
		const session = sessionFrom(context) ?? null;
		// Read at the version saved over: a number sealed since then moved the version, and the write below is refused.
		const stored = await EmployeeModel.findOne(
			{ _id, version: expectedVersion },
			{ aadhaarSealed: 1, bankSealed: 1 },
		)
			.session(session)
			.lean<{ aadhaarSealed?: Sealed | null; bankSealed?: Sealed | null }>()
			.exec();
		const kept = this.unreadable({
			aadhaarSealed: aadhaarSealed ? null : stored?.aadhaarSealed,
			bankSealed: bankSealed ? null : stored?.bankSealed,
		});
		const result = await EmployeeModel.updateOne(
			{ _id, version: expectedVersion },
			{
				$set: {
					...rest,
					...(kept.unreadable?.includes('aadhaar') ? {} : { aadhaarSealed }),
					...(kept.unreadable?.includes('bankAccount') ? {} : { bankSealed }),
					version: expectedVersion + 1,
				},
			},
		)
			.session(session)
			.exec()
			.catch(MongoEmployeeRepository.loginTaken);
		if (!result.matchedCount) throw new Error('employee_changed');
		const { unreadable: _said, ...saved } = employee;
		return { ...saved, ...kept, version: expectedVersion + 1 };
	}
}

/** A month's attendance in MongoDB (`payrollAttendance`, one document per month). */
/** Brief 26 AT: attendance day by day. */
export class MongoAttendanceDayRepository implements AttendanceDayRepository {
	private static read(doc: AggregateDoc): AttendanceDay {
		const { _id, ...rest } = doc;
		return AttendanceDay.parse({ ...rest, id: _id });
	}

	async get(employeeId: string, day: string): Promise<AttendanceDay | null> {
		const doc = await AttendanceDayModel.findById(`${employeeId}_${day}`)
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? MongoAttendanceDayRepository.read(doc) : null;
	}

	async month(
		month: string,
		filter: { employeeIds?: readonly string[]; locationId?: string },
	): Promise<AttendanceDay[]> {
		const query: Record<string, unknown> = { day: { $gte: `${month}-01`, $lte: `${month}-31` } };
		if (filter.employeeIds) query['employeeId'] = { $in: [...filter.employeeIds] };
		if (filter.locationId) query['locationId'] = filter.locationId;
		const docs = await AttendanceDayModel.find(query)
			.sort({ day: 1 })
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((d) => MongoAttendanceDayRepository.read(d));
	}

	async pending(locationIds: readonly string[] | null): Promise<AttendanceDay[]> {
		const query: Record<string, unknown> = { pending: { $ne: null } };
		if (locationIds) query['locationId'] = { $in: [...locationIds] };
		const docs = await AttendanceDayModel.find(query)
			.sort({ day: 1 })
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((d) => MongoAttendanceDayRepository.read(d));
	}

	async range(employeeId: string, from: string, to: string): Promise<AttendanceDay[]> {
		const docs = await AttendanceDayModel.find({ employeeId, day: { $gte: from, $lte: to } })
			.sort({ day: 1 })
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((d) => MongoAttendanceDayRepository.read(d));
	}

	async save(
		day: AttendanceDay,
		expectedVersion: number | null,
		context?: TransactionContext,
	): Promise<AttendanceDay> {
		const { id, ...rest } = day;
		const session = sessionFrom(context) ?? null;
		if (expectedVersion === null) {
			await AttendanceDayModel.create([{ _id: id, ...rest, version: 0 }], { session }).catch(
				duplicate('attendance_day_changed'),
			);
			return { ...day, version: 0 };
		}
		const result = await AttendanceDayModel.updateOne(
			{ _id: id, version: expectedVersion },
			{ $set: { ...rest, version: expectedVersion + 1 } },
		)
			.session(session)
			.exec();
		if (!result.matchedCount) throw new Error('attendance_day_changed');
		return { ...day, version: expectedVersion + 1 };
	}
}

/** Brief 26 PN3: one person's month of penalty corrections, `<employeeId>_<month>`. */
export class MongoPenaltyMonthRepository implements PenaltyMonthRepository {
	private static read(doc: AggregateDoc): PenaltyMonth {
		const { _id, ...rest } = doc;
		return PenaltyMonth.parse({ ...rest, id: _id });
	}

	private static async find(query: Record<string, unknown>): Promise<PenaltyMonth[]> {
		const docs = await PenaltyMonthModel.find(query)
			.sort({ month: 1, employeeId: 1 })
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((d) => MongoPenaltyMonthRepository.read(d));
	}

	async get(employeeId: string, month: string): Promise<PenaltyMonth | null> {
		const doc = await PenaltyMonthModel.findById(`${employeeId}_${month}`)
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? MongoPenaltyMonthRepository.read(doc) : null;
	}

	month(month: string, employeeIds?: readonly string[]): Promise<PenaltyMonth[]> {
		return MongoPenaltyMonthRepository.find(
			employeeIds ? { month, employeeId: { $in: [...employeeIds] } } : { month },
		);
	}

	waiting(locationIds: readonly string[] | null): Promise<PenaltyMonth[]> {
		const query: Record<string, unknown> = { 'corrections.status': 'waiting' };
		if (locationIds) query['locationId'] = { $in: [...locationIds] };
		return MongoPenaltyMonthRepository.find(query);
	}

	range(employeeId: string, fromMonth: string, toMonth: string): Promise<PenaltyMonth[]> {
		return MongoPenaltyMonthRepository.find({ employeeId, month: { $gte: fromMonth, $lte: toMonth } });
	}

	async save(
		record: PenaltyMonth,
		expectedVersion: number | null,
		context?: TransactionContext,
	): Promise<PenaltyMonth> {
		const { id, ...rest } = record;
		const session = sessionFrom(context) ?? null;
		if (expectedVersion === null) {
			await PenaltyMonthModel.create([{ _id: id, ...rest, version: 0 }], { session }).catch(
				duplicate('penalty_month_changed'),
			);
			return { ...record, version: 0 };
		}
		const result = await PenaltyMonthModel.updateOne(
			{ _id: id, version: expectedVersion },
			{ $set: { ...rest, version: expectedVersion + 1 } },
		)
			.session(session)
			.exec();
		if (!result.matchedCount) throw new Error('penalty_month_changed');
		return { ...record, version: expectedVersion + 1 };
	}
}

/** Brief 26 N6, N7: days marked on a location's calendar, `<locationId>_<day>`. */
export class MongoCalendarDayRepository implements CalendarDayRepository {
	private static read(doc: AggregateDoc): CalendarDay {
		const { _id, ...rest } = doc;
		return CalendarDay.parse({ ...rest, id: _id });
	}

	async month(month: string, locationIds?: readonly string[] | null): Promise<CalendarDay[]> {
		const query: Record<string, unknown> = { day: { $gte: `${month}-01`, $lte: `${month}-31` } };
		if (locationIds) query['locationId'] = { $in: [...locationIds] };
		const docs = await CalendarDayModel.find(query)
			.sort({ day: 1, locationId: 1 })
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((d) => MongoCalendarDayRepository.read(d));
	}

	async get(locationId: string, day: string): Promise<CalendarDay | null> {
		const doc = await CalendarDayModel.findById(`${locationId}_${day}`)
			.session(sessionFrom() ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? MongoCalendarDayRepository.read(doc) : null;
	}

	async save(day: CalendarDay, expectedVersion: number | null, context?: TransactionContext): Promise<CalendarDay> {
		const { id, ...rest } = day;
		const session = sessionFrom(context) ?? null;
		if (expectedVersion === null) {
			await CalendarDayModel.create([{ _id: id, ...rest, version: 0 }], { session }).catch(
				duplicate('calendar_day_changed'),
			);
			return { ...day, version: 0 };
		}
		const result = await CalendarDayModel.updateOne(
			{ _id: id, version: expectedVersion },
			{ $set: { ...rest, version: expectedVersion + 1 } },
		)
			.session(session)
			.exec();
		if (!result.matchedCount) throw new Error('calendar_day_changed');
		return { ...day, version: expectedVersion + 1 };
	}

	async remove(locationId: string, day: string, context?: TransactionContext): Promise<void> {
		await CalendarDayModel.deleteOne({ _id: `${locationId}_${day}` }, { session: sessionFrom(context) }).exec();
	}
}

/** Brief 26 N12: documents as issued, by person, newest first. */
export class MongoIssuedDocumentRepository implements IssuedDocumentRepository {
	async listFor(employeeId: string): Promise<IssuedDocument[]> {
		const docs = await IssuedDocumentModel.find({ employeeId })
			.sort({ issuedAt: -1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(({ _id, ...rest }) => IssuedDocument.parse({ ...rest, id: _id }));
	}

	async save(document: IssuedDocument, context?: TransactionContext): Promise<IssuedDocument> {
		const { id, ...rest } = document;
		await IssuedDocumentModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) });
		return document;
	}
}

export class MongoAttendanceRepository implements AttendanceRepository {
	async get(month: string, context?: TransactionContext): Promise<Attendance | null> {
		const doc = await PayrollAttendanceModel.findById(month)
			.session((context && sessionFrom(context)) ?? null)
			.lean<AggregateDoc>()
			.exec();
		if (!doc) return null;
		const { _id, ...rest } = doc;
		return Attendance.parse({ ...rest, month: _id });
	}

	async lockedMonths(): Promise<string[]> {
		const locked = await PayrollAttendanceModel.find({ lockedAt: { $ne: null } }, { _id: 1 })
			.sort({ _id: 1 })
			.lean<{ _id: string }[]>()
			.exec();
		return locked.map((doc) => doc._id);
	}

	async save(
		attendance: Attendance,
		expectedVersion: number | null,
		context?: TransactionContext,
	): Promise<Attendance> {
		const { month, ...rest } = attendance;
		const session = sessionFrom(context) ?? null;
		if (expectedVersion === null) {
			await PayrollAttendanceModel.create([{ _id: month, ...rest, version: 0 }], { session }).catch(
				(error: { code?: number }) => {
					throw error.code === 11000 ? new Error('attendance_changed', { cause: error }) : error;
				},
			);
			return { ...attendance, version: 0 };
		}
		const result = await PayrollAttendanceModel.updateOne(
			{ _id: month, version: expectedVersion },
			{ $set: { ...rest, version: expectedVersion + 1 } },
		)
			.session(session)
			.exec();
		if (!result.matchedCount) throw new Error('attendance_changed');
		return { ...attendance, version: expectedVersion + 1 };
	}
}

/** Payroll runs in MongoDB (`payrollRuns`, one per month). */
export class MongoPayrollRunRepository implements PayrollRunRepository {
	async list(context?: TransactionContext): Promise<PayrollRun[]> {
		const docs = await PayrollRunModel.find({})
			.sort({ month: -1 })
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map((doc) => {
			const { _id, ...rest } = doc;
			return PayrollRun.parse({ ...rest, id: _id });
		});
	}

	async months(): Promise<string[]> {
		return (await PayrollRunModel.distinct('month').exec()).map(String);
	}

	async get(month: string, context?: TransactionContext): Promise<PayrollRun | null> {
		const doc = await PayrollRunModel.findOne({ month })
			.session((context && sessionFrom(context)) ?? null)
			.lean<AggregateDoc>()
			.exec();
		if (!doc) return null;
		const { _id, ...rest } = doc;
		return PayrollRun.parse({ ...rest, id: _id });
	}

	async save(run: PayrollRun, expectedVersion: number | null, context?: TransactionContext): Promise<PayrollRun> {
		const { id, ...rest } = run;
		const session = sessionFrom(context) ?? null;
		if (expectedVersion === null) {
			await PayrollRunModel.create([{ _id: id, ...rest, version: 0 }], { session }).catch(
				(error: { code?: number }) => {
					throw error.code === 11000 ? new Error('payroll_run_changed', { cause: error }) : error;
				},
			);
			return { ...run, version: 0 };
		}
		const result = await PayrollRunModel.updateOne(
			{ _id: id, version: expectedVersion },
			{ $set: { ...rest, version: expectedVersion + 1 } },
		)
			.session(session)
			.exec();
		if (!result.matchedCount) throw new Error('payroll_run_changed');
		return { ...run, version: expectedVersion + 1 };
	}
}

/** Payroll rule versions in MongoDB (`payrollRules`, keyed by the day each starts). */
export class MongoPayrollRulesRepository implements PayrollRulesRepository {
	async list(): Promise<PayrollRulesVersion[]> {
		const docs = await PayrollRulesModel.find({}).sort({ from: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(({ _id, ...rest }) => PayrollRulesVersion.parse({ ...rest, id: _id }));
	}

	async insert(version: PayrollRulesVersion, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = version;
		await PayrollRulesModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) }).catch(
			duplicate('payroll_rules_from_taken'),
		);
	}
}

/** The States' minimum-wage notices in MongoDB (`wageNotices`, keyed by the State and the day each starts). */
export class MongoWageNoticeRepository implements WageNoticeRepository {
	async list(): Promise<WageNotice[]> {
		const docs = await WageNoticeModel.find({}).sort({ from: 1, _id: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(({ _id, ...rest }) => WageNotice.parse({ ...rest, id: _id }));
	}

	async get(id: string): Promise<WageNotice | null> {
		const doc = await WageNoticeModel.findById(id).lean<AggregateDoc>().exec();
		if (!doc) return null;
		const { _id, ...rest } = doc;
		return WageNotice.parse({ ...rest, id: _id });
	}

	async save(notice: WageNotice, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = notice;
		await WageNoticeModel.updateOne(
			{ _id: id },
			{ $set: rest },
			{ upsert: true, session: sessionFrom(context) },
		).exec();
	}
}

/** Salary structure templates in MongoDB (`salaryTemplates`). */
export class MongoSalaryTemplateRepository implements SalaryTemplateRepository {
	async list(): Promise<SalaryTemplate[]> {
		const docs = await SalaryTemplateModel.find({}).sort({ name: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(({ _id, ...rest }) => SalaryTemplate.parse({ ...rest, id: _id }));
	}

	async get(id: string, context?: TransactionContext): Promise<SalaryTemplate | null> {
		const doc = await SalaryTemplateModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		if (!doc) return null;
		const { _id, ...rest } = doc;
		return SalaryTemplate.parse({ ...rest, id: _id });
	}

	async insert(template: SalaryTemplate, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = template;
		await SalaryTemplateModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) });
	}

	async save(
		template: SalaryTemplate,
		expectedVersion: number,
		context?: TransactionContext,
	): Promise<SalaryTemplate> {
		const { id, ...rest } = template;
		const result = await SalaryTemplateModel.updateOne(
			{ _id: id, version: expectedVersion },
			{ $set: { ...rest, version: expectedVersion + 1 } },
			{ session: sessionFrom(context) },
		).exec();
		if (!result.matchedCount) throw new Error('salary_template_changed');
		return { ...template, version: expectedVersion + 1 };
	}
}

/** Brief 26 SR3: increment plans in MongoDB (`incrementPlans`), by name. */
export class MongoIncrementPlanRepository implements IncrementPlanRepository {
	async list(): Promise<IncrementPlan[]> {
		const docs = await IncrementPlanModel.find({}).sort({ name: 1 }).lean<AggregateDoc[]>().exec();
		return docs.map(({ _id, ...rest }) => IncrementPlan.parse({ ...rest, id: _id }));
	}

	async get(id: string, context?: TransactionContext): Promise<IncrementPlan | null> {
		const doc = await IncrementPlanModel.findById(id)
			.session(sessionFrom(context) ?? null)
			.lean<AggregateDoc>()
			.exec();
		return doc ? IncrementPlan.parse({ ...doc, id }) : null;
	}

	async save(plan: IncrementPlan, context?: TransactionContext): Promise<IncrementPlan> {
		const { id, ...rest } = plan;
		const session = sessionFrom(context);
		await IncrementPlanModel.updateOne({ _id: id }, { $set: rest }, { upsert: true, session }).exec();
		return plan;
	}

	async delete(id: string): Promise<void> {
		await IncrementPlanModel.deleteOne({ _id: id }).exec();
	}
}

/** Statutory returns marked filed in MongoDB (`statutoryFilings`, keyed `<kind>:<period>`). */
export class MongoStatutoryFilingRepository implements StatutoryFilingRepository {
	async list(): Promise<StatutoryFilingRecord[]> {
		return StatutoryFilingModel.find({}, { _id: 0 }).sort({ period: -1 }).lean<StatutoryFilingRecord[]>().exec();
	}

	async insert(filing: StatutoryFilingRecord, context?: TransactionContext): Promise<void> {
		// One filing per return: professional tax and the welfare fund once per State (brief 25 ST2).
		const id = filing.stateCode
			? `${filing.kind}:${filing.period}:${filing.stateCode}`
			: `${filing.kind}:${filing.period}`;
		await StatutoryFilingModel.create([{ _id: id, ...filing }], { session: sessionFrom(context) ?? null }).catch(
			duplicate('statutory_already_filed'),
		);
	}

	async payments(): Promise<StatutoryPaymentRecord[]> {
		// NB-01: a payment that was undone is kept, and pays nothing.
		return StatutoryPaymentModel.find({ undone: { $exists: false } }, { _id: 0 })
			.sort({ period: -1 })
			.lean<StatutoryPaymentRecord[]>()
			.exec();
	}

	async undoPayment(
		payment: Pick<StatutoryPaymentRecord, 'kind' | 'period' | 'stateCode' | 'reference' | 'paidAt'>,
		undone: NonNullable<StatutoryPaymentRecord['undone']>,
		context?: TransactionContext,
	): Promise<boolean> {
		const session = sessionFrom(context);
		const id = [payment.kind, payment.period, payment.stateCode, payment.reference].filter(Boolean).join(':');
		// The claim: the standing payment is taken out by its id; of two undos at once only one finds it.
		const taken = await StatutoryPaymentModel.findOneAndDelete({ _id: id, undone: { $exists: false } }, { session })
			.lean<AggregateDoc>()
			.exec();
		if (!taken) return false;
		const { _id, ...kept } = taken;
		await StatutoryPaymentModel.create([{ ...kept, _id: `${String(_id)}:undone:${undone.at}`, undone }], {
			session: session ?? null,
		});
		// The filing this payment made by being recorded (paying is filing) goes back with it; one marked filed by
		// hand before the payment stays.
		const filing = payment.stateCode
			? `${payment.kind}:${payment.period}:${payment.stateCode}`
			: `${payment.kind}:${payment.period}`;
		await StatutoryFilingModel.deleteOne(
			{ _id: filing, reference: payment.reference, filedAt: payment.paidAt },
			{ session },
		).exec();
		return true;
	}

	async insertPayment(payment: StatutoryPaymentRecord, context?: TransactionContext): Promise<void> {
		// F-19: several challans may pay one return; each challan once, keyed by its return and its reference.
		const id = [payment.kind, payment.period, payment.stateCode, payment.reference].filter(Boolean).join(':');
		await StatutoryPaymentModel.create([{ _id: id, ...payment }], { session: sessionFrom(context) ?? null }).catch(
			duplicate('statutory_already_paid'),
		);
	}
}

/** Advances given to employees in MongoDB (`payrollAdvances`). */
export class MongoPayrollAdvanceRepository implements PayrollAdvanceRepository {
	async list(employeeId?: string): Promise<PayrollAdvance[]> {
		const docs = await PayrollAdvanceModel.find(employeeId ? { employeeId } : {})
			.sort({ givenOn: 1 })
			.lean<AggregateDoc[]>()
			.exec();
		return docs.map(({ _id, ...rest }) => PayrollAdvance.parse({ ...rest, id: _id }));
	}

	async onVoucher(voucherId: string): Promise<PayrollAdvance | null> {
		const doc = await PayrollAdvanceModel.findOne({ voucherId }).lean<AggregateDoc>().exec();
		if (!doc) return null;
		const { _id, ...rest } = doc;
		return PayrollAdvance.parse({ ...rest, id: _id });
	}

	async insert(advance: PayrollAdvance, context?: TransactionContext): Promise<void> {
		const { id, ...rest } = advance;
		await PayrollAdvanceModel.create([{ _id: id, ...rest }], { session: sessionFrom(context) ?? null });
	}

	async markUndone(
		id: string,
		undone: NonNullable<PayrollAdvance['undone']>,
		context?: TransactionContext,
	): Promise<boolean> {
		const { modifiedCount } = await PayrollAdvanceModel.updateOne(
			{ _id: id, undone: null },
			{ $set: { undone } },
			{ session: sessionFrom(context) },
		).exec();
		return modifiedCount === 1;
	}
}
