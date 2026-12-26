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
	Param,
	Post,
	Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	FinancialYearQuery,
	StatutoryDuesQuery,
	StatutoryKind,
	StatutoryPaymentUndo,
	StatutoryPaymentWrite,
	YearMonth,
	type LateContribution,
	type StatutoryDues,
	type StatutoryReturn,
} from '@saha-textile/contracts';
import {
	LATE_PAYMENT_LEDGERS,
	TDS_DUE_RULE_SET,
	defaultStockLocation,
	financialYearOf,
	istDay,
	lateContributions,
	statutoryDues,
	statutoryPaymentPosting,
	tanMissing,
	type CompanyRepository,
	type LocationRepository,
	type PayrollRunRepository,
	type StatutoryFilingRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { isBank } from '../cash/cash-books';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { statutoryPaidFacts } from '../date-rules/records-payroll';
import { GstReturnsService } from '../gst/gst-returns.service';
import {
	COMPANY_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
	STATUTORY_FILING_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { TdsService } from '../ledger/tds.service';
import { API_TAGS } from '../openapi-tags';
import { PayrollReturnsService } from './payroll-returns.service';
import { payrollLedger } from './payroll.service';
import { EveryPlaceOnly, NotPlaceBound } from '../locations/place.decorator';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const paise = (inr: number) => Math.round(inr * 100);

/** The payable each monthly return clears (the ledgers the run posted to). */
const PAYABLE = { pf: 'pfPayable', esi: 'esiPayable', pt: 'ptPayable', lwf: 'lwfPayable' } as const;
const NAME = { pf: 'PF', esi: 'ESI', pt: 'Professional tax', lwf: 'Labour welfare fund' } as const;

/**
 * Audit fix F-19 (12 Dec 2026): PF, ESI, professional tax and the labour welfare fund paid. Marking a return filed
 * posted nothing, so the payables stayed until a hand journal and nobody could tell a late payment. Paying a return
 * clears its payable from a bank on the challan's day (interest and damages on their own ledgers), marks it filed when
 * it was not, and the employees' own PF and ESI paid after the due day make the s.36(1)(va) list.
 */
@Injectable()
export class StatutoryPaymentsService {
	constructor(
		@Inject(PayrollReturnsService) private readonly returns: Pick<PayrollReturnsService, 'returns'>,
		@Inject(STATUTORY_FILING_REPOSITORY) private readonly filings: StatutoryFilingRepository,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<
			LedgerService,
			| 'chart'
			| 'post'
			| 'saveLedger'
			| 'addLedger'
			| 'ensureRoleLedger'
			| 'voucherByKey'
			| 'undoHold'
			| 'undoByKeys'
		>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(EditLogService) private readonly log: Pick<EditLogService, 'append'>,
		/** The date rules: the challan's day. The app always wires it. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	/**
	 * F-19: a challan paying a monthly return: what it pays of the return's amount (never more than is still payable),
	 * with any interest and damages; several challans may pay one return (arrears, a supplementary return, interest
	 * paid later), each kept once by its reference. Salary TDS is paid by its challan on TDS payable.
	 */
	async pay(
		kind: StatutoryKind,
		period: string,
		write: StatutoryPaymentWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StatutoryReturn> {
		if (kind === 'tds') throw refuse('statutory_tds_paid_by_challan');
		// Professional tax and the welfare fund are paid to each State the run's rows were in (each person's work
		// location's State): the State named, else the month's only return of that kind; several need one named.
		const ofPeriod = (await this.returns.returns(now)).filter((r) => r.kind === kind && r.period === period);
		const perState = kind === 'pt' || kind === 'lwf';
		if (perState && !write.stateCode && ofPeriod.length > 1) throw refuse('statutory_state_needed');
		const found = ofPeriod.find((r) => !perState || !write.stateCode || r.stateCode === write.stateCode);
		if (!found) throw new NotFoundException(accountsRefusal('statutory_return_not_found'));
		const state = found.stateCode;
		const amount = paise(write.amountINR);
		const paidBefore = found.paidPaise ?? 0;
		if (amount > found.amountPaise - paidBefore) throw refuse('statutory_payment_over_due');
		const stamp = await checkDay(this.dates, 'payroll.statutoryPaidOn', write.paidOn, principal, {
			record: statutoryPaidFacts(period),
			now,
			path: 'paidOn',
		});
		if (!isBank(await this.ledger.chart(), write.paidFromLedgerId)) throw refuse('cash_move_needs_bank');
		const locationId = defaultStockLocation(await this.locations.list());
		if (!locationId) throw refuse('books_need_a_location');
		const by = principal?.userId ?? null;
		const payable = await payrollLedger(this.ledger, PAYABLE[kind], by);
		const extra = async (which: keyof typeof LATE_PAYMENT_LEDGERS, inr: number) => {
			const made = LATE_PAYMENT_LEDGERS[which];
			return paise(inr)
				? { id: await this.ledger.ensureRoleLedger(made.role, made.name, made.group, by), paise: paise(inr) }
				: null;
		};
		const interest = await extra('interest', write.interestINR);
		const damages = await extra('damages', write.damagesINR);
		const returnKey = [kind, period, state].filter(Boolean).join(':');
		// One challan once: a second press with the same challan is refused, never paid twice.
		const key = `${returnKey}:${write.reference}`;
		const postingKey = await this.postingKey(`statutoryPayment:${key}`);
		const at = now.toISOString();
		await this.tx
			.withTransaction(async (context) => {
				const voucher = await this.ledger.post(
					{
						kind: 'payment',
						date: write.paidOn,
						narration: `${NAME[kind]} for ${period}${state ? ` (State ${state})` : ''} · ${write.reference}`,
						lines: statutoryPaymentPosting({
							amountPaise: amount,
							payable: { id: payable },
							bank: { id: write.paidFromLedgerId },
							interest,
							damages,
						}).map((line) => ({ ...line, locationId })),
						source: { type: 'statutoryPayment', id: key, number: write.reference },
						idempotencyKey: postingKey,
						stamp,
						mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
						...(write.bookOn ? { late: { bookOn: write.bookOn } } : {}),
					},
					context,
					by,
				);
				await this.filings.insertPayment(
					{
						kind,
						period,
						stateCode: state,
						paidOn: write.paidOn,
						reference: write.reference,
						amountPaise: amount,
						interestPaise: interest?.paise ?? 0,
						damagesPaise: damages?.paise ?? 0,
						paidFromLedgerId: write.paidFromLedgerId,
						voucherId: voucher.id,
						paidBy: by,
						paidAt: at,
					},
					context,
				);
				// Paying these returns is filing them (the ECR, the ESIC and State challans): one not yet marked is now.
				if (found.status !== 'filed')
					await this.filings.insert(
						{
							kind,
							period,
							stateCode: state,
							filedOn: write.paidOn,
							reference: write.reference,
							filedBy: by,
							filedAt: at,
						},
						context,
					);
				await this.log.append(
					by,
					'statutory.payment.record',
					'statutoryPayment',
					key,
					[
						{
							field: 'amount',
							before: null,
							after: (amount + (interest?.paise ?? 0) + (damages?.paise ?? 0)) / 100,
						},
					],
					{ voucherId: voucher.id },
					context,
				);
			})
			.catch((error: unknown) => {
				if (
					error instanceof Error &&
					(error.message === 'statutory_already_paid' || error.message === 'statutory_already_filed')
				)
					throw new ConflictException(accountsRefusal('statutory_already_paid'));
				throw error;
			});
		const paidPaise = paidBefore + amount;
		const full = found.paidOn ?? (paidPaise >= found.amountPaise ? write.paidOn : null);
		return {
			...found,
			status: 'filed',
			filedOn: found.filedOn ?? write.paidOn,
			reference: found.reference || write.reference,
			paidOn: full,
			paidPaise,
			paymentReference: write.reference,
			paidLate: !!full && full > found.due,
		};
	}

	/**
	 * NB-01: the key a challan's payment posts under: `<base>`, or `<base>:1`, `<base>:2`… after each undo of that
	 * same challan. The first of them that no undone (turned round) entry holds: a challan recorded again after an
	 * undo is a new entry, and the same press sent twice still lands on one key.
	 */
	private async postingKey(base: string): Promise<string> {
		for (let n = 0; ; n += 1) {
			const key = n ? `${base}:${n}` : base;
			const voucher = await this.ledger.voucherByKey(key);
			if (!voucher?.reversedById) return key;
		}
	}

	/**
	 * NB-01 (owner, 23 Dec 2026): a statutory payment recorded wrongly is undone here, never on its voucher's page.
	 * In one transaction its entry is turned round (`reverseByKey`, keyed, so a second run posts nothing) and the
	 * payment leaves the payments that count, only while it stands; the filing it made by being recorded goes back
	 * with it, so the return reads as before the payment. The same challan can then be recorded again. Refused when
	 * an accepted bank line is matched to the payment (`undo_bank_matched`) and when dated after today.
	 */
	async undoPayment(
		kind: StatutoryKind,
		period: string,
		write: StatutoryPaymentUndo,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<{ undone: boolean }> {
		const payment = (await this.filings.payments()).find(
			(p) =>
				p.kind === kind &&
				p.period === period &&
				p.reference === write.reference &&
				(!write.stateCode || p.stateCode === write.stateCode),
		);
		if (!payment) throw new NotFoundException(accountsRefusal('statutory_payment_not_found'));
		const base = `statutoryPayment:${[kind, period, payment.stateCode].filter(Boolean).join(':')}:${payment.reference}`;
		const key = await this.postingKey(base);
		const on = write.on ?? istDay(now);
		const hold = await this.ledger.undoHold([key], on, istDay(now));
		if (hold) throw refuse(hold);
		const by = principal?.userId ?? null;
		const undone = await this.tx.withTransaction(async (context) => {
			const reversal = await this.ledger.undoByKeys(
				[key],
				{ on, reason: `${NAME[payment.kind]} payment ${payment.reference} undone: ${write.reason}` },
				context,
				by,
				!!principal?.permissions.includes('accounts.lock'),
			);
			const taken = await this.filings.undoPayment(
				payment,
				{ on, reason: write.reason, at: now.toISOString(), by, voucherId: reversal?.id ?? null },
				context,
			);
			// Someone undid it at the same moment: this transaction is undone and theirs stands.
			if (!taken) throw new ConflictException(accountsRefusal('statutory_payment_not_found'));
			await this.log.append(
				by,
				'statutory.payment.undo',
				'statutoryPayment',
				base,
				[],
				{ reason: write.reason, on, amountPaise: payment.amountPaise, voucherId: payment.voucherId },
				context,
			);
			return taken;
		});
		return { undone };
	}

	/**
	 * F-19: a financial year's employees' PF and ESI by month, with the day each reached the fund; a return marked
	 * filed before payments were recorded counts its filing day (PF's ECR and ESI's challan are paid as they are filed).
	 */
	async late(year: string, now = new Date()): Promise<LateContribution[]> {
		const share = new Map(
			(await this.runs.list())
				.filter((r) => r.status === 'posted' || r.status === 'paid')
				.map((r) => [
					r.month,
					{
						pf: r.rows.reduce((sum, row) => sum + row.pfEmployeePaise, 0),
						esi: r.rows.reduce((sum, row) => sum + row.esiEmployeePaise, 0),
					},
				]),
		);
		const rows = (await this.returns.returns(now)).flatMap((r) =>
			(r.kind === 'pf' || r.kind === 'esi') && financialYearOf(r.period) === year
				? [
						{
							kind: r.kind,
							period: r.period,
							due: r.due,
							employeesSharePaise: share.get(r.period)?.[r.kind] ?? 0,
							paidOn: r.paidOn ?? r.filedOn,
						},
					]
				: [],
		);
		return lateContributions(rows, istDay(now));
	}
}

/**
 * Audit fixes V-20 and V-06 (12 Dec 2026): one list of every statutory payment and return falling due, from the three
 * places their due days were already kept (the GST calendar per GSTIN, TDS payable, the payroll returns), and the TAN
 * still to apply for once TDS was deducted.
 */
@Injectable()
export class StatutoryDuesService {
	constructor(
		@Inject(GstReturnsService) private readonly gst: Pick<GstReturnsService, 'calendar'>,
		@Inject(TdsService) private readonly tds: Pick<TdsService, 'payable' | 'tanDutySince'>,
		@Inject(PayrollReturnsService) private readonly returns: Pick<PayrollReturnsService, 'returns'>,
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile' | 'listRegistrations'>,
		/** Owner lock (12 Dec 2026): the TAN's last day is rule 114A's entry in the TDS due-date rules. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	async dues(withinDays: number, now = new Date()): Promise<StatutoryDues> {
		const [profile, registrations, tds, payroll, since] = await Promise.all([
			this.company.getProfile(),
			this.company.listRegistrations(),
			this.tds.payable(),
			this.returns.returns(now),
			this.tds.tanDutySince(),
		]);
		// The TAN's last day by the rule in force for the month of the first deduction under a TAN.
		const rules = since && !profile?.tan ? await this.templates.ruleSetEntries(TDS_DUE_RULE_SET) : [];
		const gst: { gstin: string; rows: Awaited<ReturnType<GstReturnsService['calendar']>>['rows'] }[] = [];
		const gstSkipped: string[] = [];
		for (const registration of registrations.filter((r) => r.active)) {
			try {
				gst.push(await this.gst.calendar({ gstRegistrationId: registration.id, chip: 'due' }, now));
			} catch (error) {
				// A GSTIN whose due-day rules are not installed is named, not a failure of the whole list.
				const message = (error as { response?: { message?: unknown } }).response?.message;
				if (message !== 'gst_due_dates_not_installed') throw error;
				gstSkipped.push(registration.gstin);
			}
		}
		return {
			rows: statutoryDues({ gst, tds, payroll }, istDay(now), withinDays),
			tanMissing: tanMissing(profile?.tan, since, rules),
			gstSkipped,
		};
	}
}

/** F-19: Payroll › Statutory returns: pay a return, and the employees' contributions paid late. */
@ApiTags(API_TAGS.payroll)
@Audience('admin')
@NotPlaceBound(
	'payroll is run for the whole company by the people given the Payroll permissions (Users and Roles round 2); a person’s shop decides their attendance, not who prepares their pay',
)
@Controller('admin/payroll/statutory')
export class StatutoryPaymentsController {
	constructor(
		@Inject(StatutoryPaymentsService)
		private readonly payments: Pick<StatutoryPaymentsService, 'pay' | 'late' | 'undoPayment'>,
	) {}

	@Get('late')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({
		operationId: 'payrollStatutoryLate',
		summary: 'Employees’ PF and ESI of a year with the day each was paid: the s.36(1)(va) list (F-19)',
	})
	late(@Query(new ZodValidationPipe(FinancialYearQuery)) query: FinancialYearQuery) {
		return this.payments.late(query.year);
	}

	@Post(':kind/:period/paid')
	@RequirePermissions('payroll.post')
	@ApiOperation({
		operationId: 'payrollStatutoryPaid',
		summary: 'Pay a PF, ESI, professional tax or welfare fund return (F-19)',
	})
	pay(
		@Param('kind', new ZodValidationPipe(StatutoryKind)) kind: StatutoryKind,
		@Param('period', new ZodValidationPipe(YearMonth)) period: string,
		@Body(new ZodValidationPipe(StatutoryPaymentWrite)) body: StatutoryPaymentWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.payments.pay(kind, period, body, principal);
	}

	@Post(':kind/:period/paid/undo')
	@RequirePermissions('payroll.post')
	@ApiOperation({
		operationId: 'payrollStatutoryPaidUndo',
		summary: 'Undo a statutory payment recorded wrongly: its entry is turned round and it can be recorded again',
	})
	undoPayment(
		@Param('kind', new ZodValidationPipe(StatutoryKind)) kind: StatutoryKind,
		@Param('period', new ZodValidationPipe(YearMonth)) period: string,
		@Body(new ZodValidationPipe(StatutoryPaymentUndo)) body: StatutoryPaymentUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.payments.undoPayment(kind, period, body, principal);
	}
}

/** V-20: Accounts › statutory payments and returns falling due, for the owner and the accountant. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/statutory-dues')
export class StatutoryDuesController {
	constructor(@Inject(StatutoryDuesService) private readonly service: Pick<StatutoryDuesService, 'dues'>) {}

	@EveryPlaceOnly('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'statutoryDues',
		summary: 'GST, TDS and payroll payments and returns due, overdue or soon, and a missing TAN (V-20, V-06)',
	})
	dues(@Query(new ZodValidationPipe(StatutoryDuesQuery)) query: StatutoryDuesQuery) {
		return this.service.dues(query.within);
	}
}
