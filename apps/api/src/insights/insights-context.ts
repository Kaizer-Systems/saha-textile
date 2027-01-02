import { BadRequestException, ForbiddenException, Inject, Injectable, Optional } from '@nestjs/common';
import {
	INSIGHT_CONDITION_FIELDS,
	type InsightConditionGroup,
	type InsightFilters,
	type InsightQuery,
	type InsightRange,
	type InsightSettings,
	type InsightSource,
	InsightTab,
} from '@saha-textile/contracts';
import {
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type CompanyRepository,
	InsightRangeError,
	type InsightSlice,
	type InsightsRepository,
	type JobLeasePort,
	resolveInsightRange,
	type RoleRepository,
	istDay,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { adminNames } from '../common/admin-names';
import { codedRefusal } from '../common/coded-refusal';
import { yearStartMonthOf } from '../common/company-year';
import { CLUSTER_HOLDER, JOB_LEASES } from '../infra/cluster';
import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	COMPANY_REPOSITORY,
	INSIGHTS_REPOSITORY,
	ROLE_REPOSITORY,
} from '../infra/tokens';

import { runInsightsRefresh } from './insights-refresh';

/** Summaries older than this are brought up to date before answering. */
export const INSIGHTS_FRESH_MS = 2 * 60_000;
/** While another copy (or the worker) refreshes, a page waits this long for it before answering from what is there. */
export const INSIGHTS_WAIT_MS = 15_000;
/** How often a waiting page looks again. */
export const INSIGHTS_WAIT_STEP_MS = 500;

const RANGE_FIELDS = [
	'preset',
	'from',
	'to',
	'season',
	'compare',
	'measure',
	'dim',
	'split',
	'top',
	'withCompare',
	'granularity',
	'conditions',
	'source',
] as const;

/** The tests a text field takes, and the tests a number field takes. */
const TEXT_TESTS = [
	'is',
	'isNot',
	'in',
	'notIn',
	'contains',
	'notContains',
	'startsWith',
	'endsWith',
	'empty',
	'notEmpty',
];
const NUMBER_TESTS = [
	'is',
	'isNot',
	'in',
	'notIn',
	'gt',
	'gte',
	'lt',
	'lte',
	'between',
	'notBetween',
	'empty',
	'notEmpty',
];

/** The filter bar's fields of a query, without its date and chart choices. */
export function filtersOf(query: Record<string, unknown>): InsightFilters {
	const filters: Record<string, unknown> = { ...query };
	for (const field of RANGE_FIELDS) delete filters[field];
	return filters as InsightFilters;
}

/** Whether the filter bar (or a chart's own conditions) picks out part of the shop, not only dates. */
export function picksPart(slice: InsightSlice): boolean {
	const chosen = Object.values(slice.filters).some((value) => (Array.isArray(value) ? value.length > 0 : !!value));
	return chosen || !!slice.conditions;
}

/** The context as services see it (a plain shape, so Nest's metadata names no class; injected by `@Inject(InsightsContext)`). */
export type InsightsContextApi = Pick<InsightsContext, keyof InsightsContext>;

export interface InsightViewer {
	userId: string;
	name: string;
	admin: boolean;
	roleIds: string[];
	permissions: ReadonlySet<string>;
	tabs: InsightTab[];
	settings: InsightSettings;
	/** The month the company's books year starts (Settings › Company), for this quarter and the financial years. */
	yearStartMonth: number;
}

/**
 * What every Insights route needs: who is asking and which tabs they may see (Administrator: all;
 * other roles: what Settings › Insights gives them), summaries brought up to date, and the dates.
 */
@Injectable()
export class InsightsContext {
	/** This copy's refresh in progress, so a burst of page loads in one copy starts one refresh. */
	private refreshing: Promise<string> | null = null;

	constructor(
		@Inject(INSIGHTS_REPOSITORY) readonly repo: InsightsRepository,
		@Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey'>,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'listActiveForUser'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly users: Pick<AdminUserRepository, 'findById'>,
		/** The Insights refresh runs under one lease across every copy and the worker (N-14). */
		@Inject(JOB_LEASES) private readonly leases: JobLeasePort,
		@Inject(CLUSTER_HOLDER) private readonly holder: string,
		/** Owner lock (12 Dec 2026): the company's year start; optional, so an older composition still starts. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile'> | null = null,
	) {}

	now(): Date {
		return new Date();
	}

	today(): string {
		return istDay(this.now());
	}

	/** Resolves after `ms` (a page waiting for another copy's refresh). */
	wait(ms: number): Promise<void> {
		return new Promise((done) => setTimeout(done, ms));
	}

	private isFresh(refreshedAt: string | null): refreshedAt is string {
		return !!refreshedAt && this.now().getTime() - Date.parse(refreshedAt) <= INSIGHTS_FRESH_MS;
	}

	/**
	 * Brings the summaries up to date when they are older than two minutes. One refresh at a time anywhere: this copy
	 * runs it under the Insights lease, or, while another copy or the worker holds it, waits for that refresh.
	 */
	async fresh(): Promise<string> {
		const state = await this.repo.refreshState();
		if (this.isFresh(state.refreshedAt)) return state.refreshedAt;
		this.refreshing ??= this.refreshOnce().finally(() => {
			this.refreshing = null;
		});
		return this.refreshing;
	}

	private async refreshOnce(): Promise<string> {
		const now = this.now();
		if (await runInsightsRefresh(this.repo, 'changed', now, { leases: this.leases, holder: this.holder }))
			return now.toISOString();
		for (let waited = 0; waited < INSIGHTS_WAIT_MS; waited += INSIGHTS_WAIT_STEP_MS) {
			await this.wait(INSIGHTS_WAIT_STEP_MS);
			const state = await this.repo.refreshState();
			if (this.isFresh(state.refreshedAt)) return state.refreshedAt;
		}
		// The other refresh is a long one (the nightly run): answer from the summaries as they stand.
		return (await this.repo.refreshState()).refreshedAt ?? now.toISOString();
	}

	/** The person asking, their roles, and the tabs open to them. */
	async viewer(principal: AuthenticatedPrincipal | undefined): Promise<InsightViewer> {
		if (!principal) throw new ForbiddenException(codedRefusal('insights_closed', 'Sign in to see Insights'));
		const [settings, roles, user, profile] = await Promise.all([
			this.repo.settings(),
			this.assignments.listActiveForUser(principal.userId),
			this.users.findById(principal.userId),
			this.company?.getProfile() ?? null,
		]);
		const roleIds = roles.map((assignment) => assignment.roleId);
		// The one answer to "is this person an Administrator": the session guard's, worked out for every admin request.
		const admin = principal.administrator === true;
		const granted = new Set(
			settings.tabAccess.filter((entry) => roleIds.includes(entry.roleId)).flatMap((entry) => entry.tabs),
		);
		const tabs = admin ? [...InsightTab.options] : InsightTab.options.filter((tab) => granted.has(tab));
		return {
			userId: principal.userId,
			name: user?.displayName || user?.username || user?.email || principal.userId,
			admin,
			roleIds,
			permissions: new Set(principal.permissions),
			tabs,
			settings,
			yearStartMonth: yearStartMonthOf(profile),
		};
	}

	/**
	 * Saved charts and boards with the name their maker has now. Copied value: the name kept with each is the one of the
	 * day it was made, and stands only when the account is gone.
	 */
	async owned<T extends { ownerId: string; ownerName: string }>(rows: readonly T[]): Promise<T[]> {
		const names = await adminNames(
			this.users,
			rows.map((row) => row.ownerId),
		);
		return rows.map((row) => ({ ...row, ownerName: names.get(row.ownerId) ?? row.ownerName }));
	}

	/** The viewer, refused unless one of the tabs is open to them. */
	async allow(principal: AuthenticatedPrincipal | undefined, tabs: readonly InsightTab[]): Promise<InsightViewer> {
		const viewer = await this.viewer(principal);
		if (!tabs.some((tab) => viewer.tabs.includes(tab))) {
			throw new ForbiddenException(
				codedRefusal('insights_tab_closed', 'This part of Insights is not open to your role'),
			);
		}
		return viewer;
	}

	/** Refuses a figure that needs a permission the viewer lacks. */
	need(viewer: InsightViewer, code: 'stock.cost' | 'accounts.index'): void {
		if (!viewer.permissions.has(code))
			throw new ForbiddenException(
				codedRefusal(
					code === 'stock.cost' ? 'insights_cost_permission_needed' : 'insights_accounts_permission_needed',
					`This needs ${code}`,
					code,
				),
			);
	}

	resolve(
		query: Pick<InsightQuery, 'preset' | 'from' | 'to' | 'season' | 'compare'>,
		viewer: Pick<InsightViewer, 'settings' | 'yearStartMonth'>,
	): { range: InsightRange; compareRange: InsightRange | null } {
		try {
			return resolveInsightRange(query, this.today(), viewer.yearStartMonth, viewer.settings.seasons);
		} catch (error) {
			if (error instanceof InsightRangeError)
				throw new BadRequestException(
					codedRefusal('unknown_season', 'That season is not in Settings › Insights', 'season'),
				);
			throw error;
		}
	}

	slice(range: InsightRange, query: Record<string, unknown>): InsightSlice {
		const conditions = query['conditions'] as InsightConditionGroup | undefined;
		return { range, filters: filtersOf(query), ...(conditions ? { conditions } : {}) };
	}

	/** Refuses conditions on a field the source lacks, or a test that field does not take. */
	checkConditions(source: InsightSource, group: InsightConditionGroup): void {
		const fields = new Map(INSIGHT_CONDITION_FIELDS[source].map((field) => [field.key, field]));
		const walk = (inner: InsightConditionGroup): void => {
			for (const condition of inner.filters) {
				const field = fields.get(condition.field);
				if (!field)
					throw new BadRequestException(
						codedRefusal(
							'insights_condition_field',
							`Nothing here can be filtered by ${condition.field}`,
							'conditions',
						),
					);
				if (!(field.numeric ? NUMBER_TESTS : TEXT_TESTS).includes(condition.op))
					throw new BadRequestException(
						codedRefusal(
							'insights_condition_test',
							`${condition.field} cannot be tested with ${condition.op}`,
							'conditions',
						),
					);
			}
			inner.groups?.forEach(walk);
		};
		walk(group);
	}
}
