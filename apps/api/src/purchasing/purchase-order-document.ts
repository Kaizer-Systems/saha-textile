import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
	type PurchaseOrder,
	type ShopDetails,
	type ShopOnDocument,
	type Supplier,
	shopOnDocument,
} from '@saha-textile/contracts';
import {
	istDay,
	type DocumentAsset,
	type DocumentRenderRequest,
	billedUnits,
	formatQuantity,
	formatRupees,
	type PartyOnPaper,
	partyOnPaper,
	roundMoney,
} from '@saha-textile/core-domain';

import { BrandService } from '../media/brand.service';

/** Where the document stylesheet and fonts live: `apps/api/assets/documents` (shipped with the API). */
const ASSET_DIRECTORY = resolve(process.cwd(), 'assets', 'documents');

const FONT_FILES = [
	'fonts/public-sans-normal-100-900-latin.woff2',
	'fonts/public-sans-normal-100-900-latin-ext.woff2',
	'fonts/noto-sans-bengali-normal-400-600-bengali.woff2',
];

/** Escapes text for HTML: every value on a document is data, never markup. */
export function escapeHtml(value: string | number | null | undefined): string {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

export const longDate = (day: string): string =>
	new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', {
		timeZone: 'Asia/Kolkata',
		day: 'numeric',
		month: 'short',
		year: 'numeric',
	});

/** A theme colour is only ever a 3- or 6-digit hex, so it can sit in a style attribute. */
export const safeColour = (value: string | undefined): string | null =>
	value && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(value) ? value : null;

/**
 * The purchase order as a document (po05): the vendor's own invoice template (`theme-invoice-1`),
 * the Brand Kit logo, the supplier and the lines with agreed prices before GST. The supplier adds
 * GST on their bill.
 */
/** Our own block at the top of a document: name, trade name, address, GSTIN, phone and email, as typed. */
export function shopLines(shop: ShopOnDocument, name: string): string {
	return [
		`<li><strong>${escapeHtml(name)}</strong></li>`,
		shop.tradeName ? `<li>${escapeHtml(shop.tradeName)}</li>` : '',
		...shop.addressLines.filter(Boolean).map((line) => `<li>${escapeHtml(line)}</li>`),
		shop.gstin ? `<li>GSTIN ${escapeHtml(shop.gstin)}</li>` : '',
		shop.phone ? `<li>${escapeHtml(shop.phone)}</li>` : '',
		shop.email ? `<li>${escapeHtml(shop.email)}</li>` : '',
	].join('');
}

@Injectable()
export class PurchaseOrderDocument {
	private readonly logger = new Logger(PurchaseOrderDocument.name);
	private staticAssets: Promise<DocumentAsset[]> | null = null;

	// The token is named: `BrandService | null` compiles to `Object`, which Nest can't resolve, so the logo never
	// reached a document (found 22 Nov 2026 by the document formats preview).
	constructor(@Optional() @Inject(BrandService) private readonly brand: BrandService | null = null) {}

	/** The stylesheet and fonts, read once per process (shared by every business document). */
	loadStatic(): Promise<DocumentAsset[]> {
		this.staticAssets ??= Promise.all([
			readFile(resolve(ASSET_DIRECTORY, 'invoice-1.css')).then((data) => ({
				path: 'invoice-1.css',
				contentType: 'text/css',
				data: new Uint8Array(data),
			})),
			...FONT_FILES.map((path) =>
				readFile(resolve(ASSET_DIRECTORY, path)).then((data) => ({
					path,
					contentType: 'font/woff2',
					data: new Uint8Array(data),
				})),
			),
		]).catch((error: unknown) => {
			this.staticAssets = null;
			throw error;
		});
		return this.staticAssets;
	}

	/** The Brand Kit's shop name and full-logo address (Settings › Shop details shows both; documents fall back to the name). */
	async brandFacts(): Promise<{ shopName: string; logoUrl: string | null }> {
		const brand = await this.brand?.storefront().catch(() => null);
		return { shopName: brand?.shopName || 'Saha Textile', logoUrl: brand?.logo?.url ?? null };
	}

	/** The Brand Kit logo's bytes, fetched here because the renderer itself never reaches the network. */
	async logo(): Promise<{ asset: DocumentAsset | null; shopName: string; themeColor: string | null }> {
		const brand = await this.brand?.storefront().catch(() => null);
		const shopName = brand?.shopName || 'Saha Textile';
		const themeColor = safeColour(brand?.adminThemeColor) ?? safeColour(brand?.themeColor);
		const url = brand?.logo?.url;
		if (!url) return { asset: null, shopName, themeColor };
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
			if (!response.ok) throw new Error(`logo ${response.status}`);
			const contentType = response.headers.get('content-type') ?? 'image/webp';
			if (!contentType.startsWith('image/')) throw new Error('logo is not an image');
			return {
				asset: { path: 'logo', contentType, data: new Uint8Array(await response.arrayBuffer()) },
				shopName,
				themeColor,
			};
		} catch (error) {
			// A document without its logo is still a correct document: the shop's name is printed instead.
			this.logger.warn(`Brand logo not available for a document: ${(error as Error).message}`);
			return { asset: null, shopName, themeColor };
		}
	}

	html(
		order: PurchaseOrder,
		supplier: PartyOnPaper | null,
		shop: ShopOnDocument,
		brand: { hasLogo: boolean; shopName: string; themeColor: string | null },
	): string {
		const ourName = shop.legalName || brand.shopName;
		const ours = shopLines(shop, ourName);
		const theirs = [
			`<li class="theme-color">To : <span class="text-content">${escapeHtml(order.supplierName)}</span></li>`,
			supplier?.gstin
				? `<li class="theme-color">GSTIN : <span class="text-content">${escapeHtml(supplier.gstin)}</span></li>`
				: '',
			supplier?.email
				? `<li class="theme-color">Email : <span class="text-content">${escapeHtml(supplier.email)}</span></li>`
				: '',
			supplier?.phone
				? `<li class="theme-color">Phone : <span class="text-content">${escapeHtml(supplier.phone)}</span></li>`
				: '',
		].join('');
		const rows = order.lines
			.map((line, index) => {
				// A draft printed before every price is agreed leaves the price and its amount open.
				const price =
					line.agreedPriceINR === null
						? '—'
						: `${formatRupees(line.agreedPriceINR)}${line.soldBy === 'metre' ? ' / m' : ''}`;
				const amount =
					line.agreedPriceINR === null
						? '—'
						: formatRupees(roundMoney(billedUnits(line.quantity, line.soldBy) * line.agreedPriceINR));
				const detail = [
					line.sku,
					line.supplierItemCode ? `your code ${line.supplierItemCode}` : '',
					line.soldBy === 'metre' ? 'by the metre' : '',
				]
					.filter(Boolean)
					.join(' · ');
				const name = [line.title, line.optionsLabel].filter(Boolean).join(', ');
				return `<tr><td class="text-content">${index + 1}</td><td><ul class="text-start item-detail"><li>${escapeHtml(name)}</li><li class="text-content">${escapeHtml(detail)}</li></ul></td><td>${escapeHtml(formatQuantity(line.quantity, line.soldBy))}</td><td>${escapeHtml(price)}</td><td>${escapeHtml(amount)}</td></tr>`;
			})
			.join('');
		const header = brand.hasLogo
			? `<img src="logo" alt="${escapeHtml(brand.shopName)}">`
			: `<span class="shop-name">${escapeHtml(brand.shopName)}</span>`;
		const colour = brand.themeColor ? `<style>:root{--theme-color:${brand.themeColor}}</style>` : '';
		return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(`Purchase order ${order.number}`)}</title>
<link rel="stylesheet" href="invoice-1.css">${colour}</head>
<body><section class="theme-invoice-1"><div class="invoice-wrapper">
<div class="invoice-header"><div class="header-image">${header}</div><div class="header-content"><h3>Purchase order</h3></div></div>
<div class="invoice-body">
<div class="top-sec"><div class="details-box"><div class="address-box"><ul>${ours}</ul></div><div class="address-box"><ul>${theirs}</ul></div></div></div>
<div class="invoice-table"><table class="table"><thead><tr><th>Order no.</th><th>Ordered on</th><th>Needed by</th><th>Deliver to</th></tr></thead>
<tbody><tr><td>${escapeHtml(order.number)}</td><td>${escapeHtml(longDate(istDay(order.createdAt)))}</td><td>${escapeHtml(longDate(order.expectedBy))}</td><td>${escapeHtml(order.deliverTo).replace(/\n/g, '<br>')}</td></tr></tbody></table></div>
<div class="invoice-table-2"><table class="table"><thead><tr><th>No.</th><th class="text-start">Item</th><th>Qty</th><th>Agreed price</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table></div>
<div class="price-box"><ul><li>EXPECTED TOTAL (BEFORE GST)</li><li class="theme-color">${escapeHtml(formatRupees(order.orderedValueINR))}</li></ul></div>
<p class="text-content mt-3 mb-0">${order.noteToSupplier ? `Note: ${escapeHtml(order.noteToSupplier)} ` : ''}Prices are before GST; GST as applicable on your bill.</p>
</div>
<div class="invoice-footer"><div class="signature-box"><h5>For ${escapeHtml(ourName)}</h5></div></div>
</div></section></body></html>`;
	}

	/**
	 * The PDF. A sent order prints the shop details it was sent with (kept on the order); a draft
	 * prints today's.
	 */
	async render(
		order: PurchaseOrder,
		supplier: Supplier | null,
		details: ShopDetails,
	): Promise<DocumentRenderRequest> {
		const [assets, logo] = await Promise.all([this.loadStatic(), this.logo()]);
		const shop = order.shopSnapshot ?? shopOnDocument(details, logo.shopName);
		return {
			// C-04: the supplier as the order was first sent to them; a draft prints their record as it is today.
			html: this.html(order, partyOnPaper(order.supplierOnPaper, supplier), shop, {
				hasLogo: Boolean(logo.asset),
				shopName: logo.shopName,
				themeColor: logo.themeColor,
			}),
			assets: logo.asset ? [...assets, logo.asset] : assets,
			title: `Purchase order ${order.number}`,
			author: shop.legalName || logo.shopName,
			page: { size: 'A4', landscape: false, marginMm: { top: 14, right: 12, bottom: 16, left: 12 } },
		};
	}
}
