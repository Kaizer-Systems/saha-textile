import { CategoryModel, ProductModel, ProductVariantModel } from '@saha-textile/adapters-db-mongo';

/**
 * The products the accuracy suites buy and sell. The catalogue itself is not under test here, so it is written
 * straight to the database, as the purchasing flow test does: a cotton tant saree and a silk Banarasi (fabrics, 5%
 * GST at any price) and a kurta (a garment: 5% up to ₹2,500 a piece, 18% above). Their HSN codes have 6 digits, as
 * every invoice prints them (the owner's answer to B2.1).
 */
export const CATALOGUE = {
	tant: { productId: 'prd_acc_tant', variantId: 'var_acc_tant', sku: 'ACC-TNT-01', hsn: '520852', priceINR: 1_890 },
	banarasi: {
		productId: 'prd_acc_ban',
		variantId: 'var_acc_ban',
		sku: 'ACC-BAN-01',
		hsn: '500720',
		priceINR: 15_500,
	},
	kurta: {
		productId: 'prd_acc_kurta',
		variantId: 'var_acc_kurta',
		sku: 'ACC-KRT-01',
		hsn: '621142',
		priceINR: 3_200,
	},
} as const;

const titles: Record<keyof typeof CATALOGUE, string> = {
	tant: 'Shantipur Tant Cotton Saree',
	banarasi: 'Banarasi Katan Silk Saree',
	kurta: 'Handloom Cotton Kurta',
};

export async function addCatalogue(): Promise<void> {
	await CategoryModel.collection.insertOne({
		_id: 'cat_acc_sarees' as never,
		name: { en: 'Sarees' },
		slug: 'acc-sarees',
		parentId: null,
		path: ['cat_acc_sarees'],
		ancestors: [],
		depth: 0,
		isBannerCollection: false,
		displayOrder: 0,
		hsnCode: '520852',
		returnable: true,
	});
	const entries = Object.entries(CATALOGUE) as [keyof typeof CATALOGUE, (typeof CATALOGUE)[keyof typeof CATALOGUE]][];
	await ProductModel.collection.insertMany(
		entries.map(([name, item]) => ({
			_id: item.productId as never,
			type: 'simple',
			sku: item.sku,
			title: { en: titles[name] },
			slug: `acc-${name}`,
			status: 'live',
			basePriceINR: item.priceINR,
			categoryIds: ['cat_acc_sarees'],
			tags: [],
			hsnCode: item.hsn,
		})),
	);
	await ProductVariantModel.collection.insertMany(
		entries.map(([, item]) => ({
			_id: item.variantId,
			productId: item.productId,
			sku: item.sku,
			status: 'live',
			optionSelections: [{ attributeCode: 'base', termCode: 'base' }],
			optionSelectionHash: `h_${item.variantId}`,
			isBaseVariant: true,
			priceINR: item.priceINR,
			compareAtPriceINR: null,
			salePriceINR: null,
			stock: { tracked: true, quantity: 0, held: 0, lowStockThreshold: null, allowBackorder: false },
		})) as never[],
	);
}
