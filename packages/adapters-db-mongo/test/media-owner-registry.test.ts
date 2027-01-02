import { describe, expect, it } from 'vitest';
import type { Schema } from 'mongoose';
import { z } from 'zod';

import * as models from '../src/models/index';
import { MEDIA_OWNER_REGISTRY } from '../src/repositories/media-owner-registry';
import { CONTRACTS, photoFields } from './contract-photo-fields';

/**
 * The schema walker behind the `countReferences` fix (owner lock 2026-08-23).
 *
 * GC deletes an asset only when every registered owner reports zero references, so an
 * unregistered owner is a latent data-loss bug. Rather than trusting anyone to remember,
 * this walks every model and fails when a field that looks like a media reference (any
 * path ending in `AssetId`/`AssetIds`/`MediaId`/`PdfId`, or a free-form `media` sub-document)
 * has no registry entry on that model.
 *
 * Most records of the books and of stock are stored as their contract has them, in a model that
 * declares only its `_id`. So it walks every contract too: a field with a photo's name is a place
 * of a stored record, and registered, or it is listed below with what it is instead.
 */
/** The part of a Mongoose model the walk reads; the export union is too wide to narrow to `Model`. */
interface WalkableModel {
	modelName: string;
	collection: { collectionName: string };
	schema: Schema;
}

const exportedModels = (Object.values(models) as unknown[]).filter(
	(value): value is WalkableModel => typeof value === 'function' && 'modelName' in value && 'schema' in value,
);

/**
 * Collections that store media ids as their OWN identity, not as a reference; and the rows about a photo that outlive it
 * or go with it (share links, the copies made for emails).
 */
const NOT_OWNERS = new Set(['mediaAssets', 'mediaRoles', 'mediaShareLinks', 'emailPictures']);

const registeredPaths = (model: WalkableModel): string[] =>
	MEDIA_OWNER_REGISTRY.filter((entry) => entry.model.modelName === model.modelName).map((entry) => entry.path);

const referencePaths = (schema: Schema): string[] => {
	const found: string[] = [];
	schema.eachPath((path, type) => {
		const leaf = path.split('.').at(-1) ?? path;
		if (/(Asset|Media|Pdf)Ids?$|^(asset|media)Ids?$/.test(leaf)) found.push(path);
		if (leaf === 'media' && type.instance === 'Mixed') found.push(`${path}.*`);
	});
	return found;
};

/** The contract a collection's records are stored by: the model, and where in the record the contract begins. */
const STORED: Readonly<Record<string, { model: string; under?: string }>> = {
	AdjustmentRequest: { model: 'StockAdjustment' },
	AttributeDefinition: { model: 'AttributeDefinition' },
	BlogPost: { model: 'BlogPost' },
	BrandSettings: { model: 'SiteSetting', under: 'value.' },
	BuilderPage: { model: 'BuilderPage' },
	Business: { model: 'Supplier' },
	Category: { model: 'Category' },
	EDocument: { model: 'EDocument' },
	ExpenseBill: { model: 'ExpenseBill' },
	ExpenseClaim: { model: 'ExpenseClaim' },
	GstReturnFiling: { model: 'GstReturn' },
	JournalVoucher: { model: 'JournalVoucher' },
	LedgerEntry: { model: 'LedgerEntry' },
	LegalPage: { model: 'LegalPage' },
	Order: { model: 'Order' },
	OrderPayment: { model: 'Payment' },
	PaymentVoucher: { model: 'PaymentVoucher' },
	PettyExpense: { model: 'PettyExpense' },
	Product: { model: 'Product' },
	ProductBundle: { model: 'ProductBundle' },
	ProductDraft: { model: 'ProductDraft' },
	ProductVariant: { model: 'ProductVariant' },
	PurchaseEntry: { model: 'PurchaseInvoice' },
	PurchaseReturn: { model: 'PurchaseReturn' },
	Review: { model: 'Review' },
	SelfInvoice: { model: 'SelfInvoice' },
	ShopEvent: { model: 'ShopEvent' },
	StockOutNote: { model: 'StockOutNote' },
	StockTransfer: { model: 'StockTransfer' },
	StoreLocation: { model: 'StoreLocation' },
	SupplierPayment: { model: 'SupplierPayment' },
	TdsFiling: { model: 'TdsFiling' },
	VoucherDraft: { model: 'VoucherDraft' },
};

/** Fields with a photo's name that are no place of a stored record, each with what it is instead. */
const NOT_A_PLACE: Readonly<Record<string, readonly string[]>> = {
	'what a form sends: the save keeps it in a stored record above': [
		'PictureRef.assetId',
		'AdminCategoryWrite.imageId',
		'AdminCategoryWrite.iconId',
		'ProductDraftWrite.imageAssetId',
		'ProductBundleWrite.styledPhoto.assetId',
		'StockAdjustmentWrite.photoAssetIds',
		'PurchaseEntryWrite.billAttachmentAssetId',
		'PurchaseReceiveDraft.billAttachmentAssetId',
		'PurchaseGoodsCheck.lines.damagePhotoAssetIds',
		'SupplierPaymentWrite.proofAssetId',
		'PurchaseReturnWrite.photoAssetIds',
		'PurchaseReturnSettle.attachmentAssetId',
		'ReviewSubmitRequest.imageAssetIds',
		'ReviewUpdateRequest.imageAssetIds',
		'BlogPostWrite.coverAssetId',
		'BlogPostWrite.shareImageAssetId',
		'LegalPageWrite.metaImageAssetId',
		'StoreLocationWrite.photoAssetIds',
		'ShopEventWrite.popupAssetIds',
		'BrandSettingsWrite.logoAssetId',
		'BrandSettingsWrite.logoDarkAssetId',
		'BrandSettingsWrite.sealAssetId',
		'BrandSettingsWrite.sealDarkAssetId',
		'BrandSettingsWrite.faviconAssetId',
		'BrandSettingsWrite.shareImageAssetId',
		'ShopEventCreate.popupAssetIds',
		'BusinessWrite.setOff.mediaId',
		'SetOffSettingWrite.mediaId',
		'SetOffWrite.basis.mediaId',
		'ManualPaymentWrite.proofMediaId',
		'AdminCheckoutPayment.payment.proofMediaId',
		'ManualEWayBillEntry.portalPdfId',
		'EWayBillPartBWrite.portalPdfId',
		'EWayBillExtendWrite.portalPdfId',
		'PettyExpenseWrite.billMediaId',
		'ExpenseClaimWrite.billMediaId',
		'TransferPackWrite.photoAssetIds',
		'TransferPackWrite.ewayBillPdfId',
		'TransferEWayBillWrite.ewayBillPdfId',
		'StockOutRowWrite.photoAssetIds',
	],
	'what an answer shows of a stored record above': [
		'ResolvedImage.assetId',
		'CatalogGallery.frames.assetId',
		'AdminProductDetail.images.assetId',
		'BundleBuilderView.photos.assetId',
		'BrandKitView.logoAssetId',
		'BrandKitView.logoDarkAssetId',
		'BrandKitView.sealAssetId',
		'BrandKitView.sealDarkAssetId',
		'BrandKitView.faviconAssetId',
		'BrandKitView.shareImageAssetId',
		'StorefrontBrand.shareImage',
		'AdminReviewRow.photos.assetId',
		'ReviewPhoto.assetId',
		'LayoutProblemView.assetId',
		'WordsMapBand.assetId',
		'AdminSearchTermProduct.image',
		'AdminCartLine.imageAssetId',
		'VoucherDetail.attachmentLinks.assetId',
		'AttachmentLink.assetId',
		'PettyList.items.billMediaId',
		'ClaimList.items.billMediaId',
		'TransferRow.photoAssetIds',
		'TransferRow.ewayBillPdfId',
		'TransferView.photoAssetIds',
		'TransferView.ewayBillPdfId',
		'StockOutNoteView.rows.photoAssetIds',
	],
	'the Media page’s own requests and answers': [
		'MediaPresignResponse.assetId',
		'MediaUploadStatus.assetId',
		'MediaFilePresignResponse.assetId',
		'MediaSelection.fileIds',
		'MediaMoveRequest.fileIds',
		'MediaRestoreRequest.fileIds',
		'MediaZipRequest.fileIds',
		'MediaBulkAddVersionsRequest.fileIds',
		'MediaAddVersionsResult.skipped.fileId',
		'MediaVersionsStatusRequest.fileIds',
		'MediaFileDetails.cutFrom.photoId',
		'MediaCutSource.photoId',
	],
	'a row about a photo that goes, or stays, without it: a cut and a copy for emails are files of their own, a share link ends with its file, and the nightly check lists what is missing':
		[
			'MediaAsset.cutFrom.assetId',
			'ShareLink.assetId',
			'ShareLinkView.assetId',
			'EmailPicture.assetId',
			'EmailPictureRow.assetId',
			'MediaNightlyCheck.missing.assetId',
		],
	'no file of Media: a fixed asset, the art of a gift card (a storage key of its own folder), and the text of a signed invoice':
		[
			'DepreciationRow.assetId',
			'AssetMethodCheck.rows.assetId',
			'GiftCardArt.assetId',
			'ManualEInvoiceEntry.signedFile',
		],
	'never stored: a variant is a record of its own (ProductVariant), and a gallery a list of ids': [
		'Product.variations.image',
		'MediaAttachment.assetId',
	],
};

describe('media owner registry', () => {
	it('registers every field that can hold a media asset id', () => {
		const unregistered: string[] = [];
		for (const model of exportedModels) {
			if (NOT_OWNERS.has(model.collection.collectionName)) continue;
			const registered = registeredPaths(model);
			for (const path of referencePaths(model.schema)) {
				const covered = path.endsWith('.*')
					? registered.some((entry) => entry.startsWith(path.slice(0, -1)))
					: registered.includes(path);
				if (!covered) unregistered.push(`${model.modelName}.${path}`);
			}
		}
		expect(unregistered).toEqual([]);
	});

	it('only names models that exist and paths that are non-empty', () => {
		const names = new Set(exportedModels.map((model) => model.modelName));
		for (const entry of MEDIA_OWNER_REGISTRY) {
			expect(names.has(entry.model.modelName)).toBe(true);
			expect(entry.path.length).toBeGreaterThan(0);
		}
	});

	it('covers the owners the locks name: products, variants, swatches, categories, reviews, banners', () => {
		const collections = new Set(MEDIA_OWNER_REGISTRY.map((entry) => entry.model.collection.collectionName));
		for (const name of [
			'products',
			'productVariants',
			'attributeDefinitions',
			'categories',
			'reviews',
			'contentBlocks',
			'blogPosts',
			'storeLocations',
		]) {
			expect(collections.has(name)).toBe(true);
		}
	});

	it('counts a product option swatch as a use, though option groups are stored free-form (brief P11)', () => {
		expect(
			MEDIA_OWNER_REGISTRY.some(
				(entry) => entry.model.modelName === 'Product' && entry.path === 'optionGroups.terms.swatchAssetId',
			),
		).toBe(true);
	});

	it('registers every field of a contract that can hold a photo, or says what it is instead', () => {
		const registered = new Set(MEDIA_OWNER_REGISTRY.map(({ model, path }) => `${model.modelName}.${path}`));
		const names = new Map(CONTRACTS.map(([name, contract]) => [contract, name]));
		const missing: string[] = [];
		/** The fields said for already, as "the object that declares it" and its name: most contracts hold others. */
		const said = new Map<unknown, Set<string>>();
		const sayFor = ({ path, declaredIn }: { path: string; declaredIn: unknown }): boolean => {
			const leaf = path.split('.').at(-1) as string;
			const fields = said.get(declaredIn) ?? new Set<string>();
			said.set(declaredIn, fields);
			const first = !fields.has(leaf);
			fields.add(leaf);
			return first;
		};
		const nowhere = new Set(Object.values(NOT_A_PLACE).flat());
		const unused = new Set(nowhere);
		const stands = (name: string): boolean => {
			unused.delete(name);
			return nowhere.has(name);
		};
		for (const [name, contract] of CONTRACTS) {
			const stored = STORED[name];
			if (!stored) continue;
			for (const field of photoFields(contract)) {
				sayFor(field);
				const place = `${stored.model}.${stored.under ?? ''}${field.path}`;
				if (!registered.has(place) && !stands(`${name}.${field.path}`)) missing.push(`${name}.${field.path}`);
			}
		}
		/** `…Update` is its `…Write` with the copy it was filled from: the same fields, so what is said of the one holds. */
		const writes = new Map(CONTRACTS);
		const asItsWrite = (name: string, path: string): boolean => {
			const [update, write] = [name, name.replace(/Update$/, 'Write')].map(
				(one) => (writes.get(one) as { shape?: Record<string, unknown> } | undefined)?.shape?.[path],
			);
			return name.endsWith('Update') && !!write && update === write;
		};
		for (const [name, contract] of CONTRACTS)
			for (const field of photoFields(contract)) {
				if (!sayFor(field) || asItsWrite(name, field.path)) continue;
				const own = names.get(field.declaredIn);
				const said = own ? `${own}.${field.path.split('.').at(-1) as string}` : `${name}.${field.path}`;
				if (!stands(said)) missing.push(said);
			}
		expect(missing).toEqual([]);
		expect([...unused], 'listed above, and in no contract any more').toEqual([]);
	});

	it('reads a contract to its ends: lists, choices, records and contracts that name themselves', () => {
		const inner = z.object({ photoAssetIds: z.array(z.string()), documentId: z.string(), profile: z.string() });
		type Tree = { iconImage?: string; under?: Tree[] };
		const tree: z.ZodType<Tree> = z.object({
			iconImage: z.string().optional(),
			under: z.array(z.lazy(() => tree)).optional(),
		});
		const whole = z.object({
			lines: z.array(z.union([inner, z.object({ pdfId: z.string().nullable() })])),
			byVariant: z.record(z.string(), z.object({ mediaId: z.string().default('') })),
			pair: z.tuple([z.object({ logo: z.string() }), z.number()]),
			both: z.intersection(z.object({ assetId: z.string() }), z.object({ name: z.string() })),
			turned: z.object({ coverAssetId: z.string() }).transform((value) => value),
			tree,
			assetId: z.number(),
		});
		expect(photoFields(whole).map((field) => field.path)).toEqual([
			'lines.photoAssetIds',
			'lines.pdfId',
			'byVariant.mediaId',
			'pair.logo',
			'both.assetId',
			'turned.coverAssetId',
			'tree.iconImage',
		]);
	});
});
