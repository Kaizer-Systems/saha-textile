import {
	BadRequestException,
	Controller,
	Get,
	Header,
	Inject,
	Injectable,
	NotFoundException,
	Param,
	Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Employee, Form16Year, PayrollRow } from '@saha-textile/contracts';
import {
	TDS_DUE_RULE_SET,
	bonusPaidIn,
	broughtInMonths,
	daysOfMonth,
	financialYearMonths,
	financialYearOf,
	grossFor,
	incomeTaxDeducted,
	tdsReturnPeriods,
	type CompanyRepository,
	type EmployeeRepository,
	type PayrollRunRepository,
} from '@saha-textile/core-domain';
import type { FastifyReply } from 'fastify';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Audience, RequirePermissions } from '../auth/session.guard';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { form16Data } from '../documents/form16-print';
import { COMPANY_REPOSITORY, EMPLOYEE_REPOSITORY, PAYROLL_RUN_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { PayrollRulesService } from './payroll-rules.service';
import { taxWorkingFor, yearToDate } from './payroll.service';
import { NotPlaceBound } from '../locations/place.decorator';

const paise = (rupees: number) => Math.round(rupees * 100);

/** The part of a year (its months) a person was employed: from joining, or the year's first day, to leaving or its last. */
function employedInYear(e: Pick<Employee, 'joinedOn' | 'leftOn'>, months: readonly string[]) {
	const first = `${months[0]}-01`;
	const last = daysOfMonth(months.at(-1) as string).at(-1) as string;
	return {
		from: e.joinedOn > first ? e.joinedOn : first,
		to: e.leftOn && e.leftOn < last ? e.leftOn : last,
	};
}

/**
 * Revision 6, C6 (approved 2026-11-29): Form 16 Part B for a person and a year, worked out from the payroll as it was
 * posted: the year's salary and tax as the last month's run worked them, with every month's actual pay, and the TDS
 * deducted in each quarter. Pay brought in from before the books start is this employer's own and counts with it. It
 * can be made once the person's last month of the year (March, or the month they left) is posted or brought in.
 */
@Injectable()
export class Form16Service {
	constructor(
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'get'>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(PayrollRulesService) private readonly rules: Pick<PayrollRulesService, 'forMonth'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(DocumentFormatsService)
		private readonly formats: Pick<DocumentFormatsService, 'seller' | 'sellerOf' | 'renderActive'>,
		/** Owner lock (12 Dec 2026): the year's quarters are the TDS return rules' (RS-TDS-DUE), never coded. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	private async employee(id: string): Promise<Employee> {
		const found = await this.employees.get(id);
		if (!found) throw new NotFoundException(accountsRefusal('employee_not_found'));
		return found;
	}

	/**
	 * What this employer paid the person, month by month, oldest first: their rows of the posted and paid runs, and the
	 * pay brought in from before the books start.
	 */
	private async paid(e: Employee): Promise<{ month: string; row: PayrollRow }[]> {
		const runs = (await this.runs.list()).filter((r) => r.status === 'posted' || r.status === 'paid');
		const rows = runs.flatMap((r) =>
			r.rows.filter((x) => x.employeeId === e.id).map((row) => ({ month: r.month, row })),
		);
		return [...broughtInMonths(e, runs), ...rows].sort((a, b) => a.month.localeCompare(b.month));
	}

	/** The person's last month in a year: the year's last month, or the month they left when that falls in it. */
	private lastMonth(e: Employee, year: string): string {
		const left = e.leftOn?.slice(0, 7);
		return left && financialYearOf(left) === year ? left : (financialYearMonths(year).at(-1) as string);
	}

	/** The years whose Part B can be made, newest first, with the regime the last month used. */
	async years(employeeId: string): Promise<Form16Year[]> {
		const e = await this.employee(employeeId);
		const paid = await this.paid(e);
		const years = [...new Set(paid.map((r) => financialYearOf(r.month)))].sort().reverse();
		return years.flatMap((year) => {
			const last = this.lastMonth(e, year);
			const row = paid.find((r) => r.month === last)?.row;
			return row ? [{ year, regime: row.tax?.regime ?? e.taxRegime, lastMonth: last }] : [];
		});
	}

	async pdf(employeeId: string, year: string): Promise<{ fileName: string; data: Uint8Array }> {
		const e = await this.employee(employeeId);
		const ready = (await this.years(e.id)).find((y) => y.year === year);
		if (!ready) throw new NotFoundException(accountsRefusal('form16_not_ready'));
		const profile = await this.company.getProfile();
		// V-06 (audit, 12 Dec 2026): a certificate of tax deducted names the deductor's TAN (s.203A); none without it.
		if (!profile?.tan) throw new BadRequestException(accountsRefusal('form16_tan_missing'));
		const paid = (await this.paid(e)).filter((r) => financialYearOf(r.month) === year);
		// The last month is among them (the year is ready).
		const last = (paid.find((r) => r.month === ready.lastMonth) as { row: PayrollRow }).row;
		const heads = last.headsPaise ?? {};
		const month = {
			grossPaise: grossFor('tds', last),
			pfPaise: last.pfEmployeePaise,
			ptPaise: last.ptPaise,
			hraPaise: heads['hra'] ?? 0,
			basicDaPaise: (heads['basic'] ?? 0) + (heads['da'] ?? 0),
		};
		const months = financialYearMonths(year);
		const before = yearToDate(
			[],
			e.id,
			paid.filter((r) => r.month < ready.lastMonth),
		);
		// A bonus paid in the year is salary of the year, one paid after the person left as well.
		const bonusPaise = bonusPaidIn(e, months[0] as string, months.at(-1) as string);
		const tax = taxWorkingFor({
			employee: e,
			month: ready.lastMonth,
			ytd: { ...before, grossPaise: before.grossPaise + bonusPaise },
			thisMonth: month,
			fullMonth: month,
			rules: (await this.rules.forMonth(ready.lastMonth)).incomeTax,
			regime: ready.regime,
		});
		// The year's TDS by return period, as the TDS return rules in force for the year split it.
		const periods = tdsReturnPeriods(await this.templates.ruleSetEntries(TDS_DUE_RULE_SET), months);
		if (!periods) throw new BadRequestException(accountsRefusal('tds_due_dates_not_installed'));
		const quarters = periods.map((q) => ({
			from: q.from,
			to: q.to,
			paise: paid.filter((r) => q.months.includes(r.month)).reduce((sum, r) => sum + incomeTaxDeducted(r.row), 0),
		}));
		const declared = e.taxDeclarations.find((d) => d.year === year);
		const data = form16Data({
			// Locations brief §9b: Form 16 stays company-wide, under the TAN.
			seller: await this.formats.sellerOf({
				doc: 'form16',
				id: `${year}:${e.id}`,
				locationId: null,
				companyWide: true,
				// Worked out again at each print, for the person as registered today: no copy of an earlier print is kept.
				issuedAt: null,
			}),
			employee: e,
			employer: { pan: profile.pan, tan: profile.tan },
			year,
			employed: employedInYear(e, months),
			working: tax.working,
			previousSalaryPaise: paise(declared?.previousSalaryINR ?? 0),
			previousTdsPaise: paise(declared?.previousTdsINR ?? 0),
			quarters,
		});
		return {
			fileName: `form16-part-b-${year}-${e.name.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`,
			data: await this.formats.renderActive('form16', data),
		};
	}
}

@ApiTags(API_TAGS.payroll)
@Audience('admin')
@NotPlaceBound(
	'payroll is run for the whole company by the people given the Payroll permissions (Users and Roles round 2); a person’s shop decides their attendance, not who prepares their pay',
)
@Controller('admin/payroll/employees/:id/form16')
export class Form16Controller {
	constructor(@Inject(Form16Service) private readonly form16: Pick<Form16Service, 'years' | 'pdf'>) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({
		operationId: 'payrollForm16Years',
		summary: 'The years a person’s Form 16 Part B can be made for (C6)',
	})
	years(@Param('id') id: string) {
		return this.form16.years(id);
	}

	@Get(':year')
	@RequirePermissions('payroll.index')
	@ApiOperation({ operationId: 'payrollForm16', summary: 'A person’s Form 16 Part B for a year, as a PDF (C6)' })
	async pdf(@Param('id') id: string, @Param('year') year: string, @Res() reply: FastifyReply) {
		const file = await this.form16.pdf(id, year);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `attachment; filename="${file.fileName}"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(file.data));
	}
}
