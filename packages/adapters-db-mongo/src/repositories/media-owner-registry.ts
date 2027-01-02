import type { Model } from 'mongoose';

import {
	AttributeDefinitionModel,
	BlogPostModel,
	LegalPageModel,
	LegalPageRevisionModel,
	BuilderPageModel,
	PageLayoutRevisionModel,
	SavedBlockModel,
	CategoryModel,
	ContentBlockModel,
	ProductBundleModel,
	ProductModel,
	ProductVariantModel,
	ReviewModel,
	ShopEventModel,
	StoreLocationModel,
	OrderModel,
	PaymentModel,
	SupplierModel,
	LedgerEntryModel,
	ProductDraftModel,
	EDocumentModel,
	ExpenseBillModel,
	ExpenseClaimModel,
	GstReturnModel,
	JournalVoucherModel,
	PaymentVoucherModel,
	PettyExpenseModel,
	PurchaseInvoiceModel,
	PurchaseReturnModel,
	SelfInvoiceModel,
	SiteSettingModel,
	StockAdjustmentModel,
	StockOutNoteModel,
	StockTransferModel,
	SupplierPaymentModel,
	TdsFilingModel,
	VoucherDraftModel,
} from '../models/index';

/**
 * Every persisted place that can hold a media asset id.
 *
 * `countReferences`, `whereUsed` and `referencedIds` ask each entry: the nightly collection deletes only at zero, the
 * Trash check refuses what is used, and Clean up offers what is not. So a missing entry means that a file somebody
 * needs is offered for deletion and deleted for good, which shows long after. That is why the list is not maintained
 * by memory. `test/media-owner-registry.test.ts` fails whenever a model gains a field that looks like a media reference,
 * or a contract does (many records are stored as their contract has them, without a field of their own in the model),
 * and the place is not registered here.
 *
 * Over-registering is harmless (it only keeps an asset alive); under-registering is the bug. Every path has an index
 * of its own (`test/lookups-use-their-index.persistence.test.ts`): the list is asked for each page of the Media library,
 * and a collection can hold millions of vouchers.
 */
export interface MediaOwnerEntry {
	/** Human label for audits and the library's "used by" view. */
	owner: string;
	model: Model<never>;
	/** Dotted path; arrays and arrays of sub-documents both match with a plain equality. */
	path: string;
	/**
	 * What the "used by" view adds to the label: the record's own name; its id alone, for a paper of the office, as
	 * whoever may see the Media page need not have the right to open the paper; or nothing, where there is only one.
	 */
	says: 'name' | 'id' | 'nothing';
	/** The shop shows the picture with its own words, so Settings › Languages asks for them in every language. */
	words: boolean;
}

const as = <T>(model: Model<T>): Model<never> => model as unknown as Model<never>;
const entry = (owner: string, model: Model<never>, path: string): MediaOwnerEntry => ({
	owner,
	model,
	path,
	says: 'name',
	words: true,
});
/** A paper or a picture only the office sees. */
const paper = (owner: string, model: Model<never>, path: string): MediaOwnerEntry => ({
	...entry(owner, model, path),
	says: 'id',
	words: false,
});
/** What a form holds that isn't saved as a product yet: the shop shows it once it is. */
const draft = (owner: string, path: string): MediaOwnerEntry => ({
	...entry(owner, as(ProductDraftModel), path),
	words: false,
});
/** A picture of the Brand Kit: the shop's name stands for its words. */
const brand = (slot: string): MediaOwnerEntry => ({
	...entry('Brand Kit', as(SiteSettingModel), `value.${slot}`),
	says: 'nothing',
	words: false,
});
/** The Brand Kit's pictures; the admin may have a set of its own. */
const LOGO_SLOTS = ['logoAssetId', 'logoDarkAssetId', 'sealAssetId', 'sealDarkAssetId', 'faviconAssetId'];

export const MEDIA_OWNER_REGISTRY: readonly MediaOwnerEntry[] = [
	entry('product gallery', as(ProductModel), 'media.gallery'),
	entry('product gallery attachment', as(ProductModel), 'media.gallery.assetId'),
	entry('variant image', as(ProductVariantModel), 'media.primaryAssetId'),
	entry('product share picture (Meta image)', as(ProductModel), 'media.shareImage.assetId'),
	// A bundle's optional styled photo (brief A5); stored free-form, so the schema walk cannot find it.
	entry('bundle styled photo', as(ProductBundleModel), 'styledPhoto.assetId'),
	entry('attribute swatch', as(AttributeDefinitionModel), 'terms.swatchAssetId'),
	// A product's own option swatches (and add-on picture tiles), photos or swatch cuts (brief P11); option groups are
	// stored free-form, so the schema walk below cannot find this path by itself.
	entry('product option swatch', as(ProductModel), 'optionGroups.terms.swatchAssetId'),
	entry('category banner', as(CategoryModel), 'media.bannerAssetId'),
	entry('category banner (legacy)', as(CategoryModel), 'media.bannerImage'),
	entry('category icon', as(CategoryModel), 'media.iconImage'),
	entry('category photo', as(CategoryModel), 'media.thumbnailAssetId'),
	entry('category icon', as(CategoryModel), 'media.iconAssetId'),
	entry('category share image', as(CategoryModel), 'seo.ogImageAssetId'),
	entry('review photos', as(ReviewModel), 'imageAssetIds'),
	entry('banner or content block', as(ContentBlockModel), 'assetIds'),
	entry('blog cover', as(BlogPostModel), 'coverAssetId'),
	entry('blog share image', as(BlogPostModel), 'shareImageAssetId'),
	entry('blog post picture', as(BlogPostModel), 'assetIds'),
	entry('legal page share picture', as(LegalPageModel), 'metaImageAssetId'),
	entry('legal page share picture (earlier version)', as(LegalPageRevisionModel), 'metaImageAssetId'),
	entry('page layout picture (Page Builder)', as(PageLayoutRevisionModel), 'assetIds'),
	entry('saved block picture (Page Builder)', as(SavedBlockModel), 'assetIds'),
	entry('page share picture (Page Builder settings)', as(BuilderPageModel), 'settings.shareImage.assetId'),
	entry('store photos', as(StoreLocationModel), 'photoAssetIds'),
	entry('event popup pictures', as(ShopEventModel), 'popupAssetIds'),
	entry('event popup picture (before 2026-11-10)', as(ShopEventModel), 'popupAssetId'),
	entry('order line picture (kept with the order)', as(OrderModel), 'lines.imageAssetId'),
	paper('payment proof', as(PaymentModel), 'proofMediaId'),
	paper('signed set-off agreement (business)', as(SupplierModel), 'setOff.mediaId'),
	paper('signed set-off agreement (one-off entry)', as(LedgerEntryModel), 'agreement.mediaId'),
	// Papers and pictures of the office, in records that are stored as their contract has them.
	paper('piece left out of an order', as(OrderModel), 'lines.leftOut.photoAssetIds'),
	paper('piece swapped in an order', as(OrderModel), 'lines.swapped.photoAssetIds'),
	paper('copy of a supplier’s bill', as(PurchaseInvoiceModel), 'billAttachment.assetId'),
	paper('damaged goods on a supplier’s bill', as(PurchaseInvoiceModel), 'lines.damagePhotoAssetIds'),
	paper('proof of a supplier payment', as(SupplierPaymentModel), 'proofAssetId'),
	paper('purchase return', as(PurchaseReturnModel), 'photoAssetIds'),
	paper('settlement of a purchase return', as(PurchaseReturnModel), 'settlements.attachmentAssetId'),
	paper('stock adjustment', as(StockAdjustmentModel), 'photoAssetIds'),
	paper('stock-out note', as(StockOutNoteModel), 'rows.photoAssetIds'),
	paper('stock transfer', as(StockTransferModel), 'photoAssetIds'),
	paper('e-way bill of a stock transfer', as(StockTransferModel), 'ewayBillPdfId'),
	paper('e-way bill', as(EDocumentModel), 'portalPdfId'),
	paper('bill of a petty expense', as(PettyExpenseModel), 'billMediaId'),
	paper('bill of an expense claim', as(ExpenseClaimModel), 'billMediaId'),
	paper('file of an expense bill', as(ExpenseBillModel), 'attachments.assetId'),
	paper('file of a self-invoice', as(SelfInvoiceModel), 'attachments.assetId'),
	paper('Form 15CB of a payment', as(PaymentVoucherModel), 'remittance.form15cbMediaId'),
	paper('file of a voucher', as(JournalVoucherModel), 'attachments.assetId'),
	paper('file of a voucher draft', as(VoucherDraftModel), 'attachments.assetId'),
	paper('acknowledgement of a GST return', as(GstReturnModel), 'acknowledgement.assetId'),
	paper('acknowledgement of a TDS return', as(TdsFilingModel), 'returns.acknowledgement.assetId'),
	...LOGO_SLOTS.map(brand),
	...LOGO_SLOTS.map((slot) => brand(`admin.${slot}`)),
	brand('shareImageAssetId'),
	// A saved product draft (bulk actions brief § 7): its list picture, and the photos its form holds. A draft of a new
	// product may hold photos no product uses yet, so they must count as used. The form is stored free-form, with variant
	// pictures and picture tiles under per-variant keys that a path cannot name, so its save lists every photo in
	// `assetIds`; the paths after it are the form's own, as they stood before that list.
	draft('product draft picture', 'imageAssetId'),
	draft('product draft photos', 'assetIds'),
	draft('product draft photos', 'form.state.images.gallery'),
	draft('product draft photos per choice', 'form.state.images.compound.gallery'),
	draft('product draft share picture', 'form.state.images.shareImage.assetId'),
	draft('product draft option swatch', 'form.state.optionGroups.terms.swatchAssetId'),
];
