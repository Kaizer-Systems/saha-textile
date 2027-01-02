import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	Get,
	Header,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
	Param,
	Post,
	Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	IsoDate,
	SalaryRevisionInput,
	AuditLog,
	type Employee,
	type IssuedDocument,
	type PayrollRun,
	type SalaryRevisionPreview,
	type SalaryVersion,
} from '@saha-textile/contracts';
import {
	arrears,
	breakup,
	extraDayTopUps,
	toppedUpBy,
	codeWages,
	gratuityProvision,
	minimumWageShortfall,
	monthPay,
	payInsideMonth,
	ptPersonOf,
	revisedCtc,
	statePt,
	stateRulesFor,
	structureFromCtc,
	structureTotal,
	typedOver,
	type AdminUserRepository,
	type AttendanceRepository,
	type AuditLogRepository,
	type CompanyRepository,
	type CtcComponent,
	type CtcSplit,
	type EmployeeRepository,
	type ExtraDayTopUp,
	type IssuedDocumentRepository,
	type EmployerCost,
	type LocationRepository,
	type PayrollRunRepository,
	type RevisionWay,
	type SalaryStructure,
	type SalaryTemplateRepository,
	type TransactionContext,
	type TransactionManagerPort,
	type WageHead,
	monthPlus,
} from '@saha-textile/core-domain';
import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { addingEachOnce, addingOnce } from '../common/once/adding-once';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { payFromFacts } from '../date-rules/records-people';
import {
	ADMIN_USER_REPOSITORY,
	ATTENDANCE_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	SALARY_TEMPLATE_REPOSITORY,
	ISSUED_DOCUMENT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { revisionLetterData } from '../documents/revision-letter';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { PayrollRulesService } from './payroll-rules.service';
import { switchedOffSchemes } from './switched-off';
import { NotPlaceBound } from '../locations/place.decorator';

const paise = (inr: number) => Math.round(inr * 100);
const inr = (p: number) => p / 100;
const HEADS: readonly WageHead[] = ['basic', 'da', 'hra', 'conveyance', 'special', 'other'];
export const paiseOf = (s: Employee['structure']): SalaryStructure => ({
	basic: paise(s.basic),
	da: paise(s.da),
	hra: paise(s.hra),
	special: paise(s.special),
	conveyance: paise(s.conveyance),
	other: paise(s.other),
});
export const rupeesOf = (s: SalaryStructure): Employee['structure'] => ({
	basic: inr(s.basic),
	da: inr(s.da),
	hra: inr(s.hra),
	special: inr(s.special),
	conveyance: inr(s.conveyance),
	other: inr(s.other),
});
const daysIn = (month: string) =>
	new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

/** The way in, in paise. */
function wayOf(input: SalaryRevisionInput): RevisionWay {
	const w = input.way;
	if (w.kind === 'percent') return w;
	if (w.kind === 'amount') return { kind: 'amount', monthPaise: paise(w.monthINR) };
	if (w.kind === 'ctc') return { kind: 'ctc', yearPaise: paise(w.yearINR) };
	return { kind: 'heads', structure: paiseOf(w.structure) };
}

/**
 * A person's own structure as a CTC split, for someone with no CTC template: each head the share of the CTC it holds
 * now, the special allowance (else the largest allowance) taking the rest.
 */
function ownSplit(now: SalaryStructure, ctcPaise: number): CtcComponent[] {
	const rest: WageHead =
		now.special > 0 ? 'special' : ((['other', 'conveyance', 'hra'] as const).find((h) => now[h] > 0) ?? 'special');
	return HEADS.filter((h) => h !== rest && now[h] > 0)
		.map((h): CtcComponent => ({ head: h, how: 'percent', value: (now[h] * 100) / ctcPaise }))
		.concat({ head: rest, how: 'rest', value: 0 });
}

/** A revision worked out and checked: all that its one step saves. */
interface ReadyRevision {
	readonly employee: Employee;
	readonly lines: readonly AuditLog[];
	readonly letter: IssuedDocument | null;
}

/**
 * Revising one person's pay (brief 26 SR2, SR4; approved 2026-11-26): four ways in (a %, an amount, a new CTC kept
 * locked, the heads typed), the person's structure splitting the new CTC, heads typed over after, a breakup of now
 * and new, arrears for months already paid, and the checks. Accept keeps the old salary as a dated version and saves the
 * new one from its day, its line in the edit log and its letter with it in one step; a decrease needs the person's
 * agreement or notice.
 */
@Injectable()
export class SalaryRevisionsService {
	constructor(
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'get' | 'save'>,
		@Inject(SALARY_TEMPLATE_REPOSITORY) private readonly templates: Pick<SalaryTemplateRepository, 'get'>,
		@Inject(PayrollRulesService) private readonly rules: Pick<PayrollRulesService, 'forMonth'>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Optional()
		@Inject(DocumentFormatsService)
		private readonly formats: Pick<
			DocumentFormatsService,
			'seller' | 'sellerOf' | 'renderActive' | 'activeFormat' | 'renderWith'
		> | null = null,
		// Brief 26 N12: each revision's letter kept as issued.
		@Optional()
		@Inject(ISSUED_DOCUMENT_REPOSITORY)
		private readonly issued: IssuedDocumentRepository | null = null,
		// Owner, 2 Dec 2026: the breakup counts no switched-off PF, ESI or gratuity.
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getFeatures'> | null = null,
		// Extra-day arrears brief (3 Dec 2026): each month's locked attendance keeps its extra days' rules.
		@Optional()
		@Inject(ATTENDANCE_REPOSITORY)
		private readonly attendance: Pick<AttendanceRepository, 'get'> | null = null,
		// XA-D4: who chose how the arrears are paid, named as Users names them, kept with the choice.
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly admins: Pick<AdminUserRepository, 'findById'> | null = null,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	/** The one accepting, named as Users names them: their display name, else username, else email; '' if unknown. */
	private async nameOf(principal: AuthenticatedPrincipal | undefined): Promise<string> {
		const who = principal ? await this.admins?.findById(principal.userId) : null;
		return who?.displayName || who?.username || who?.email || '';
	}

	/**
	 * XA: the extra days of the months already paid since a rise's date, each as the run paid it (from the month's
	 * locked attendance and the run's row), against a day of the new salary; what earlier runs topped up is counted.
	 */
	private async extraDays(
		employeeId: string,
		closed: readonly PayrollRun[],
		next: SalaryStructure,
	): Promise<ExtraDayTopUp[]> {
		if (!this.attendance) return [];
		const mine = closed.flatMap((r) =>
			r.rows.filter((x) => x.employeeId === employeeId).map((row) => ({ r, row })),
		);
		const months = [];
		for (const { r, row } of mine) {
			if (!row.extraDayPaise) continue;
			const sheet = await this.attendance.get(r.month);
			if (!sheet) continue;
			const worked = sheet.rows.find((a) => a.employeeId === employeeId)?.extraDays ?? [];
			months.push({ month: r.month, daysInMonth: sheet.daysInMonth, worked, paid: row.extraDays ?? [] });
		}
		return extraDayTopUps({ months, dueOn: () => next, toppedUp: toppedUpBy(mine.map(({ row }) => row)) });
	}

	/** N12: a revision's letter as it is now (the person's details, the salary before and after). */
	private async letterData(e: Employee, before: SalaryVersion, version: SalaryVersion) {
		const formats = this.formats as NonNullable<SalaryRevisionsService['formats']>;
		const location = (await this.locations.list()).find((l) => l.id === e.locationId);
		return revisionLetterData({
			// Locations brief §9b: the person's work location.
			seller: await formats.sellerOf({
				doc: 'revisionLetter',
				id: null,
				locationId: e.locationId ?? null,
				issuedAt: null,
			}),
			employee: e,
			locationName: location?.name ?? '',
			before: before.structure,
			version,
			ctcYearBeforeINR: before.ctcYearINR,
		});
	}

	/** N12: the letter of a revision being accepted, on the format in use, kept as issued. */
	private async letterOf(e: Employee, before: SalaryVersion, version: SalaryVersion): Promise<IssuedDocument | null> {
		if (!this.issued || !this.formats) return null;
		const format = await this.formats.activeFormat('revisionLetter');
		return {
			id: `idoc_${randomUUID()}`,
			employeeId: e.id,
			kind: 'revisionLetter',
			ref: version.from,
			issuedAt: version.acceptedAt,
			issuedBy: version.acceptedBy,
			formatName: format.name,
			paper: format.paper,
			blocks: format.blocks,
			data: (await this.letterData(e, before, version)) as unknown as Record<string, unknown>,
		};
	}

	/** N12: the letters issued to a person, newest first. */
	async letters(
		employeeId: string,
	): Promise<{ ref: string; issuedAt: string; issuedBy: string | null; formatName: string }[]> {
		await this.employee(employeeId);
		const issued = (await this.issued?.listFor(employeeId)) ?? [];
		return issued
			.filter((d) => d.kind === 'revisionLetter')
			.map((d) => ({ ref: d.ref, issuedAt: d.issuedAt, issuedBy: d.issuedBy, formatName: d.formatName }));
	}

	private async employee(id: string): Promise<Employee> {
		const e = await this.employees.get(id);
		if (!e) throw new NotFoundException(accountsRefusal('employee_not_found'));
		return e;
	}

	/** SR2: the revision worked out: the new structure and CTC, the breakup, arrears and checks. */
	private async working(e: Employee, input: SalaryRevisionInput) {
		const month = input.from.slice(0, 7);
		const { pay: rules, schemes, states } = await this.rules.forMonth(month);
		const stateCode = (await this.locations.list()).find((l) => l.id === e.locationId)?.stateCode ?? e.ptState;
		const stateRules = stateRulesFor(states, stateCode);
		const off = await switchedOffSchemes(this.company);
		const payOf = (s: SalaryStructure) =>
			monthPay({
				structure: s,
				daysInMonth: 30,
				paidDays: 30,
				pfOn: e.pfOn && !off.has('pf'),
				esiOn: e.esiOn && !off.has('esi'),
				advanceDuePaise: 0,
				tdsPaise: 0,
				rules,
				ptFor: (gross) => (stateRules ? statePt(month, gross, stateRules, ptPersonOf(e, month)) : 0),
			});
		// What the employer pays inside the CTC: PF, ESI and the gratuity provision.
		const cost: EmployerCost = (s) => {
			const p = payOf(s);
			return p.pfEmployerPaise + p.esiEmployerPaise + gratuityProvision(s, !off.has('gratuity'), schemes);
		};
		const now = paiseOf(e.structure);
		const nowCtc = e.ctcYearINR ? Math.round(paise(e.ctcYearINR) / 12) : structureTotal(now) + cost(now);
		const templateId = input.templateId ?? e.templateId;
		const template = templateId ? await this.templates.get(templateId) : null;
		const components: CtcComponent[] =
			template?.basis === 'ctc'
				? template.components.map((c) => ({ ...c, value: c.how === 'fixed' ? paise(c.value) : c.value }))
				: ownSplit(now, nowCtc);
		const way = wayOf(input);
		const ctc = revisedCtc(nowCtc, way, cost);
		let split: CtcSplit =
			way.kind === 'heads'
				? {
						structure: way.structure,
						grossPaise: structureTotal(way.structure),
						employerPaise: cost(way.structure),
						fits: true,
					}
				: structureFromCtc(components, ctc, cost);
		const rest = components.find((c) => c.how === 'rest')?.head ?? 'special';
		const lock = input.lockCtc && way.kind !== 'heads' ? { ctcPaise: ctc, rest } : null;
		for (const head of HEADS) {
			const typed = input.typed[head];
			if (typed === undefined) continue;
			const over = typedOver(split.structure, head, paise(typed), lock, cost);
			split = { ...over, fits: split.fits && over.fits };
		}
		const next = split.structure;
		const nextCtc = split.grossPaise + split.employerPaise;
		const take = (s: SalaryStructure) => payOf(s).netPaise;
		// SR4: months already paid from the revision's day, paid again with the next month.
		const closed = (await this.runs.list()).filter((r) => r.status !== 'draft' && r.month >= month);
		const paid = closed.flatMap((r) =>
			r.rows
				.filter((x) => x.employeeId === e.id)
				.map((x) => ({ month: r.month, paidDays: x.paidDays, daysInMonth: daysIn(r.month) })),
		);
		const due = arrears(now, next, paid);
		const latest = closed
			.map((r) => r.month)
			.sort()
			.at(-1);
		const decrease = nextCtc < nowCtc;
		// XA: a decrease is never recovered as arrears, so its extra days are never topped up either.
		const extra = decrease ? [] : await this.extraDays(e.id, closed, next);
		const shortfall = minimumWageShortfall(next, e.skillLevel, stateRules?.minimumWages, input.from);
		const underHalf = codeWages(next) - next.basic - next.da;
		// A revision starts after the last one (or after joining, before any): said here, so Revise pay and an
		// increment cycle show it before Accept, and Accept refuses it as `revision_not_after_last`.
		const lastFrom = e.salaryHistory?.at(-1)?.from ?? e.joinedOn;
		// A day inside a month: the run pays that month whole on the new pay, so a cut can't start there.
		const { joinedOn, leftOn } = e;
		const inside = payInsideMonth({ from: input.from, now, next, joinedOn, leftOn, after: lastFrom });
		const checks: SalaryRevisionPreview['checks'] = [
			...(input.from <= lastFrom ? [{ code: 'not_after_last' as const, blocking: true, inr: 0 }] : []),
			...(inside
				? [
						{
							code: inside.cut ? ('cut_inside_month' as const) : ('rise_inside_month' as const),
							blocking: inside.cut,
							inr: inr(Math.abs(inside.fullPaise - inside.byDaysPaise)),
						},
					]
				: []),
			...(split.fits ? [] : [{ code: 'rest_below_zero' as const, blocking: true, inr: 0 }]),
			...(decrease && !input.agreed
				? [{ code: 'decrease_needs_agreement' as const, blocking: true, inr: 0 }]
				: []),
			...(shortfall ? [{ code: 'below_minimum_wage' as const, blocking: false, inr: inr(shortfall) }] : []),
			...(underHalf ? [{ code: 'wages_under_half' as const, blocking: false, inr: inr(underHalf) }] : []),
		];
		const side = (s: SalaryStructure, ctcPaise: number) => ({
			structure: rupeesOf(s),
			grossINR: inr(structureTotal(s)),
			employerINR: inr(ctcPaise - structureTotal(s)),
			ctcMonthINR: inr(ctcPaise),
			takeHomeINR: inr(take(s)),
		});
		const preview: SalaryRevisionPreview = {
			now: side(now, nowCtc),
			next: side(next, nextCtc),
			lines: breakup(now, next).map((l) => ({
				head: l.head,
				nowINR: inr(l.now),
				nextINR: inr(l.next),
				changeINR: inr(l.change),
			})),
			changePct: nowCtc ? Math.round(((nextCtc - nowCtc) / nowCtc) * 10_000) / 100 : 0,
			decrease,
			arrears:
				due.paise > 0 && latest
					? {
							inr: inr(due.paise),
							months: due.months,
							paidIn: monthPlus(latest, 1),
							extraDays: extra.map((d) => ({
								month: d.month,
								day: d.day,
								reason: d.reason,
								pays: d.pays,
								paidINR: inr(d.paidPaise),
								nextINR: inr(d.nextPaise),
								differenceINR: inr(d.paise),
							})),
							extraINR: inr(extra.reduce((sum, d) => sum + d.paise, 0)),
						}
					: null,
			checks,
			insideMonth: inside && {
				from: input.from,
				daysBefore: inside.daysBefore,
				fullINR: inr(inside.fullPaise),
				byDaysINR: inr(inside.byDaysPaise),
				starts: inside.starts,
			},
		};
		return { preview, next, nextCtc, template, decrease };
	}

	/** SR2: the breakup of a revision, before it is accepted. */
	async preview(employeeId: string, input: SalaryRevisionInput): Promise<SalaryRevisionPreview> {
		return (await this.working(await this.employee(employeeId), input)).preview;
	}

	/** SR2: accept a revision: the old salary kept as a dated version, the new one saved from its day. */
	async accept(
		employeeId: string,
		input: SalaryRevisionInput,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<Employee> {
		const ready = await this.ready(employeeId, input, principal, now);
		return addingOnce(
			this.transactions,
			'salaryRevision',
			(context) => this.save(ready, context),
			({ id }) => ({ id }),
		);
	}

	/** SR3: one row of an increment cycle, accepted as `accept` does, and found when the cycle's form had saved it. */
	acceptRow(
		employeeId: string,
		input: SalaryRevisionInput,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<Employee> {
		return addingEachOnce(
			this.transactions,
			'salaryRevision',
			{ name: employeeId, contents: input },
			(context, ready: ReadyRevision) => this.save(ready, context),
			({ id }) => ({ id }),
			(id) => this.accepted(id),
			() => this.ready(employeeId, input, principal, now),
		);
	}

	/**
	 * PE4: what was typed on a payslip kept as the person's pay, in one step: the new salary where a head was typed (as
	 * `accept` saves it), and an advance's instalment. Found when the same press had saved it.
	 */
	keepFigures(
		employeeId: string,
		typed: { revision: SalaryRevisionInput | null; advancePerMonthINR?: number },
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<Employee> {
		return addingEachOnce(
			this.transactions,
			'keptFigures',
			{ name: employeeId },
			(context, ready: ReadyRevision) => this.save(ready, context),
			({ id }) => ({ id }),
			(id) => this.accepted(id),
			() => this.figuresReady(employeeId, typed, principal, now),
		);
	}

	private async figuresReady(
		employeeId: string,
		{ revision, advancePerMonthINR }: { revision: SalaryRevisionInput | null; advancePerMonthINR?: number },
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<ReadyRevision> {
		const ready: ReadyRevision = revision
			? await this.ready(employeeId, revision, principal, now)
			: { employee: await this.employee(employeeId), lines: [], letter: null };
		if (advancePerMonthINR === undefined) return ready;
		const { employee, lines } = ready;
		const at = now.toISOString();
		const instalment = AuditLog.parse({
			id: `aud_${randomUUID()}`,
			actorUserId: principal?.userId ?? null,
			audience: 'admin',
			action: 'payroll.employee.details',
			entityType: 'employee',
			entityId: employeeId,
			retentionTier: 'financial_security',
			diffs: [{ field: 'advancePerMonthINR', before: employee.advancePerMonthINR, after: advancePerMonthINR }],
			metadata: { name: employee.name },
			createdAt: at,
		});
		return {
			...ready,
			employee: { ...employee, advancePerMonthINR, updatedAt: at },
			lines: [...lines, instalment],
		};
	}

	/** The person as they are now: the second answer to a revision that is saved. */
	async accepted(employeeId: string): Promise<Employee> {
		return this.employee(employeeId);
	}

	/** The person on their new pay, the line in the edit log and the letter, saved together or not at all. */
	private async save({ employee, lines, letter }: ReadyRevision, context: TransactionContext): Promise<Employee> {
		const saved = await this.employees.save(employee, employee.version, context).catch((error: unknown): never => {
			if (error instanceof Error && error.message === 'employee_changed')
				throw new ConflictException(accountsRefusal('employee_changed'));
			throw error;
		});
		for (const line of lines) await this.audit.append(line, context);
		if (letter) await this.issued?.save(letter, context);
		return saved;
	}

	/** Works a revision out and checks it, up to what is saved. */
	private async ready(
		employeeId: string,
		input: SalaryRevisionInput,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<ReadyRevision> {
		const e = await this.employee(employeeId);
		await this.dates?.check('payChange.from', input.from, {
			person: datePersonOf(principal),
			record: payFromFacts(e),
			now,
			path: 'from',
		});
		const w = await this.working(e, input);
		const blocking = w.preview.checks.find((c) => c.blocking);
		if (blocking) throw new BadRequestException(accountsRefusal(`revision_${blocking.code}`));
		// XA-D1: when an extra day would be topped up, the choice is asked; Accept never guesses it.
		const extraINR = w.preview.arrears?.extraINR ?? 0;
		if (extraINR > 0 && !input.arrearsOn)
			throw new BadRequestException(accountsRefusal('revision_arrears_choice_needed'));
		const history: SalaryVersion[] = e.salaryHistory?.length
			? [...e.salaryHistory]
			: [
					{
						from: e.joinedOn,
						structure: e.structure,
						ctcYearINR: e.ctcYearINR ?? null,
						reason: '',
						decrease: false,
						acceptedBy: null,
						acceptedAt: e.createdAt,
						arrearsPaidIn: null,
					},
				];
		const at = now.toISOString();
		const ctcYearINR = inr(w.nextCtc * 12);
		const version: SalaryVersion = {
			from: input.from,
			structure: rupeesOf(w.next),
			ctcYearINR,
			reason: input.reason,
			decrease: w.decrease,
			acceptedBy: principal?.userId ?? null,
			acceptedAt: at,
			arrearsPaidIn: w.preview.arrears?.paidIn ?? null,
			// XA-D4: kept as chosen, by the one who accepted it (named as Users names them), and fixed from now on.
			...(extraINR > 0 ? { arrearsOn: input.arrearsOn, acceptedByName: await this.nameOf(principal) } : {}),
		};
		const employee: Employee = {
			...e,
			structure: version.structure,
			ctcYearINR,
			templateId: w.template?.id ?? e.templateId ?? null,
			salaryHistory: [...history, version],
			updatedAt: at,
		};
		const line: AuditLog = {
			id: `aud_${randomUUID()}`,
			actorUserId: version.acceptedBy,
			targetUserId: null,
			audience: 'admin',
			action: 'payroll.salary.revise',
			entityType: 'employee',
			entityId: e.id,
			severity: 'info',
			retentionTier: 'financial_security',
			diffs: [],
			metadata: {
				from: input.from,
				reason: input.reason,
				changePct: w.preview.changePct,
				ctcYearBeforeINR: inr(paise(w.preview.now.ctcMonthINR) * 12),
				ctcYearINR,
				decrease: w.decrease,
				arrearsOn: version.arrearsOn ?? null,
				extraINR,
			},
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: at,
		};
		return {
			employee,
			lines: [line],
			letter: await this.letterOf(employee, history.at(-1) as SalaryVersion, version),
		};
	}

	/**
	 * SR2: the revision letter for the version saved from a day, on the active "Revision letter" format (Settings ›
	 * Document formats): each head a month before and after, and the CTC.
	 */
	async letterPdf(employeeId: string, from: string): Promise<{ fileName: string; data: Uint8Array }> {
		const e = await this.employee(employeeId);
		const history = e.salaryHistory ?? [];
		const at = history.findIndex((v) => v.from === from);
		const before = history[at - 1];
		if (!this.formats || at < 1 || !before)
			throw new NotFoundException(accountsRefusal('revision_letter_not_found'));
		const version = history[at] as SalaryVersion;
		const fileName = `revision-letter-${from}-${e.name.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`;
		// N12: a letter already issued prints exactly as it was given.
		const kept = ((await this.issued?.listFor(e.id)) ?? []).find(
			(d) => d.kind === 'revisionLetter' && d.ref === from,
		);
		if (kept)
			return {
				fileName,
				data: await this.formats.renderWith(
					{ name: kept.formatName, paper: kept.paper, blocks: kept.blocks },
					kept.data as unknown as Parameters<DocumentFormatsService['renderWith']>[1],
				),
			};
		return {
			fileName,
			data: await this.formats.renderActive('revisionLetter', await this.letterData(e, before, version)),
		};
	}
}

@ApiTags(API_TAGS.payroll)
@Audience('admin')
@NotPlaceBound(
	'payroll is run for the whole company by the people given the Payroll permissions (Users and Roles round 2); a person’s shop decides their attendance, not who prepares their pay',
)
@Controller('admin/payroll/employees/:id/revision')
export class SalaryRevisionsController {
	constructor(readonly revisions: SalaryRevisionsService) {}

	@Post('preview')
	@RequirePermissions('payroll.edit')
	@ApiOperation({ operationId: 'payrollRevisionPreview', summary: 'Work out a pay revision (SR2)' })
	preview(@Param('id') id: string, @Body(new ZodValidationPipe(SalaryRevisionInput)) body: SalaryRevisionInput) {
		return this.revisions.preview(id, body);
	}

	@Get('letters')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({ operationId: 'payrollRevisionLetters', summary: 'The revision letters issued to a person (N12)' })
	letters(@Param('id') id: string) {
		return this.revisions.letters(id);
	}

	@Get('letter/:from')
	@RequirePermissions('payroll.index')
	@ApiOperation({
		operationId: 'payrollRevisionLetter',
		summary: 'The revision letter for a saved revision, as a PDF (SR2)',
	})
	async letter(
		@Param('id') id: string,
		@Param('from', new ZodValidationPipe(IsoDate)) from: string,
		@Res() reply: FastifyReply,
	) {
		const file = await this.revisions.letterPdf(id, from);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `attachment; filename="${file.fileName}"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(file.data));
	}

	@Post()
	@AddsOnce<SalaryRevisionsController>('salaryRevision', ({ revisions }, { id }) => revisions.accepted(id))
	@RequirePermissions('payroll.edit')
	@ApiOperation({ operationId: 'payrollRevisionAccept', summary: 'Accept a pay revision (SR2)' })
	accept(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(SalaryRevisionInput)) body: SalaryRevisionInput,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.revisions.accept(id, body, principal);
	}
}
