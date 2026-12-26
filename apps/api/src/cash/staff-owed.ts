import { Inject, Injectable } from '@nestjs/common';
import type { CashSheet, Employee } from '@saha-textile/contracts';
import {
	roundMoney,
	settledAs,
	shortageAdvanceId,
	type EmployeeRepository,
	type PayrollAdvanceRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { EMPLOYEE_REPOSITORY, PAYROLL_ADVANCE_REPOSITORY } from '../infra/tokens';

/**
 * What a staff member comes to owe through a cash box: the employee behind their login, and a shortage they answer
 * for, kept with their advances so that a payroll recovers it, or the money is received back.
 */
@Injectable()
export class StaffOwed {
	constructor(
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list' | 'get' | 'save'>,
		@Inject(PAYROLL_ADVANCE_REPOSITORY) private readonly advances: Pick<PayrollAdvanceRepository, 'insert'>,
	) {}

	/** The employee a login is linked to; null when it is nobody's on the payroll. */
	async employeeOf(userId: string): Promise<Employee | null> {
		return (await this.employees.list()).find((e) => e.userId === userId) ?? null;
	}

	/**
	 * A shortage recovered from a staff member, inside its settlement's transaction: an advance of its amount in their
	 * name, from the box, resting on the settlement's own entry (no second one), and the amount added to what they owe.
	 * Repaid in cash it is kept apart from what the payroll may take; through the payroll it is recovered by the month,
	 * at the monthly amount already agreed, or all of it when there is none. One settlement makes one advance (its id).
	 */
	async shortage(
		short: {
			employeeId: string;
			sheet: Pick<CashSheet, 'id' | 'date' | 'version' | 'explained'>;
			box: { name: string; ledgerId: string };
			amountPaise: number;
			repayBy: 'cash' | 'payroll';
			voucherId: string;
			on: string;
			by: string | null;
			now: Date;
		},
		context: TransactionContext,
	): Promise<void> {
		const employee = await this.employees.get(short.employeeId);
		if (!employee) throw new Error('employee_changed');
		const at = short.now.toISOString();
		await this.advances.insert(
			{
				id: shortageAdvanceId(settledAs(short.sheet)),
				employeeId: employee.id,
				givenOn: short.on,
				amountPaise: short.amountPaise,
				ledgerId: short.box.ledgerId,
				voucherId: short.voucherId,
				// The box's name and the sheet's day as they were when it was settled, kept as issued on purpose.
				note: `Cash short · ${short.box.name} · ${short.sheet.date}`,
				createdBy: short.by,
				createdAt: at,
			},
			context,
		);
		const amountINR = short.amountPaise / 100;
		const inCash = short.repayBy === 'cash';
		await this.employees.save(
			{
				...employee,
				advanceDueINR: roundMoney(employee.advanceDueINR + amountINR),
				repayInCashINR: roundMoney((employee.repayInCashINR ?? 0) + (inCash ? amountINR : 0)),
				advancePerMonthINR: inCash ? employee.advancePerMonthINR : employee.advancePerMonthINR || amountINR,
				updatedAt: at,
			},
			employee.version,
			context,
		);
	}
}
