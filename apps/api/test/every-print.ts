import { ExportRequest, ShopDetails, shopOnDocument } from '@saha-textile/contracts';
import type { DocumentKind, GiftCard, GiftCardEntry, PurchaseEntry, PurchaseOrder } from '@saha-textile/contracts';
import type { DocumentAsset, DocumentRenderRequest } from '@saha-textile/core-domain';
import { ourBlocks, seedDocumentFormats } from '@saha-textile/core-domain';

import { DOCUMENT_FONT_FACES } from '../src/documents/document-fonts';
import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { documentHtml } from '../src/documents/document-html';
import { previewDocument } from '../src/documents/document-previews';
import { ExportsService } from '../src/exports/exports.service';
import { printableCardHtml, statementHtml as giftCardStatementHtml } from '../src/gift-cards/gift-card-files';
import { PurchaseOrderDocument } from '../src/purchasing/purchase-order-document';
import { PurchasingPrints } from '../src/purchasing/purchasing-prints';
import { statementHtml, type StatementDocument } from '../src/reports/statement-documents';
import { exportPages } from './export-pages';

/** A name in Bengali and Latin letters, as a shopper, a supplier or a company may write it. */
export const NAME = 'রিনা ঘোষ Tant';

export type Print = Pick<DocumentRenderRequest, 'html' | 'assets' | 'footerHtml'>;

const STATEMENTS: readonly DocumentKind[] = ['profitAndLoss', 'balanceSheet', 'plByLocation'];

const shop = ShopDetails.parse({ legalName: NAME, address: '১৪ হাজরা রোড', city: 'Kolkata', pin: '700026' });
const brand = { hasLogo: false, shopName: NAME, themeColor: null };
const supplier = {
	legalName: NAME,
	gstin: '19AAHFS7782K1Z3',
	stateCode: '19',
	stateName: 'West Bengal',
	address: { line: 'স্টেশন রোড', city: 'Shantipur', pin: '741404' },
};
const line = {
	lineId: 'l1',
	title: NAME,
	optionsLabel: '',
	sku: 'ST-TNT-1108',
	quantity: 12,
	accepted: 11,
	damaged: 1,
	missing: 0,
	soldBy: 'piece',
	agreedPriceINR: 1_250,
};

/** An export of the widest kind: a voucher's words in Bengali, long names, numbers, dates and money. */
export function longExport(rows: number, over: Partial<ExportRequest> = {}): ExportRequest {
	const row = (i: number) => {
		const number = `PV/26-27/${String(i).padStart(6, '0')}`;
		return Object.fromEntries(
			[
				'কেনার পেমেন্ট ভাউচার',
				number,
				'2026-11-25',
				'Maa Tara Handloom Weavers Co-operative Society Ltd.',
				`${number}, ${number}, ${number}`,
				`HDFCR520261125${number.slice(-6)}`,
				1_234_567.89,
				1_234_567.89,
				1_234_567.89,
				12.5,
				NAME,
				'উল্টো এন্ট্রি হয়েছে',
			].map((cell, column) => [`c${column}`, cell]),
		);
	};
	const kinds: Record<number, 'date' | 'money' | 'number'> = {
		2: 'date',
		6: 'money',
		7: 'money',
		8: 'money',
		9: 'number',
	};
	return ExportRequest.parse({
		format: 'pdf',
		title: 'দিনের খাতা',
		fileName: 'day-book',
		filters: [{ label: 'Period', value: '1 Apr 2026 to 31 Mar 2027' }],
		columns: Array.from({ length: 12 }, (_, i) => ({
			key: `c${i}`,
			label: `Heading ${i}`,
			kind: kinds[i] ?? 'text',
		})),
		rows: Array.from({ length: rows }, (_, i) => row(i)),
		...over,
	});
}

/** A page as `DocumentFormatsService.renderPage` hands it to the renderer: the fonts' rules and files are its own. */
async function page(html: (fontFaces: string) => string): Promise<Print> {
	let sent: DocumentRenderRequest | null = null;
	const own = {
		renderer: { renderPdf: async (request: DocumentRenderRequest) => ((sent = request), new Uint8Array()) },
		paperwork: new PurchaseOrderDocument(),
	};
	const about = { kind: 'x', title: 'x', author: 'x', landscape: false, footerHtml: '' };
	await DocumentFormatsService.prototype.renderPage.call(own as never, { html, ...about });
	return sent as unknown as Print;
}

/** What the API sends to the renderer for an export. */
export async function exportPrint(request: ExportRequest): Promise<DocumentRenderRequest> {
	const sent: DocumentRenderRequest[] = [];
	const renderer = { renderPdf: async (one: DocumentRenderRequest) => (sent.push(one), new Uint8Array()) };
	const formats = exportPages(renderer, NAME);
	const admins = { findById: async () => ({ displayName: NAME }) };
	const service = new ExportsService(formats as never, { append: async () => undefined } as never, admins as never);
	await service.file(request, { userId: 'adm_1' } as never, new Date('2026-12-26T04:00:00Z'));
	return sent[0] as DocumentRenderRequest;
}

const statement: StatementDocument = {
	kind: 'profitAndLoss',
	company: {
		kind: 'proprietorship',
		people: [{ name: NAME }],
		legalName: NAME,
		tradeName: NAME,
		pan: 'DBYPS6736R',
		address: 'Barasat, West Bengal 700124',
		place: 'Barasat',
		gstins: [{ gstin: '19DBYPS6736R1ZZ', state: 'West Bengal' }],
		phone: '+91 33 0000 0000',
		email: 'wecare@saha-textile.test',
		here: null,
	} as unknown as StatementDocument['company'],
	sheet: 'Profit and loss',
	title: 'PROFIT AND LOSS ACCOUNT FOR THE YEAR ENDED 31 MARCH 2027',
	unit: 'All amounts in ₹',
	sheetUnit: 'All amounts in ₹',
	columns: [{ title: 'Year ended 31 Mar 2027', heading: ['Year ended', '31 Mar 2027'], holds: 'thisPeriod' }],
	noted: true,
	rows: [
		{ label: NAME, note: 1, values: [100_000], kind: 'line', depth: 1 },
		{ label: 'Loss for the year', note: null, values: [-2_500], kind: 'grand', depth: 0 },
	],
	dashForNothing: true,
	notesSheet: 'P&L notes',
	notesTitle: 'NOTES TO THE PROFIT AND LOSS ACCOUNT',
	notesUnit: 'All amounts in ₹',
	notesColumn: 'Year ended 31 Mar 2027',
	notes: [
		{ number: 1, title: NAME, rows: [{ label: 'Sales', paise: 100_000 }], totalLabel: 'Total', paise: 100_000 },
	],
	partners: { columns: [NAME], rows: [{ label: 'Balance', values: [5_000], bold: true }] },
	footer: NAME,
	landscape: false,
	fileName: 'profit-and-loss',
	draft: null,
};

/**
 * One of every page the API has drawn as a PDF, with a Bengali name on it. Each is made by the code that ships and as
 * the renderer gets it, so what one of them names or carries is what the server has when it draws.
 */
export async function everyPrint(): Promise<Record<string, Print>> {
	const paper = new PurchaseOrderDocument();
	const assets: DocumentAsset[] = await paper.loadStatic();
	const prints = new PurchasingPrints(
		...([null, null, null, null, paper, null] as unknown as [
			never,
			never,
			never,
			never,
			PurchaseOrderDocument,
			never,
		]),
	);
	const entry = {
		number: 'PE/26-27/000016',
		supplierName: NAME,
		billNumber: 'STG/1187',
		billDate: '2026-11-13',
		goodsReceivedOn: '2026-11-14',
		lines: [line],
	} as unknown as PurchaseEntry;
	const order = {
		number: 'PO/26-27/000004',
		supplierName: NAME,
		createdAt: '2026-11-13T04:00:00.000Z',
		expectedBy: '2026-11-20',
		deliverTo: NAME,
		lines: [line],
		orderedValueINR: 15_000,
		noteToSupplier: NAME,
	} as unknown as PurchaseOrder;
	const giftCard = { amountINR: 2_500, expiresOn: '2027-12-26', message: NAME, recipientName: NAME, fromName: NAME };
	const giftCardRow = {
		at: '2026-12-26T04:00:00.000Z',
		kind: 'added',
		party: NAME,
		orderNumber: null,
		last4: '7Q4R',
		until: '2027-12-26',
		amountINR: 0,
		cardBalanceINR: 2_500,
		balanceINR: 2_500,
	} as unknown as GiftCardEntry;
	// The three statements have a page of their own (`statementHtml`, below), whichever format they print in.
	const formats = seedDocumentFormats().filter(({ doc }) => !STATEMENTS.includes(doc));
	const documents = Object.fromEntries(
		formats.map((format) => {
			const data = previewDocument(format.doc);
			const own = { ...data, seller: { ...data.seller, name: NAME } };
			const html = documentHtml(format, own, { logoSrc: null, themeColor: null, fontFaces: DOCUMENT_FONT_FACES });
			return [`${format.doc}, ${format.name}`, { html, assets }];
		}),
	);
	return {
		...documents,
		'a statement': await page((faces) => statementHtml(statement, faces, ourBlocks('profitAndLoss', 'pdf'))),
		'a gift card to print': await page((faces) =>
			printableCardHtml(giftCard as unknown as GiftCard, 'ABCD23457777WXYZ', new Uint8Array(), faces),
		),
		'a gift card statement': await page((faces) => giftCardStatementHtml(NAME, [giftCardRow], faces)),
		'a purchase order': { html: paper.html(order, null, shopOnDocument(shop, NAME), brand), assets },
		'a goods receipt': { html: prints.receiptHtml(entry, supplier as never, shop, brand), assets },
		'barcode labels': {
			html: prints.labelsHtml(
				{ sheet: 'a4_65', startAt: 1, fields: ['name', 'sku', 'barcode', 'price', 'mrp'] },
				[{ sku: 'ST-BAN-0412', name: NAME, priceINR: 15_900, mrpINR: 18_500, metre: false }],
			),
			assets,
		},
		'an export': await exportPrint(longExport(2)),
	};
}
