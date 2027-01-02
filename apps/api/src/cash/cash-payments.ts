import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import {
	CASH_NOT_DEDUCTIBLE,
	type CashOverLimit,
	type CashOverLimitChoices,
	type CashOverLimitChoicesQuery,
} from '@saha-textile/contracts';
import {
	CASH_EXCEPTIONS_SET,
	cashExceptionCovers,
	cashPaidOver,
	cashPaidTo,
	panOf,
	payeeKeys,
	type CashPayee,
	type CashRepository,
	type SupplierRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { CASH_REPOSITORY, SUPPLIER_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { ledgersUnder, othersBoxLedgers } from './cash-books';
import { CashService } from './cash.service';

const paise = (inr: number): number => Math.round(inr * 100);
const refuse = (code: string, params?: Record<string, string | number>) =>
	new BadRequestException(accountsRefusal(code, params));

/** What the edit log keeps of a payment above the limit; nothing for one within it. */
export const overLimitFacts = (answer: CashOverLimit | null | undefined): Record<string, string | number> =>
	answer ? { cashLimitINR: answer.limitINR, cashOverLimit: answer.exception?.name ?? CASH_NOT_DEDUCTIBLE } : {};

/**
 * Who is paid: a supplier by their record, an employee by theirs (with the PAN on it), or the name typed on a petty
 * expense with the GSTIN on its bill.
 */
export interface PaidTo {
	supplierId: string | null;
	employeeId?: string | null;
	name: string;
	gstin?: string | null;
	pan?: string | null;
}

/**
 * A payment in cash to a supplier, an employee or a petty payee: which cash it leaves, and the income-tax limit on cash to one
 * person in a day (rule data `cash_payment_one_person`, read by the payment's own day). Above the limit the payment is
 * allowed, and the law takes the expense away: so it is recorded only with one of the exceptions of that day
 * (RS-CASH-EXCEPTIONS), or as paid anyway and not deductible, and the answer stays on the payment (audit A-70; owner,
 * 24 Dec 2026).
 */
@Injectable()
export class CashPayments {
	constructor(
		@Inject(CASH_REPOSITORY)
		private readonly repo: Pick<CashRepository, 'takeTurns' | 'cashPaid' | 'boxes'>,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'findById'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'limitOn' | 'rulesOn'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'chart'>,
		@Inject(CashService) private readonly cash: Pick<CashService, 'access'>,
	) {}

	/**
	 * The cash a payment leaves: the ledger named, a cash box of a location the person works at or another active ledger
	 * under Cash in hand; else the one playing "cash". A box of another location is refused marked `cashBox`, so the
	 * screen says it is the box, not the record, that the person can't use.
	 */
	async leaves(
		ledgerId: string | null | undefined,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ id: string } | { role: 'cash' }> {
		if (!ledgerId) return { role: 'cash' };
		if (!ledgersUnder(await this.ledger.chart(), 'cash_in_hand').some((ledger) => ledger.id === ledgerId))
			throw refuse('payment_needs_a_cash_ledger');
		const { all, locationIds } = await this.cash.access(principal);
		if (othersBoxLedgers(await this.repo.boxes(), { all, ids: locationIds }).includes(ledgerId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope', { cashBox: 1 }));
		return { id: ledgerId };
	}

	private async payeeOf(to: PaidTo): Promise<CashPayee> {
		const supplier = to.supplierId ? await this.suppliers.findById(to.supplierId) : null;
		return {
			supplierId: to.supplierId,
			employeeId: to.employeeId ?? null,
			pan: panOf(supplier ?? { pan: to.pan ?? null, gstin: to.gstin ?? null })?.toUpperCase() || null,
			name: supplier?.legalName ?? to.name,
		};
	}

	/** The limit of a day and the cash a person was paid that day already, in rupees, for the petty cash checks. */
	async today(day: string, to: PaidTo): Promise<{ limitINR: number | null; paidINR: number }> {
		const [limitINR, sameDay, payee] = await Promise.all([
			this.templates.limitOn('cash_payment_one_person', day),
			this.repo.cashPaid(day, day),
			this.payeeOf(to),
		]);
		return { limitINR, paidINR: cashPaidTo(payee, sameDay) / 100 };
	}

	/** What a payment of that day above the limit may be answered with; an exception with a limit of its own only within it. */
	async choices(query: CashOverLimitChoicesQuery): Promise<CashOverLimitChoices> {
		return {
			limitINR: await this.templates.limitOn('cash_payment_one_person', query.day),
			exceptions: (await this.exceptions(query.day, paise(query.totalINR))).map(({ entry }) => ({
				key: entry.key,
				name: entry.name,
			})),
		};
	}

	private async exceptions(day: string, totalPaise: number) {
		return (await this.templates.rulesOn(CASH_EXCEPTIONS_SET, day)).filter(({ entry }) =>
			cashExceptionCovers(entry, totalPaise),
		);
	}

	/**
	 * Called first in the payment's transaction, before anything of it is saved. It takes the payee's turn for the day
	 * (by PAN, supplier and name, whichever are known), then adds up their cash of that day over every kind of payment,
	 * so two payments to one person at once, from two people or two API copies, are judged one after the other. Within
	 * the limit: null, whatever was picked. Above it: the answer to keep on the payment, or a refusal with the figures
	 * the screen asks with.
	 */
	async answerFor(
		payment: {
			/** The day the cash was paid. */
			day: string;
			to: PaidTo;
			cashINR: number;
			pick: string | null | undefined;
			by: string | null;
			at: string;
		},
		context: TransactionContext,
	): Promise<CashOverLimit | null> {
		const [answer] = await this.answersFor({ ...payment, paid: [payment] }, context);
		return answer as CashOverLimit | null;
	}

	/**
	 * The same for cash handed to several people in one press (a month's salaries, a bonus): an answer for each, in the
	 * order given. Everyone above the limit is named in one question, and the one choice answers for all of them: an
	 * exception has to cover the largest of their totals.
	 */
	async answersFor(
		payment: {
			day: string;
			paid: readonly { to: PaidTo; cashINR: number }[];
			pick: string | null | undefined;
			by: string | null;
			at: string;
		},
		context: TransactionContext,
	): Promise<(CashOverLimit | null)[]> {
		const people = [];
		for (const { to, cashINR } of payment.paid)
			people.push({ payee: await this.payeeOf(to), paise: paise(cashINR) });
		await this.repo.takeTurns(
			people.flatMap(({ payee }) => payeeKeys(payee)).map((key) => `payee:${payment.day}:${key}`),
			payment.day,
			context,
		);
		const limitINR = await this.templates.limitOn('cash_payment_one_person', payment.day);
		if (limitINR === null) return people.map(() => null);
		const sameDay = await this.repo.cashPaid(payment.day, payment.day, context);
		const overs = people.map((person) => cashPaidOver({ limitPaise: paise(limitINR), sameDay, ...person }));
		const above = people.filter((_, i) => overs[i]);
		if (!above.length) return overs.map(() => null);
		const largestPaise = Math.max(...overs.map((over) => over?.totalPaise ?? 0));
		if (!payment.pick)
			throw refuse('cash_payment_over_limit', {
				payee: above.map(({ payee }) => payee.name).join(', '),
				...(above.length > 1 ? { people: above.length } : {}),
				day: payment.day,
				limitINR,
				totalINR: largestPaise / 100,
			});
		const picked =
			payment.pick === CASH_NOT_DEDUCTIBLE
				? null
				: (await this.exceptions(payment.day, largestPaise)).find(({ entry }) => entry.key === payment.pick);
		if (picked === undefined) throw refuse('cash_exception_not_offered');
		const answer = {
			// Copied value: the exception as its rule stands on the payment's day, kept as answered on purpose.
			exception: picked && {
				key: picked.entry.key,
				name: picked.entry.name,
				source: picked.entry.source,
				ruleSet: picked.ref.setCode,
				version: picked.ref.version,
			},
			limitINR,
			at: payment.at,
			by: payment.by,
		};
		return overs.map((over) => over && { ...answer, paidBeforeINR: over.beforePaise / 100 });
	}
}
