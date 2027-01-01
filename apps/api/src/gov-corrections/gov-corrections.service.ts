import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import {
	type DateFieldId,
	type DateStamp,
	GovCorrection,
	type GovCorrectionDecision,
	type GovCorrectionDecisionWrite,
	GovCorrectionDecisionWrite as DecisionWrite,
	type GovCorrectionEntry,
	type GovCorrectionLine,
	type GovCorrectionList,
	GovCorrectionListQuery,
	type GovCorrectionPayment,
	type GovCorrectionPaymentWrite,
	GovCorrectionPaymentWrite as PaymentWrite,
	type GovCorrectionRow,
	type GovCorrectionView,
	type GovCorrectionWrite,
	GovCorrectionWrite as CorrectionWrite,
	type GovCorrectionWriteParsed,
	type JournalVoucher,
} from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	belongsToLabel,
	type CompanyRepository,
	correctionFigures,
	correctionNarration,
	correctionProblems,
	decisionPosting,
	decisionProblems,
	disputable,
	financialYearOfDay,
	GOV_CORRECTION_LEDGERS,
	GOV_CORRECTION_ORDER_FORMS,
	type GovCorrectionPostingLine,
	type GovCorrectionRepository,
	istDay,
	kindEffects,
	ledgerClass,
	type LocationRepository,
	paymentPosting,
	paymentProblems,
	periodEnd,
	periodLabel,
	rolesOf,
	splitTotal,
	statusAfter,
	type TransactionContext,
	type TransactionManagerPort,
	upheldSplit,
	type YearCloseRepository,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { yearStartMonthOf } from '../common/company-year';
import { addingOnce } from '../common/once/adding-once';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { appealFacts, decidedFacts, demandPaidFacts, orderedFacts } from '../date-rules/records-books';
import {
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	GOV_CORRECTION_REPOSITORY,
	LOCATION_REPOSITORY,
	TRANSACTION_MANAGER,
	YEAR_CLOSE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { mayPostWhenClosed } from '../ledger/may-post';
import { LocationsService } from '../locations/locations.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';

const ENTITY = 'govCorrection';
const actorOf = (principal: AuthenticatedPrincipal | undefined): string | null => principal?.userId ?? null;
const rowOf = (correction: GovCorrection): GovCorrectionRow => ({
	...correction,
	belongsTo: belongsToLabel(correction),
	figures: correctionFigures(correction),
});

/** An order only for an order's form, an appeal only while under appeal: what a write keeps. */
function cleaned(write: GovCorrectionWriteParsed): Omit<GovCorrectionWriteParsed, 'version'> {
	const { version, ...rest } = write;
	void version;
	return {
		...rest,
		order: GOV_CORRECTION_ORDER_FORMS.has(write.form) ? write.order : null,
		appeal: write.status === 'under_appeal' ? write.appeal : null,
	};
}

/** The fields a change names in the edit log, each as it reads. */
type Fields = Omit<GovCorrection, 'status'> & { status: string };
const FIELDS: [string, (c: Fields) => unknown][] = [
	['tax', (c) => c.tax],
	['form', (c) => c.form],
	['period', (c) => periodLabel(c.period)],
	['returnType', (c) => c.returnType],
	['foundBy', (c) => c.foundBy],
	['order', (c) => (c.order ? `${c.order.date} ${c.order.reference}`.trim() : null)],
	['whatWasWrong', (c) => c.whatWasWrong],
	['taxPaise', (c) => c.demand.taxPaise],
	['interestPaise', (c) => c.demand.interestPaise],
	['lateFeePaise', (c) => c.demand.lateFeePaise],
	['penaltyPaise', (c) => c.demand.penaltyPaise],
	['status', (c) => c.status],
	['appeal', (c) => (c.appeal ? `${c.appeal.filedOn} ${c.appeal.note}`.trim() : null)],
	['locationId', (c) => c.locationId],
];

/** The date rule each kind of period goes by. */
const PERIOD_RULE = {
	year: 'govCorrection.year',
	quarter: 'govCorrection.quarterYear',
	month: 'govCorrection.month',
} as const satisfies Record<GovCorrection['period']['kind'], DateFieldId>;

/**
 * Accounts › Government corrections (brief "Refunds, fees and draft entries" round 3, E7/E7b/E9/E10, approved 19 Dec
 * 2026). Recording a correction numbers it from its own series (GC/); Add a payment posts in the open year on the
 * challan's day, each part to its own ledger naming the period it belongs to; a payment to appeal goes to Tax paid under
 * protest; Record the decision books what it keeps against the protest money. Every posting is saved with its record
 * and its audit row in one transaction; the old year's books never change.
 */
@Injectable()
export class GovCorrectionsService {
	constructor(
		@Inject(GOV_CORRECTION_REPOSITORY) private readonly register: GovCorrectionRepository,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(YEAR_CLOSE_REPOSITORY) private readonly years: Pick<YearCloseRepository, 'get'>,
		@Inject(LOCATION_REPOSITORY) private readonly locationRepo: Pick<LocationRepository, 'list'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'post' | 'chart' | 'ensureRoleLedger'>,
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'issue'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'kind'>,
		@Inject(LocationsService) private readonly locations: Pick<LocationsService, 'scope'>,
		@Inject(EditLogService) private readonly editLog: Pick<EditLogService, 'entries'>,
		/** The date rules: the days of a demand, its order, its appeal, its payments and its decision. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	/** The period, the order's day and the appeal's day as written; one already saved stays. */
	private async checkDays(
		write: Pick<GovCorrection, 'period' | 'order' | 'appeal'>,
		before: GovCorrection | null,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<void> {
		const { period, order, appeal } = write;
		const startMonth = yearStartMonthOf(await this.company.getProfile());
		const saved = before?.period.kind === period.kind ? before.period : null;
		const named = (of: GovCorrection['period']) => (of.kind === 'month' ? of.month : of.year);
		await checkDay(this.dates, PERIOD_RULE[period.kind], named(period), principal, {
			now,
			saved: saved && named(saved),
			path: period.kind === 'month' ? 'period.month' : 'period.year',
		});
		// A quarter goes by its last month: it is over once that one is.
		const lastMonth = (of: GovCorrection['period']) => periodEnd(of, startMonth).slice(0, 7);
		if (period.kind === 'quarter')
			await checkDay(this.dates, 'govCorrection.quarter', lastMonth(period), principal, {
				now,
				saved: saved && lastMonth(saved),
				path: 'period.quarter',
			});
		// Only an order can be appealed (`gc_appeal_needs_order`).
		if (!order) return;
		await checkDay(this.dates, 'govCorrection.orderDate', order.date, principal, {
			now,
			saved: before?.order?.date,
			record: orderedFacts(periodEnd(period, startMonth)),
			path: 'order.date',
		});
		if (appeal)
			await checkDay(this.dates, 'govCorrection.appealOn', appeal.filedOn, principal, {
				now,
				saved: before?.appeal?.filedOn,
				record: appealFacts(order.date),
				path: 'appeal.filedOn',
			});
	}

	/** `locationIds`: only the corrections at these locations (null: every location; an empty list: none). */
	async list(
		query: GovCorrectionListQuery,
		locationIds: readonly string[] | null = null,
	): Promise<GovCorrectionList> {
		const page = await this.register.list({ ...GovCorrectionListQuery.parse(query), locationIds });
		return { ...page, items: page.items.map(rowOf) };
	}

	private async found(id: string): Promise<GovCorrection> {
		const correction = await this.register.get(id);
		if (!correction) throw new NotFoundException(accountsRefusal('gov_correction_not_found'));
		return correction;
	}

	/** One correction as the list shows it: the second answer to one that was added, or to a payment of it. */
	async row(id: string): Promise<GovCorrectionRow> {
		return rowOf(await this.found(id));
	}

	/** One correction's page: whether its year is finalised or closed, its entries with names, and its history. */
	async get(id: string): Promise<GovCorrectionView> {
		const correction = await this.found(id);
		const [profile, chart, locations, history] = await Promise.all([
			this.company.getProfile(),
			this.ledger.chart(),
			this.locationRepo.list(),
			this.editLog.entries(ENTITY, id),
		]);
		const startMonth = yearStartMonthOf(profile);
		const end = periodEnd(correction.period, startMonth);
		const booksStartOn = profile?.booksStartOn ?? null;
		const yearState =
			booksStartOn && end < booksStartOn
				? ('finalised' as const)
				: // The books year the period ends in, by the company's own setting (Settings › Company).
					(await this.years.get(financialYearOfDay(end, startMonth).label))?.closingVoucherId
					? ('closed' as const)
					: null;
		const ledgerName = new Map(chart.ledgers.map((l) => [l.id, l.name]));
		const locationName = new Map(locations.map((l) => [l.id, l.name]));
		const entryOf = (
			step: Pick<GovCorrectionPayment, 'journalVoucherId' | 'journalNumber' | 'narration' | 'lines'>,
			date: string,
		): GovCorrectionEntry => ({
			journalVoucherId: step.journalVoucherId,
			number: step.journalNumber,
			date,
			year: financialYearOfDay(date, startMonth).label,
			narration: step.narration,
			lines: step.lines.map((line) => ({
				ledgerName: ledgerName.get(line.ledgerId) ?? line.ledgerId,
				locationName: locationName.get(line.locationId) ?? line.locationId,
				debitPaise: line.debitPaise,
				creditPaise: line.creditPaise,
			})),
		});
		const decision = correction.decision;
		const entries = [
			...correction.payments.map((p) => entryOf(p, p.paidOn)),
			...(decision?.journalVoucherId
				? [
						entryOf(
							{
								...decision,
								journalVoucherId: decision.journalVoucherId,
								journalNumber: decision.journalNumber as string,
							},
							decision.decidedOn,
						),
					]
				: []),
		].sort((a, b) => a.date.localeCompare(b.date));
		return {
			...rowOf(correction),
			yearState,
			locationName: locationName.get(correction.locationId) ?? correction.locationId,
			entries,
			history,
		};
	}

	/** One audit row, in the posting's own transaction, kept with the books. */
	private async append(
		context: TransactionContext,
		actor: string | null,
		action: string,
		entityId: string,
		diffs: { field: string; before?: unknown; after?: unknown }[],
		metadata: Record<string, unknown>,
	): Promise<void> {
		await this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: actor,
				targetUserId: null,
				audience: 'admin',
				action,
				entityType: ENTITY,
				entityId,
				severity: 'info',
				retentionTier: 'books',
				diffs,
				metadata,
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date().toISOString(),
			},
			context,
		);
	}

	/** The history row a status set by a person writes (recorded, appeal filed, correction filed, closed). */
	private async statusRow(
		context: TransactionContext,
		actor: string | null,
		correction: GovCorrection,
		today: string,
	): Promise<void> {
		if (correction.status === 'under_appeal') {
			// Under appeal always has its appeal (`correctionProblems`).
			const appeal = correction.appeal as NonNullable<GovCorrection['appeal']>;
			await this.append(context, actor, 'govCorrection.appeal', correction.id, [], {
				on: appeal.filedOn,
				note: appeal.note,
				disputedPaise: splitTotal(correctionFigures(correction).disputed),
			});
		}
		if (correction.status === 'correction_filed')
			await this.append(context, actor, 'govCorrection.correction_filed', correction.id, [], { on: today });
		if (correction.status === 'closed')
			await this.append(context, actor, 'govCorrection.closed', correction.id, [], { on: today });
	}

	/** The location must be active and one the person may see. */
	private async checkLocation(locationId: string, principal: AuthenticatedPrincipal | undefined): Promise<void> {
		const [scope, all] = await Promise.all([this.locations.scope(principal), this.locationRepo.list()]);
		if (!all.some((l) => l.id === locationId && l.active))
			throw new BadRequestException(accountsRefusal('gc_location_unknown'));
		if (!scope.all && !scope.ids.includes(locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
	}

	private async save(correction: GovCorrection, expected: number, context: TransactionContext) {
		return this.register.save(correction, expected, context).catch((error: Error) => {
			throw new ConflictException(accountsRefusal(error.message));
		});
	}

	/** Add a correction: numbered from its own series and recorded with its history rows, all or nothing. */
	async record(
		input: GovCorrectionWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<GovCorrectionRow> {
		const write = cleaned(CorrectionWrite.parse(input));
		const today = istDay(now);
		const [problem] = correctionProblems(write);
		if (problem) throw new BadRequestException(accountsRefusal(problem));
		await this.checkDays(write, null, principal, now);
		await this.checkLocation(write.locationId, principal);
		const actor = actorOf(principal);
		const at = now.toISOString();
		const adding = async (context: TransactionContext): Promise<GovCorrectionRow> => {
			const correctionId = `gc_${randomUUID()}`;
			const number = await this.numbers.issue(
				'govCorrection',
				{ date: now, holder: { kind: 'govCorrection', id: correctionId }, by: actor },
				context,
			);
			const correction = GovCorrection.parse({
				id: correctionId,
				number,
				...write,
				payments: [],
				decision: null,
				version: 0,
				createdAt: at,
				createdBy: actor,
				updatedAt: at,
				updatedBy: actor,
			});
			await this.register.insert(correction, context);
			await this.append(context, actor, 'govCorrection.record', correction.id, [], {
				number,
				form: correction.form,
				foundBy: correction.foundBy,
				orderDate: correction.order?.date ?? null,
				totalPaise: splitTotal(correction.demand),
				on: today,
			});
			await this.statusRow(context, actor, correction, today);
			return rowOf(correction);
		};
		return addingOnce(this.tx, 'govCorrection', adding, ({ id, number }) => ({ id, number }));
	}

	/** Change a correction (the version read): each field changed is in its history, and a status set writes its own row. */
	async edit(
		id: string,
		input: GovCorrectionWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<GovCorrectionRow> {
		const parsed = CorrectionWrite.parse(input);
		const before = await this.found(id);
		if (parsed.version !== before.version) throw new ConflictException(accountsRefusal('gov_correction_changed'));
		const write = cleaned(parsed);
		const today = istDay(now);
		const [problem] = correctionProblems(write, before);
		if (problem) throw new BadRequestException(accountsRefusal(problem));
		await this.checkDays(write, before, principal, now);
		if (write.locationId !== before.locationId) await this.checkLocation(write.locationId, principal);
		const actor = actorOf(principal);
		const changed: GovCorrection = { ...before, ...write, updatedAt: now.toISOString(), updatedBy: actor };
		const next = { ...changed, status: statusAfter(changed) };
		const diffs = FIELDS.filter(([, read]) => read(before) !== read(next)).map(([field, read]) => ({
			field,
			before: read(before),
			after: read(next),
		}));
		return this.tx.withTransaction(async (context) => {
			const saved = await this.save(next, before.version, context);
			await this.append(context, actor, 'govCorrection.edit', id, diffs, {});
			if (saved.status !== before.status) await this.statusRow(context, actor, saved, today);
			return rowOf(saved);
		});
	}

	/** The bank ledger a payment goes from or a refund comes into: the one given, or the books' only bank. */
	private async bank(id: string | null): Promise<string> {
		const chart = await this.ledger.chart();
		const banks = chart.ledgers.filter((l) => l.active && ledgerClass(l, chart.groups) === 'bank');
		if (id) {
			if (!banks.some((l) => l.id === id))
				throw new BadRequestException(accountsRefusal('payment_needs_a_bank_ledger'));
			return id;
		}
		const [only, other] = banks;
		if (!only) throw new BadRequestException(accountsRefusal('payment_needs_a_bank_ledger'));
		if (other) throw new BadRequestException(accountsRefusal('payment_choose_bank_ledger'));
		return only.id;
	}

	/**
	 * Books set up before CH-COMMON v13 have none of the register's ledgers: each is made the first time a correction
	 * posts there, in its group (or, for a prior-period ledger, under Indirect expenses when that group is missing).
	 */
	private async ensureLedgers(lines: readonly GovCorrectionPostingLine[], actor: string | null): Promise<void> {
		const roles = [...new Set(lines.flatMap((line) => ('role' in line.ledger ? [line.ledger.role] : [])))];
		const chart = await this.ledger.chart();
		for (const role of roles) {
			if (chart.ledgers.some((l) => l.active !== false && rolesOf(l).includes(role))) continue;
			const spec = GOV_CORRECTION_LEDGERS.find((l) => l.role === role);
			// Drawings belongs to a proprietor's own chart: its posting names what is missing.
			if (!spec) continue;
			const group =
				spec.fallback && !chart.groups.some((g) => g.systemKey === spec.group) ? spec.fallback : spec.group;
			await this.ledger.ensureRoleLedger(role, spec.name, group, actor);
		}
	}

	/** Posts a step's lines at the correction's location, in its transaction; the lines as posted, with their ledgers. */
	private async post(
		correction: GovCorrection,
		step: {
			date: string;
			narration: string;
			key: string;
			lines: readonly GovCorrectionPostingLine[];
			/** The day typed and how late, of a payment. */
			stamp?: DateStamp | null;
		},
		context: TransactionContext,
		actor: string | null,
		/** A-22: the signed-in person may post into a month closed for staff. */
		mayPost = false,
	): Promise<{ voucher: JournalVoucher; lines: GovCorrectionLine[] }> {
		const voucher = await this.ledger.post(
			{
				date: step.date,
				narration: step.narration,
				lines: step.lines.map((line) => ({
					ledger: line.ledger,
					locationId: correction.locationId,
					debitPaise: line.debitPaise,
					creditPaise: line.creditPaise,
					narration: line.narration,
				})),
				source: { type: ENTITY, id: correction.id, number: correction.number },
				idempotencyKey: `${ENTITY}:${correction.id}:${step.key}`,
				stamp: step.stamp ?? null,
				mayPostWhenClosed: mayPost,
			},
			context,
			actor,
		);
		const lines = step.lines.map((line, at) => {
			const posted = voucher.lines[at] as JournalVoucher['lines'][number];
			return {
				ledgerId: posted.ledgerId,
				role: 'role' in line.ledger ? line.ledger.role : 'bank',
				locationId: posted.locationId,
				debitPaise: posted.debitPaise,
				creditPaise: posted.creditPaise,
			};
		});
		return { voucher, lines };
	}

	/**
	 * Add a payment (E7): paying the demand, paying under protest to appeal, paying what the decision left, or a refund
	 * coming back. Posted on the challan's day in the open year with the correction saved and its history row, all or
	 * nothing; a payment that meets the demand marks it paid, one that settles a decided correction closes it.
	 */
	async pay(
		id: string,
		input: GovCorrectionPaymentWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<GovCorrectionRow> {
		const write = PaymentWrite.parse(input);
		const correction = await this.found(id);
		if (write.version !== correction.version)
			throw new ConflictException(accountsRefusal('gov_correction_changed'));
		const [problem] = paymentProblems(correction, write);
		if (problem) throw new BadRequestException(accountsRefusal(problem));
		const stamp = await checkDay(this.dates, 'govCorrection.paidOn', write.paidOn, principal, {
			now,
			record: demandPaidFacts(correction),
			path: 'paidOn',
		});
		await this.checkLocation(correction.locationId, principal);
		const bankLedgerId = await this.bank(write.bankLedgerId);
		const against = write.kind !== 'protest' && correction.decision ? ('decision' as const) : ('demand' as const);
		const effects = kindEffects(await this.templates.kind());
		const lines = paymentPosting(correction, { ...write, against, bankLedgerId }, effects);
		const actor = actorOf(principal);
		await this.ensureLedgers(lines, actor);
		const paymentId = `gcp_${randomUUID()}`;
		const narration = correctionNarration(correction, { kind: write.kind, against });
		const paying = async (context: TransactionContext): Promise<GovCorrectionRow> => {
			const posted = await this.post(
				correction,
				{ date: write.paidOn, narration, key: paymentId, lines, stamp },
				context,
				actor,
				mayPostWhenClosed(principal),
			);
			const payment: GovCorrectionPayment = {
				id: paymentId,
				kind: write.kind,
				against,
				split: write.split,
				refundInterestPaise: write.refundInterestPaise,
				challan: write.challan,
				paidOn: write.paidOn,
				bankLedgerId,
				journalVoucherId: posted.voucher.id,
				journalNumber: posted.voucher.number,
				narration,
				lines: posted.lines,
				at: now.toISOString(),
				by: actor,
			};
			const changed: GovCorrection = {
				...correction,
				payments: [...correction.payments, payment],
				updatedAt: now.toISOString(),
				updatedBy: actor,
			};
			const saved = await this.save({ ...changed, status: statusAfter(changed) }, correction.version, context);
			await this.append(
				context,
				actor,
				'govCorrection.payment',
				id,
				saved.status === correction.status
					? []
					: [{ field: 'status', before: correction.status, after: saved.status }],
				{
					kind: write.kind,
					against,
					on: write.paidOn,
					challan: write.challan,
					totalPaise: splitTotal(write.split),
					refundInterestPaise: write.refundInterestPaise,
					journalNumber: posted.voucher.number,
				},
			);
			return rowOf(saved);
		};
		return addingOnce(this.tx, 'govCorrectionPayment', paying, () => ({ id: paymentId }));
	}

	/**
	 * Record the decision (E10, accounts.lock): what it keeps of each part is booked in the open year naming the period
	 * it belongs to, the amount paid under protest used first; what is left to pay goes to Tax demands payable and what
	 * comes back to Tax refunds due, for Add a payment to settle. Nothing kept and nothing paid posts nothing.
	 */
	async decide(
		id: string,
		input: GovCorrectionDecisionWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<GovCorrectionRow> {
		const write = DecisionWrite.parse(input);
		const correction = await this.found(id);
		if (write.version !== correction.version)
			throw new ConflictException(accountsRefusal('gov_correction_changed'));
		const [problem] = decisionProblems(correction, write);
		if (problem) throw new BadRequestException(accountsRefusal(problem));
		await checkDay(this.dates, 'govCorrection.decidedOn', write.decidedOn, principal, {
			now,
			record: decidedFacts(correction),
			path: 'decidedOn',
		});
		await this.checkLocation(correction.locationId, principal);
		const upheld = upheldSplit(write.outcome, disputable(correction), write.upheld);
		const figures = correctionFigures(correction);
		const effects = kindEffects(await this.templates.kind());
		const lines = decisionPosting(correction, upheld, figures.protest, effects);
		const actor = actorOf(principal);
		await this.ensureLedgers(lines, actor);
		const narration = correctionNarration(correction, { decision: write.outcome });
		return this.tx.withTransaction(async (context) => {
			const posted = lines.length
				? await this.post(
						correction,
						{ date: write.decidedOn, narration, key: 'decision', lines },
						context,
						actor,
						mayPostWhenClosed(principal),
					)
				: null;
			const decision: GovCorrectionDecision = {
				outcome: write.outcome,
				decidedOn: write.decidedOn,
				reference: write.reference,
				upheld,
				journalVoucherId: posted?.voucher.id ?? null,
				journalNumber: posted?.voucher.number ?? null,
				narration,
				lines: posted?.lines ?? [],
				at: now.toISOString(),
				by: actor,
			};
			const changed: GovCorrection = { ...correction, decision, updatedAt: now.toISOString(), updatedBy: actor };
			const saved = await this.save({ ...changed, status: statusAfter(changed) }, correction.version, context);
			const after = correctionFigures(saved);
			await this.append(
				context,
				actor,
				'govCorrection.decision',
				id,
				[{ field: 'status', before: correction.status, after: saved.status }],
				{
					outcome: write.outcome,
					on: write.decidedOn,
					reference: write.reference,
					upheldPaise: splitTotal(upheld),
					protestPaise: splitTotal(figures.protest),
					payablePaise: after.payablePaise,
					refundDuePaise: after.refundDuePaise,
					journalNumber: decision.journalNumber,
				},
			);
			return rowOf(saved);
		});
	}
}
