import { Body, Controller, Get, Header, Param, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AttendanceWrite,
	BonusPay,
	BonusUndo,
	EmployeeEdit,
	EmployeeWrite,
	FinancialYear,
	PayrollPostingUndo,
	PayrollStep,
	YearMonth,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { PayrollService } from './payroll.service';
import { NotPlaceBound } from '../locations/place.decorator';

/** Payroll (accounts brief S): employees, attendance and the monthly run. */
@ApiTags(API_TAGS.payroll)
@Audience('admin')
@NotPlaceBound(
	'payroll is run for the whole company by the people given the Payroll permissions (Users and Roles round 2); a person’s shop decides their attendance, not who prepares their pay',
)
@Controller('admin/payroll')
export class PayrollController {
	constructor(private readonly payroll: PayrollService) {}

	@Get('employees')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({
		operationId: 'payrollEmployees',
		summary: 'Employees, numbers masked unless the person may see them',
	})
	employees(@Principal() principal?: AuthenticatedPrincipal) {
		return this.payroll.listEmployees(principal);
	}

	@Post('employees')
	@AddsOnce<PayrollController>('payrollEmployee', ({ payroll }, { id, principal }) => payroll.added(id, principal))
	@RequirePermissions('payroll.edit')
	@ApiOperation({ operationId: 'payrollEmployeeCreate', summary: 'Add an employee' })
	createEmployee(
		@Body(new ZodValidationPipe(EmployeeWrite)) body: EmployeeWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.payroll.createEmployee(body, new Date(), principal);
	}

	@Put('employees/:id')
	@RequirePermissions('payroll.edit')
	@ApiOperation({ operationId: 'payrollEmployeeUpdate', summary: 'Change an employee (S3, S4)' })
	updateEmployee(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(EmployeeEdit)) body: EmployeeEdit,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.payroll.updateEmployee(id, body, new Date(), principal);
	}

	@Get('employees/:id/income-tax/:month')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({
		operationId: 'payrollIncomeTax',
		summary: 'An employee’s year of income tax worked both ways',
	})
	incomeTax(@Param('id') id: string, @Param('month', new ZodValidationPipe(YearMonth)) month: string) {
		return this.payroll.incomeTax(id, month);
	}

	@Get('bonus/:year')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({ operationId: 'payrollBonusYear', summary: 'The year’s statutory bonus per person' })
	bonusYear(@Param('year', new ZodValidationPipe(FinancialYear)) year: string) {
		return this.payroll.bonusYear(year);
	}

	@Post('bonus/:year/pay')
	@RequirePermissions('payroll.post')
	@ApiOperation({ operationId: 'payrollBonusPay', summary: 'Pay what is left of a year’s statutory bonus' })
	payBonus(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Body(new ZodValidationPipe(BonusPay)) body: BonusPay,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.payroll.payBonus(year, body, principal);
	}

	@Post('bonus/:year/undo')
	@RequirePermissions('payroll.post')
	@ApiOperation({ operationId: 'payrollBonusUndo', summary: 'Undo one payment of a year’s bonus, with a reason' })
	undoBonus(
		@Param('year', new ZodValidationPipe(FinancialYear)) year: string,
		@Body(new ZodValidationPipe(BonusUndo)) body: BonusUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.payroll.undoBonus(year, body, principal);
	}

	@Get('attendance/:month')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({ operationId: 'payrollAttendance', summary: 'A month’s attendance' })
	attendance(@Param('month', new ZodValidationPipe(YearMonth)) month: string) {
		return this.payroll.getAttendance(month);
	}

	@Put('attendance/:month')
	@RequirePermissions('payroll.edit')
	@ApiOperation({ operationId: 'payrollAttendanceSave', summary: 'Save or lock a month’s attendance' })
	saveAttendance(
		@Param('month', new ZodValidationPipe(YearMonth)) month: string,
		@Body(new ZodValidationPipe(AttendanceWrite)) body: AttendanceWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.payroll.saveAttendance(month, body, principal);
	}

	@Get('runs')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({ operationId: 'payrollRuns', summary: 'Payroll runs' })
	runs() {
		return this.payroll.listRuns();
	}

	@Get('runs/:month')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@ApiOperation({ operationId: 'payrollRun', summary: 'A month’s payroll run, or null' })
	run(
		@Param('month', new ZodValidationPipe(YearMonth)) month: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.payroll.getRun(month, principal);
	}

	@Post('runs/:month')
	@RequirePermissions('payroll.edit')
	@ApiOperation({ operationId: 'payrollPrepare', summary: 'Prepare a month’s payroll from its attendance' })
	prepare(@Param('month', new ZodValidationPipe(YearMonth)) month: string) {
		return this.payroll.prepare(month);
	}

	// Either permission opens the route; each step then asks for its own (the service): Approve for "Approve
	// payroll", Post and Mark paid for "Pay payroll". Someone may approve a run without being able to pay it.
	@Post('runs/:month/step')
	@RequirePermissions(['payroll.approve', 'payroll.post'])
	@ApiOperation({ operationId: 'payrollStep', summary: 'Approve, post or pay a month’s payroll' })
	step(
		@Param('month', new ZodValidationPipe(YearMonth)) month: string,
		@Body(new ZodValidationPipe(PayrollStep)) body: PayrollStep,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.payroll.step(month, body, principal);
	}

	@Post('runs/:month/posting/undo')
	@RequirePermissions('payroll.post')
	@ApiOperation({
		operationId: 'payrollPostingUndo',
		summary:
			'Undo a posted month’s posting while it is not paid: its entry is turned round and it is approved again',
	})
	undoPosting(
		@Param('month', new ZodValidationPipe(YearMonth)) month: string,
		@Body(new ZodValidationPipe(PayrollPostingUndo)) body: PayrollPostingUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.payroll.undoPosting(month, body, principal);
	}
}
