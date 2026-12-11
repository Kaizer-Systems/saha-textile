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
	indiaDay,
	InsightRangeError,
	type InsightSlice,
	type InsightsRepository,
	resolveInsightRange,
	type RoleRepository,
	SUPER_ADMIN_ROLE_KEY,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { yearStartMonthOf } from '../common/company-year';
import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	COMPANY_REPOSITORY,
	INSIGHTS_REPOSITORY,
	ROLE_REPOSITORY,
} from '../infra/tokens';

/** Summaries older than this are brought up to date before answering. */
export const INSIGHTS_FRESH_MS = 2 * 60_000;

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
	private refreshing: Promise<unknown> | null = null;

	constructor(
		@Inject(INSIGHTS_REPOSITORY) readonly repo: InsightsRepository,
		@Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey'>,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'listActiveForUser'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly users: Pick<AdminUserRepository, 'findById'>,
		/** Owner lock (12 Dec 2026): the company's year start; optional, so an older composition still starts. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile'> | null = null,
	) {}

	now(): Date {
		return new Date();
	}

	today(): string {
		return indiaDay(this.now());
	}

	/** Brings the summaries up to date when they are older than two minutes; one refresh at a time. */
	async fresh(): Promise<string> {
		const state = await this.repo.refreshState();
		if (state.refreshedAt && this.now().getTime() - Date.parse(state.refreshedAt) <= INSIGHTS_FRESH_MS)
			return state.refreshedAt;
		this.refreshing ??= this.repo
			.settings()
			.then((settings) => this.repo.refresh({ mode: 'changed', settings, now: this.now() }))
			.finally(() => {
				this.refreshing = null;
			});
		await this.refreshing;
		return this.now().toISOString();
	}

	/** The person asking, their roles, and the tabs open to them. */
	async viewer(principal: AuthenticatedPrincipal | undefined): Promise<InsightViewer> {
		if (!principal) throw new ForbiddenException(codedRefusal('insights_closed', 'Sign in to see Insights'));
		const [settings, roles, administrator, user, profile] = await Promise.all([
			this.repo.settings(),
			this.assignments.listActiveForUser(principal.userId),
			this.roles.findByKey(SUPER_ADMIN_ROLE_KEY),
			this.users.findById(principal.userId),
			this.company?.getProfile() ?? null,
		]);
		const roleIds = roles.map((assignment) => assignment.roleId);
		const admin = !!administrator && roleIds.includes(administrator.id);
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
			throw new ForbiddenException(codedRefusal('insights_needs_permission', `This needs ${code}`, code));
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
