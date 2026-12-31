import type {
	CommissionException,
	CommissionRuleSetBody,
	CommissionSettings,
	Coupon,
	PriceZone,
	ProductBundle,
	ShippingException,
	ShippingRuleSetBody,
	ShippingSettings,
	ShopEvent,
} from '@saha-textile/contracts';
import {
	bundleCategories,
	type CategoryUse,
	commissionRuleSetsInUse,
	couponCategories,
	eventCategories,
	faqCategories,
	ruleSetCategories,
	shippingRuleSetsInUse,
	zoneCategories,
} from '@saha-textile/core-domain';
import type { ClientSession } from 'mongoose';

import {
	CommissionExceptionModel,
	CommissionRuleSetModel,
	CommissionRuleSetVersionModel,
	CommissionSettingsModel,
	CouponModel,
	FaqEntryModel,
	PriceZoneModel,
	ProductBundleModel,
	ProductModel,
	SearchTermModel,
	ShippingExceptionModel,
	ShippingProviderConfigModel,
	ShippingRuleSetModel,
	ShippingRuleSetVersionModel,
	ShopEventModel,
	SiteSettingModel,
} from '../models/index';
import { layoutsNaming } from './layouts-naming';

type Body = ShippingRuleSetBody | CommissionRuleSetBody;
interface RuleSetRow {
	_id: string;
	name: string;
	draft: Body;
	activeVersion?: number | null;
}
interface VersionRow {
	ruleSetId: string;
	body: Body;
}

/** The ids of the versions that checkout and payroll go by. */
const activeVersionIds = (ruleSets: readonly RuleSetRow[]): string[] =>
	ruleSets.map((ruleSet) => `${ruleSet._id}:${ruleSet.activeVersion}`);

/**
 * The rule sets of one builder with a condition on this category, in the working copy or in the active version. One is
 * in use when it is applied somewhere and that version names the category.
 */
function ruleSetsNaming(
	id: string,
	ruleSets: readonly RuleSetRow[],
	versions: readonly VersionRow[],
	applied: readonly string[],
): Array<Pick<CategoryUse, 'name' | 'inUse'>> {
	const active = new Set(
		versions.filter(({ body }) => ruleSetCategories(body).includes(id)).map(({ ruleSetId }) => ruleSetId),
	);
	return ruleSets
		.filter(({ _id, draft }) => active.has(_id) || ruleSetCategories(draft).includes(id))
		.map(({ _id, name }) => ({ name, inUse: active.has(_id) && applied.includes(_id) }));
}

/**
 * What names a category and holds it (`CategoryRepository.uses`). A filter here only narrows the rows by the category;
 * what a row holds is told by core's `category-uses.ts`, which the saves go by too. One read follows another: they share
 * the caller's step, and a session takes one at a time.
 */
export async function categoryUses(id: string, now: Date, session: ClientSession | undefined): Promise<CategoryUse[]> {
	const step = { session };
	const named = await ShopEventModel.find(
		{ $or: [{ 'sale.categories.categoryId': id }, { 'launch.categoryIds': id }] },
		null,
		step,
	)
		.sort({ name: 1, _id: 1 })
		.lean<ShopEvent[]>()
		.exec();
	const events = named.filter((event) => eventCategories(event).includes(id));
	const eventsOf = (kind: 'sale' | 'launch'): CategoryUse[] =>
		events
			.filter((event) => event.type === kind)
			.map(({ name, status }) => ({ kind, name, inUse: status !== 'draft' }));

	const scoped = await CouponModel.find({ deletedAt: null, 'scope.categoryIds': id }, null, step)
		// The scope is kept as saved, so the schema names none of the fields inside it.
		.setOptions({ strictQuery: false })
		.sort({ code: 1 })
		.lean<Coupon[]>()
		.exec();
	const coupons = scoped.filter((coupon) => couponCategories(coupon, now).includes(id));

	const priced = await PriceZoneModel.find({ status: { $ne: 'archived' } }, null, step)
		.sort({ name: 1, _id: 1 })
		.lean<PriceZone[]>()
		.exec();
	const zones = priced.filter((zone) => zoneCategories(zone, now).includes(id));

	const exceptions = await ShippingExceptionModel.find({}, null, step).lean<ShippingException[]>().exec();
	const zoneMethods = await ShippingProviderConfigModel.findOne({ _id: 'zones' }, { settings: 1 }, step)
		.lean<{ settings: ShippingSettings }>()
		.exec();
	const deliverySets = await ShippingRuleSetModel.find({}, null, step)
		.sort({ name: 1, _id: 1 })
		.lean<RuleSetRow[]>()
		.exec();
	const deliveryVersions = await ShippingRuleSetVersionModel.find(
		{ _id: { $in: activeVersionIds(deliverySets) } },
		null,
		step,
	)
		.lean<VersionRow[]>()
		.exec();
	const deliveryRules = ruleSetsNaming(
		id,
		deliverySets,
		deliveryVersions,
		zoneMethods ? shippingRuleSetsInUse(zoneMethods.settings, exceptions) : [],
	);

	const shops = await CommissionSettingsModel.findOne({}, { shops: 1 }, step)
		.lean<Pick<CommissionSettings, 'shops'>>()
		.exec();
	const commissionExceptions = await CommissionExceptionModel.find({}, null, step)
		.lean<CommissionException[]>()
		.exec();
	const commissionSets = await CommissionRuleSetModel.find({}, null, step)
		.sort({ name: 1, _id: 1 })
		.lean<RuleSetRow[]>()
		.exec();
	const commissionVersions = await CommissionRuleSetVersionModel.find(
		{ _id: { $in: activeVersionIds(commissionSets) } },
		null,
		step,
	)
		.lean<VersionRow[]>()
		.exec();
	const commissionRules = ruleSetsNaming(
		id,
		commissionSets,
		commissionVersions,
		commissionRuleSetsInUse(shops ?? { shops: [] }, commissionExceptions),
	);

	const filled = await ProductBundleModel.find({ 'levels.source.categoryId': id }, null, step)
		.lean<ProductBundle[]>()
		.exec();
	const bundles = filled.filter((bundle) => bundleCategories(bundle).includes(id));
	// A discontinued product is never sold, changed or put back again.
	const sets = await ProductModel.find(
		{ _id: { $in: bundles.map((bundle) => bundle.productId) }, status: { $ne: 'discontinued' } },
		{ title: 1, status: 1 },
		step,
	)
		.sort({ 'title.en': 1, _id: 1 })
		.lean<Array<{ title: { en: string }; status: string }>>()
		.exec();

	const asked = await FaqEntryModel.find({ categoryIds: id }, null, step)
		.sort({ displayOrder: 1, _id: 1 })
		.lean<Array<{ question: { en: string }; status: 'live'; categoryIds: string[] }>>()
		.exec();
	const faqs = asked.filter((faq) => faqCategories(faq).includes(id));

	const words = await SearchTermModel.find({ categoryIds: id }, { name: 1, status: 1 }, step)
		.sort({ 'name.en': 1, _id: 1 })
		.lean<Array<{ name: { en: string }; status: string }>>()
		.exec();
	const shown = await SiteSettingModel.exists({
		_id: 'storefront.search',
		'value.showFirstCategoryIds': id,
	}).session(session ?? null);

	const layouts = await layoutsNaming('category', [id], now);

	return [
		...eventsOf('sale'),
		...eventsOf('launch'),
		...coupons.map(({ code, enabled }) => ({ kind: 'coupon' as const, name: code, inUse: enabled })),
		...zones.map((zone) => ({
			kind: 'zone' as const,
			name: zone.name,
			inUse:
				zone.status === 'live' &&
				zoneCategories({ ...zone, rules: zone.rules.filter((rule) => rule.enabled) }, now).includes(id),
		})),
		...exceptions
			.filter(({ target }) => target.kind === 'category' && target.categoryId === id)
			.map(() => ({ kind: 'delivery_exception' as const, name: null, inUse: true })),
		...deliveryRules.map((use) => ({ kind: 'delivery_rules' as const, ...use })),
		...commissionRules.map((use) => ({ kind: 'commission_rules' as const, ...use })),
		...sets.map(({ title, status }) => ({ kind: 'set' as const, name: title.en, inUse: status === 'live' })),
		...faqs.map(({ question }) => ({ kind: 'faq' as const, name: question.en, inUse: true })),
		...words.map(({ name, status }) => ({
			kind: 'search_word' as const,
			name: name.en,
			inUse: status === 'live',
		})),
		...(shown ? [{ kind: 'show_first' as const, name: null, inUse: true }] : []),
		...layouts.map(({ name, pageType, shown: inUse }) => ({ kind: 'page' as const, name, inUse, pageType })),
	];
}
