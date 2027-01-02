import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	CommissionRuleSetBody,
	CommissionSettings,
	ReturnSettings,
	mainCategoryId,
	type AdminCommissionRuleSetDetail,
	type AdminCommissionRuleSetRow,
	type AdminCommissionWhere,
	type AuditLog,
	type CommissionException,
	type CommissionExceptionWrite,
	type CommissionRuleSet,
	type CommissionRuleSetActivate,
	type CommissionRuleSetActivateResult,
	type CommissionRuleSetCreate,
	type CommissionRuleSetSave,
	type CommissionRuleSetUsage,
	type CommissionSale,
	type CommissionShopsWrite,
	type CommissionSwitchWrite,
	type CommissionTestSaleChange,
	type CommissionTryRequest,
	type CommissionTryResult,
	type CounterCommissionStatus,
	type CounterSalesman,
	type CounterSalesmenQuery,
	type Employee,
	type Location,
	type OrderLine,
} from '@saha-textile/contracts';
import {
	PREMADE_COMMISSION_RULE_SETS,
	commissionBodyInForce,
	commissionVersionOn,
	evaluateCommission,
	istDay,
	payrollMonthOf,
	roundMoney,
	validateCommissionRuleSet,
	type AdminUserRepository,
	type AuditLogRepository,
	type CashRepository,
	type CommissionRepository,
	type EmployeeRepository,
	type LocationRepository,
	type ProductRepository,
	type SiteSettingsRepository,
	type TransactionContext,
	type TransactionManagerPort,
	ruleSetCategories,
} from '@saha-textile/core-domain';

import { HOLDING_NOTHING, newlyNamed, PickedCategories, pickedCategoryGone } from '../catalog/picked-categories';
import { AdminCartService } from '../admin-orders/admin-cart.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { adminNames } from '../common/admin-names';
import { codedRefusal, refuseOlderCopy, staleSaveRefusal } from '../common/coded-refusal';
import { counterLines } from '../counter/counter-sales.service';
import { DateRulesService } from '../date-rules/date-rules.service';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import {
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	CASH_REPOSITORY,
	COMMISSION_REPOSITORY,
	EMPLOYEE_REPOSITORY,
	LOCATION_REPOSITORY,
	PRODUCT_REPOSITORY,
	SITE_SETTINGS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { InvoicesService } from '../invoicing/invoices.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LocationsService } from '../locations/locations.service';
import { commissionSaleOf, type SoldLine } from './commission-sale';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';

/** What a business starts from before Where commission rules apply is first saved: Sales commission off. */
export const DEFAULT_COMMISSION_SETTINGS: CommissionSettings = CommissionSettings.parse({});

/** A new rule set's working copy: no steps yet. */
const BLANK_BODY: CommissionRuleSetBody = CommissionRuleSetBody.parse({ steps: [] });

/** The Sold by list shows this many people; the search narrows it. */
const SALESMEN_SHOWN = 20;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const issue = (path: string, message: string, code: string) =>
	new BadRequestException({ issues: [{ path, message, code }] });

/** The person or the designation an exception was made for. */
const madeFor = (target: CommissionException['target']): string =>
	target.kind === 'employee' ? `employee ${target.employeeId}` : `designation ${target.designation}`;
const ruleSetNotActive = (path: string) => issue(path, 'Choose a rule set that is active', 'rule_set_not_active');

/** A rule set a save puts to use, and the field that names it. */
type NamedRuleSet = { id: string; path: string };

/** Who has not left by a day. */
const onRoll = (employee: Pick<Employee, 'leftOn'>, day: string): boolean => !employee.leftOn || employee.leftOn >= day;

/**
 * Settings › Commission rules (Salesman and commission brief, pictures b1, b2, c1, c2, f1): the rule sets with their
 * versions and test sales, Where commission rules apply (the Sales commission switch for the whole business, each
 * shop's own switch and rule set, exceptions), and what the counter's Sold by card reads. Every write names the
 * revision it started from, is refused on a clash, and is written to the audit log in the same step. Pre-made rule sets
 * are locked: they can be viewed, tried and copied, never changed or deleted.
 */
@Injectable()
export class CommissionRulesService {
	constructor(
		@Inject(COMMISSION_REPOSITORY) private readonly rules: CommissionRepository,
		@Inject(EMPLOYEE_REPOSITORY) private readonly employees: Pick<EmployeeRepository, 'list' | 'get'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(CASH_REPOSITORY) private readonly cashRepo: Pick<CashRepository, 'boxes'>,
		@Inject(PRODUCT_REPOSITORY) private readonly products: Pick<ProductRepository, 'findById'>,
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly siteSettings: Pick<SiteSettingsRepository, 'get'>,
		@Inject(AdminCartService) private readonly cart: Pick<AdminCartService, 'price'>,
		@Inject(InvoicesService) private readonly invoices: Pick<InvoicesService, 'counterPreview'>,
		@Inject(LocationsService) private readonly reach: Pick<LocationsService, 'scope'>,
		@Optional()
		@Inject(AUDIT_LOG_REPOSITORY)
		private readonly audit: Pick<AuditLogRepository, 'append'> | null = null,
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly admins: Pick<AdminUserRepository, 'findById'> | null = null,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'checkRange'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(PickedCategories) private readonly picked: Pick<PickedCategories, 'holding'> = HOLDING_NOTHING,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	/* ------------------------------------------------------------------ rule sets */

	async list(): Promise<AdminCommissionRuleSetRow[]> {
		const [ruleSets, settings, exceptions, shops] = await Promise.all([
			this.rules.listRuleSets(),
			this.settings(),
			this.rules.listExceptions(),
			this.shops(),
		]);
		const names = await adminNames(
			this.admins,
			ruleSets.map((r) => r.updatedBy),
		);
		return [...ruleSets].sort(byListOrder).map((ruleSet) => {
			const usage = usageOf(ruleSet.id, settings, exceptions);
			return {
				ruleSet,
				usage,
				usedAt: usedAt(usage, shops),
				updatedByName: ruleSet.updatedBy ? (names.get(ruleSet.updatedBy) ?? null) : null,
			};
		});
	}

	async detail(id: string): Promise<AdminCommissionRuleSetDetail> {
		const ruleSet = await this.require(id);
		const [settings, exceptions, versions, shops] = await Promise.all([
			this.settings(),
			this.rules.listExceptions(),
			this.rules.listVersions(id),
			this.shops(),
		]);
		const check = validateCommissionRuleSet(ruleSet.draft);
		const usage = usageOf(id, settings, exceptions);
		return {
			ruleSet,
			usage,
			usedAt: usedAt(usage, shops),
			versions: versions.map((v) => ({
				version: v.version,
				activatedAt: v.activatedAt,
				activatedBy: v.activatedBy,
				inForce: v.body.inForce,
			})),
			issues: check.issues,
			canActivate: check.canActivate,
		};
	}

	async create(input: CommissionRuleSetCreate, actor: string | null): Promise<AdminCommissionRuleSetDetail> {
		const source = input.copyFromId ? await this.require(input.copyFromId) : null;
		const now = new Date().toISOString();
		const ruleSet: CommissionRuleSet = {
			id: `crs_${randomUUID()}`,
			name: input.name,
			description: input.description,
			use: input.use,
			kind: 'own',
			premadeKey: null,
			copiedFromId: source?.id ?? null,
			activeVersion: null,
			draft: source?.draft ?? BLANK_BODY,
			hasDraftChanges: true,
			testSales: source?.testSales ?? [],
			revision: 0,
			createdAt: now,
			updatedAt: now,
			updatedBy: actor,
		};
		// A copy starts with whatever its original names, also a category that is gone from there.
		await addingOnce(
			this.transactions,
			'commissionRuleSet',
			async (context) => {
				await this.picked.holding(
					ruleSetCategories(ruleSet.draft),
					() => null,
					() => this.rules.createRuleSet(ruleSet),
				);
				await this.record(context, actor, 'commission_rule_set.create', ruleSet.id, {
					copiedFromId: ruleSet.copiedFromId,
				});
			},
			() => ({ id: ruleSet.id, number: ruleSet.name }),
		);
		return this.detail(ruleSet.id);
	}

	/** Saves the working copy. The active version, if any, keeps working out commission until the next one. */
	async save(id: string, input: CommissionRuleSetSave, actor: string | null): Promise<AdminCommissionRuleSetDetail> {
		const current = await this.requireOwn(id);
		if (input.revision !== current.revision) throw await this.clash(current, actor);
		const active =
			current.activeVersion === null
				? null
				: ((await this.rules.listVersions(id)).find((v) => v.version === current.activeVersion) ?? null);
		const next: CommissionRuleSet = {
			...current,
			name: input.name,
			description: input.description,
			use: input.use,
			draft: input.draft,
			testSales: input.testSales,
			hasDraftChanges: active === null || !same(active.body, input.draft),
			revision: current.revision + 1,
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		};
		const saved = await this.transactions.withTransaction(async (context) => {
			const kept = await this.picked.holding(
				newlyNamed(ruleSetCategories(current.draft), ruleSetCategories(next.draft)),
				() => pickedCategoryGone('draft'),
				() => this.rules.saveRuleSet(next, current.revision),
			);
			if (kept) await this.record(context, actor, 'commission_rule_set.save', id, { revision: next.revision });
			return kept;
		});
		if (!saved) throw await this.clash(await this.require(id), actor);
		return this.detail(id);
	}

	/**
	 * Makes the saved working copy the next active version, after the checks and every saved test sale. A test sale
	 * whose amount changes must be accepted by name. The version, the rule set pointing at it and the line in the edit log
	 * are one transaction, guarded by the revision, so two people pressing at once make one version.
	 */
	async activate(
		id: string,
		input: CommissionRuleSetActivate,
		actor: string | null,
	): Promise<CommissionRuleSetActivateResult> {
		const current = await this.requireOwn(id);
		if (input.revision !== current.revision) throw await this.clash(current, actor);
		const check = validateCommissionRuleSet(current.draft);
		if (!check.canActivate) return { outcome: 'invalid', issues: check.issues };
		const versions = await this.rules.listVersions(id);
		// A draft may hold any days; they are judged as the version goes live, against the ones in force now.
		await this.dates?.checkRange({ from: 'commissionRule.from', to: 'commissionRule.to' }, current.draft.inForce, {
			person: null,
			saved: versions.find((v) => v.version === current.activeVersion)?.body.inForce,
			paths: { from: 'inForce.from', to: 'inForce.to' },
		});

		const changes: CommissionTestSaleChange[] = [];
		const testSales: CommissionRuleSet['testSales'] = [];
		for (const test of current.testSales) {
			const toINR = await this.testSaleAmount(current.draft, test);
			const accepted = input.acceptChanges.find((a) => a.testSaleId === test.id);
			if (toINR !== null && toINR === test.expectedINR) testSales.push(test);
			else if (toINR !== null && accepted && accepted.toINR === toINR)
				testSales.push({ ...test, expectedINR: toINR });
			else changes.push({ testSaleId: test.id, name: test.name, fromINR: test.expectedINR, toINR });
		}
		if (changes.length > 0) return { outcome: 'testSalesChanged', changes };

		const version = Math.max(0, ...versions.map((v) => v.version)) + 1;
		const now = new Date().toISOString();
		const acceptedChanges = current.testSales.flatMap((test) => {
			const after = testSales.find((t) => t.id === test.id);
			return after && after.expectedINR !== test.expectedINR && after.expectedINR !== null
				? [{ testSaleId: test.id, fromINR: test.expectedINR, toINR: after.expectedINR }]
				: [];
		});
		const next: CommissionRuleSet = {
			...current,
			activeVersion: version,
			hasDraftChanges: false,
			testSales,
			revision: current.revision + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		const saved = await this.transactions.withTransaction(async (context) => {
			const live = await this.rules.activate(
				next,
				{ ruleSetId: id, version, body: current.draft, activatedAt: now, activatedBy: actor, acceptedChanges },
				current.revision,
			);
			if (live)
				await this.record(
					context,
					actor,
					'commission_rule_set.activate',
					id,
					{ version, acceptedChanges },
					'financial_security',
				);
			return live;
		});
		if (!saved) throw await this.clash(await this.require(id), actor);
		return { outcome: 'activated', version, detail: await this.detail(id) };
	}

	async remove(id: string, revision: number, actor: string | null): Promise<void> {
		const current = await this.requireOwn(id);
		const deleted = await this.transactions.withTransaction(async (context) => {
			// Read in the step: a save that puts it to use at the same moment holds it, and is found when this runs again.
			const settings = (await this.rules.getSettings(context)) ?? DEFAULT_COMMISSION_SETTINGS;
			const usage = usageOf(id, settings, await this.rules.listExceptions(context));
			if (usage.locationIds.length > 0 || usage.exceptionIds.length > 0)
				throw new ConflictException(
					codedRefusal('rule_set_in_use', 'Change where this rule set is used first'),
				);
			const gone = await this.rules.deleteRuleSet(id, revision);
			if (gone) await this.record(context, actor, 'commission_rule_set.delete', id, { name: current.name });
			return gone;
		});
		if (!deleted) throw await this.clash(await this.require(id), actor);
	}

	/** Works a body out on real products without saving anything (the builder's Try it on a sale). */
	async tryRuleSet(input: CommissionTryRequest): Promise<CommissionTryResult> {
		const sale = await this.saleFor(input);
		const outcome = evaluateCommission(input.body, sale);
		const sold = new Map(sale.lines.map((line) => [line.lineId, line] as const));
		// No payroll month is taken as approved here: Try it says the month a pay date falls in.
		const none = new Set<string>();
		return {
			status: outcome.status,
			totalINR: outcome.totalINR,
			lines: outcome.lines.map((line) => {
				// The outcome has the sale's own lines, one for one.
				const from = sold.get(line.lineId) as CommissionSale['lines'][number];
				const payDate =
					line.parts
						.flatMap((part) => (part.payDate && part.amountINR > 0 ? [part.payDate] : []))
						.sort()
						.at(-1) ?? null;
				return {
					lineId: line.lineId,
					productId: from.productId,
					title: from.title,
					quantity: from.quantity,
					sellingPriceINR: from.sellingPriceINR,
					taxableINR: line.taxableINR,
					amountINR: line.amountINR,
					leftOut: line.leftOut,
					trace: line.parts.map((part) => part.trace),
					payDate,
					payrollMonth: payDate ? payrollMonthOf(payDate, none) : null,
				};
			}),
			adjustments: outcome.adjustments,
			noResult: outcome.noResult,
			inForce: commissionBodyInForce(input.body, input.saleDate),
		};
	}

	/* ------------------------------------------------------------------ where commission rules apply */

	async where(): Promise<AdminCommissionWhere> {
		const [settings, ruleSets, exceptions, shops, people, locations] = await Promise.all([
			this.settings(),
			this.rules.listRuleSets(),
			this.rules.listExceptions(),
			this.shops(),
			this.employees.list(),
			this.locations.list(),
		]);
		const names = await adminNames(this.admins, [settings.switchedBy]);
		const setOf = new Map(ruleSets.map((r) => [r.id, r] as const));
		const person = new Map(people.map((e) => [e.id, e] as const));
		const place = new Map(locations.map((l) => [l.id, l.name] as const));
		const today = istDay(new Date());
		return {
			settings,
			switchedByName: settings.switchedBy ? (names.get(settings.switchedBy) ?? null) : null,
			shops: shops.map((shop) => {
				const saved = settings.shops.find((s) => s.locationId === shop.id);
				const ruleSet = saved?.ruleSetId ? setOf.get(saved.ruleSetId) : undefined;
				return {
					locationId: shop.id,
					name: shop.name,
					enabled: saved?.enabled ?? false,
					ruleSetId: saved?.ruleSetId ?? null,
					ruleSetName: ruleSet?.name ?? null,
					activeVersion: ruleSet?.activeVersion ?? null,
					since: saved?.since ?? null,
				};
			}),
			exceptions: exceptions.map((exception) => {
				const target = exception.target;
				const employee = target.kind === 'employee' ? person.get(target.employeeId) : undefined;
				const ruleSet = exception.choice.kind === 'ruleSet' ? setOf.get(exception.choice.ruleSetId) : undefined;
				return {
					exception,
					employeeName: employee?.name ?? null,
					employeeCode: employee?.code ?? null,
					locationName: exception.locationId ? (place.get(exception.locationId) ?? null) : null,
					ruleSetName: ruleSet?.name ?? null,
					activeVersion: ruleSet?.activeVersion ?? null,
				};
			}),
			ruleSets: [...ruleSets]
				.sort(byListOrder)
				.map((r) => ({ id: r.id, name: r.name, kind: r.kind, activeVersion: r.activeVersion })),
			designations: [
				...new Set(
					people
						.filter((e) => onRoll(e, today))
						.map((e) => e.designation.trim())
						.filter(Boolean),
				),
			].sort((a, b) => a.localeCompare(b)),
			// Who can be named in a person's exception: on the payroll today. Names and codes only, never pay.
			people: people
				.filter((e) => onRoll(e, today))
				.map((e) => ({ employeeId: e.id, name: e.name, code: e.code, designation: e.designation.trim() }))
				.sort((a, b) => a.name.localeCompare(b.name)),
		};
	}

	/**
	 * Turns Sales commission on or off for the whole business (R3-1). Off: nothing new is worked out, and what was
	 * already earned stays and is paid by payroll on its dates (R3-5). Who turned it and when is kept, and audited.
	 */
	async setSwitch(input: CommissionSwitchWrite, actor: string | null): Promise<AdminCommissionWhere> {
		const stored = await this.rules.getSettings();
		const revision = stored?.revision ?? 0;
		if (input.revision !== revision) throw await this.settingsClash(actor);
		const current = stored ?? DEFAULT_COMMISSION_SETTINGS;
		const now = new Date().toISOString();
		const turned = current.enabled !== input.enabled;
		const next: CommissionSettings = {
			...current,
			enabled: input.enabled,
			switchedAt: turned ? now : current.switchedAt,
			switchedBy: turned ? actor : current.switchedBy,
			revision: revision + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		await this.keepSettings(next, revision, actor, 'commission_settings.switch', {
			enabled: input.enabled,
			was: current.enabled,
		});
		return this.where();
	}

	/** Each shop's own switch and rule set. A shop turned on needs a rule set with an active version. */
	async saveShops(input: CommissionShopsWrite, actor: string | null): Promise<AdminCommissionWhere> {
		const stored = await this.rules.getSettings();
		const revision = stored?.revision ?? 0;
		if (input.revision !== revision) throw await this.settingsClash(actor);
		const current = stored ?? DEFAULT_COMMISSION_SETTINGS;
		const counters = new Set((await this.shops()).map((shop) => shop.id));
		const now = new Date().toISOString();
		const shops: CommissionSettings['shops'] = [];
		const named: NamedRuleSet[] = [];
		for (const [index, shop] of input.shops.entries()) {
			if (!counters.has(shop.locationId))
				throw issue(`shops.${index}.locationId`, 'That place has no counter', 'commission_shop_unknown');
			if (shops.some((s) => s.locationId === shop.locationId))
				throw issue(`shops.${index}.locationId`, 'A shop is listed twice', 'commission_shop_twice');
			if (shop.ruleSetId !== null)
				named.push(await this.assertActive(shop.ruleSetId, `shops.${index}.ruleSetId`));
			else if (shop.enabled)
				throw issue(`shops.${index}.ruleSetId`, 'Choose a rule set that is active', 'rule_set_not_active');
			const before = current.shops.find((s) => s.locationId === shop.locationId);
			const changed = !before || before.enabled !== shop.enabled || before.ruleSetId !== shop.ruleSetId;
			shops.push({
				locationId: shop.locationId,
				enabled: shop.enabled,
				ruleSetId: shop.ruleSetId,
				since: changed ? now : before.since,
				updatedBy: changed ? actor : before.updatedBy,
			});
		}
		// A shop the page did not send (a counter closed since) keeps what it had.
		const kept = current.shops.filter((s) => !shops.some((n) => n.locationId === s.locationId));
		const next: CommissionSettings = {
			...current,
			shops: [...shops, ...kept],
			revision: revision + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		await this.keepSettings(
			next,
			revision,
			actor,
			'commission_settings.shops',
			{ shops: shops.map(({ locationId, enabled, ruleSetId }) => ({ locationId, enabled, ruleSetId })) },
			named,
		);
		return this.where();
	}

	/** Where commission rules apply, saved over the revision it was read at, with its line. */
	private async keepSettings(
		next: CommissionSettings,
		revision: number,
		actor: string | null,
		action: string,
		metadata: Record<string, unknown>,
		named: readonly NamedRuleSet[] = [],
	): Promise<void> {
		const saved = await this.transactions.withTransaction(async (context) => {
			await this.holdRuleSets(named);
			const kept = await this.rules.saveSettings(next, revision);
			if (kept) await this.record(context, actor, action, 'settings', metadata, 'financial_security');
			return kept;
		});
		if (!saved) throw await this.settingsClash(actor);
	}

	/* ------------------------------------------------------------------ exceptions */

	/** An exception added (`id` null) or changed, a change only over the copy it was filled from. */
	async saveException(
		id: string | null,
		input: CommissionExceptionWrite,
		actor: string | null,
		expectedUpdatedAt: string | null = null,
	): Promise<CommissionException> {
		if (input.target.kind === 'employee' && !(await this.employees.get(input.target.employeeId)))
			throw issue('target.employeeId', 'Employee not found', 'employee_not_found');
		if (input.locationId !== null && !(await this.locations.list()).some((l) => l.id === input.locationId))
			throw issue('locationId', 'Location not found', 'location_unknown');
		const named =
			input.choice.kind === 'ruleSet'
				? [await this.assertActive(input.choice.ruleSetId, 'choice.ruleSetId')]
				: [];
		const now = new Date().toISOString();
		const made = { ...input, updatedAt: now, updatedBy: actor };
		return addingOnce(
			this.transactions,
			'commissionException',
			async (context) => {
				let exception: CommissionException = { id: `cex_${randomUUID()}`, ...made, since: now };
				if (id !== null) {
					const before = (await this.rules.listExceptions(context)).find((e) => e.id === id);
					if (!before)
						throw new NotFoundException(
							codedRefusal('exception_not_found', 'Exception not found', 'exception'),
						);
					refuseOlderCopy(expectedUpdatedAt, before.updatedAt ?? null);
					if (madeFor(before.target) !== madeFor(input.target))
						throw new ConflictException(
							codedRefusal('exception_target_fixed', 'An exception keeps whom it was made for', 'target'),
						);
					exception = { id, ...made, since: before.since ?? now };
				}
				await this.holdRuleSets(named);
				await this.rules.saveException(exception);
				await this.record(
					context,
					actor,
					id ? 'commission_exception.update' : 'commission_exception.create',
					exception.id,
					{ target: input.target, locationId: input.locationId, choice: input.choice },
					'financial_security',
				);
				return exception;
			},
			({ id: added }) => ({ id: added }),
		);
	}

	/** One exception as it is now: the second answer to the save that made it. */
	async exception(id: string): Promise<CommissionException> {
		return stillThere((await this.rules.listExceptions()).find((exception) => exception.id === id));
	}

	async removeException(id: string, actor: string | null): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			if (!(await this.rules.deleteException(id)))
				throw new NotFoundException(codedRefusal('exception_not_found', 'Exception not found', 'exception'));
			await this.record(context, actor, 'commission_exception.delete', id, {}, 'financial_security');
		});
	}

	/* ------------------------------------------------------------------ the counter's Sold by card */

	/** The Sold by search (S4): only this shop's own staff on the payroll, not left, by name or employee code. */
	async salesmen(
		query: CounterSalesmenQuery,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<CounterSalesman[]> {
		await this.inReach(query.locationId, principal);
		const today = istDay(new Date());
		const q = query.q.toLowerCase();
		return (await this.employees.list())
			.filter((e) => e.locationId === query.locationId && e.joinedOn <= today && onRoll(e, today))
			.filter((e) => !q || e.name.toLowerCase().includes(q) || e.code.toLowerCase().includes(q))
			.sort((a, b) => a.name.localeCompare(b.name))
			.slice(0, SALESMEN_SHOWN)
			.map((e) => ({ employeeId: e.id, name: e.name, code: e.code, designation: e.designation }));
	}

	/** The Salesman card's help line (a2, f2): whether commission is worked out here now, and by which rule set. */
	async status(locationId: string, principal: AuthenticatedPrincipal | undefined): Promise<CounterCommissionStatus> {
		await this.inReach(locationId, principal);
		const settings = await this.settings();
		const shop = settings.shops.find((s) => s.locationId === locationId);
		const ruleSet = shop?.ruleSetId ? await this.rules.findRuleSet(shop.ruleSetId) : null;
		const version = ruleSet
			? commissionVersionOn(await this.rules.listVersions(ruleSet.id), istDay(new Date()))
			: null;
		return {
			businessOn: settings.enabled,
			shopOn: !!shop?.enabled,
			// The name only, never an amount (S11).
			ruleSet: ruleSet && version ? { id: ruleSet.id, name: ruleSet.name, version: version.version } : null,
		};
	}

	/* ------------------------------------------------------------------ helpers */

	private async inReach(locationId: string, principal: AuthenticatedPrincipal | undefined): Promise<void> {
		const scope = await this.reach.scope(principal);
		if (!scope.all && !scope.ids.includes(locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
	}

	private async settings(): Promise<CommissionSettings> {
		return (await this.rules.getSettings()) ?? DEFAULT_COMMISSION_SETTINGS;
	}

	/** Shops with a counter: active places with a day-sheet cash box (warehouses don't sell over a counter). */
	private async shops(): Promise<Location[]> {
		const [locations, boxes] = await Promise.all([this.locations.list(), this.cashRepo.boxes()]);
		const withTill = new Set(boxes.filter((b) => b.active && b.kind === 'day_sheet').map((b) => b.locationId));
		return locations.filter((l) => l.active && withTill.has(l.id));
	}

	private async assertActive(ruleSetId: string, path: string): Promise<NamedRuleSet> {
		const ruleSet = await this.rules.findRuleSet(ruleSetId);
		if (!ruleSet || ruleSet.activeVersion === null) throw ruleSetNotActive(path);
		return { id: ruleSetId, path };
	}

	/**
	 * In the step that puts these rule sets to use: one deleted since it was picked is refused, and one deleted at the
	 * same moment meets this hold (`CommissionRepository.holdRuleSet`).
	 */
	private async holdRuleSets(named: readonly NamedRuleSet[]): Promise<void> {
		for (const { id, path } of named) if (!(await this.rules.holdRuleSet(id))) throw ruleSetNotActive(path);
	}

	/**
	 * A sale as the counter would make it, for Try it and the test sales: real products priced as the counter prices
	 * them at that shop, each line's taxable value as its tax invoice would show it, and the salesman's facts.
	 */
	private async saleFor(input: {
		locationId: string;
		saleDate: string;
		employeeId: string | null;
		lines: ReadonlyArray<{ productId: string; variationId: string | null; quantity: number }>;
		paidBy: CommissionSale['paidBy'];
		buyerHasGstin: boolean;
	}): Promise<CommissionSale> {
		const employee = input.employeeId ? await this.employees.get(input.employeeId) : null;
		if (input.employeeId && !employee) throw issue('employeeId', 'Employee not found', 'employee_not_found');
		const priced = await this.cart.price(
			{ buyer: null, currency: 'INR', lines: input.lines.map((line) => ({ ...line, addons: [] })) },
			new Date(`${input.saleDate}T06:30:00Z`),
			input.locationId,
		);
		const unpriced = priced.lines.findIndex(
			(line) => line.problem === 'unavailable' || line.problem === 'noZonePrice',
		);
		if (unpriced >= 0)
			throw issue(`lines.${unpriced}`, 'That product can’t be priced here', 'commission_try_line_unpriced');
		const byMetre = new Set<string>();
		const sold: OrderLine[] = [];
		for (const line of counterLines(priced.lines, new Date().toISOString(), null)) {
			if (line.role === 'bundle') continue;
			const product = await this.products.findById(line.productId, 'admin');
			const categoryIds = product?.categoryIds ?? [];
			if (product?.soldBy === 'metre') byMetre.add(line.productId);
			sold.push({ ...line, categoryIds, mainCategoryId: mainCategoryId(categoryIds) });
		}
		const lines: SoldLine[] = [];
		for (const line of sold) {
			// One line at a time: the preview adds up the lines it is given, and a line's taxable value is its own.
			const preview = await this.invoices.counterPreview([line], input.locationId, input.saleDate);
			// As the bill's tax invoice holds the line: its own product says whether it is sold by the metre (a set's cloth
			// too), and its price is the total over the quantity, which for fabric is counted in tenths of a metre.
			lines.push({
				lineId: line.lineId as string,
				title: line.title.en,
				quantity: line.quantity,
				unit: byMetre.has(line.productId) ? 'MTR' : 'PCS',
				unitPriceINR: roundMoney(line.lineTotalINR / line.quantity),
				taxableINR: preview.totals.taxableINR,
				totalINR: line.lineTotalINR,
			});
		}
		const month = `${input.saleDate.slice(0, 7)}-01`;
		return commissionSaleOf({
			invoice: { date: input.saleDate, locationId: input.locationId, lines },
			order: { lines: sold },
			// With no salesman picked, the salesman's fields are blank: those conditions don't hold.
			employeeId: employee?.id ?? 'none',
			facts: {
				paidBy: input.paidBy,
				buyerHasGstin: input.buyerHasGstin,
				salesmanSalesThisMonthINR: employee
					? await this.rules.salesBetween(employee.id, month, input.saleDate)
					: 0,
				designation: employee?.designation ?? '',
				department: employee?.department ?? '',
				joinedOn: employee?.joinedOn ?? input.saleDate,
				returnWindowDays: ReturnSettings.parse((await this.siteSettings.get('accounts.returns')) ?? {})
					.windowDays,
			},
		});
	}

	/**
	 * What a saved test sale gives with a body that passed its checks, so every line has a result; null while no shop
	 * has a counter to price it at.
	 */
	private async testSaleAmount(
		body: CommissionRuleSetBody,
		test: CommissionRuleSet['testSales'][number],
	): Promise<number | null> {
		const locationId = test.locationId ?? (await this.shops())[0]?.id ?? null;
		if (!locationId) return null;
		const sale = await this.saleFor({
			locationId,
			saleDate: test.saleDate ?? istDay(new Date()),
			employeeId: test.employeeId,
			lines: test.lines,
			paidBy: ['cash'],
			buyerHasGstin: false,
		});
		return evaluateCommission(body, sale).totalINR;
	}

	private async require(id: string): Promise<CommissionRuleSet> {
		const ruleSet = await this.rules.findRuleSet(id);
		if (!ruleSet) throw new NotFoundException(codedRefusal('rule_set_not_found', 'Rule set not found', 'ruleSet'));
		return ruleSet;
	}

	private async requireOwn(id: string): Promise<CommissionRuleSet> {
		const ruleSet = await this.require(id);
		if (ruleSet.kind === 'premade')
			throw new ForbiddenException(
				codedRefusal('premade_locked', 'Pre-made rule sets can’t be changed; make a copy'),
			);
		return ruleSet;
	}

	/** The second save over newer work is refused, naming who saved it and when; nothing is overwritten. */
	private async clash(current: CommissionRuleSet, actor: string | null): Promise<ConflictException> {
		const names = await adminNames(this.admins, [current.updatedBy]);
		return staleSaveRefusal(
			`Someone else saved this first (now at revision ${current.revision})`,
			{
				by: current.updatedBy,
				byName: current.updatedBy ? (names.get(current.updatedBy) ?? null) : null,
				at: current.updatedAt ?? null,
			},
			actor,
		);
	}

	private async settingsClash(actor: string | null): Promise<ConflictException> {
		const stored = await this.rules.getSettings();
		const by = stored?.updatedBy ?? null;
		const names = await adminNames(this.admins, [by]);
		return staleSaveRefusal(
			'Someone else saved this first',
			{ by, byName: by ? (names.get(by) ?? null) : null, at: stored?.updatedAt ?? null },
			actor,
		);
	}

	/** The save's line in the edit log, in the save's own step. */
	private async record(
		context: TransactionContext,
		actorUserId: string | null,
		action: string,
		entityId: string | null,
		metadata: Record<string, unknown>,
		retentionTier: AuditLog['retentionTier'] = 'catalog_admin',
	): Promise<void> {
		if (!this.audit) return;
		await this.audit.append(
			{
				id: `audit_${randomUUID()}`,
				actorUserId,
				targetUserId: null,
				audience: 'admin',
				action,
				entityType: 'commission',
				entityId,
				severity: 'info',
				retentionTier,
				diffs: [],
				metadata,
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date().toISOString(),
			},
			context,
		);
	}
}

/** The list's order (picture b1): the business's own rule sets by name, then the pre-made ones as designed. */
const PREMADE_ORDER = new Map(PREMADE_COMMISSION_RULE_SETS.map((premade, index) => [premade.key, index] as const));
export function byListOrder(a: CommissionRuleSet, b: CommissionRuleSet): number {
	if (a.kind !== b.kind) return a.kind === 'own' ? -1 : 1;
	if (a.kind === 'premade')
		return (PREMADE_ORDER.get(a.premadeKey ?? '') ?? 99) - (PREMADE_ORDER.get(b.premadeKey ?? '') ?? 99);
	return a.name.localeCompare(b.name);
}

/** Where a rule set is used: the shops that chose it, and the exceptions that give it. */
export function usageOf(
	id: string,
	settings: CommissionSettings,
	exceptions: readonly CommissionException[],
): CommissionRuleSetUsage {
	return {
		locationIds: settings.shops.filter((shop) => shop.ruleSetId === id).map((shop) => shop.locationId),
		exceptionIds: exceptions
			.filter((e) => e.choice.kind === 'ruleSet' && e.choice.ruleSetId === id)
			.map((e) => e.id),
	};
}

/** The names of the shops using a rule set, for "Madhyamgram shop". */
function usedAt(usage: CommissionRuleSetUsage, shops: readonly Location[]): string[] {
	return shops.filter((shop) => usage.locationIds.includes(shop.id)).map((shop) => shop.name);
}
