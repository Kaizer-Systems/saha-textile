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
	sumCommissionFigures,
	type CommissionRepository,
	type EmployeeRepository,
	type LocationRepository,
	type PayrollRunRepository,
	monthEnd,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { commissionStatementData } from '../documents/commission-statement-print';
import type { DocumentData } from '../documents/document-data';
import { DocumentFormatsService } from '../documents/document-formats.service';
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

/** What every statement of one asking reads once: the approved months, the switch, the shops and their rule sets. */
interface StatementSetting {
	approved: ReadonlySet<string>;
	commissionOn: boolean;
	placeName: ReadonlyMap<string, string>;
	/** The shop's rule set now, by the shop's id. */
	ruleSetName: ReadonlyMap<string, string>;
}

/** A printed file: its name and its bytes. */
export interface CommissionStatementFile {
	fileName: string;
	data: Uint8Array;
}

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
		@Inject(DocumentFormatsService)
		private readonly formats: Pick<DocumentFormatsService, 'sellerOf' | 'renderActiveCopies'>,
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

	/** Every place's name by its id. */
	private async placeNames(): Promise<Map<string, string>> {
		return new Map((await this.locations.list()).map((place) => [place.id, place.name] as const));
	}

	/**
	 * Everyone with commission whom the reader may see (their own shops' people), each with their entries, by shop and
	 * then by name: the month page's rows, and the people its Print prints.
	 */
	private async peopleInReach(
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ people: Employee[]; byPerson: Map<string, CommissionEntry[]>; placeName: Map<string, string> }> {
		const [scope, everyone, placeName, entries] = await Promise.all([
			this.reach.scope(principal),
			this.employees.list(),
			this.placeNames(),
			this.repo.entriesFor(null),
		]);
		const byPerson = new Map<string, CommissionEntry[]>();
		for (const entry of entries.filter(shown))
			byPerson.set(entry.employeeId, [...(byPerson.get(entry.employeeId) ?? []), entry]);
		const nameOf = (e: Employee) => placeName.get(e.locationId) ?? '';
		const people = everyone
			.filter(
				(e) =>
					byPerson.has(e.id) &&
					(scope.all || scope.ids.includes(e.locationId) || seesPlace(principal, e.locationId)),
			)
			.sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || a.name.localeCompare(b.name));
		return { people, byPerson, placeName };
	}

	/** d1: everyone with commission, in the reader's shops, for a payroll month. */
	async month(month: string, principal: AuthenticatedPrincipal | undefined): Promise<CommissionMonthView> {
		const [{ people, byPerson, placeName }, approved, settings] = await Promise.all([
			this.peopleInReach(principal),
			this.approved(),
			this.repo.getSettings(),
		]);
		const rows = people.map((e) => ({
			employeeId: e.id,
			name: e.name,
			code: e.code,
			locationId: e.locationId,
			locationName: placeName.get(e.locationId) ?? '',
			...commissionFigures(byPerson.get(e.id) as CommissionEntry[], month, approved.months),
		}));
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
		return this.statementOf(await this.readable(employeeId, principal), month);
	}

	/** The person, for someone who may read their shop. */
	private async readable(employeeId: string, principal: AuthenticatedPrincipal | undefined): Promise<Employee> {
		const employee = await this.employees.get(employeeId);
		if (!employee) throw new NotFoundException(accountsRefusal('employee_not_found'));
		const scope = await this.reach.scope(principal);
		// A read: also open to someone who may only look at the person's shop.
		if (!scope.all && !scope.ids.includes(employee.locationId) && !seesPlace(principal, employee.locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		return employee;
	}

	/** My commission (S12): the signed-in person's own statement, found by the employee record tied to their sign-in. */
	async mine(month: string, principal: AuthenticatedPrincipal | undefined): Promise<CommissionStatement> {
		return this.statementOf(await this.own(principal), month);
	}

	/** The employee record tied to the reader's sign-in. */
	private async own(principal: AuthenticatedPrincipal | undefined): Promise<Employee> {
		const userId = principal?.userId;
		const today = istDay(new Date());
		const people = (await this.employees.list()).filter((e) => !!userId && e.userId === userId);
		// Someone re-hired has two records: the one still on the payroll, else the latest.
		const employee =
			people.find((e) => !e.leftOn || e.leftOn >= today) ??
			people.sort((a, b) => b.joinedOn.localeCompare(a.joinedOn))[0];
		if (!employee) throw new NotFoundException(accountsRefusal('attendance_no_employee'));
		return employee;
	}

	/** What every statement reads beside the person's entries, read once however many statements are made. */
	private async setting(known?: ReadonlyMap<string, string>): Promise<StatementSetting> {
		const [approved, settings, placeName] = await Promise.all([
			this.approved(),
			this.repo.getSettings(),
			known ?? this.placeNames(),
		]);
		const ruleSetName = new Map<string, string>();
		const names = new Map<string, string | null>();
		for (const shop of settings?.shops ?? []) {
			if (!shop.ruleSetId) continue;
			if (!names.has(shop.ruleSetId))
				names.set(shop.ruleSetId, (await this.repo.findRuleSet(shop.ruleSetId))?.name ?? null);
			const name = names.get(shop.ruleSetId);
			if (name) ruleSetName.set(shop.locationId, name);
		}
		return {
			approved: approved.months,
			commissionOn: !!settings?.enabled,
			placeName,
			ruleSetName,
		};
	}

	private async statementOf(employee: Employee, month: string): Promise<CommissionStatement> {
		const [entries, setting] = await Promise.all([this.repo.entriesFor([employee.id]), this.setting()]);
		return this.build(employee, entries.filter(shown), month, setting);
	}

	/** One person's statement for a payroll month from their shown entries. */
	private build(
		employee: Employee,
		own: readonly CommissionEntry[],
		month: string,
		setting: StatementSetting,
	): CommissionStatement {
		const year = financialYearOf(month);
		const end = monthEnd(month);
		const rows: CommissionStatementRow[] = own
			.filter((entry) => entry.saleDate <= end || entry.payDate <= end)
			.map((entry) => ({ ...entry, ...commissionStanding(entry, month, setting.approved) }))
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
		return {
			month,
			commissionOn: setting.commissionOn,
			employee: {
				id: employee.id,
				name: employee.name,
				code: employee.code,
				designation: employee.designation,
				locationId: employee.locationId,
				locationName: setting.placeName.get(employee.locationId) ?? '',
				ruleSetName: setting.ruleSetName.get(employee.locationId) ?? null,
			},
			figures: commissionFigures(own, month, setting.approved),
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

	/**
	 * A statement's seller lines: the person's work location's as they are on the day it is printed. A statement says
	 * what the books hold that day and is not an issued paper, so no copy of these lines is kept for it (no id).
	 */
	private sellerAt(locationId: string): Promise<DocumentData['seller']> {
		return this.formats.sellerOf({ doc: 'commissionStatement', id: null, locationId, issuedAt: null });
	}

	private async print(
		statements: readonly [CommissionStatement, ...CommissionStatement[]],
		fileName: string,
	): Promise<CommissionStatementFile> {
		const printedOn = istDay(new Date());
		// People of one shop print the same seller lines: read each shop's once.
		const sellers = new Map<string, Promise<DocumentData['seller']>>();
		const sellerOf = (locationId: string) => {
			const known = sellers.get(locationId) ?? this.sellerAt(locationId);
			sellers.set(locationId, known);
			return known;
		};
		const page = async (statement: CommissionStatement) =>
			commissionStatementData({
				seller: await sellerOf(statement.employee.locationId),
				statement,
				printedOn,
			});
		const [first, ...rest] = statements;
		const head = await page(first);
		const others = await Promise.all(rest.map(page));
		return { fileName, data: await this.formats.renderActiveCopies('commissionStatement', [head, ...others]) };
	}

	/** A name's letters and digits, for a file name. */
	private static fileWords(name: string): string {
		return name.replace(/[^A-Za-z0-9]+/g, '-');
	}

	/**
	 * d1's Print: the statement of everyone the month page lists for the reader, each from a new page, on the active
	 * commission statement format (Settings › Document formats).
	 */
	async statementsPdf(
		month: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<CommissionStatementFile> {
		const { people, byPerson, placeName } = await this.peopleInReach(principal);
		const [first, ...rest] = people;
		if (!first) throw new NotFoundException(accountsRefusal('commission_statement_none'));
		const setting = await this.setting(placeName);
		const of = (e: Employee) => this.build(e, byPerson.get(e.id) as CommissionEntry[], month, setting);
		return this.print([of(first), ...rest.map(of)], `commission-statements-${month}.pdf`);
	}

	/** d2's Print statement: one person's, for someone who may read their shop. */
	async statementPdf(
		employeeId: string,
		month: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<CommissionStatementFile> {
		return this.printOne(await this.readable(employeeId, principal), month);
	}

	/** My commission's Print statement: the reader's own. */
	async minePdf(month: string, principal: AuthenticatedPrincipal | undefined): Promise<CommissionStatementFile> {
		return this.printOne(await this.own(principal), month);
	}

	private async printOne(employee: Employee, month: string): Promise<CommissionStatementFile> {
		const statement = await this.statementOf(employee, month);
		const who = CommissionStatementsService.fileWords(employee.name);
		return this.print([statement], `commission-statement-${month}-${who}.pdf`);
	}
}
