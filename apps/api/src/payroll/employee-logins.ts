import { Controller, Get, Header, Inject, Injectable } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { EmployeeLoginChoice } from '@saha-textile/contracts';
import type { AdminUserRepository, EmployeeRepository } from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import { Audience, RequirePermissions } from '../auth/session.guard';
import { personName } from '../cash/cash-books';
import { ADMIN_USER_REPOSITORY, EMPLOYEE_REPOSITORY } from '../infra/tokens';
import { NotPlaceBound } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';

/** How many accounts are read at a time. */
const PAGE = 100;

/**
 * The logins an employee can be linked to (the employee form's Login list): every admin account by name, with the
 * employee each is linked to already, whether it can sign in and whether it may mark its own days. Linking is the employee's own save, which refuses a login another employee has;
 * this list is what lets the person who keeps the employees pick one without the right to open Users.
 */
@Injectable()
export class EmployeeLoginsService {
	constructor(
		@Inject(ADMIN_USER_REPOSITORY) private readonly users: Pick<AdminUserRepository, 'list'>,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list'>,
		@Inject(AccessService) private readonly access: Pick<AccessService, 'holdersOf'>,
	) {}

	async choices(): Promise<EmployeeLoginChoice[]> {
		const linked = new Map(
			(await this.employees.list()).flatMap((e) => (e.userId ? [[e.userId, e] as const] : [])),
		);
		const markers = new Set((await this.access.holdersOf('attendance.use')).map((held) => held.userId));
		const out: EmployeeLoginChoice[] = [];
		for (let page = 1; ; page++) {
			const found = await this.users.list({ page, pageSize: PAGE });
			for (const user of found.items) {
				const employee = linked.get(user.id) ?? null;
				out.push({
					userId: user.id,
					name: personName(user) ?? user.id,
					email: user.email ?? '',
					active: user.status === 'active',
					marksAttendance: markers.has(user.id),
					employeeId: employee?.id ?? null,
					employeeName: employee?.name ?? null,
				});
			}
			if (!found.meta.hasNext) break;
		}
		return out.sort((a, b) => a.name.localeCompare(b.name));
	}
}

@ApiTags(API_TAGS.payroll)
@Audience('admin')
@NotPlaceBound(
	'payroll is run for the whole company by the people given the Payroll permissions (Users and Roles round 2); a person’s shop decides their attendance, not who prepares their pay',
)
@Controller('admin/payroll/employees')
export class EmployeeLoginsController {
	constructor(private readonly logins: EmployeeLoginsService) {}

	@Get('logins')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.edit')
	@ApiOperation({
		operationId: 'payrollEmployeeLogins',
		summary: 'The logins an employee can be linked to, each with the employee it is linked to already',
	})
	choices() {
		return this.logins.choices();
	}
}
