import type { Schema } from 'mongoose';
import { describe, expect, it } from 'vitest';

import * as models from '../src/models/index';
import {
	eraseUpdate,
	heldTextFilter,
	LOCALIZED_TEXT_REGISTRY,
	missingTextFilter,
} from '../src/repositories/localized-text-registry';

/**
 * The schema walker behind Settings › Languages (step 0d). Erase must reach every stored text, and
 * the to-do counts must see every field a form asks for, so the registry is not maintained by
 * memory: every free-form (`Mixed`) field of every model is either listed in the registry or named
 * below as holding no per-language text, and a new one fails this test until someone decides.
 */
interface WalkableModel {
	modelName: string;
	collection: { collectionName: string };
	schema: Schema;
}

const exportedModels = (Object.values(models) as unknown[]).filter(
	(value): value is WalkableModel => typeof value === 'function' && 'modelName' in value && 'schema' in value,
);

/** Free-form fields that hold no per-language text, each with what they hold. */
const NOT_TEXT: Readonly<Record<string, string>> = {
	'AdminUser.adminProfile': 'name, avatar and preferences of an operator',
	'Cart.lines': 'product ids, quantities and prices',
	'CategoryFacetConfig.facets': 'attribute codes and display styles; labels come from the attributes',
	'Category.media': 'photo ids',
	'ConsentEvent.categories': 'cookie choices',
	'ContentBlock.images': 'photo ids per screen size',
	'ContentBlock.imageVersions': 'the version each picture shows, by photo id (media step 4d)',
	'BlogPost.imageVersions': 'the version each picture shows, by photo id (media step 4d)',
	'StoreLocation.imageVersions': 'the version each photo shows, by photo id (media step 4d)',
	'ShopEvent.imageVersions': 'the version each popup picture shows, by photo id (media step 4d)',
	'LegalPageRevision.title': 'an earlier version, kept with no screen (Legal Pages choice 3)',
	'LegalPageRevision.content': 'an earlier version, kept with no screen (Legal Pages choice 3)',
	'LegalPageRevision.metaTitle': 'an earlier version, kept with no screen (Legal Pages choice 3)',
	'LegalPageRevision.metaDescription': 'an earlier version, kept with no screen (Legal Pages choice 3)',
	'ContentBlock.link': 'an address',
	'MailboxOutbox.meta': 'the From address and counts for the audit record once an Inbox message is sent',
	'WaitingMessage.about': 'ids and names of a message that waits, never its words',
	'BuilderPage.pending':
		'Go Lives waiting for pictures (Page Builder E5): schedule entries pointing at revisions, no words of their own',
	'PageLayoutRevision.sections':
		'Page Builder sections: their words per language are checked by the builder’s own Go Live checks (layoutProblems)',
	'SavedBlock.section': 'a Page Builder section kept to reuse; checked when placed in a layout',
	'SiteSetting.value': 'typed settings without per-language text',
	'DocumentFormat.blocks':
		'a document layout: block types and field codes; a text block holds the shop’s own words for its printed documents',
	'RatingAggregate.buckets': 'counts',
	'Customer.addresses': 'a customer’s own words, never translated',
	'Customer.contacts': 'phone numbers and emails',
	'Customer.savedSizes': 'measurements',
	'Customer.measurementProfiles': 'measurements',
	'Customer.consent': 'consent choices',
	'AdminInvite.places': 'the ids of the shops and warehouses an invited person works at',
	'AuditLog.diffs': 'history, kept as written',
	'AuditLog.metadata': 'history, kept as written',
	'Order.lines': 'what was sold, frozen as written',
	'Order.shipping': 'an address, frozen as written',
	'Order.promotionsApplied': 'frozen as written',
	'Order.statusTimeline': 'history',
	'Order.buyer': 'who the order is for: ids, a name and contact details, frozen as written',
	'Order.balance': 'amounts in rupees',
	'Order.addresses': 'delivery, billing and invoice addresses, frozen as written',
	'Order.parcelState': 'counts of pieces waiting and delivered',
	'Order.moneyLeft': 'an amount in rupees, dates, a choice and the orders it was used on',
	'Order.disputeHolds': 'the payment disputes that hold the order: ids, a state and a time',
	'Order.giftCards':
		'gift cards bought on the order: the design name in each language and the message, frozen as written',
	'Supplier.address': 'a supplier’s registered address, printed as written',
	'Supplier.msme': 'a registration number, two choices and a number of days',
	'Supplier.roles': 'flags, a zone id, credit amounts and standing',
	'Supplier.contacts': 'names, phone numbers and emails',
	'Supplier.setOff': 'an agreement reference, dates and a photo id',
	'LedgerEntry.agreement': 'a one-off set-off’s agreement: a reference, a date and a photo id',
	'LedgerEntry.setOff':
		'a set-off’s own record: its day, the bills and orders it settled with their numbers, and its voucher',
	'LedgerEntry.used': 'account money put on orders and opening bills: its day, and their numbers and amounts',
	'PartyOpening.broughtIn': 'an entry’s id and the place of its line',
	'PaymentRequest.attempts': 'what a gateway reported of each payment: references, amounts and times',
	'Settlement.undone': 'who took a payout import back, when, and the reason as written',
	'TaxInvoice.credit': 'days given to pay and the due and settled days',
	'TaxInvoice.paid': 'the payments its Payment line names, as issued; a method’s name is kept as it was that day',
	'TaxInvoice.reminders': 'the messages sent about an invoice: a stage, days and addresses',
	'TdsDeduction.source': 'the payment a deduction was taken from: its type, id and number',
	'Coupon.channels': 'two flags',
	'Mailbox.token': 'an encrypted access token',
	'MediaAsset.derivatives': 'file sizes and keys',
	'MediaAsset.renditions': 'file sizes and keys',
	'MediaAsset.uploadedBy': 'an operator',
	'MediaRole.aspect': 'a ratio',
	'MediaAsset.versions': 'profile keys, fills and dates',
	'MediaAsset.replacing': 'a storage key, sizes, a phase and counts',
	'MediaAsset.keptFiles': 'storage keys, byte counts and dates',
	'MediaAsset.focal': 'two fractions',
	'MediaAsset.cutFrom': 'a photo id and four fractions (swatch cut, brief P11)',
	'MediaProfile.shape': 'a ratio',
	'MediaProfile.minSize': 'a size in pixels',
	'MediaProfile.widths': 'sizes in pixels',
	'ProductBundle.extras': 'product ids, quantities and prices',
	'ProductBundle.pricing': 'a price method id, numbers and rule blocks',
	'ProductBundle.saleWindow': 'two dates',
	'ProductBundle.styledPhoto': 'a photo id',
	'ProductBundle.stock': 'counts and item keys',
	'BundlePriceMethod.base': 'where the price starts and an input code',
	'BundlePriceMethod.rules': 'rule blocks: facts, numbers and item keys',
	'Product.freeWith': 'product ids, quantities and how many the shopper takes',
	'Promotion.conditions': 'amounts and flags',
	'Product.media': 'photo ids; per-photo alt overrides are erased by the coverage repository',
	'ProductDraft.form':
		'the product form as it was, unchecked (bulk actions brief § 7): its words are checked when the draft becomes the product',
	'ProductDraft.changes': 'the paths a draft changed and their earlier values, for its review',
	'Product.variations': 'combinations and prices',
	'Product.ratingsSummary': 'counts',
	'Product.lifecycle': 'dates',
	'Product.videos': 'video ids',
	'Product.replacementTarget': 'a product id',
	'Product.shippingDefaults': 'weights and sizes',
	'ProductVariant.shippingProfile': 'weights and sizes',
	'ProductVariant.taxProfile': 'tax codes',
	'AnalyticsDailyAggregate.metrics': 'counts',
	'AnalyticsDailyAggregate.dims':
		'ids, codes and numbers a Business Insights chart groups by; names are read from their own records',
	'ShopEvent.launch': 'product and category ids',
	'ShopEvent.sale': 'discounts and ids',
	'ShopEvent.launchReport': 'history',
	'ShopEvent.saleRecord': 'history',
	'StoreLocation.geo': 'a map position',
	'AddonTemplate.sizeGuide': 'measurements per size',
	'ShippingRuleSet.draft':
		'rule blocks; a can’t-ship message is checked in every shop language before the rule set goes live',
	'ShippingRuleSet.testCarts': 'product ids, quantities and addresses',
	'ShippingRuleSetVersion.body': 'rule blocks, frozen once active',
	'ShippingRuleSetVersion.acceptedChanges': 'amounts',
	'ShippingException.target': 'a category or product id',
	'ShippingException.domestic': 'a choice and a rule set id',
	'ShippingException.international': 'a choice and a rule set id',
	'ShippingProviderConfig.settings': 'ids, amounts and choices',
	'JobLease.interrupted': 'the run a lease was taken over from: a copy’s name, a token and two times',
	'ServerWatch.self': 'a server watcher’s own addresses and public parts (droplet brief R3-E d)',
	'ServerWatch.views': 'each server’s health as one watcher saw it: a server name, a flag, a time and a check result',
	'WalletEntry.from': 'the payments whose money an entry is: payment ids and amounts',
};

const registered = (model: WalkableModel): string[] =>
	LOCALIZED_TEXT_REGISTRY.filter((entry) => entry.model.modelName === model.modelName).flatMap((entry) => [
		...entry.fields.map((field) => field.path.split('.')[0] as string),
		...(entry.keyedByLanguage ?? []),
	]);

const freeFormPaths = (schema: Schema): string[] => {
	const found: string[] = [];
	schema.eachPath((path, type) => {
		const element = type as unknown as {
			caster?: { instance?: string };
			embeddedSchemaType?: { instance?: string };
		};
		const instance =
			type.instance === 'Array'
				? (element.caster?.instance ?? element.embeddedSchemaType?.instance)
				: type.instance;
		if (instance === 'Mixed') found.push(path);
	});
	return found;
};

describe('localized text registry', () => {
	it('lists or names every free-form field of every model', () => {
		const undecided: string[] = [];
		for (const model of exportedModels) {
			const listed = registered(model);
			for (const path of freeFormPaths(model.schema)) {
				const key = `${model.modelName}.${path}`;
				if (!listed.includes(path) && !(key in NOT_TEXT)) undecided.push(key);
			}
		}
		expect(undecided).toEqual([]);
	});

	it('names only free-form fields that exist and are not listed', () => {
		const names = new Set(exportedModels.map((model) => model.modelName));
		const freeForm = new Set(
			exportedModels.flatMap((model) => freeFormPaths(model.schema).map((path) => `${model.modelName}.${path}`)),
		);
		expect(freeForm.size).toBeGreaterThan(60);
		for (const key of Object.keys(NOT_TEXT)) {
			expect(freeForm.has(key), key).toBe(true);
			const [model, path] = key.split('.') as [string, string];
			expect(registered(exportedModels.find((row) => row.modelName === model)!), key).not.toContain(path);
		}
		for (const entry of LOCALIZED_TEXT_REGISTRY) {
			expect(names.has(entry.model.modelName)).toBe(true);
			expect(entry.fields.length).toBeGreaterThan(0);
		}
	});

	it('counts every area the to-do list shows that is written in the admin', () => {
		const areas = new Set(LOCALIZED_TEXT_REGISTRY.map((entry) => entry.area));
		for (const area of [
			'products',
			'options',
			'categories',
			'photos',
			'banners',
			'blog_posts',
			'blog_categories',
			'blog_tags',
			'events',
			'stores',
			'faqs',
			'search_words',
			'addon_templates',
		]) {
			expect(areas.has(area as never)).toBe(true);
		}
	});

	it('builds the filters a form’s rules describe', () => {
		const product = LOCALIZED_TEXT_REGISTRY.find((entry) => entry.owner === 'products');
		const missing = JSON.stringify(missingTextFilter(product!, 'hi'));
		expect(missing).toContain('"status":"live"');
		expect(missing).toContain('"optionGroups":{"$elemMatch":{"terms":{"$elemMatch":{"label.hi"');
		expect(missing).toContain('"estimatedDeliveryText.en"');
		expect(JSON.stringify(heldTextFilter(product!, 'hi'))).not.toContain('status');
		expect(eraseUpdate(product!, 'hi')).toMatchObject({
			'title.hi': '',
			'optionGroups.$[].terms.$[].label.hi': '',
		});
	});
});
