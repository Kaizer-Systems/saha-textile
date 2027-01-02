import type {
	CommissionException,
	CommissionSettings,
	Coupon,
	FaqEntry,
	PriceZone,
	ProductBundle,
	RuleConditionGroup,
	RuleNode,
	ShippingException,
	ShippingSettings,
	ShopEvent,
	ZoneConditionGroup,
} from '@saha-textile/contracts';

import { endMoment } from '../days/days';

/**
 * The categories each thing the shop runs on holds: those it names while it is in use, or can be put to use again
 * without anyone picking them anew. A category cannot be deleted while one of these holds it
 * (`CategoryRepository.uses`), and a save that comes to hold one holds its record first (`CategoryRepository.hold`), so
 * both sides go by the same rule. Whatever has ended for good holds nothing.
 */

/** The fields of the rule builders whose value is a category, or a list of them. */
const CATEGORY_FIELDS: ReadonlySet<string> = new Set(['line.category', 'line.mainCategory', 'line.categoryIds']);

/** The blocks of any rule set, whatever its builder brings to them. */
type AnyRuleNode = RuleNode<string, unknown, string, unknown>;

const once = (ids: readonly string[]): string[] => [...new Set(ids)];

const open = (end: string | null, now: Date): boolean => !end || now < endMoment(end);

/** What the conditions of a group look for in a category field, in every group inside it too. */
function inConditions(group: RuleConditionGroup<string, unknown> | ZoneConditionGroup): string[] {
	return group.items.flatMap((item): string[] => {
		if (item.kind === 'group') return inConditions(item);
		if (item.field === null || !CATEGORY_FIELDS.has(item.field)) return [];
		return [item.value].flat().filter((id): id is string => typeof id === 'string' && id !== '');
	});
}

function inBlocks(node: AnyRuleNode | null): string[] {
	if (node === null || node.kind === 'result') return [];
	const branches =
		node.kind === 'if'
			? [...inConditions(node.when), ...inBlocks(node.then)]
			: node.bands.flatMap((band) => inBlocks(band.then));
	return [...branches, ...inBlocks(node.otherwise)];
}

/** The categories the conditions of a delivery or commission rule set look at. */
export const ruleSetCategories = (body: { steps: ReadonlyArray<{ node: AnyRuleNode | null }> }): string[] =>
	once(body.steps.flatMap((step) => inBlocks(step.node)));

/**
 * A sale until it has ended or was cancelled; a launch until it has put its items live, after which its report is all
 * that is left of it.
 */
export function eventCategories(
	event: Pick<ShopEvent, 'type' | 'status' | 'launchReport'> & {
		sale: Pick<ShopEvent['sale'], 'categories'>;
		launch: Pick<ShopEvent['launch'], 'categoryIds'>;
	},
): string[] {
	const ahead = event.status === 'draft' || event.status === 'scheduled';
	if (event.type === 'sale')
		return ahead || event.status === 'live' ? once(event.sale.categories.map((line) => line.categoryId)) : [];
	return ahead || (event.status === 'live' && !event.launchReport) ? once(event.launch.categoryIds) : [];
}

/** A coupon until its last moment, also one switched off: one press switches it on. */
export const couponCategories = ({ scope, validUntil }: Pick<Coupon, 'scope' | 'validUntil'>, now: Date): string[] =>
	scope.kind === 'categories' && open(validUntil, now) ? once(scope.categoryIds) : [];

/** A zone's rules until the last moment of each, also one switched off. An archived zone prices nothing. */
export function zoneCategories({ status, rules }: Pick<PriceZone, 'status' | 'rules'>, now: Date): string[] {
	if (status === 'archived') return [];
	return once(
		rules
			.filter((rule) => open(rule.validUntil, now))
			.flatMap(({ scope, when }) => [
				...(scope.tier === 'category' ? scope.categoryIds : []),
				...(when ? inConditions(when) : []),
			]),
	);
}

/** The categories a set's levels are filled from. */
export const bundleCategories = ({ levels }: Pick<ProductBundle, 'levels'>): string[] =>
	once(levels.flatMap(({ source }) => (source.kind === 'category' ? [source.categoryId] : [])));

/** A live question shows on its categories' pages; any other is shown nowhere. */
export const faqCategories = ({ status, categoryIds }: Pick<FaqEntry, 'status' | 'categoryIds'>): string[] =>
	status === 'live' ? once(categoryIds) : [];

/** Every delivery rule set a zone or an exception points at (site-wide, courier fallback, exception choices). */
export function shippingRuleSetsInUse(
	settings: Pick<ShippingSettings, 'domestic' | 'international'>,
	exceptions: ReadonlyArray<Pick<ShippingException, 'domestic' | 'international'>>,
): string[] {
	const zones = [settings.domestic, settings.international].map((method) =>
		method.kind === 'ruleSet' ? method.ruleSetId : method.fallbackRuleSetId,
	);
	const chosen = exceptions
		.flatMap((exception) => [exception.domestic, exception.international])
		.map((choice) => (choice.kind === 'ruleSet' ? choice.ruleSetId : null));
	return once([...zones, ...chosen].filter((id) => id !== null));
}

/** Every commission rule set a shop has chosen or an exception gives. */
export const commissionRuleSetsInUse = (
	settings: Pick<CommissionSettings, 'shops'>,
	exceptions: ReadonlyArray<Pick<CommissionException, 'choice'>>,
): string[] =>
	once(
		[
			...settings.shops.map((shop) => shop.ruleSetId),
			...exceptions.map(({ choice }) => (choice.kind === 'ruleSet' ? choice.ruleSetId : null)),
		].filter((id) => id !== null),
	);
