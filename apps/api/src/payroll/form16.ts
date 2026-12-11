import { Controller, Get, Header, Inject, Injectable, NotFoundException, Param, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Employee, Form16Year, PayrollRow, PayrollRun } from '@saha-textile/contracts';
import {
	financialYearOf,
	type CompanyRepository,
	type EmployeeRepository,
	type PayrollRunRepository,
} from '@saha-textile/core-domain';
import type { FastifyReply } from 'fastify';

import { Audience, RequirePermissions } from '../auth/session.guard';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { form16Data } from '../documents/form16-print';
import { COMPANY_REPOSITORY, EMPLOYEE_REPOSITORY, PAYROLL_RUN_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { API_TAGS } from '../openapi-tags';
import { PayrollRulesService } from './payroll-rules.service';
import { taxWorkingFor, yearToDate } from './payroll.service';

const paise = (rupees: number) => Math.round(rupees * 100);
/** The quarter of the financial year a month falls in: April–June is 0, January–March 3. */
const quarterOf = (month: string) => Math.floor(((Number(month.slice(5, 7)) + 8) % 12) / 3);

/**
 * Revision 6, C6 (approved 2026-11-29): Form 16 Part B for a person and a year, worked out from the payroll as it was
 * posted: the year's salary and tax as the last month's run worked them, with every month's actual pay, and the TDS
 * deducted in each quarter. It can be made once the person's last month of the year (March, or the month they left) is
 * posted.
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
	) {}

	private async employee(id: string): Promise<Employee> {
		const found = await this.employees.get(id);
		if (!found) throw new NotFoundException(accountsRefusal('employee_not_found'));
		return found;
	}

	/** The posted or paid runs that paid the person. */
	private async paid(employeeId: string): Promise<PayrollRun[]> {
		return (await this.runs.list())
			.filter(
				(r) =>
					(r.status === 'posted' || r.status === 'paid') && r.rows.some((x) => x.employeeId === employeeId),
			)
			.sort((a, b) => a.month.localeCompare(b.month));
	}

	/** The person's last month in a year: March, or the month they left when that falls in it. */
	private lastMonth(e: Employee, year: string): string {
		const left = e.leftOn?.slice(0, 7);
		return left && financialYearOf(left) === year ? left : `${Number(year.slice(0, 4)) + 1}-03`;
	}

	/** The years whose Part B can be made, newest first, with the regime the last month used. */
	async years(employeeId: string): Promise<Form16Year[]> {
		const e = await this.employee(employeeId);
		const runs = await this.paid(e.id);
		const years = [...new Set(runs.map((r) => financialYearOf(r.month)))].sort().reverse();
		return years.flatMap((year) => {
			const last = this.lastMonth(e, year);
			const row = runs.find((r) => r.month === last)?.rows.find((x) => x.employeeId === e.id);
			return row ? [{ year, regime: row.tax?.regime ?? e.taxRegime, lastMonth: last }] : [];
		});
	}

	async pdf(employeeId: string, year: string): Promise<{ fileName: string; data: Uint8Array }> {
		const e = await this.employee(employeeId);
		const ready = (await this.years(e.id)).find((y) => y.year === year);
		if (!ready) throw new NotFoundException(accountsRefusal('form16_not_ready'));
		const runs = (await this.paid(e.id)).filter((r) => financialYearOf(r.month) === year);
		// Every run here paid the person, and the last month's run is among them (the year is ready).
		const rowOf = (run: PayrollRun) => run.rows.find((x) => x.employeeId === e.id) as PayrollRow;
		const last = rowOf(runs.find((r) => r.month === ready.lastMonth) as PayrollRun);
		const heads = last.headsPaise ?? {};
		const month = {
			grossPaise: last.grossPaise,
			pfPaise: last.pfEmployeePaise,
			ptPaise: last.ptPaise,
			hraPaise: heads['hra'] ?? 0,
			basicDaPaise: (heads['basic'] ?? 0) + (heads['da'] ?? 0),
		};
		const tax = taxWorkingFor({
			employee: e,
			month: ready.lastMonth,
			ytd: yearToDate(
				runs.filter((r) => r.month < ready.lastMonth),
				e.id,
			),
			thisMonth: month,
			fullMonth: month,
			rules: (await this.rules.forMonth(ready.lastMonth)).incomeTax,
			regime: ready.regime,
		});
		const quarter = (q: number) =>
			runs.filter((r) => quarterOf(r.month) === q).reduce((sum, r) => sum + rowOf(r).tdsPaise, 0);
		const quarters = [quarter(0), quarter(1), quarter(2), quarter(3)] as const;
		const declared = e.taxDeclarations.find((d) => d.year === year);
		const profile = await this.company.getProfile();
		const data = form16Data({
			// Locations brief §9b: Form 16 stays company-wide, under the TAN.
			seller: await this.formats.sellerOf({
				doc: 'form16',
				id: `${year}:${e.id}`,
				locationId: null,
				companyWide: true,
			}),
			employee: e,
			employer: { pan: profile?.pan ?? null, tan: profile?.tan ?? null },
			year,
			working: tax.working,
			previousSalaryPaise: paise(declared?.previousSalaryINR ?? 0),
			previousTdsPaise: paise(declared?.previousTdsINR ?? 0),
			quartersPaise: quarters,
		});
		return {
			fileName: `form16-part-b-${year}-${e.name.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`,
			data: await this.formats.renderActive('form16', data),
		};
	}
}

@ApiTags(API_TAGS.payroll)
@Audience('admin')
@Controller('admin/payroll/employees/:id/form16')
export class Form16Controller {
	constructor(@Inject(Form16Service) private readonly form16: Pick<Form16Service, 'years' | 'pdf'>) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'payrollForm16Years',
		summary: 'The years a person’s Form 16 Part B can be made for (C6)',
	})
	years(@Param('id') id: string) {
		return this.form16.years(id);
	}

	@Get(':year')
	@RequirePermissions('accounts.index')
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
