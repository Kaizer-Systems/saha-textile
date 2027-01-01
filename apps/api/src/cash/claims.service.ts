import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import type {
	ClaimDecisionWrite,
	ClaimList,
	ClaimListQuery,
	ExpenseClaim,
	ExpenseClaimWrite,
	PayrollRun,
} from '@saha-textile/contracts';
import {
	asksReason,
	claimApprovalPosting,
	claimPaymentPosting,
	hasLeft,
	istDay,
	type CashRepository,
	type CompanyRepository,
	type LocationRepository,
	type MediaAssetRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { addingOnce } from '../common/once/adding-once';
import { checkDay } from '../date-rules/check-day';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { stamped } from '../date-rules/date-stamp';
import {
	CASH_REPOSITORY,
	COMPANY_REPOSITORY,
	LOCATION_REPOSITORY,
	MEDIA_ASSET_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { BillRegister } from '../purchasing/bill-register';
import { isBank, ledgersUnder } from './cash-books';
import { CashPayments } from './cash-payments';
import { CashService, type CashAccess } from './cash.service';
import { StaffOwed } from './staff-owed';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/**
 * Staff expense claims (accounts brief O12): a staff member's own-pocket spend with its bill, approved by a manager
 * and paid back from petty cash, by bank, or with their next salary. Approval posts the expense, on the day it was
 * spent, against what is owed to them; paying back posts that away on its own day. One that goes with a salary is taken by the payroll run that is approved with
 * it, cleared by that run's posting and paid back when the run is.
 */
@Injectable()
export class ClaimsService {
	constructor(
		@Inject(CASH_REPOSITORY) private readonly repo: CashRepository,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(MEDIA_ASSET_REPOSITORY) private readonly media: Pick<MediaAssetRepository, 'findManyByIds'>,
		private readonly cash: CashService,
		private readonly ledger: LedgerService,
		private readonly numbers: DocumentNumbersService,
		private readonly log: EditLogService,
		/**
		 * A-68: the one register of supplier papers. A claim's bill photo is held in it, so the same photo cannot be
		 * claimed twice or also be paid from petty cash. Not optional to the API (a missing provider stops the start);
		 * only a service built by hand can lack it, and a claim then refuses instead of skipping the check.
		 */
		@Inject(BillRegister) private readonly billRegister: BillRegister | null = null,
		/**
		 * The employee behind a login, whose salary pays a claim back. The app always wires it; a service built by hand
		 * without it refuses that choice instead of leaving the claim unpaid.
		 */
		@Inject(StaffOwed) private readonly staffOwed: Pick<StaffOwed, 'employeeOf'> | null = null,
		/**
		 * Audit A-70: the day's limit on cash to one person, for a claim paid back from a cash box. The app always wires
		 * it; a service built by hand without it refuses that choice.
		 */
		@Inject(CashPayments) private readonly payments: Pick<CashPayments, 'answerFor'> | null = null,
		/** The date rules: nobody claims for a day after today, nor for one older than the claim limit without a reason. */
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check' | 'limits'> | null = null,
		/** The day the books start: a claim for an older spend is booked on it. */
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'> | null = null,
	) {}

	private get register(): BillRegister {
		if (!this.billRegister) throw refuse('bill_register_unavailable');
		return this.billRegister;
	}

	/** A claim for oneself, or (a manager) for another staff member, at a location the person may see. */
	async create(
		write: ExpenseClaimWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<ExpenseClaim> {
		const access = await this.cash.access(principal);
		if (!access.all && !access.locationIds.includes(write.locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		const staffUserId = write.staffUserId ?? access.userId;
		if (!staffUserId) throw refuse('staff_unknown');
		if (staffUserId !== access.userId && !access.manager)
			throw new ForbiddenException(accountsRefusal('claim_for_another'));
		const staffName = (await this.cash.names([staffUserId]))(staffUserId);
		if (!staffName) throw refuse('staff_unknown');
		const record = { forAnother: staffUserId !== access.userId };
		const stamp = await checkDay(this.dates, 'expenseClaim.spentOn', write.spentOn, principal, { record, now });
		const lateReason = await this.lateReason(write, record, principal, now);
		const head = ledgersUnder(await this.ledger.chart(), 'petty_expenses').find((l) => l.id === write.headLedgerId);
		if (!head) throw refuse('not_a_petty_head');
		const settings = await this.cash.settings();
		if (write.amountPaise > settings.rules.billPhotoOverPaise && !write.billMediaId)
			throw refuse('bill_photo_required');
		const bill = write.billMediaId ? (await this.media.findManyByIds([write.billMediaId]))[0] : null;
		if (write.billMediaId && !bill) throw refuse('bill_not_found');
		const id = `ec_${randomUUID()}`;
		const at = now.toISOString();
		// The bill's photo is held by this claim in the bill register (freed when the claim is rejected): checked here
		// in words, claimed in the claim's own transaction.
		const photoKeys = await this.register.photoKeys(write.billMediaId);
		await this.register.refuseIfSeen(photoKeys, null);
		const claimed = async (context: TransactionContext) => {
			const row: ExpenseClaim = {
				id,
				number: await this.numbers.issue(
					'expenseClaim',
					{ date: now, holder: { kind: 'expenseClaim', id }, by: access.userId },
					context,
				),
				staffUserId,
				staffName,
				locationId: write.locationId,
				headLedgerId: head.id,
				headName: head.name,
				amountPaise: write.amountPaise,
				whatFor: write.whatFor,
				billMediaId: write.billMediaId,
				billName: bill?.slug ?? null,
				spentOn: write.spentOn,
				...(lateReason ? { lateReason } : {}),
				status: 'waiting',
				payBack: null,
				payBoxId: null,
				bankLedgerId: null,
				payrollMonth: null,
				decidedAt: null,
				decidedBy: null,
				rejectReason: null,
				approvalVoucherId: null,
				paymentVoucherId: null,
				paidAt: null,
				createdAt: at,
				createdBy: access.userId,
				version: 0,
			};
			await this.repo.insertClaim(row, context);
			await this.register.hold(
				{ kind: 'expenseClaim', id, parentId: null, number: row.number, paperNumber: '' },
				photoKeys,
				context,
				now,
			);
			await this.log.append(
				access.userId,
				'cash.claim.create',
				'expenseClaim',
				id,
				[],
				stamped(
					{ number: row.number, amountPaise: row.amountPaise, ...(lateReason ? { lateReason } : {}) },
					stamp,
				),
				context,
			);
			return row;
		};
		return addingOnce(this.tx, 'cashClaim', claimed, (added) => added).catch(this.register.rethrow(null));
	}

	/**
	 * A spend older than the claim limit: the person themself can't claim it, and a manager who enters it for them says
	 * why it is claimed late. A reason sent for a day within the limit was not asked for, and isn't kept.
	 */
	private async lateReason(
		write: ExpenseClaimWrite,
		record: { forAnother: boolean },
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<string | null> {
		const person = datePersonOf(principal);
		const limits = await this.dates?.limits('expenseClaim.spentOn', { person, record, now });
		if (!limits || !asksReason(limits, write.spentOn)) return null;
		if (!write.lateReason) throw refuse('claim_late_reason_required');
		return write.lateReason;
	}

	private async claimFor(id: string, access: CashAccess, context?: TransactionContext): Promise<ExpenseClaim> {
		const claim = await this.repo.claim(id, context);
		if (!claim) throw new NotFoundException(accountsRefusal('expense_claim_not_found'));
		if (!access.all && !access.locationIds.includes(claim.locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		return claim;
	}

	async get(
		id: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<ExpenseClaim & { locationName: string }> {
		const access = await this.cash.access(principal);
		const claim = await this.claimFor(id, access);
		const place = (await this.locations.list()).find((l) => l.id === claim.locationId);
		return { ...claim, locationName: place?.name ?? '' };
	}

	/**
	 * Q10: a claim is a cost of the day the money was spent, whenever it is approved. Two claims saved before the date
	 * rules may lie outside the days the books take: one spent before they start is booked on their first day, one
	 * dated after today is booked today.
	 */
	private async bookedOn(claim: Pick<ExpenseClaim, 'spentOn'>, today: string): Promise<string> {
		const start = (await this.company?.getProfile())?.booksStartOn ?? '';
		const spent = claim.spentOn < start ? start : claim.spentOn;
		return spent < today ? spent : today;
	}

	/** O12 Approve (with how it is paid back) or Reject (with why): a manager's step, never on one's own claim. */
	async decide(
		id: string,
		write: ClaimDecisionWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<ExpenseClaim> {
		const access = await this.cash.access(principal);
		const chart = await this.ledger.chart();
		return this.tx.withTransaction(async (context) => {
			const decided = await this.decideIn(id, write, { access, chart, principal, now }, context);
			// The edit log's line is saved with the decision: both are kept, or neither is.
			await this.log.append(
				access.userId,
				`cash.claim.${write.decision}`,
				'expenseClaim',
				id,
				[],
				{ number: decided.number, status: decided.status },
				context,
			);
			return decided;
		});
	}

	/** The decision itself, inside its transaction. */
	private async decideIn(
		id: string,
		write: ClaimDecisionWrite,
		by: {
			access: CashAccess;
			chart: Awaited<ReturnType<LedgerService['chart']>>;
			principal: AuthenticatedPrincipal | undefined;
			now: Date;
		},
		context: TransactionContext,
	): Promise<ExpenseClaim> {
		const { access, chart, principal, now } = by;
		const claim = await this.claimFor(id, access, context);
		// Approved to go with a salary no payroll has taken yet (the person left before the next one, say): it can
		// still be paid back another way, once, and the payroll then finds it paid.
		const payNow =
			claim.status === 'approved' &&
			claim.payBack === 'salary' &&
			!claim.payrollRunId &&
			write.decision === 'approve' &&
			write.payBack !== 'salary';
		if (claim.status !== 'waiting' && !payNow)
			throw new ConflictException(accountsRefusal('expense_claim_decided'));
		// Two people stand behind every claim but an Administrator's: whoever spent or entered it, and whoever decides.
		if (!access.superAdmin && claim.staffUserId === access.userId)
			throw new ForbiddenException(accountsRefusal('claim_own_approval'));
		if (!access.superAdmin && claim.createdBy === access.userId)
			throw new ForbiddenException(accountsRefusal('claim_filed_approval'));
		const at = now.toISOString();
		const base = { ...claim, decidedAt: at, decidedBy: access.userId };
		if (write.decision === 'reject') {
			// A rejected claim frees its bill photo in the register, in the same transaction: the spend can be
			// claimed again correctly, or paid another way.
			await this.register.release({ kind: 'expenseClaim', id: claim.id }, context);
			return this.save({ ...base, status: 'rejected', rejectReason: write.reason }, write.version, context);
		}
		const today = istDay(now);
		// First of all that is saved: the person's cash of the day, when this claim is paid back in cash.
		const cashOverLimit =
			write.payBack === 'petty' ? await this.cashAnswer(claim, write, access, now, context) : null;
		const paying = { access, chart, now, late: !!principal?.permissions.includes('accounts.lock') };
		if (payNow)
			return this.payNow(
				{ ...claim, payBack: write.payBack, payrollMonth: null, employeeId: null, cashOverLimit },
				write,
				paying,
				context,
			);
		const approval = await this.ledger.post(
			{
				kind: 'journal',
				date: await this.bookedOn(claim, today),
				narration: `Expense claim ${claim.number} · ${claim.staffName} · ${claim.headName}`,
				lines: claimApprovalPosting(claim.headLedgerId, claim.amountPaise).map((line) => ({
					...line,
					locationId: claim.locationId,
				})),
				source: { type: 'expenseClaim', id: claim.id, number: claim.number },
				idempotencyKey: `expenseClaim:${claim.id}`,
				mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
				// The manager approves a spend, not a month of the books: a shut month moves it by itself to the
				// first open day, its true day in the entry's words.
				late: 'automatic',
			},
			context,
			access.userId,
		);
		const approved = { ...base, payBack: write.payBack, approvalVoucherId: approval.id, cashOverLimit };
		if (write.payBack === 'salary')
			return this.save(
				{
					...approved,
					status: 'approved',
					payrollMonth: today.slice(0, 7),
					employeeId: await this.salaried(claim.staffUserId, today),
				},
				write.version,
				context,
			);
		return this.payNow(approved, write, paying, context);
	}

	/** Audit A-70: cash to the person that day above the limit is paid only with an answer, which the claim keeps. */
	private async cashAnswer(
		claim: ExpenseClaim,
		write: Extract<ClaimDecisionWrite, { decision: 'approve' }>,
		access: CashAccess,
		now: Date,
		context: TransactionContext,
	) {
		if (!this.payments) throw refuse('cash_payments_unavailable');
		const employee = await this.staffOwed?.employeeOf(claim.staffUserId);
		return this.payments.answerFor(
			{
				day: istDay(now),
				to: {
					supplierId: null,
					employeeId: employee?.id ?? null,
					name: employee?.name ?? claim.staffName,
					pan: employee?.pan ?? null,
				},
				cashINR: claim.amountPaise / 100,
				pick: write.cashOverLimit,
				by: access.userId,
				at: now.toISOString(),
			},
			context,
		);
	}

	/** An approved claim paid back now, from a petty cash box or a bank: its payment posted once, by its own key. */
	private async payNow(
		approved: ExpenseClaim,
		write: Extract<ClaimDecisionWrite, { decision: 'approve' }>,
		by: { access: CashAccess; chart: Awaited<ReturnType<LedgerService['chart']>>; now: Date; late: boolean },
		context: TransactionContext,
	): Promise<ExpenseClaim> {
		const from = await this.payFrom(write, approved.amountPaise, by.chart, by.access, context);
		const payment = await this.ledger.post(
			{
				kind: 'payment',
				date: istDay(by.now),
				narration: `Expense claim ${approved.number} paid back · ${approved.staffName}`,
				lines: claimPaymentPosting(from.ledgerId, approved.amountPaise).map((line) => ({
					...line,
					locationId: from.locationId ?? approved.locationId,
				})),
				source: { type: 'expenseClaimPayment', id: approved.id, number: approved.number },
				idempotencyKey: `expenseClaimPayment:${approved.id}`,
				mayPostWhenClosed: by.late,
			},
			context,
			by.access.userId,
		);
		return this.save(
			{
				...approved,
				status: 'paid',
				payBoxId: from.boxId,
				bankLedgerId: from.boxId ? null : from.ledgerId,
				paymentVoucherId: payment.id,
				paidAt: by.now.toISOString(),
			},
			write.version,
			context,
		);
	}

	/** The employee whose salary pays a claim back: the login's own, and still paid one. */
	private async salaried(staffUserId: string, today: string): Promise<string> {
		const employee = (await this.staffOwed?.employeeOf(staffUserId)) ?? null;
		if (!employee) throw refuse('claim_staff_has_no_employee');
		if (hasLeft(employee, today)) throw refuse('claim_staff_has_left');
		return employee.id;
	}

	/** Approved claims waiting for a salary to pay them back, for a payroll run to hold. */
	waitingForSalary(): Promise<ExpenseClaim[]> {
		return this.repo.claimsForPayroll();
	}

	/**
	 * A payroll run approved: each claim on its payslips is taken by it, over the version read inside the approval's own
	 * transaction, so a claim is paid back by one run. One already taken, or no longer as the run holds it, throws
	 * `expense_claim_changed` and the approval rolls back.
	 */
	async takenByRun(run: Pick<PayrollRun, 'id' | 'month' | 'rows'>, context: TransactionContext): Promise<void> {
		for (const { claim, held, employeeId } of await this.onRun(run, context)) {
			const right =
				claim?.status === 'approved' &&
				claim.payBack === 'salary' &&
				!claim.payrollRunId &&
				claim.employeeId === employeeId &&
				claim.amountPaise === held.paise;
			if (!right) throw new Error('expense_claim_changed');
			await this.repo.saveClaim(
				{ ...claim, payrollRunId: run.id, payrollMonth: run.month },
				claim.version,
				context,
			);
		}
	}

	/** The run's salaries left the bank: the claims it took are paid back, by the same payment. */
	async paidByRun(
		run: Pick<PayrollRun, 'id' | 'month' | 'rows'>,
		paymentVoucherId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		for (const { claim } of await this.onRun(run, context)) {
			if (claim?.payrollRunId !== run.id || claim.status !== 'approved') throw new Error('expense_claim_changed');
			await this.repo.saveClaim(
				{ ...claim, status: 'paid', paymentVoucherId, paidAt: at },
				claim.version,
				context,
			);
		}
	}

	/** A run's claims as they stand, beside what its payslips hold of them. */
	private async onRun(run: Pick<PayrollRun, 'rows'>, context: TransactionContext) {
		const out = [];
		for (const row of run.rows)
			for (const held of row.claims ?? [])
				out.push({ held, employeeId: row.employeeId, claim: await this.repo.claim(held.claimId, context) });
		return out;
	}

	/** Where a claim is paid back from: a box with its sheet open, or a bank. */
	private async payFrom(
		write: Extract<ClaimDecisionWrite, { decision: 'approve' }>,
		amountPaise: number,
		chart: Awaited<ReturnType<LedgerService['chart']>>,
		access: CashAccess,
		context: TransactionContext,
	): Promise<{ ledgerId: string; boxId: string | null; locationId: string | null }> {
		if (write.payBack === 'petty') {
			if (!write.payBoxId) throw refuse('claim_needs_a_box');
			const box = await this.cash.boxIn(write.payBoxId, access, context);
			if (!(await this.repo.openSheet(box.id, context)))
				throw new ConflictException(accountsRefusal('cash_sheet_not_open'));
			// A-67: paid back only from a box that holds it.
			await this.cash.takeFromBox(box, amountPaise, access, context);
			return { ledgerId: box.ledgerId, boxId: box.id, locationId: box.locationId };
		}
		if (!write.bankLedgerId || !isBank(chart, write.bankLedgerId)) throw refuse('cash_move_needs_bank');
		return { ledgerId: write.bankLedgerId, boxId: null, locationId: null };
	}

	private async save(claim: ExpenseClaim, version: number, context: TransactionContext): Promise<ExpenseClaim> {
		return this.repo.saveClaim(claim, version, context).catch((error: unknown) => {
			if ((error as Error).message === 'expense_claim_changed')
				throw new ConflictException(accountsRefusal('expense_claim_changed'));
			throw error;
		});
	}

	async list(query: ClaimListQuery, principal: AuthenticatedPrincipal | undefined): Promise<ClaimList> {
		const access = await this.cash.access(principal);
		const [page, places] = await Promise.all([
			this.repo.listClaims({ ...query, locationIds: access.all ? null : access.locationIds }),
			this.locations.list(),
		]);
		const placeName = new Map(places.map((p) => [p.id, p.name]));
		return {
			items: page.items.map((c) => ({ ...c, locationName: placeName.get(c.locationId) ?? '' })),
			total: page.total,
			counts: page.counts,
		};
	}
}
