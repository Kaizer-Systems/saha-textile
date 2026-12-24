import { randomUUID } from 'node:crypto';

import { BadRequestException, Controller, Get, Header, Inject, Injectable } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Employee, EmployeeWrite, OpeningPay, OpeningPaySetup } from '@saha-textile/contracts';
import {
	PAYROLL_EXPENSE_ROLES,
	broughtInMonths,
	financialYearOf,
	incomeTaxDeducted,
	monthsBeforeBooks,
	monthsRunFor,
	openingPayProblem,
	rolesOf,
	type AuditLogRepository,
	type CompanyRepository,
	type EmployeeRepository,
	type PayrollRunRepository,
} from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AUDIT_LOG_REPOSITORY, COMPANY_REPOSITORY, EMPLOYEE_REPOSITORY, PAYROLL_RUN_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';

const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
/** One year's record as text, so an untouched one is told from a changed one whatever order its keys arrive in. */
const asText = (opening: OpeningPay | undefined): string =>
	JSON.stringify(
		opening && {
			note: opening.note,
			months: [...opening.months]
				.sort((a, b) => a.month.localeCompare(b.month))
				.map((m) => [
					m.month,
					m.paidDays,
					...[m.heads.basic, m.heads.da, m.heads.hra, m.heads.special, m.heads.conveyance, m.heads.other],
					...[m.pfINR, m.esiINR, m.ptINR, m.tdsINR, m.bonusWagesINR, m.bonusProvidedINR],
				]),
		},
	) ?? '';
const yearsOf = (...records: (readonly OpeningPay[] | undefined)[]) => [
	...new Set(records.flatMap((list) => (list ?? []).map((o) => o.year))),
];
const of = (list: readonly OpeningPay[] | undefined, year: string) => list?.find((o) => o.year === year);

/**
 * GL-1: pay from before the books start, kept on the employee. It is saved with their record and checked here: only
 * the months of the year before the books start, only while the person was employed, and never a month a payroll run
 * here pays them for. Once a run of that year is approved with the person on it, its tax was worked out on the pay
 * brought in, so only someone who may lock the books changes it; the next run evens the tax out over the months left.
 * Each change is logged with the figures before and after and its reason.
 */
@Injectable()
export class OpeningPayService {
	constructor(
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list'>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(LedgerService) private readonly ledger: Pick<LedgerService, 'chart' | 'balances'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
	) {}

	/** The months to bring in, and what is brought in for everyone beside the opening balances it should agree with. */
	async setup(principal: AuthenticatedPrincipal | undefined): Promise<OpeningPaySetup> {
		const booksStartOn = (await this.company.getProfile())?.booksStartOn ?? null;
		const { year, months } = monthsBeforeBooks(booksStartOn);
		const runs = await this.runs.list();
		const people = (await this.employees.list())
			.map((e) => broughtInMonths(e, runs).filter((m) => months.includes(m.month)))
			.filter((mine) => mine.length > 0);
		const rows = people.flat().map((m) => m.row);
		return {
			booksStartOn,
			year,
			months,
			broughtIn: {
				people: people.length,
				grossPaise: rows.reduce((sum, r) => sum + r.grossPaise, 0),
				tdsPaise: rows.reduce((sum, r) => sum + incomeTaxDeducted(r), 0),
			},
			books: months.length ? await this.openingBalances(booksStartOn as string, principal) : null,
		};
	}

	/** Salaries and wages, and TDS payable, the day before the books start; null for someone who may not see the books. */
	private async openingBalances(
		booksStartOn: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<OpeningPaySetup['books']> {
		if (!principal?.permissions.includes('accounts.index')) return null;
		const { ledgers } = await this.ledger.chart();
		const balances = await this.ledger.balances(dayBefore(booksStartOn), principal);
		const held = (role: string) =>
			ledgers.filter((l) => rolesOf(l).includes(role)).reduce((sum, l) => sum + (balances[l.id] ?? 0), 0);
		// Salaries is a cost (a debit); TDS payable is owed (a credit), shown as the amount still to pay.
		return { salariesPaise: held(PAYROLL_EXPENSE_ROLES.salaries), tdsPayablePaise: 0 - held('tds_payable') };
	}

	/** Refuses pay from before the books start that is not right, before the employee is saved. */
	async check(
		before: Employee | null,
		write: Pick<EmployeeWrite, 'openingPay' | 'joinedOn' | 'leftOn'>,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<void> {
		// A save that sends nothing about it leaves what is kept as it is.
		const after = write.openingPay ?? before?.openingPay;
		const changed = yearsOf(before?.openingPay, after).filter(
			(year) => asText(of(before?.openingPay, year)) !== asText(of(after, year)),
		);
		const datesMoved = !!before && (before.joinedOn !== write.joinedOn || before.leftOn !== write.leftOn);
		if (!changed.length && !(datesMoved && after?.length)) return;
		const runs = await this.runs.list();
		const booksStartOn = (await this.company.getProfile())?.booksStartOn ?? null;
		const runMonths = before ? monthsRunFor(runs, before.id) : new Set<string>();
		const settled = before
			? monthsRunFor(
					runs.filter((r) => r.status !== 'draft'),
					before.id,
				)
			: new Set<string>();
		const maySettle = !!principal?.permissions.includes('accounts.lock');
		if (!maySettle && changed.some((year) => [...settled].some((month) => financialYearOf(month) === year)))
			throw new BadRequestException(accountsRefusal('opening_pay_settled'));
		for (const opening of after ?? []) {
			const problem = openingPayProblem(opening, {
				booksStartOn,
				roll: { joinedOn: write.joinedOn, leftOn: write.leftOn },
				runMonths,
			});
			if (problem) throw new BadRequestException(accountsRefusal(problem));
		}
	}

	/** Logs each year changed: what the months came to before and after, and the reason given. */
	async log(
		before: Employee | null,
		after: Employee,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<void> {
		const totals = (opening: OpeningPay | undefined) => {
			if (!opening) return null;
			const rows = broughtInMonths({ ...after, openingPay: [opening] }, []).map((m) => m.row);
			return {
				months: opening.months.length,
				grossPaise: rows.reduce((sum, r) => sum + r.grossPaise, 0),
				tdsPaise: rows.reduce((sum, r) => sum + r.tdsPaise, 0),
			};
		};
		for (const year of yearsOf(before?.openingPay, after.openingPay)) {
			const [was, is] = [of(before?.openingPay, year), of(after.openingPay, year)];
			if (asText(was) === asText(is)) continue;
			await this.audit.append({
				id: `aud_${randomUUID()}`,
				actorUserId: principal?.userId ?? null,
				targetUserId: null,
				audience: 'admin',
				action: 'payroll.opening_pay.saved',
				entityType: 'employee',
				entityId: after.id,
				severity: 'info',
				retentionTier: 'books',
				diffs: [{ field: 'openingPay', before: totals(was), after: totals(is) }],
				metadata: { year, reason: is?.note ?? '' },
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: now.toISOString(),
			});
		}
	}
}

/** GL-1: what the employee form asks for pay from before the books start. */
@ApiTags(API_TAGS.payroll)
@Audience('admin')
@NotPlaceBound(
	'payroll is run for the whole company by the people given the Payroll permissions (Users and Roles round 2); a person’s shop decides their attendance, not who prepares their pay',
)
@Controller('admin/payroll/opening-pay')
export class OpeningPayController {
	constructor(@Inject(OpeningPayService) private readonly openingPay: Pick<OpeningPayService, 'setup'>) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({
		operationId: 'payrollOpeningPay',
		summary:
			'The months before the books start to bring pay in for, and what is brought in against the opening balances',
	})
	setup(@Principal() principal?: AuthenticatedPrincipal) {
		return this.openingPay.setup(principal);
	}
}
