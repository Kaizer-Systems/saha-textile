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
	StorefrontSearchSettings,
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
import type { ClientSession, Model } from 'mongoose';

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

/** The stored rows of one kind that a filter lets through, in the caller's step. */
async function rowsOf<T>(
	model: unknown,
	filter: Record<string, unknown>,
	sort: Record<string, 1>,
	session: ClientSession | undefined,
): Promise<T[]> {
	return (
		(model as Model<unknown>)
			.find(filter, null, { session })
			// A coupon's scope is stored as saved, so its schema names none of the fields inside.
			.setOptions({ strictQuery: false })
			.sort(sort)
			.lean<T[]>()
			.exec()
	);
}

/**
 * The rule sets of one builder with a condition on this category, in the working copy or in the version checkout and
 * payroll go by. One is in use when it is applied somewhere and that version names the category.
 */
async function ruleSetsNaming(
	id: string,
	models: { ruleSets: unknown; versions: unknown },
	applied: readonly string[],
	session: ClientSession | undefined,
): Promise<Array<Pick<CategoryUse, 'name' | 'inUse'>>> {
	const ruleSets = await rowsOf<{ _id: string; name: string; draft: Body; activeVersion?: number | null }>(
		models.ruleSets,
		{},
		{ name: 1, _id: 1 },
		session,
	);
	const versions = await rowsOf<{ ruleSetId: string; body: Body }>(
		models.versions,
		{ _id: { $in: ruleSets.map((ruleSet) => `${ruleSet._id}:${ruleSet.activeVersion}`) } },
		{ _id: 1 },
		session,
	);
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
	const events = (
		await rowsOf<ShopEvent>(
			ShopEventModel,
			{ $or: [{ 'sale.categories.categoryId': id }, { 'launch.categoryIds': id }] },
			{ name: 1, _id: 1 },
			session,
		)
	).filter((event) => eventCategories(event).includes(id));
	const eventsOf = (kind: 'sale' | 'launch'): CategoryUse[] =>
		events
			.filter((event) => event.type === kind)
			.map(({ name, status }) => ({ kind, name, inUse: status !== 'draft' }));

	const coupons = (
		await rowsOf<Coupon>(CouponModel, { deletedAt: null, 'scope.categoryIds': id }, { code: 1 }, session)
	).filter((coupon) => couponCategories(coupon, now).includes(id));

	const zones = (
		await rowsOf<PriceZone>(PriceZoneModel, { status: { $ne: 'archived' } }, { name: 1, _id: 1 }, session)
	).filter((zone) => zoneCategories(zone, now).includes(id));

	const exceptions = await rowsOf<ShippingException>(ShippingExceptionModel, {}, { _id: 1 }, session);
	const [zoneMethods] = await rowsOf<{ settings: ShippingSettings }>(
		ShippingProviderConfigModel,
		{ _id: 'zones' },
		{ _id: 1 },
		session,
	);
	const deliveryRules = await ruleSetsNaming(
		id,
		{ ruleSets: ShippingRuleSetModel, versions: ShippingRuleSetVersionModel },
		zoneMethods ? shippingRuleSetsInUse(zoneMethods.settings, exceptions) : [],
		session,
	);

	const [shops] = await rowsOf<CommissionSettings>(CommissionSettingsModel, {}, { _id: 1 }, session);
	const commissionExceptions = await rowsOf<CommissionException>(CommissionExceptionModel, {}, { _id: 1 }, session);
	const commissionRules = await ruleSetsNaming(
		id,
		{ ruleSets: CommissionRuleSetModel, versions: CommissionRuleSetVersionModel },
		commissionRuleSetsInUse(shops ?? { shops: [] }, commissionExceptions),
		session,
	);

	const bundles = (
		await rowsOf<ProductBundle>(ProductBundleModel, { 'levels.source.categoryId': id }, { _id: 1 }, session)
	).filter((bundle) => bundleCategories(bundle).includes(id));
	// A discontinued product is never sold, changed or put back again.
	const sets = await rowsOf<{ title: { en: string }; status: string }>(
		ProductModel,
		{ _id: { $in: bundles.map((bundle) => bundle.productId) }, status: { $ne: 'discontinued' } },
		{ 'title.en': 1, _id: 1 },
		session,
	);

	const faqs = (
		await rowsOf<{ question: { en: string }; status: 'live'; categoryIds: string[] }>(
			FaqEntryModel,
			{ categoryIds: id },
			{ displayOrder: 1, _id: 1 },
			session,
		)
	).filter((faq) => faqCategories(faq).includes(id));

	const words = await rowsOf<{ name: { en: string }; status: string }>(
		SearchTermModel,
		{ categoryIds: id },
		{ 'name.en': 1, _id: 1 },
		session,
	);
	const [shown] = await rowsOf<{ value: StorefrontSearchSettings }>(
		SiteSettingModel,
		{ _id: 'storefront.search', 'value.showFirstCategoryIds': id },
		{ _id: 1 },
		session,
	);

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
