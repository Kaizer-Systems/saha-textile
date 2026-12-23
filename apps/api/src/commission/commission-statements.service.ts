import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	CommissionEntry,
	CommissionMonthView,
	CommissionStatement,
	CommissionStatementRow,
	Employee,
} from '@saha-textile/contracts';
import {
	commissionFigures,
	commissionStanding,
	financialYearOf,
	istDay,
	lastDayOf,
	sumCommissionFigures,
	type CommissionRepository,
	type EmployeeRepository,
	type LocationRepository,
	type PayrollRunRepository,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	COMMISSION_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	PAYROLL_RUN_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { seesPlace } from '../locations/location-reach.guard';
import { LocationsService } from '../locations/locations.service';

/** A line of nothing (a sale the rules left out, kept for the month's sales) is never shown; nor a dropped minus line. */
const shown = (entry: CommissionEntry): boolean =>
	entry.kind === 'earned' ? entry.earnedINR !== 0 : entry.status !== 'cancelled';

/**
 * Payroll › Sales commission (pictures d1, d2) and My commission (S12). Read only: each person's entries with where
 * each stands for the payroll month asked (on hold, due, paid, taken back) and the month's figures. A month whose run is
 * approved has taken what was due, so what falls due in it since waits for the next run. Store managers see their own
 * shops' people; a salesman sees their own statement.
 */
@Injectable()
export class CommissionStatementsService {
	constructor(
		@Inject(COMMISSION_REPOSITORY)
		private readonly repo: Pick<CommissionRepository, 'entriesFor' | 'getSettings' | 'findRuleSet'>,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list' | 'get'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(PAYROLL_RUN_REPOSITORY) private readonly runs: Pick<PayrollRunRepository, 'list'>,
		@Inject(LocationsService) private readonly reach: Pick<LocationsService, 'scope'>,
	) {}

	/** The months whose run is approved, posted or paid: each has taken its commission. */
	private async approved(): Promise<{
		months: Set<string>;
		statusOf: Map<string, CommissionMonthView['runStatus']>;
	}> {
		const runs = await this.runs.list();
		return {
			months: new Set(runs.filter((run) => run.status !== 'draft').map((run) => run.month)),
			statusOf: new Map(runs.map((run) => [run.month, run.status] as const)),
		};
	}

	/** d1: everyone with commission, in the reader's shops, for a payroll month. */
	async month(month: string, principal: AuthenticatedPrincipal | undefined): Promise<CommissionMonthView> {
		const [scope, people, places, entries, approved, settings] = await Promise.all([
			this.reach.scope(principal),
			this.employees.list(),
			this.locations.list(),
			this.repo.entriesFor(null),
			this.approved(),
			this.repo.getSettings(),
		]);
		const placeName = new Map(places.map((place) => [place.id, place.name] as const));
		const byPerson = new Map<string, CommissionEntry[]>();
		for (const entry of entries.filter(shown))
			byPerson.set(entry.employeeId, [...(byPerson.get(entry.employeeId) ?? []), entry]);
		const rows = people
			.filter(
				(e) =>
					byPerson.has(e.id) &&
					(scope.all || scope.ids.includes(e.locationId) || seesPlace(principal, e.locationId)),
			)
			.map((e) => ({
				employeeId: e.id,
				name: e.name,
				code: e.code,
				locationId: e.locationId,
				locationName: placeName.get(e.locationId) ?? '',
				...commissionFigures(byPerson.get(e.id) as CommissionEntry[], month, approved.months),
			}))
			.sort((a, b) => a.locationName.localeCompare(b.locationName) || a.name.localeCompare(b.name));
		return {
			month,
			runStatus: approved.statusOf.get(month) ?? null,
			commissionOn: !!settings?.enabled,
			rows,
			totals: sumCommissionFigures(rows),
		};
	}

	/** d2: one person's commission, sale by sale, for someone who may read their shop. */
	async statement(
		employeeId: string,
		month: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<CommissionStatement> {
		const employee = await this.employees.get(employeeId);
		if (!employee) throw new NotFoundException(accountsRefusal('employee_not_found'));
		const scope = await this.reach.scope(principal);
		// A read: also open to someone who may only look at the person's shop.
		if (!scope.all && !scope.ids.includes(employee.locationId) && !seesPlace(principal, employee.locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		return this.statementOf(employee, month);
	}

	/** My commission (S12): the signed-in person's own statement, found by the employee record tied to their sign-in. */
	async mine(month: string, principal: AuthenticatedPrincipal | undefined): Promise<CommissionStatement> {
		const userId = principal?.userId;
		const today = istDay(new Date());
		const people = (await this.employees.list()).filter((e) => !!userId && e.userId === userId);
		// Someone re-hired has two records: the one still on the payroll, else the latest.
		const employee =
			people.find((e) => !e.leftOn || e.leftOn >= today) ??
			people.sort((a, b) => b.joinedOn.localeCompare(a.joinedOn))[0];
		if (!employee) throw new NotFoundException(accountsRefusal('attendance_no_employee'));
		return this.statementOf(employee, month);
	}

	private async statementOf(employee: Employee, month: string): Promise<CommissionStatement> {
		const [entries, approved, settings, places] = await Promise.all([
			this.repo.entriesFor([employee.id]),
			this.approved(),
			this.repo.getSettings(),
			this.locations.list(),
		]);
		const own = entries.filter(shown);
		const year = financialYearOf(month);
		const end = lastDayOf(month);
		const rows: CommissionStatementRow[] = own
			.filter((entry) => entry.saleDate <= end || entry.payDate <= end)
			.map((entry) => ({ ...entry, ...commissionStanding(entry, month, approved.months) }))
			// The year's lines, and older ones still waiting for their payout.
			.filter(
				(row) =>
					financialYearOf(row.saleDate.slice(0, 7)) === year ||
					(row.payrollMonth !== null && financialYearOf(row.payrollMonth) === year) ||
					row.standing === 'onHold' ||
					row.standing === 'due',
			)
			.sort((a, b) => a.saleDate.localeCompare(b.saleDate) || a.createdAt.localeCompare(b.createdAt));
		const count = (standing: CommissionStatementRow['standing']) =>
			rows.filter((row) => row.standing === standing).length;
		const shop = settings?.shops.find((s) => s.locationId === employee.locationId);
		const ruleSetName = shop?.ruleSetId ? ((await this.repo.findRuleSet(shop.ruleSetId))?.name ?? null) : null;
		return {
			month,
			commissionOn: !!settings?.enabled,
			employee: {
				id: employee.id,
				name: employee.name,
				code: employee.code,
				designation: employee.designation,
				locationId: employee.locationId,
				locationName: places.find((place) => place.id === employee.locationId)?.name ?? '',
				ruleSetName,
			},
			figures: commissionFigures(own, month, approved.months),
			counts: {
				all: rows.length,
				onHold: count('onHold'),
				due: count('due'),
				paid: count('paid'),
				takenBack: count('takenBack'),
			},
			rows,
		};
	}
}
