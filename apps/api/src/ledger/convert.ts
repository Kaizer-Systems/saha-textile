import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	ForbiddenException,
	Get,
	Header,
	Inject,
	Injectable,
	Post,
	Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AccountGroup,
	type BusinessKind,
	type ChartOfAccounts,
	type ChartTemplateContent,
	ConvertQuery,
	type ConvertPreview,
	type ConvertResult,
	ConvertWrite,
	Ledger,
	BOOK_PARTS,
} from '@saha-textile/contracts';
import {
	KIND_CHART_CODES,
	addDays,
	convertLines,
	convertProblems,
	convertRows,
	financialYearOfDay,
	istDay,
	latestVersion,
	monthOf,
	monthsThrough,
	ownersGroupIds,
	type AuditLogRepository,
	type CompanyRepository,
	type ConvertLine,
	type GeneralLedgerRepository,
	type LocationRepository,
	type PeriodLockRepository,
	EVERY_PLACE,
	dayAfter,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { Principal } from '../auth/ownership';
import { yearStartMonthOf } from '../common/company-year';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import {
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	LOCATION_REPOSITORY,
	PERIOD_LOCK_REPOSITORY,
} from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { accountsRefusal, savedMeanwhile } from './accounts-refusal';
import { LedgerService } from './ledger.service';
import { ledgersNamed } from './ledgers-named';
import { EveryPlaceOnly } from '../locations/place.decorator';

/** Every part of the books (contracts `BOOK_PARTS`): a part added there is locked here too. */
const PARTS = BOOK_PARTS;

/** The new kind's chart template: its groups and ledgers by key. */
type Template = Pick<ChartTemplateContent, 'groups' | 'ledgers'>;

/**
 * The first day of the books year before the one a day falls in (the Periods grid's two years), for a year that starts
 * in the company's own month (Settings › Company); no month is written here.
 */
const gridStart = (day: string, startMonth: number): string => {
	const year = financialYearOfDay(day, startMonth);
	return financialYearOfDay(addDays(year.from, -1), startMonth).from;
};

/** The first month Convert locks: the grid's, or the books' first month when they began later (browser check, 2 Dec). */
export const lockFrom = (lastDay: string, booksStartOn: string | null, startMonth: number): string => {
	const grid = gridStart(lastDay, startMonth);
	return booksStartOn && booksStartOn > grid ? booksStartOn : grid;
};

/**
 * Convert (Postings and Convert brief AC1, AC2; AC-D1 in the same deployment, AC-D2 the super admin, Preview first,
 * no undo). The old books stay and are locked up to the last day of a month; the new kind's chart template is added;
 * one opening voucher the next day moves the owners' accounts to the new kind's and closes the year's income and
 * expenses so far into where the profit goes; the kind changes and the new kind's templates are recorded as installed.
 * Every step can run again safely: the voucher has one key per last day, and the chart and locks are by key.
 */
@Injectable()
export class ConvertService {
	constructor(
		private readonly ledger: LedgerService,
		private readonly templates: AccountsTemplatesService,
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'balancesAt' | 'saveGroup' | 'saveLedger'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile' | 'saveProfile'>,
		@Inject(PERIOD_LOCK_REPOSITORY) private readonly periods: Pick<PeriodLockRepository, 'list' | 'save'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	private async allowed(principal: AuthenticatedPrincipal | undefined) {
		if (!(await this.ledger.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('convert_super_admin_only'));
		const profile = await this.company.getProfile();
		if (!profile || !(await this.templates.booksSetUp()))
			throw new BadRequestException(accountsRefusal('convert_books_not_set_up'));
		return profile;
	}

	private async template(kind: BusinessKind): Promise<Template> {
		const version = latestVersion(await this.templates.get(KIND_CHART_CODES[kind]));
		return version.content as Template;
	}

	/** The rows to map, what they can go to, the months locked and what stops it. */
	private async plan(
		kind: BusinessKind,
		lastDay: string,
		from: BusinessKind,
		booksStartOn: string | null,
		startMonth: number,
	) {
		const [chart, balances, template] = await Promise.all([
			this.ledger.chart(),
			this.books.balancesAt(lastDay, EVERY_PLACE),
			this.template(kind),
		]);
		const rows = convertRows(chart, balances, 'Profit up to the last day');
		const owners = ownersGroupIds(chart.groups);
		const templateOwners = ownersGroupIds(
			template.groups.map((g) => ({ id: g.key, parentId: g.parentKey, systemKey: g.key, roles: g.roles })),
		);
		const have = new Set(chart.ledgers.map((l) => l.systemKey));
		const targets: ConvertPreview['targets'] = [
			...chart.ledgers
				.filter((l) => l.active && owners.has(l.groupId))
				.map((l) => ({ ledgerId: l.id, key: null, name: l.name })),
			...template.ledgers
				.filter((l) => templateOwners.has(l.groupKey) && !have.has(l.key))
				.map((l) => ({ ledgerId: null, key: l.key, name: l.name })),
		];
		const problems = convertProblems({
			from,
			to: kind,
			lastDay,
			today: istDay(new Date()),
			rows,
			mapping: Object.fromEntries(rows.map((row) => [row.from, row.from])),
		});
		return {
			chart,
			rows,
			targets,
			template,
			problems,
			months: monthsThrough(lockFrom(lastDay, booksStartOn, startMonth), lastDay),
		};
	}

	async preview(query: ConvertQuery, principal: AuthenticatedPrincipal | undefined): Promise<ConvertPreview> {
		const profile = await this.allowed(principal);
		const plan = await this.plan(
			query.kind,
			query.lastDay,
			profile.kind,
			profile.booksStartOn,
			yearStartMonthOf(profile),
		);
		return {
			from: profile.kind,
			to: query.kind,
			lastDay: query.lastDay,
			openingDate: dayAfter(query.lastDay),
			rows: plan.rows,
			targets: plan.targets,
			problems: plan.problems,
			months: plan.months,
		};
	}

	/** The new kind's groups and ledgers the books don't have yet, added by key. */
	private async addTemplate(chart: ChartOfAccounts, template: Template, now: string): Promise<Map<string, string>> {
		// Each group by its key, the books' own and the ones added here: a kind's ledgers also sit in groups every kind
		// shares (Indirect expenses, Unsecured loans), which its template doesn't list and the books have from their start.
		const groups = new Map(chart.groups.map((g) => [String(g.systemKey), g]));
		for (const [index, group] of template.groups.entries()) {
			if (groups.has(group.key)) continue;
			const saved = AccountGroup.parse({
				id: `grp_${group.key}`,
				systemKey: group.key,
				name: group.name,
				parentId: group.parentKey ? (groups.get(group.parentKey)?.id ?? `grp_${group.parentKey}`) : null,
				nature: group.nature,
				tradingAccount: group.tradingAccount,
				roles: group.roles,
				order: chart.groups.length + index,
				createdAt: now,
				updatedAt: now,
			});
			await this.books.saveGroup(saved);
			groups.set(group.key, saved);
		}
		const ledgerIds = new Map(chart.ledgers.map((l) => [String(l.systemKey), l.id]));
		for (const ledger of template.ledgers.filter((l) => !ledgerIds.has(l.key))) {
			const group = groups.get(ledger.groupKey);
			const saved = Ledger.parse({
				id: `led_${ledger.key}`,
				systemKey: ledger.key,
				name: ledger.name,
				groupId: group?.id,
				nature: group?.nature,
				handPosting: ledger.handPosting,
				roles: ledger.roles,
				createdAt: now,
				updatedAt: now,
			});
			await this.books.saveLedger(saved, null);
			ledgerIds.set(ledger.key, saved.id);
		}
		return ledgerIds;
	}

	async convert(write: ConvertWrite, principal: AuthenticatedPrincipal | undefined): Promise<ConvertResult> {
		const profile = await this.allowed(principal);
		const plan = await this.plan(
			write.kind,
			write.lastDay,
			profile.kind,
			profile.booksStartOn,
			yearStartMonthOf(profile),
		);
		const given = new Map(write.mapping.map((row) => [row.from, row.to]));
		// Each row goes to an owners' ledger the preview offered, or to a new one named on the form.
		const offered = new Set(plan.targets.map((t) => t.ledgerId ?? `key:${String(t.key)}`));
		for (const [from, to] of given)
			if (!('newName' in to) && !offered.has('ledgerId' in to ? to.ledgerId : `key:${to.key}`))
				throw new BadRequestException(accountsRefusal(`convert_target_unknown:${from}`));
		const problems = convertProblems({
			from: profile.kind,
			to: write.kind,
			lastDay: write.lastDay,
			today: istDay(new Date()),
			rows: plan.rows,
			mapping: Object.fromEntries([...given.keys()].map((from) => [from, from])),
		});
		if (problems.length) throw new BadRequestException(accountsRefusal(String(problems[0])));
		// A month's end that is past, by now: the date rules add that these books had begun by then.
		await checkDay(this.dates, 'companyConversion.month', monthOf(write.lastDay), principal, { path: 'lastDay' });
		const by = principal?.userId ?? null;
		const now = new Date().toISOString();

		// 1. The new kind's chart, and any owners' ledger named on the form.
		const byKey = await this.addTemplate(plan.chart, plan.template, now);
		const owners = plan.chart.groups.find((g) => g.systemKey === 'capital_account');
		const ledgers = [...(await this.ledger.chart()).ledgers];
		const mapping: Record<string, string> = {};
		for (const [from, to] of given) {
			if ('ledgerId' in to) mapping[from] = to.ledgerId;
			else if ('key' in to) mapping[from] = String(byKey.get(to.key));
			else {
				// One of the name is used when there is one: left by a refused conversion, or named by another row.
				const [there] = ledgersNamed(ledgers, owners?.id, to.newName);
				if (there) {
					mapping[from] = there.id;
					continue;
				}
				const made = Ledger.parse({
					id: `led_${randomUUID()}`,
					systemKey: null,
					name: to.newName,
					groupId: owners?.id,
					nature: 'equity',
					handPosting: true,
					createdAt: now,
					updatedAt: now,
					updatedBy: by,
				});
				await this.books.saveLedger(made, null);
				ledgers.push(made);
				mapping[from] = made.id;
			}
		}

		// 2. One opening voucher the next day, location by location, and 3. the old books locked up to the last day, every
		// part: saved together, only while no entry came into those months since the balances were read, else read again.
		const chart = await this.ledger.chart();
		const opened = await this.ledger.savedUnlessPosted(plan.months, async () => {
			const lines: ConvertLine[] = [];
			for (const location of (await this.locations.list()).filter((l) => l.active)) {
				const balances = await this.books.balancesAt(write.lastDay, { every: false, ids: [location.id] });
				lines.push(
					...convertLines({
						locationId: location.id,
						ledgers: chart.ledgers,
						balances,
						rows: plan.rows,
						mapping,
					}),
				);
			}
			return async (context) => {
				const posted = lines.length
					? await this.ledger.post(
							{
								kind: 'opening',
								date: dayAfter(write.lastDay),
								narration: `Opening balances after converting to ${write.kind}`,
								source: { type: 'convert', id: `convert:${write.lastDay}` },
								idempotencyKey: `convert:${write.lastDay}`,
								mayPostWhenClosed: !!principal?.permissions.includes('accounts.lock'),
								lines: lines.map((line) => ({
									ledger: { id: line.ledgerId },
									locationId: line.locationId,
									debitPaise: line.debitPaise,
									creditPaise: line.creditPaise,
								})),
							},
							context,
							by,
						)
					: null;
				const locks = await this.periods.list(context);
				await this.periods.save(
					plan.months.flatMap((month) =>
						PARTS.filter(
							(part) => !locks.some((l) => l.month === month && l.part === part && l.state === 'locked'),
						).map((part) => ({
							month,
							part,
							state: 'locked' as const,
							reason: `Converted to ${write.kind}`,
							by,
							at: now,
							reopenedOn: null,
						})),
					),
					undefined,
					context,
				);
				return posted;
			};
		});
		if (!opened) throw new ConflictException(accountsRefusal('convert_books_changed'));
		const voucher = opened.saved;

		// 4. The kind changes (only Convert may), and the new kind's templates are recorded as installed. When somebody saved
		// Settings › Company meanwhile, their save stays: Convert is pressed again, and the steps above do nothing twice.
		await this.company
			.saveProfile({ ...profile, kind: write.kind, updatedAt: now }, profile.updatedAt)
			.catch(savedMeanwhile('convert_company_changed'));
		await this.templates.installUnlocked(by);
		await this.audit.append({
			id: `aud_${randomUUID()}`,
			actorUserId: by,
			targetUserId: null,
			audience: 'admin',
			action: 'company.convert',
			entityType: 'company',
			entityId: null,
			severity: 'info',
			retentionTier: 'books',
			diffs: [{ field: 'kind', before: profile.kind, after: write.kind }],
			metadata: { lastDay: write.lastDay, voucherId: voucher?.id ?? null, months: plan.months.length },
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: now,
		});
		return { voucherId: voucher?.id ?? null, months: plan.months.length };
	}
}

@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/company/convert')
export class ConvertController {
	constructor(private readonly convert: ConvertService) {}

	@EveryPlaceOnly('see')
	@Get('preview')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({ operationId: 'convertPreview', summary: 'What converting to another kind would do' })
	preview(
		@Query(new ZodValidationPipe(ConvertQuery)) query: ConvertQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.convert.preview(query, principal);
	}

	@EveryPlaceOnly('act')
	@Post()
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({ operationId: 'convert', summary: 'Convert to another kind of business' })
	run(
		@Body(new ZodValidationPipe(ConvertWrite)) body: ConvertWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.convert.convert(body, principal);
	}
}
