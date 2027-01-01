import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import type {
	PettyCheck,
	PettyExpense,
	PettyExpenseWrite,
	PettyList,
	PettyListQuery,
	RefillPreview,
	RefillWrite,
} from '@saha-textile/contracts';
import {
	BLOCKED_CREDIT_SET,
	gstInside,
	gstRatesOn,
	istDay,
	ledgersOfRule,
	pettyClaimProblem,
	pettyPosting,
	rateNotInForce,
	rateNotInForceWords,
	refillOf,
	reverseChargeFallsOn,
	termsOn,
	usuallyBlocked,
	withinCashLimit,
	type CashRepository,
	type CompanyRepository,
	type LocationRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { gstLaw } from '../gst/gst-law-entries';
import { CASH_REPOSITORY, COMPANY_REPOSITORY, LOCATION_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { BillRegister } from '../purchasing/bill-register';
import { isBank, ledgersUnder, stateOf } from './cash-books';
import { CashPayments, overLimitFacts } from './cash-payments';
import { CashService } from './cash.service';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));

/**
 * Petty expenses (accounts brief O4) paid from a box's open sheet, and refills of a fixed float (O13). Each posts its
 * own voucher in the same step, so its line lands on the sheet by itself.
 */
@Injectable()
export class PettyService {
	constructor(
		@Inject(CASH_REPOSITORY) private readonly repo: CashRepository,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getRegistration'>,
		private readonly cash: CashService,
		private readonly ledger: LedgerService,
		private readonly templates: AccountsTemplatesService,
		private readonly numbers: DocumentNumbersService,
		private readonly log: EditLogService,
		/**
		 * A-28, A-68: the one register of supplier papers, shared with purchase entries, expense bills and claims. Not
		 * optional to the API (a missing provider stops the start); only a service built by hand can lack it, and a
		 * payment then refuses instead of skipping the check.
		 */
		@Inject(BillRegister) private readonly billRegister: BillRegister | null = null,
		/**
		 * A-70: the income-tax limit on cash to one person in a day, over every kind of payment. Not optional to the API
		 * (a missing provider stops the start); a service built by hand without it refuses to pay instead of skipping it.
		 */
		@Inject(CashPayments) private readonly cashPayments: Pick<CashPayments, 'today' | 'answerFor'> | null = null,
		/** The date rules: a supplier's bill is not dated after today. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	private get payments(): Pick<CashPayments, 'today' | 'answerFor'> {
		if (!this.cashPayments) throw refuse('cash_limit_unavailable');
		return this.cashPayments;
	}

	private get register(): BillRegister {
		if (!this.billRegister) throw refuse('bill_register_unavailable');
		return this.billRegister;
	}

	/** Audit A-71: why a head's input tax is usually blocked on a bill of that date, by RS-ITC-BLOCKED; null when it isn't. */
	private async blockedOn(headLedgerId: string, billDate: string) {
		const head = (await this.ledger.chart()).ledgers.find((l) => l.id === headLedgerId);
		return usuallyBlocked(
			await this.templates.ruleSetEntries(BLOCKED_CREDIT_SET),
			head?.systemKey ?? null,
			billDate,
		);
	}

	/**
	 * O4's checks: today's cash to the payee (petty cash and bills) against the limit, above which paying asks for an
	 * exception or "paid anyway" (A-70); an open sheet; and whether a bill is needed. For a GST bill (`of`), the rates of
	 * its date and whether the head's input tax is usually blocked.
	 */
	async check(
		boxId: string,
		paidTo: string,
		amountPaise: number,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
		of: { headLedgerId?: string; billDate?: string } = {},
	): Promise<PettyCheck> {
		const access = await this.cash.access(principal);
		const box = await this.cash.boxIn(boxId, access);
		const today = istDay(now);
		const [paid, open, settings] = await Promise.all([
			this.payments.today(today, { supplierId: null, name: paidTo }),
			this.repo.openSheet(box.id),
			this.cash.settings(),
		]);
		const paidToday = Math.round(paid.paidINR * 100);
		const limitPaise = paid.limitINR === null ? null : Math.round(paid.limitINR * 100);
		const billDate = of.billDate ?? today;
		const gstRates = gstRatesOn(billDate, await gstLaw(this.templates));
		const creditBlocked = of.headLedgerId ? await this.blockedOn(of.headLedgerId, billDate) : null;
		return {
			paidTodayPaise: paidToday,
			limitPaise,
			withinLimit: withinCashLimit(paidToday, amountPaise, limitPaise),
			sheetOpen: !!open,
			openedAt: open?.openedAt ?? null,
			billNeeded: amountPaise > settings.rules.billPhotoOverPaise,
			billOverPaise: settings.rules.billPhotoOverPaise,
			gstRates,
			creditBlocked,
		};
	}

	/** One petty expense, for someone who sees its box. */
	async one(id: string, principal: AuthenticatedPrincipal | undefined): Promise<PettyExpense> {
		const expense = stillThere(await this.repo.petty(id));
		await this.cash.boxIn(expense.boxId, await this.cash.access(principal));
		return expense;
	}

	/** O4 "Pay from the till": numbered, posted to its head (with input GST on a GST bill), from the box's open sheet. */
	async pay(
		write: PettyExpenseWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<PettyExpense> {
		const access = await this.cash.access(principal);
		const box = await this.cash.boxIn(write.boxId, access);
		const checks = await this.check(box.id, write.paidTo, write.amountPaise, principal, now);
		if (!checks.sheetOpen) throw new ConflictException(accountsRefusal('cash_sheet_not_open'));
		if (checks.billNeeded && !write.billMediaId) throw refuse('bill_photo_required');
		const chart = await this.ledger.chart();
		const head = ledgersUnder(chart, 'petty_expenses').find((l) => l.id === write.headLedgerId);
		if (!head) throw refuse('not_a_petty_head');
		const stamp = write.gst
			? await checkDay(this.dates, 'petty.billDate', write.gst.billDate, principal, { now, path: 'gst.billDate' })
			: null;
		const gst = write.gst ? await this.gstOf(write.gst, write.amountPaise, box.locationId, head.id) : null;
		const today = istDay(now);
		const id = `pc_${randomUUID()}`;
		// The supplier's bill (a GST bill names its GSTIN, number and date) and the bill's photo are held in the bill
		// register by this expense: the same bill or photo cannot be paid again from petty cash, nor stand as a
		// purchase entry, an expense bill or a staff claim. Checked here in words; claimed in the payment's transaction.
		const photoKeys = await this.register.photoKeys(write.billMediaId);
		if (write.billMediaId && !photoKeys.length) throw refuse('bill_not_found');
		const billKeys = [
			...(gst
				? await this.register.paperKeys({
						paper: 'bill',
						supplierId: null,
						supplierGstin: gst.supplierGstin,
						number: gst.billNumber,
						date: gst.billDate,
					})
				: []),
			...photoKeys,
		];
		await this.register.refuseIfSeen(billKeys, null);
		const paid = async (context: TransactionContext) => {
			// Closed since the checks: nothing is paid from a closed till.
			const sheet = await this.repo.openSheet(box.id, context);
			if (!sheet) throw new ConflictException(accountsRefusal('cash_sheet_not_open'));
			// A-67: the box holds it. A-70: the payee's cash of the day is added up here, in the payee's turn, so of two
			// payments to one person at once (two tills, a till and a bill, two API copies) the second is asked about.
			await this.cash.takeFromBox(box, write.amountPaise, access, context);
			const cashOverLimit = await this.payments.answerFor(
				{
					day: today,
					to: { supplierId: null, name: write.paidTo, gstin: gst?.supplierGstin ?? null },
					cashINR: write.amountPaise / 100,
					pick: write.cashOverLimit,
					by: access.userId,
					at: now.toISOString(),
				},
				context,
			);
			// A payment that names no supplier's bill has nothing to know it by: the same payee and amount on one day is
			// asked about, in the same turn, and goes on with the reason (kept in the edit log).
			const same = write.gst
				? null
				: await this.repo.pettySameOn(today, write.paidTo, write.amountPaise, context);
			if (same && !write.sameAgainReason)
				throw new ConflictException(accountsRefusal('petty_same_payment', { number: same }));
			const number = await this.numbers.issue(
				'pettyExpense',
				{ date: now, holder: { kind: 'pettyExpense', id }, by: access.userId },
				context,
			);
			const voucher = await this.cash.post(
				{
					date: today,
					lines: pettyPosting({ headLedgerId: head.id, amountPaise: write.amountPaise, gst }, box.ledgerId),
				},
				box,
				{
					narration: `Petty expense · ${head.name} · ${write.paidTo}`,
					source: { type: 'pettyExpense', id, number },
					key: `pettyExpense:${id}`,
					stamp,
					party: write.paidTo,
					kind: 'payment',
					by: access.userId,
					context,
				},
			);
			const row: PettyExpense = {
				id,
				number,
				boxId: box.id,
				sheetId: sheet.id,
				locationId: box.locationId,
				date: today,
				headLedgerId: head.id,
				headName: head.name,
				amountPaise: write.amountPaise,
				paidTo: write.paidTo,
				whatFor: write.whatFor,
				billMediaId: write.billMediaId,
				gst,
				voucherId: voucher.id,
				refillId: null,
				cashOverLimit,
				createdAt: now.toISOString(),
				createdBy: access.userId,
			};
			await this.repo.insertPetty(row, context);
			await this.register.hold(
				{ kind: 'pettyExpense', id, parentId: null, number, paperNumber: gst?.billNumber ?? '' },
				billKeys,
				context,
				now,
			);
			await this.log.append(
				access.userId,
				'cash.petty.pay',
				'pettyExpense',
				id,
				[],
				{
					number: row.number,
					amountPaise: row.amountPaise,
					box: box.name,
					...(same ? { besides: same, reason: write.sameAgainReason } : {}),
					...overLimitFacts(row.cashOverLimit),
				},
				context,
			);
			return row;
		};
		return addingOnce(this.tx, 'pettyExpense', paid, (added) => added).catch(this.register.rethrow(null));
	}

	/**
	 * A GST bill: the tax inside the amount, split by whether the supplier is in our State, and whether it is claimed. The
	 * law allows credit only on a bill naming our GSTIN, at a place with a registration to claim it, and usually none on
	 * a marked head (food and drink), where a claim says why (audit A-71). Tax not claimed stays in the expense.
	 *
	 * NB-09: a bill with no GST on it, on a head that holds a service we pay the GST on whoever supplies it, is entered as
	 * an expense bill, where that tax is booked with its self-invoice; petty cash books none.
	 */
	private async gstOf(
		bill: NonNullable<PettyExpenseWrite['gst']>,
		amountPaise: number,
		locationId: string,
		headLedgerId: string,
	): Promise<NonNullable<PettyExpense['gst']>> {
		const location = (await this.locations.list()).find((l) => l.id === locationId);
		const registration = location?.gstRegistrationId
			? await this.company.getRegistration(location.gstRegistrationId)
			: null;
		if (!registration && bill.credit === 'claim') throw refuse('petty_gst_needs_our_gstin');
		const problem = pettyClaimProblem(bill, await this.blockedOn(headLedgerId, bill.billDate));
		if (problem) throw refuse(problem);
		// Owner lock (12 Dec 2026): the rate must be one RS-GST puts in force on the supplier's bill date.
		const offRate = rateNotInForce(bill.ratePercent, bill.billDate, await gstLaw(this.templates));
		if (offRate)
			throw new BadRequestException(
				codedRefusal('gst_rate_not_in_force', rateNotInForceWords(offRate), 'gst.ratePercent'),
			);
		const ourState = registration ? stateOf(registration.gstin) : location?.stateCode;
		const interState = stateOf(bill.supplierGstin) !== ourState;
		if (!bill.ratePercent && registration) {
			const buyer = termsOn(registration, bill.billDate)?.kind ?? null;
			const head = (await this.ledger.chart()).ledgers.find((l) => l.id === headLedgerId);
			const onUs = (await this.templates.rulesOn('RS-RCM', bill.billDate)).find(
				({ entry }) =>
					entry.reverseCharge?.supplier === 'any' &&
					reverseChargeFallsOn(entry, buyer) &&
					!!head &&
					ledgersOfRule(entry, [head]).length > 0,
			);
			if (onUs) throw refuse('petty_reverse_charge_needs_bill');
		}
		return { ...bill, ...gstInside(amountPaise, bill.ratePercent, interState) };
	}

	async list(query: PettyListQuery, principal: AuthenticatedPrincipal | undefined): Promise<PettyList> {
		const access = await this.cash.access(principal);
		const boxes = (await this.repo.boxes()).filter((b) => access.all || access.locationIds.includes(b.locationId));
		const boxIds = query.boxId
			? boxes.filter((b) => b.id === query.boxId).map((b) => b.id)
			: boxes.map((b) => b.id);
		const page = await this.repo.listPetty({ ...query, boxIds: access.all && !query.boxId ? null : boxIds });
		const boxName = new Map(boxes.map((b) => [b.id, b.name]));
		const nameOf = await this.cash.names(page.items.map((p) => p.createdBy));
		return {
			...page,
			items: page.items.map((p) => ({ ...p, boxName: boxName.get(p.boxId) ?? '', byName: nameOf(p.createdBy) })),
		};
	}

	/** O13: what a fixed float spent since its last refill, by head, and what brings it back to its float. */
	async refillPreview(boxId: string, principal: AuthenticatedPrincipal | undefined): Promise<RefillPreview> {
		const access = await this.cash.access(principal);
		const box = await this.cash.boxIn(boxId, access);
		if (box.kind !== 'fixed_float') throw refuse('not_a_fixed_float');
		const [book, spent] = await Promise.all([this.cash.bookOf(box), this.repo.pettySinceRefill(box.id)]);
		return { box, ...refillOf(box.floatPaise, book, spent) };
	}

	/** O13 Refill: the float back from a bank (a cash withdrawal), and the expenses it covers marked as refilled. */
	async refill(
		boxId: string,
		write: RefillWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<RefillPreview> {
		const access = await this.cash.access(principal);
		const box = await this.cash.boxIn(boxId, access);
		if (box.kind !== 'fixed_float') throw refuse('not_a_fixed_float');
		if (!isBank(await this.ledger.chart(), write.fromLedgerId)) throw refuse('cash_move_needs_bank');
		const refillId = `rfl_${randomUUID()}`;
		const refilled = async (context: TransactionContext) => {
			const spent = await this.repo.pettySinceRefill(box.id, context);
			await this.cash.post(
				{
					date: istDay(now),
					lines: [
						{ ledger: { id: box.ledgerId }, debitPaise: write.amountPaise, creditPaise: 0 },
						{ ledger: { id: write.fromLedgerId }, debitPaise: 0, creditPaise: write.amountPaise },
					],
				},
				box,
				{
					narration: `Petty cash refill · ${box.name}`,
					source: { type: 'pettyRefill', id: refillId, number: null },
					key: `pettyRefill:${refillId}`,
					kind: 'contra',
					by: access.userId,
					context,
				},
			);
			await this.repo.markRefilled(
				spent.map((p) => p.id),
				refillId,
				context,
			);
			await this.log.append(
				access.userId,
				'cash.petty.refill',
				'cashBox',
				box.id,
				[],
				{ amountPaise: write.amountPaise },
				context,
			);
		};
		await addingOnce(this.tx, 'pettyRefill', refilled, () => ({ id: refillId }));
		return this.refillPreview(boxId, principal);
	}
}
