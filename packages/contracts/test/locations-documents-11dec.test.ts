import { describe, expect, it } from 'vitest';

import {
	AdminCardStockQuery,
	AdminProductCard,
	AdminProductCardQuery,
	AdminVariantChoiceQuery,
	DocumentBlock,
	DocumentFormat,
	DocumentFormatCreate,
	DocumentFormatPreview,
	DocumentIssuer,
	DocumentSheet,
	GiftCardDesignWrite,
	GiftCardWordsSide,
	IssuedDetails,
	SheetHeaderRow,
	StatementCompany,
	StockHoldListQuery,
} from '../src/index';

/**
 * Shapes added on 11 Dec 2026: locations brief §8 (counter and online stock on the order cards), §9 (statements as
 * document formats, PDF and Excel) and §9b (every document prints its own location's details), and the gift card
 * face's words side.
 */

const accepted = (input: unknown) => expect(input).toBe(true);
const refused = (input: unknown) => expect(input).toBe(false);

describe('stock on the order cards (§8)', () => {
	it('counts a counter’s store when the cards say where, else the website’s stock', () => {
		expect(AdminProductCardQuery.parse({ at: 'loc_madhyamgram' })).toMatchObject({ at: 'loc_madhyamgram' });
		expect(AdminProductCardQuery.parse({}).at).toBeUndefined();
		expect(AdminVariantChoiceQuery.parse({ at: 'loc_madhyamgram' }).at).toBe('loc_madhyamgram');
		expect(AdminCardStockQuery.parse({})).toEqual({});
		refused(AdminCardStockQuery.safeParse({ at: '' }).success);
		expect(StockHoldListQuery.parse({ locationId: 'loc_barasat' }).locationId).toBe('loc_barasat');
	});

	it('starts a card with nothing elsewhere, nothing on the way, not low, and no ships-from', () => {
		const base = {
			productId: 'prd_1',
			title: 'Maroon saree',
			imageUrl: null,
			categoryIds: [],
			hasVariants: false,
			stock: 3,
			retailINR: 1_000,
			price: 1_000,
			zonePrice: null,
		};
		expect(AdminProductCard.parse(base)).toMatchObject({
			variantId: null,
			low: false,
			elsewhere: 0,
			onTheWay: 0,
			shipsFrom: null,
		});
		const counter = AdminProductCard.parse({ ...base, variantId: 'var_1', low: true, elsewhere: 36, onTheWay: 2 });
		expect(counter).toMatchObject({ variantId: 'var_1', low: true, elsewhere: 36, onTheWay: 2 });
		refused(AdminProductCard.safeParse({ ...base, elsewhere: -1 }).success);
		refused(AdminProductCard.safeParse({ ...base, onTheWay: 1.5 }).success);
	});
});

describe('statements as document formats (§9)', () => {
	it('makes a PDF unless a format says Excel, and Make new layout and the preview carry it', () => {
		expect(DocumentFormatCreate.parse({ doc: 'profitAndLoss', name: 'Ours in Excel', output: 'xlsx' })).toEqual({
			doc: 'profitAndLoss',
			from: 'ours',
			name: 'Ours in Excel',
			output: 'xlsx',
		});
		refused(DocumentFormatCreate.safeParse({ doc: 'balanceSheet', name: 'Word', output: 'docx' }).success);
		const format = DocumentFormat.parse({
			id: 'dfm_profitAndLoss_excel',
			doc: 'profitAndLoss',
			name: 'Saha Textile standard',
			blocks: [{ id: 'sheetHeader', type: 'sheetHeader' }],
		});
		expect(format.output).toBeUndefined();
		expect(
			DocumentFormatPreview.parse({ paper: 'a4', blocks: [{ id: 'brand', type: 'brand' }], as: 'loc_agartala' })
				.as,
		).toBe('loc_agartala');
	});

	it('keeps an Excel block’s settings and a statement header’s alignment', () => {
		const block = DocumentBlock.parse({
			id: 'sheetHeader',
			type: 'sheetHeader',
			align: 'left',
			gstinsOf: 'chosen',
			nameFrom: 'company',
			sheet: {
				rows: [{ shows: 'tradeName', size: 16, bold: true }],
				merge: 'data',
				headingRow: 9,
				fill: '#E7F0EC',
				columns: [{ shows: 'particulars', width: 50 }],
				numbers: 'brackets',
				orientation: 'auto',
			},
		});
		expect(block.sheet?.rows).toEqual([{ shows: 'tradeName', size: 16, bold: true, italic: false }]);
		expect(SheetHeaderRow.parse({ shows: 'blank' })).toEqual({
			shows: 'blank',
			size: 10,
			bold: false,
			italic: false,
		});
		refused(DocumentSheet.safeParse({ fill: 'green' }).success);
		refused(DocumentSheet.safeParse({ headingRow: 0 }).success);
		refused(DocumentSheet.safeParse({ columns: [{ shows: 'particulars', width: 2 }] }).success);
		refused(DocumentBlock.safeParse({ id: 'brand', type: 'brand', nameFrom: 'branch' }).success);
	});

	it('gives a statement’s company its phone, email and a location’s own details', () => {
		const company = StatementCompany.parse({
			tradeName: 'K.R. Marketing',
			legalName: 'Ananya Sen',
			kind: 'proprietorship',
			pan: null,
			cin: null,
			llpin: null,
			people: [],
			address: 'Barasat',
			place: 'Barasat',
			gstins: [],
		});
		expect(company).toMatchObject({ phone: '', email: '', here: null });
		const here = { address: 'Agartala 799001', gstin: '16DBYPS6736R1Z5', state: 'Tripura', place: 'Agartala' };
		expect(StatementCompany.parse({ ...company, here }).here).toEqual(here);
	});
});

describe('a document’s own location’s details (§9b)', () => {
	const issuer = {
		locationId: 'loc_agartala',
		locationName: 'Agartala store',
		nameOnDocuments: 'location',
		legalName: 'Ananya Sen',
		tradeName: 'K.R. Marketing',
		addressLines: ['12 Hari Ganga Basak Road'],
		city: 'Agartala',
		pin: '799001',
		stateCode: '16',
		stateName: 'Tripura',
		gstin: '16DBYPS6736R1Z5',
		registeredName: 'Ananya Sen',
		phone: '+91 381 000 0000',
		email: 'agartala@saha-textile.test',
		jurisdiction: 'Agartala',
		shopsEstablishmentNo: '',
		pan: 'DBYPS6736R',
		signature: { id: 'sig_1', name: 'Store manager', title: 'Manager' },
		asOf: '2026-12-11T10:00:00.000Z',
	};

	it('keeps an issued document’s details as they were', () => {
		accepted(DocumentIssuer.safeParse(issuer).success);
		accepted(
			DocumentIssuer.safeParse({ ...issuer, locationId: null, gstin: null, pan: null, signature: null }).success,
		);
		refused(DocumentIssuer.safeParse({ ...issuer, nameOnDocuments: 'branch' }).success);
		expect(
			IssuedDetails.parse({ key: 'taxInvoice:inv_1', issuer, keptAt: '2026-12-11T10:00:00.000Z' }).issuer.city,
		).toBe('Agartala');
		refused(IssuedDetails.safeParse({ key: 'x', issuer, keptAt: '2026-12-11T10:00:00.000Z' }).success);
	});
});

describe('the gift card face’s words side (11 Dec 2026)', () => {
	it('puts the words on the left unless a design says right', () => {
		expect(GiftCardWordsSide.options).toEqual(['left', 'right']);
		expect(
			GiftCardDesignWrite.parse({ occasionId: 'go_puja', textTone: 'dark', wordsSide: 'right' }).wordsSide,
		).toBe('right');
		refused(GiftCardDesignWrite.safeParse({ occasionId: 'go_puja', textTone: 'dark', wordsSide: 'top' }).success);
	});
});
