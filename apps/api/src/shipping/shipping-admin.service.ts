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
	type AdminShippingOverview,
	type AdminShippingRuleSetDetail,
	type AdminShippingRuleSetRow,
	type AuditLog,
	type Category,
	type ShippingCartTryRequest,
	type ShippingCartTryResult,
	BUILT_ABROAD_ORDER_POLICIES,
	type ShippingException,
	type ShippingExceptionWrite,
	type ShippingOverviewCheck,
	type ShippingRuleSet,
	type ShippingRuleSetActivate,
	type ShippingRuleSetActivateResult,
	type ShippingRuleSetCreate,
	type ShippingRuleSetSave,
	type ShippingRuleSetUsage,
	ShippingSettings,
	type ShippingSettingsWrite,
	type ShippingTestCart,
	type ShippingTestCartChange,
	type ShippingTryRequest,
	type ShippingTryResult,
	type ShippingZoneMethod,
} from '@saha-textile/contracts';
import {
	type ActiveRuleSet,
	type AdminUserRepository,
	type AuditLogRepository,
	type CategoryRepository,
	type ProductRepository,
	type ShippingLineRoute,
	type ShippingRuleRepository,
	type TransactionContext,
	type TransactionManagerPort,
	PREMADE_RULE_SETS,
	evaluateShippingRuleSet,
	priceShipping,
	ruleSetCategories,
	ruleSetReadsWeight,
	shippingRuleSetsInUse,
	shippingZoneFor,
	validateShippingRuleSet,
} from '@saha-textile/core-domain';

import { HOLDING_NOTHING, newlyNamed, PickedCategories, pickedCategoryGone } from '../catalog/picked-categories';
import { adminNames } from '../common/admin-names';
import { codedRefusal, refuseOlderCopy, staleSaveRefusal } from '../common/coded-refusal';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import {
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	CATEGORY_REPOSITORY,
	PRODUCT_REPOSITORY,
	SHIPPING_RULE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { LanguageStore } from '../languages/language-store';
import { ShippingSnapshotService } from './shipping-snapshot.service';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';

/** What a shop starts from before its zone settings are first saved. */
export const DEFAULT_SHIPPING_SETTINGS: ShippingSettings = ShippingSettings.parse({
	domestic: { kind: 'ruleSet', ruleSetId: null },
	international: { kind: 'ruleSet', ruleSetId: null },
	defaultCharges: { domestic: 0, internationalFirst: 0, internationalFurther: 0 },
});

/** Try it lists this many lines; a bigger cart says "and N more". */
const TRY_LINES_SHOWN = 20;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A rule set a save puts to use, and the field that names it. */
type NamedRuleSet = { id: string; path: string };

/** The category or product an exception was made for. Whether its subcategories follow is not part of it. */
const madeFor = (target: ShippingException['target']): string =>
	target.kind === 'category' ? `category ${target.categoryId}` : `product ${target.productId}`;

const ruleSetNotActive = (path: string): BadRequestException =>
	new BadRequestException({
		issues: [{ path, message: 'Choose a rule set that is active', code: 'rule_set_not_active' }],
	});

/**
 * Shipping › Overview, Rule sets and Where rules apply (brief approved 2026-11-19). Every write
 * names the revision it started from, is refused on a clash, and is audited in the same step. Pre-made
 * rule sets are locked: they can be viewed, tried and copied, never changed or deleted.
 */
@Injectable()
export class ShippingAdminService {
	constructor(
		@Inject(SHIPPING_RULE_REPOSITORY) private readonly rules: ShippingRuleRepository,
		@Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		private readonly snapshots: ShippingSnapshotService,
		private readonly languages: LanguageStore,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly admins: Pick<AdminUserRepository, 'findById'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(PickedCategories) private readonly picked: Pick<PickedCategories, 'holding'> = HOLDING_NOTHING,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	/* ------------------------------------------------------------------ rule sets */

	async list(): Promise<AdminShippingRuleSetRow[]> {
		const [ruleSets, settings, exceptions] = await Promise.all([
			this.rules.listRuleSets(),
			this.settings(),
			this.rules.listExceptions(),
		]);
		const names = await this.names(ruleSets.map((r) => r.updatedBy));
		return [...ruleSets].sort(byListOrder).map((ruleSet) => ({
			ruleSet,
			usage: usageOf(ruleSet.id, settings, exceptions),
			updatedByName: ruleSet.updatedBy ? (names.get(ruleSet.updatedBy) ?? null) : null,
		}));
	}

	async detail(id: string): Promise<AdminShippingRuleSetDetail> {
		const ruleSet = await this.require(id);
		const [settings, exceptions, versions] = await Promise.all([
			this.settings(),
			this.rules.listExceptions(),
			this.rules.listVersions(id),
		]);
		const check = validateShippingRuleSet(ruleSet.draft, ruleSet.use, { languages: this.languages.shop() });
		return {
			ruleSet,
			usage: usageOf(id, settings, exceptions),
			versions: versions.map((v) => ({
				version: v.version,
				activatedAt: v.activatedAt,
				activatedBy: v.activatedBy,
			})),
			issues: check.issues,
			canActivate: check.canActivate,
		};
	}

	async create(input: ShippingRuleSetCreate, actor: string | null): Promise<AdminShippingRuleSetDetail> {
		const source = input.copyFromId ? await this.require(input.copyFromId) : null;
		const now = new Date().toISOString();
		const ruleSet: ShippingRuleSet = {
			id: `rs_${randomUUID()}`,
			name: input.name,
			description: input.description,
			use: input.use,
			kind: 'own',
			premadeKey: null,
			copiedFromId: source?.id ?? null,
			activeVersion: null,
			draft: source?.draft ?? { steps: [], adjust: [] },
			hasDraftChanges: true,
			testCarts: source?.testCarts ?? [],
			revision: 0,
			createdAt: now,
			updatedAt: now,
			updatedBy: actor,
		};
		// A copy starts with whatever its original names, also a category that is gone from there.
		await addingOnce(
			this.transactions,
			'shippingRuleSet',
			async (context) => {
				await this.picked.holding(
					ruleSetCategories(ruleSet.draft),
					() => null,
					() => this.rules.createRuleSet(ruleSet),
				);
				await this.record(context, actor, 'shipping_rule_set.create', ruleSet.id, {
					copiedFromId: ruleSet.copiedFromId,
				});
			},
			() => ({ id: ruleSet.id, number: ruleSet.name }),
		);
		return this.detail(ruleSet.id);
	}

	/** Saves the working copy. The active version, if any, keeps pricing checkout until the next activation. */
	async save(id: string, input: ShippingRuleSetSave, actor: string | null): Promise<AdminShippingRuleSetDetail> {
		const current = await this.requireOwn(id);
		if (input.revision !== current.revision) throw await this.clash(current, actor);
		const active = current.activeVersion === null ? null : await this.rules.findVersion(id, current.activeVersion);
		const next: ShippingRuleSet = {
			...current,
			name: input.name,
			description: input.description,
			use: input.use,
			draft: input.draft,
			testCarts: input.testCarts,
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
			if (kept) await this.record(context, actor, 'shipping_rule_set.save', id, { revision: next.revision });
			return kept;
		});
		if (!saved) throw await this.clash(await this.require(id), actor);
		return this.detail(id);
	}

	/**
	 * Makes the saved working copy the active version, after the checks and every saved test cart.
	 * A test cart whose amount changes must be accepted by name; one that would no longer price
	 * (can't ship, no result, courier) blocks until it is changed or removed.
	 */
	async activate(
		id: string,
		input: ShippingRuleSetActivate,
		actor: string | null,
	): Promise<ShippingRuleSetActivateResult> {
		const current = await this.requireOwn(id);
		if (input.revision !== current.revision) throw await this.clash(current, actor);
		const check = validateShippingRuleSet(current.draft, current.use, { languages: this.languages.shop() });
		if (!check.canActivate) return { outcome: 'invalid', issues: check.issues };

		const settings = await this.settings();
		const changes: ShippingTestCartChange[] = [];
		const testCarts: ShippingTestCart[] = [];
		for (const cart of current.testCarts) {
			const priced = await this.priceTestCart(current, cart, settings);
			const accepted = input.acceptChanges.find((a) => a.testCartId === cart.id);
			const unchanged = priced.status === 'priced' && priced.amountINR === cart.expectedINR;
			if (unchanged) {
				testCarts.push(cart);
			} else if (priced.status === 'priced' && accepted && accepted.toINR === priced.amountINR) {
				testCarts.push({ ...cart, expectedINR: priced.amountINR });
			} else {
				changes.push({
					testCartId: cart.id,
					name: cart.name,
					fromINR: cart.expectedINR,
					toINR: priced.amountINR,
					status: priced.status,
				});
			}
		}
		if (changes.length > 0) return { outcome: 'testCartsChanged', changes };

		const versions = await this.rules.listVersions(id);
		const version = Math.max(0, ...versions.map((v) => v.version)) + 1;
		const now = new Date().toISOString();
		const acceptedChanges = current.testCarts.flatMap((cart) => {
			const after = testCarts.find((c) => c.id === cart.id);
			return after && after.expectedINR !== cart.expectedINR && after.expectedINR !== null
				? [{ testCartId: cart.id, fromINR: cart.expectedINR, toINR: after.expectedINR }]
				: [];
		});
		const next: ShippingRuleSet = {
			...current,
			activeVersion: version,
			hasDraftChanges: false,
			testCarts,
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
			if (live) await this.record(context, actor, 'shipping_rule_set.activate', id, { version, acceptedChanges });
			return live;
		});
		if (!saved) throw await this.clash(await this.require(id), actor);
		return { outcome: 'activated', version, detail: await this.detail(id) };
	}

	async remove(id: string, revision: number, actor: string | null): Promise<void> {
		const current = await this.requireOwn(id);
		const deleted = await this.transactions.withTransaction(async (context) => {
			// Read in the step: a save that puts it to use at the same moment holds it, and is found when this runs again.
			const usage = usageOf(id, await this.settings(), await this.rules.listExceptions(context));
			if (usage.zones.length > 0 || usage.exceptionIds.length > 0) {
				throw new ConflictException(
					codedRefusal('rule_set_in_use', 'Change where this rule set is used first'),
				);
			}
			const gone = await this.rules.deleteRuleSet(id, revision);
			if (gone) await this.record(context, actor, 'shipping_rule_set.delete', id, { name: current.name });
			return gone;
		});
		if (!deleted) throw await this.clash(await this.require(id), actor);
	}

	/** Prices a body on real products without saving anything (the builder's Try it). */
	async tryRuleSet(input: ShippingTryRequest): Promise<ShippingTryResult> {
		const settings = await this.settings();
		const { snapshot, views } = await this.snapshots.build(
			input.lines,
			input.delivery,
			input.shopper,
			settings.defaultCharges,
		);
		const zone = shippingZoneFor(snapshot.delivery.country, settings.homeCountry);
		const outcome = evaluateShippingRuleSet({ body: input.body, snapshot, zone });
		return {
			status: outcome.status,
			zone,
			amountINR: outcome.status === 'priced' ? outcome.amountINR : null,
			lines: views.slice(0, TRY_LINES_SHOWN),
			trace: outcome.trace,
			adjustments: outcome.status === 'priced' ? outcome.adjustments : [],
			cantShip: outcome.status === 'cantShip' ? outcome.lines : [],
			noResult: outcome.status === 'noResult' ? outcome.where : [],
			moreLines: Math.max(0, views.length - TRY_LINES_SHOWN),
		};
	}

	/* ------------------------------------------------------------------ settings and overview */

	async overview(): Promise<AdminShippingOverview> {
		const [stored, ruleSets, exceptions, categories] = await Promise.all([
			this.rules.getSettings(),
			this.rules.listRuleSets(),
			this.rules.listExceptions(),
			this.categories.tree(),
		]);
		const settings = stored ?? DEFAULT_SHIPPING_SETTINGS;
		const inUse = shippingRuleSetsInUse(settings, exceptions);
		const [active, productsWithoutBox] = await Promise.all([
			this.rules.activeVersions(inUse),
			this.rules.countProductsWithoutBox(categoriesWithBox(categories)),
		]);
		const courierChosen = settings.domestic.kind === 'courier' || settings.international.kind === 'courier';
		return {
			settings: stored,
			defaults: DEFAULT_SHIPPING_SETTINGS,
			ruleSets: ruleSets.map((r) => ({ id: r.id, name: r.name, use: r.use, activeVersion: r.activeVersion })),
			exceptionCount: exceptions.length,
			exceptionTargets: {
				categories: exceptions.filter((e) => e.target.kind === 'category').length,
				products: exceptions.filter((e) => e.target.kind === 'product').length,
			},
			productsWithoutBox,
			weightInUse: courierChosen || active.some((version) => ruleSetReadsWeight(version.body)),
			checks: overviewChecks(settings, ruleSets, exceptions),
			abroadPolicies: [...BUILT_ABROAD_ORDER_POLICIES],
		};
	}

	/** The category form's "Used by N products: X inherit these values, Y set their own" (brief cat01). */
	async categoryUsage(id: string): Promise<{ products: number; ownCharges: number }> {
		const categories = await this.categories.tree();
		if (!categories.some((c) => c.id === id))
			throw new NotFoundException(codedRefusal('unknown_category', 'Category not found', 'categoryId'));
		// Products whose main category is this one or one beneath it read its charges unless they set their own.
		const ids = categories.filter((c) => c.id === id || c.ancestors.includes(id)).map((c) => c.id);
		return this.rules.chargeUsage(ids);
	}

	/** Prices a cart the way checkout will: live settings, exceptions, the Free shipping switch, active versions. */
	async tryCart(input: ShippingCartTryRequest): Promise<ShippingCartTryResult> {
		const [settings, exceptions, ruleSets] = await Promise.all([
			this.settings(),
			this.rules.listExceptions(),
			this.rules.listRuleSets(),
		]);
		const { snapshot, views } = await this.snapshots.build(
			input.lines,
			input.delivery,
			input.shopper,
			settings.defaultCharges,
		);
		const versions = await this.rules.activeVersions(shippingRuleSetsInUse(settings, exceptions));
		const active = new Map<string, ActiveRuleSet>(
			versions.map((v) => [v.ruleSetId, { ruleSetId: v.ruleSetId, version: v.version, body: v.body }]),
		);
		const outcome = priceShipping({ snapshot, settings, exceptions, ruleSets: active, courierQuoteINR: null });
		const nameOf = (id: string | null): string | null =>
			id ? (ruleSets.find((r) => r.id === id)?.name ?? null) : null;
		const lines = views.slice(0, TRY_LINES_SHOWN).map((view) => {
			// Every snapshot line is routed, and each view is one of those lines.
			const route = outcome.routes[view.lineId] as ShippingLineRoute;
			const ruleSetId =
				route.kind === 'ruleSet' ? route.ruleSetId : route.kind === 'courier' ? route.fallbackRuleSetId : null;
			return {
				...view,
				route: route.kind,
				via: route.via.kind,
				ruleSetId,
				ruleSetName: nameOf(ruleSetId),
			};
		});
		const base = { zone: outcome.zone, lines, moreLines: Math.max(0, views.length - TRY_LINES_SHOWN) };
		if (outcome.status === 'priced') {
			return {
				...base,
				status: 'priced',
				amountINR: outcome.amountINR,
				groups: outcome.groups.map((g) => ({
					kind: g.kind,
					ruleSetId: g.ruleSetId,
					ruleSetName: nameOf(g.ruleSetId),
					version: g.version,
					// A rule set's group is priced only from one of the active versions.
					body: g.ruleSetId ? (active.get(g.ruleSetId) as ActiveRuleSet).body : null,
					lineIds: g.lineIds,
					amountINR: g.amountINR,
					trace: g.trace,
					usedFallback: g.usedFallback,
				})),
				problems: [],
				cantShip: [],
			};
		}
		if (outcome.status === 'cantShip') {
			return {
				...base,
				status: 'cantShip',
				amountINR: null,
				groups: [],
				problems: [],
				cantShip: outcome.lines.map((l) => ({ lineId: l.lineId, message: l.message })),
			};
		}
		return {
			...base,
			status: 'unpriced',
			amountINR: null,
			groups: [],
			problems: outcome.problems.map((p) => ({
				kind: p.kind,
				ruleSetId: 'ruleSetId' in p ? p.ruleSetId : null,
				lineIds: 'lineIds' in p ? p.lineIds : p.where.flatMap((w) => w.lineIds),
			})),
			cantShip: [],
		};
	}

	async saveSettings(input: ShippingSettingsWrite, actor: string | null): Promise<AdminShippingOverview> {
		const stored = await this.rules.getSettings();
		const revision = stored?.revision ?? 0;
		if (input.revision !== revision) throw await this.settingsClash(actor);
		// The form shows the shop's own country and never changes it: orders, tax and "not offered in" are read against it.
		if (input.homeCountry !== (stored ?? DEFAULT_SHIPPING_SETTINGS).homeCountry)
			throw new ConflictException(
				codedRefusal('home_country_fixed', 'The home country can not be changed here', 'homeCountry'),
			);
		if (!(BUILT_ABROAD_ORDER_POLICIES as readonly string[]).includes(input.abroadPolicy)) {
			throw new BadRequestException({
				issues: [
					{
						path: 'abroadPolicy',
						message: 'That path is not available yet',
						code: 'abroad_policy_not_built',
					},
				],
			});
		}
		const named: NamedRuleSet[] = [];
		for (const [zone, method] of [
			['domestic', input.domestic],
			['international', input.international],
		] as const) {
			named.push(...(await this.assertMethod(zone, method)));
		}
		const next: ShippingSettings = {
			...input,
			revision: revision + 1,
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		};
		const saved = await this.transactions.withTransaction(async (context) => {
			await this.holdRuleSets(named);
			const kept = await this.rules.saveSettings(next, revision);
			if (kept)
				await this.record(context, actor, 'shipping_settings.save', 'zones', {
					domestic: input.domestic,
					international: input.international,
					mixedRuleSets: input.mixedRuleSets,
					abroadPolicy: input.abroadPolicy,
				});
			return kept;
		});
		if (!saved) throw await this.settingsClash(actor);
		return this.overview();
	}

	/* ------------------------------------------------------------------ exceptions */

	listExceptions(): Promise<ShippingException[]> {
		return this.rules.listExceptions();
	}

	/** An exception added (`id` null) or changed, a change only over the copy it was filled from. */
	async saveException(
		id: string | null,
		input: ShippingExceptionWrite,
		actor: string | null,
		expectedUpdatedAt: string | null = null,
	): Promise<ShippingException> {
		const unknownCategory = () =>
			new BadRequestException({
				issues: [{ path: 'target.categoryId', message: 'Category not found', code: 'unknown_category' }],
			});
		if (input.target.kind === 'category' && !(await this.categories.findById(input.target.categoryId)))
			throw unknownCategory();
		if (input.target.kind === 'product' && !(await this.products.findById(input.target.productId, 'admin'))) {
			throw new BadRequestException({
				issues: [{ path: 'target.productId', message: 'Product not found', code: 'unknown_product' }],
			});
		}
		const named: NamedRuleSet[] = [];
		for (const [zone, choice] of [
			['domestic', input.domestic],
			['international', input.international],
		] as const) {
			if (choice.kind !== 'ruleSet') continue;
			const path = `${zone}.ruleSetId`;
			const ruleSet = await this.rules.findRuleSet(choice.ruleSetId);
			if (!ruleSet || ruleSet.activeVersion === null) throw ruleSetNotActive(path);
			named.push({ id: ruleSet.id, path });
		}
		const exception: ShippingException = {
			id: id ?? `se_${randomUUID()}`,
			...input,
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		};
		const action = id ? 'shipping_exception.update' : 'shipping_exception.create';
		await addingOnce(
			this.transactions,
			'shippingException',
			async (context) => {
				if (id !== null) {
					const before = (await this.rules.listExceptions(context)).find((e) => e.id === id);
					if (!before)
						throw new NotFoundException(
							codedRefusal('exception_not_found', 'Exception not found', 'exception'),
						);
					refuseOlderCopy(expectedUpdatedAt, before.updatedAt ?? null);
					if (madeFor(before.target) !== madeFor(input.target))
						throw new ConflictException(
							codedRefusal('exception_target_fixed', 'An exception keeps what it was made for', 'target'),
						);
				}
				await this.holdRuleSets(named);
				await this.picked.holding(
					input.target.kind === 'category' ? [input.target.categoryId] : [],
					unknownCategory,
					() => this.rules.saveException(exception),
				);
				await this.record(context, actor, action, exception.id, { target: input.target });
			},
			() => ({ id: exception.id }),
		);
		return exception;
	}

	/** One exception as it is now: the second answer to the save that made it. */
	async exception(id: string): Promise<ShippingException> {
		return stillThere((await this.rules.listExceptions()).find((exception) => exception.id === id));
	}

	async removeException(id: string, actor: string | null): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			if (!(await this.rules.deleteException(id)))
				throw new NotFoundException(codedRefusal('exception_not_found', 'Exception not found', 'exception'));
			await this.record(context, actor, 'shipping_exception.delete', id, {});
		});
	}

	/* ------------------------------------------------------------------ helpers */

	/** The names people know each other by, for "19 Nov · Moulik"; unknown ids are left out. */
	private async names(ids: ReadonlyArray<string | null>): Promise<Map<string, string>> {
		return adminNames(this.admins, ids);
	}

	private async settings(): Promise<ShippingSettings> {
		return (await this.rules.getSettings()) ?? DEFAULT_SHIPPING_SETTINGS;
	}

	private async priceTestCart(ruleSet: ShippingRuleSet, cart: ShippingTestCart, settings: ShippingSettings) {
		const { snapshot } = await this.snapshots.build(
			cart.lines,
			cart.delivery,
			cart.shopper,
			settings.defaultCharges,
		);
		const zone = shippingZoneFor(snapshot.delivery.country, settings.homeCountry);
		const outcome = evaluateShippingRuleSet({ body: ruleSet.draft, snapshot, zone });
		return { status: outcome.status, amountINR: outcome.status === 'priced' ? outcome.amountINR : null };
	}

	private async assertMethod(
		zone: 'domestic' | 'international',
		method: ShippingZoneMethod,
	): Promise<NamedRuleSet[]> {
		if (method.kind === 'courier') {
			throw new BadRequestException({
				issues: [{ path: zone, message: 'No courier is connected', code: 'courier_not_connected' }],
			});
		}
		if (method.ruleSetId === null) return [];
		const path = `${zone}.ruleSetId`;
		const ruleSet = await this.rules.findRuleSet(method.ruleSetId);
		if (!ruleSet || ruleSet.activeVersion === null) throw ruleSetNotActive(path);
		if (ruleSet.use !== 'both' && ruleSet.use !== zone) {
			throw new BadRequestException({
				issues: [
					{
						path,
						message: 'That rule set is made for the other zone',
						code: 'rule_set_wrong_zone',
					},
				],
			});
		}
		return [{ id: ruleSet.id, path }];
	}

	/**
	 * In the step that puts these rule sets to use: one deleted since it was picked is refused, and one deleted at the
	 * same moment meets this hold (`ShippingRuleRepository.holdRuleSet`).
	 */
	private async holdRuleSets(named: readonly NamedRuleSet[]): Promise<void> {
		for (const { id, path } of named) if (!(await this.rules.holdRuleSet(id))) throw ruleSetNotActive(path);
	}

	private async require(id: string): Promise<ShippingRuleSet> {
		const ruleSet = await this.rules.findRuleSet(id);
		if (!ruleSet) throw new NotFoundException(codedRefusal('rule_set_not_found', 'Rule set not found', 'ruleSet'));
		return ruleSet;
	}

	private async requireOwn(id: string): Promise<ShippingRuleSet> {
		const ruleSet = await this.require(id);
		if (ruleSet.kind === 'premade')
			throw new ForbiddenException(
				codedRefusal('premade_locked', 'Pre-made rule sets can’t be changed; make a copy'),
			);
		return ruleSet;
	}

	/** The second save over newer work is refused, naming who saved it and when; nothing is overwritten. */
	private async clash(current: ShippingRuleSet, actor: string | null): Promise<ConflictException> {
		const names = await this.names([current.updatedBy]);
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

	/** The same refusal for the zone settings, read fresh so it names the save that won. */
	private async settingsClash(actor: string | null): Promise<ConflictException> {
		const stored = await this.rules.getSettings();
		const by = stored?.updatedBy ?? null;
		const names = await this.names([by]);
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
	): Promise<void> {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'shipping',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}
}

/** The list's order (brief rl01): the shop's own rule sets by name, then the pre-made ones as designed. */
const PREMADE_ORDER = new Map(PREMADE_RULE_SETS.map((premade, index) => [premade.key, index] as const));
export function byListOrder(a: ShippingRuleSet, b: ShippingRuleSet): number {
	if (a.kind !== b.kind) return a.kind === 'own' ? -1 : 1;
	if (a.kind === 'premade')
		return (PREMADE_ORDER.get(a.premadeKey ?? '') ?? 99) - (PREMADE_ORDER.get(b.premadeKey ?? '') ?? 99);
	return a.name.localeCompare(b.name);
}

export function usageOf(
	id: string,
	settings: ShippingSettings,
	exceptions: readonly ShippingException[],
): ShippingRuleSetUsage {
	const zones: ShippingRuleSetUsage['zones'] = [];
	for (const zone of ['domestic', 'international'] as const) {
		const method = settings[zone];
		if (method.kind === 'ruleSet' && method.ruleSetId === id) zones.push({ zone, as: 'siteWide' });
		if (method.kind === 'courier' && method.fallbackRuleSetId === id) zones.push({ zone, as: 'fallback' });
	}
	const exceptionIds = exceptions
		.filter((e) =>
			[e.domestic, e.international].some((choice) => choice.kind === 'ruleSet' && choice.ruleSetId === id),
		)
		.map((e) => e.id);
	return { zones, exceptionIds };
}

export function overviewChecks(
	settings: ShippingSettings,
	ruleSets: readonly ShippingRuleSet[],
	exceptions: readonly ShippingException[],
): ShippingOverviewCheck[] {
	const checks: ShippingOverviewCheck[] = [];
	const byId = new Map(ruleSets.map((r) => [r.id, r]));
	const zoneCheck = (zone: 'domestic' | 'international', method: ShippingZoneMethod): void => {
		if (zone === 'international' && settings.abroadPolicy === 'indiaOnly') return;
		const id = method.kind === 'ruleSet' ? method.ruleSetId : method.fallbackRuleSetId;
		if (method.kind === 'courier')
			checks.push({ code: 'courier_not_connected', severity: 'error', params: { zone } });
		if (id === null) {
			if (method.kind === 'ruleSet') checks.push({ code: 'zone_not_set', severity: 'error', params: { zone } });
			return;
		}
		const ruleSet = byId.get(id);
		if (!ruleSet) checks.push({ code: 'rule_set_missing', severity: 'error', params: { zone } });
		else if (ruleSet.activeVersion === null)
			checks.push({ code: 'rule_set_not_active', severity: 'error', params: { zone, name: ruleSet.name } });
	};
	zoneCheck('domestic', settings.domestic);
	zoneCheck('international', settings.international);
	const { domestic, internationalFirst, internationalFurther } = settings.defaultCharges;
	if (domestic === 0 && internationalFirst === 0 && internationalFurther === 0)
		checks.push({ code: 'default_charges_zero', severity: 'warning', params: {} });
	for (const exception of exceptions) {
		for (const choice of [exception.domestic, exception.international]) {
			if (choice.kind !== 'ruleSet') continue;
			const ruleSet = byId.get(choice.ruleSetId);
			if (!ruleSet || ruleSet.activeVersion === null)
				checks.push({
					code: 'exception_rule_set_missing',
					severity: 'error',
					params: { exceptionId: exception.id },
				});
		}
	}
	return checks;
}

/** Categories that give their products a weight or a full box, themselves or through a parent. */
export function categoriesWithBox(categories: readonly Category[]): string[] {
	const byId = new Map(categories.map((c) => [c.id, c]));
	const gives = (c: Category | undefined): boolean => {
		const box = c?.shipping;
		if (!box) return false;
		return box.weightGrams != null || (box.lengthCm != null && box.widthCm != null && box.heightCm != null);
	};
	return categories.filter((c) => gives(c) || c.ancestors.some((id) => gives(byId.get(id)))).map((c) => c.id);
}
