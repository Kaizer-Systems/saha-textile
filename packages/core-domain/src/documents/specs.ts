import type {
	DocumentBlockSpec,
	DocumentBlockType,
	DocumentFieldRule,
	DocumentKind,
	DocumentOutput,
	DocumentSpec,
	TaxRuleEntry,
} from '@saha-textile/contracts';

import { documentFieldsOn } from '../templates/law-values';

/**
 * What each document may show (bundle builder brief F, "Fields each document may show", approved 2026-11-22): its
 * blocks, each block's fields in the order ours prints them, the fields the law needs (always on) and the blocks that
 * can't be hidden. The builder offers these and nothing else (F04); the renderer draws only these.
 */
export interface CoreBlockSpec extends DocumentBlockSpec {
	/** §9: the output whose formats hold this block; every block of ours names it. */
	output: DocumentOutput;
	/** The fields our own format shows; the rest are offered but start off. Defaults to every field. */
	ours?: string[];
	/** Our own format carries the block switched off (a payslip's leave balance). */
	hiddenInOurs?: boolean;
	/** A seller block: whose lines it prints (§9b), and so which family of documents the law's line rules name. */
	seller?: SellerBlockKind;
}

/** Which documents a seller block belongs to: GST documents, or a party, payer, shop or payroll document's. */
export type SellerBlockKind = 'gst' | 'party' | 'payer' | 'shop' | 'payroll';

/**
 * Owner lock (12 Dec 2026, no law value in code): the rule set whose dated entries say which seller lines a family of
 * documents always prints (`locked`) and which our starter format ticks (`ticked`), CGST rule 46 among them. Builder K's
 * data (`field` entries); the documents read it by a date.
 */
export const DOCUMENT_FIELDS_RULE_SET = 'RS-DOC-FIELDS';

/** The document lines' rule entries the company has installed, and the day they are read on. */
export interface DocumentFieldRules {
	/** Every entry of the installed RS-DOC-FIELDS version; the ones in force on `day` apply. */
	entries: readonly TaxRuleEntry[];
	/** The document's own date when it prints; today in the builder, when a format is made or saved. */
	day: string;
}

export interface CoreDocumentSpec extends Omit<DocumentSpec, 'blocks' | 'tree' | 'outputs'> {
	tree?: boolean;
	/** §9: what its formats may make; a PDF when not said. */
	outputs?: DocumentOutput[];
	blocks: CoreBlockSpec[];
}

/**
 * Payroll documents brief, revisions 4–6 (approved 2 Dec 2026): every signature block has the computer-made line,
 * printed when the format isn't signed (PD6). (The heading's phone and email of PD5 are seller lines since §9b.)
 */
function withNewFields(type: DocumentBlockType, fields: string[]): string[] {
	if (type === 'signature' && !fields.includes('computerMade')) return [...fields, 'computerMade'];
	return fields;
}

/** PD6: the fields that are an authorised signatory's place, the one a signature image is stamped over (PD-D8). */
export const SIGNATORY_FIELDS: readonly string[] = ['signature', 'signatory'];

/** PD6, PD-D12: a signature's size on paper in millimetres, 3 : 1, on A4 and A5 (four-fifths on the 80 mm roll). */
export const SIGNATURE_SIZES_MM = { small: [36, 12], standard: [45, 15], large: [54, 18] } as const;

const block = (
	type: DocumentBlockType,
	fields: string[],
	extra: {
		locked?: string[];
		required?: boolean;
		ours?: string[];
		hiddenInOurs?: boolean;
		output?: DocumentOutput;
		seller?: SellerBlockKind;
	} = {},
): CoreBlockSpec => ({
	type,
	fields: withNewFields(type, fields),
	lockedFields: extra.locked ?? [],
	required: extra.required ?? false,
	output: extra.output ?? 'pdf',
	...(extra.ours ? { ours: extra.ours } : {}),
	...(extra.hiddenInOurs ? { hiddenInOurs: true } : {}),
	...(extra.seller ? { seller: extra.seller } : {}),
});

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026): the seller block's lines, each filled when the document prints from
 * its own location (address, State, phone, email, Shops & Establishment number, the name it goes by), its GST
 * registration (GSTIN and the name registered on it) or the company (legal name, PAN). They replace the one "seller"
 * (or "buying shop", "payer", "shop") tick formats had.
 */
export const SELLER_LINES = [
	'legalName',
	'name',
	'address',
	'state',
	'gstin',
	'phone',
	'email',
	'shopsEstablishment',
	'pan',
] as const;

/** The party ticks formats had before §9b, each now the seller lines. */
export const OLD_PARTY_FIELDS: readonly string[] = ['seller', 'buyerShop', 'payer', 'shop'];

/**
 * §9b: a document's seller block. Ours ticks every line but the Shops & Establishment number and the PAN. Owner lock
 * (12 Dec 2026): which lines a GST document must print (CGST rule 46: the supplier's name, address, State and GSTIN)
 * and which more ours ticks (the PAN) are dated rule data (`DOCUMENT_FIELDS_RULE_SET`), laid over this block by `specOn`
 * for the day a document is printed or a format is made, never a list written here.
 */
function sellerBlock(kind: SellerBlockKind): CoreBlockSpec {
	const logo = kind === 'shop' ? [] : ['logo'];
	const lines = [...SELLER_LINES];
	const ours = [...logo, ...lines.filter((line) => line !== 'shopsEstablishment' && line !== 'pan')];
	return block('brand', [...logo, ...lines], {
		locked: kind === 'payer' ? ['legalName'] : [],
		required: kind === 'gst' || kind === 'payer' || kind === 'payroll',
		ours,
		seller: kind,
	});
}

/** A seller block with the lines the rules in force lock (always printed) and tick (on in ours) laid over it. */
function withLines(
	item: CoreBlockSpec,
	rules: ReadonlyArray<Pick<DocumentFieldRule, 'line' | 'print'>>,
): CoreBlockSpec {
	const named = rules.filter((rule) => item.fields.includes(rule.line));
	const locked = new Set([
		...item.lockedFields,
		...named.filter((rule) => rule.print === 'locked').map((rule) => rule.line),
	]);
	// A seller block always names the lines ours ticks (`sellerBlock`).
	const ours = new Set([...(item.ours as string[]), ...named.map((rule) => rule.line)]);
	return {
		...item,
		lockedFields: item.fields.filter((field) => locked.has(field)),
		ours: item.fields.filter((field) => ours.has(field)),
	};
}

/**
 * A document's spec on a day: its seller block with the lines the document-line rules in force that day lock and tick
 * (GST documents, CGST rule 46). Without rules it is the spec alone, locking none of those lines.
 */
export function specOn(doc: DocumentKind, rules: DocumentFieldRules | null = null): CoreDocumentSpec {
	const spec = DOCUMENT_SPECS[doc];
	const lines = rules ? documentFieldsOn(rules.entries, 'gst', rules.day) : [];
	if (!lines.length) return spec;
	return { ...spec, blocks: spec.blocks.map((item) => (item.seller === 'gst' ? withLines(item, lines) : item)) };
}

/**
 * Locations brief §9 (9.1, approved 7 Dec 2026): a statement's PDF blocks. The company header's lines are ticks (the
 * trade name always); the notes print from a new page; the partners' accounts only for a firm; the CA's and the
 * business's signatures; the footer with the statement's name and the page numbers. P&L by location has no notes and
 * no signatures in ours (its Show notes adds the lines under each section instead).
 */
function statementPdfBlocks(byLocation: boolean): CoreBlockSpec[] {
	return [
		block('companyHeader', ['tradeName', 'owner', 'address', 'gstins', 'contact'], {
			locked: ['tradeName'],
			required: true,
			ours: ['tradeName', 'owner', 'address', 'gstins'],
		}),
		block('statementTitle', [], { required: true }),
		block('statementTable', [], { required: true }),
		...(byLocation ? [] : [block('statementNotes', []), block('partners', [])]),
		block('caSignatures', ['caBlock', 'businessBlock', 'place'], byLocation ? { hiddenInOurs: true } : {}),
		block('footer', ['footerLine', 'pageNumber']),
	];
}

/**
 * §9: a statement's Excel blocks. Their switches are fields: the headings row's filters, freeze and style; the data
 * rows' indents, totals and the final double line, and the fixed conditions; each notes row's number; one page wide
 * and the headings repeated on every printed page.
 */
function statementSheetBlocks(byLocation: boolean): CoreBlockSpec[] {
	const xlsx = { output: 'xlsx' as const };
	return [
		block('sheetHeader', [], { ...xlsx, required: true }),
		block('sheetHeadings', ['filters', 'freeze', 'headingStyle'], { ...xlsx, required: true }),
		block(
			'sheetRows',
			byLocation
				? ['indent', 'totalsBold', 'finalDouble', 'linesWithShowNotes']
				: ['indent', 'totalsBold', 'finalDouble', 'blankFirstYear', 'notesWithShowNotes'],
			{ ...xlsx, required: true },
		),
		...(byLocation ? [] : [block('notesSheet', ['noteNumber'], { ...xlsx, locked: ['noteNumber'] })]),
		block('printSetup', ['oneWide', 'repeatHeadings'], xlsx),
	];
}

const statementSpec = (doc: 'profitAndLoss' | 'balanceSheet' | 'plByLocation'): CoreDocumentSpec => ({
	doc,
	group: 'statements',
	gst: false,
	outputs: ['pdf', 'xlsx'],
	blocks: [...statementPdfBlocks(doc === 'plByLocation'), ...statementSheetBlocks(doc === 'plByLocation')],
});

/**
 * The payslip's income tax rows, each with its own tick (payroll documents brief PD2, approved 2 Dec 2026). They are
 * rows, not columns: the slab tax, the rebate, the surcharge, the relief and the cess print only when not nil, and the
 * nil line stands in for a nil year's tax.
 */
export const PAYSLIP_TAX_ROWS = [
	'taxYearSalary',
	'taxExemptions',
	'taxTaxable',
	'taxSlab',
	'taxRebate',
	'taxSurcharge',
	'taxRelief',
	'taxCess',
	'taxForYear',
	'taxDeductedBefore',
	'taxMonthsLeft',
	'taxNilLine',
] as const;

/** Text blocks the shop types itself; any document may have several. */
const text = block('text', []);
/** §9b: the footer can print the document's location's jurisdiction ("Subject to Kolkata jurisdiction"). */
const footer = block('footer', ['jurisdiction', 'pageNumber', 'formatName']);

/** The lines of a GST sale (F05's columns): the tax split is one column, CGST + SGST or IGST by place of supply. */
const SALE_COLUMNS = ['index', 'item', 'hsn', 'qty', 'rate', 'discount', 'taxable', 'gstRate', 'tax', 'amount'];
const SALE_LOCKED = ['item', 'hsn', 'qty', 'taxable', 'gstRate', 'tax', 'amount'];

export const DOCUMENT_SPECS: Record<DocumentKind, CoreDocumentSpec> = {
	taxInvoice: {
		doc: 'taxInvoice',
		group: 'sales',
		gst: true,
		tree: true,
		blocks: [
			sellerBlock('gst'),
			block('title', ['copyLabel']),
			// Salesman and commission brief (S15, R3-3, R3-4): the counter bill's salesman, ticked on our three
			// formats; it prints who sold a counter bill and is left out on bills not made at a counter.
			block(
				'facts',
				['invoiceNo', 'invoiceDate', 'orderNo', 'orderDate', 'salesman', 'placeOfSupply', 'reverseCharge'],
				{
					locked: ['invoiceNo', 'invoiceDate', 'placeOfSupply', 'reverseCharge'],
					required: true,
				},
			),
			block('parties', ['billTo', 'shipTo', 'buyerGstin'], { locked: ['billTo', 'buyerGstin'], required: true }),
			block('einvoice', ['irn', 'ackNo', 'ackDate', 'signedQr']),
			block('eway', ['ewayBill']),
			block('table', SALE_COLUMNS, {
				locked: SALE_LOCKED,
				required: true,
				ours: SALE_COLUMNS.filter((c) => c !== 'discount'),
			}),
			block('hsnSummary', []),
			block('totals', ['totals', 'roundOff'], { locked: ['totals'], required: true }),
			block('words', ['amountInWords']),
			block('payment', ['payment']),
			text,
			block('signature', ['declaration', 'signature'], { locked: ['signature'], required: true }),
			footer,
		],
	},
	creditNote: {
		doc: 'creditNote',
		group: 'sales',
		gst: true,
		tree: true,
		blocks: [
			sellerBlock('gst'),
			block('title', []),
			block('facts', ['noteNo', 'noteDate', 'originalInvoiceNo', 'originalInvoiceDate', 'placeOfSupply'], {
				locked: ['noteNo', 'noteDate', 'originalInvoiceNo', 'placeOfSupply'],
				required: true,
			}),
			block('parties', ['billTo', 'buyerGstin'], { locked: ['billTo', 'buyerGstin'], required: true }),
			block('table', SALE_COLUMNS, {
				locked: SALE_LOCKED,
				required: true,
				ours: SALE_COLUMNS.filter((c) => c !== 'discount'),
			}),
			block('hsnSummary', []),
			block('totals', ['totals'], { locked: ['totals'], required: true }),
			block('words', ['amountInWords']),
			block('note', ['reason']),
			block('payment', ['refundTo']),
			text,
			block('signature', ['signature'], { locked: ['signature'], required: true }),
			footer,
		],
	},
	debitNote: {
		doc: 'debitNote',
		group: 'sales',
		gst: true,
		blocks: [
			sellerBlock('gst'),
			block('title', []),
			block('facts', ['noteNo', 'noteDate', 'originalInvoiceNo'], {
				locked: ['noteNo', 'noteDate'],
				required: true,
			}),
			block('parties', ['party'], { locked: ['party'], required: true }),
			block('table', ['index', 'item', 'hsn', 'qty', 'rate', 'taxable', 'gstRate', 'tax', 'amount'], {
				locked: ['item', 'hsn', 'qty', 'taxable', 'gstRate', 'tax', 'amount'],
				required: true,
			}),
			block('totals', ['totals'], { locked: ['totals'], required: true }),
			block('note', ['reason']),
			text,
			block('signature', ['signature'], { locked: ['signature'], required: true }),
			footer,
		],
	},
	/**
	 * Order to Invoice brief, picture 24 (approved 22 Dec 2026; owner, 23 Dec: its own format): the tax invoice's blocks
	 * where they apply to an extra charge on an invoice already issued (CGST rule 53(1A): the tax invoice it adds to,
	 * with its date). Its one line is the charge, so there are no sets and no e-documents; the declaration is offered but
	 * off in ours, as drawn.
	 */
	supplementaryInvoice: {
		doc: 'supplementaryInvoice',
		group: 'sales',
		gst: true,
		blocks: [
			sellerBlock('gst'),
			block('title', ['copyLabel']),
			block('facts', ['invoiceNo', 'invoiceDate', 'orderNo', 'forTaxInvoice', 'placeOfSupply', 'reverseCharge'], {
				locked: ['invoiceNo', 'invoiceDate', 'forTaxInvoice', 'placeOfSupply', 'reverseCharge'],
				required: true,
			}),
			block('parties', ['billTo', 'shipTo', 'buyerGstin'], { locked: ['billTo', 'buyerGstin'], required: true }),
			block('table', ['index', 'item', 'hsn', 'qty', 'rate', 'taxable', 'gstRate', 'tax', 'amount'], {
				locked: ['item', 'hsn', 'qty', 'taxable', 'gstRate', 'tax', 'amount'],
				required: true,
			}),
			block('hsnSummary', []),
			block('totals', ['totals', 'roundOff'], { locked: ['totals'], required: true }),
			block('words', ['amountInWords']),
			block('payment', ['payment']),
			text,
			block('signature', ['declaration', 'signature'], {
				locked: ['signature'],
				required: true,
				ours: ['signature', 'computerMade'],
			}),
			footer,
		],
	},
	/**
	 * Date rules, QG (developer, 26 Dec 2026): a commercial credit note, or the debit note undoing one. It changes what the
	 * buyer owes and no GST, so it has the shop's own lines and no tax columns, and says that GST is not reduced (locked).
	 */
	commercialNote: {
		doc: 'commercialNote',
		group: 'sales',
		gst: false,
		blocks: [
			sellerBlock('party'),
			block('title', []),
			block('facts', ['noteNo', 'noteDate', 'originalInvoiceNo', 'originalInvoiceDate'], {
				locked: ['noteNo', 'noteDate', 'originalInvoiceNo'],
				required: true,
			}),
			block('parties', ['billTo'], { locked: ['billTo'], required: true }),
			block('table', ['index', 'item', 'qty', 'rate', 'amount'], {
				locked: ['item', 'qty', 'amount'],
				required: true,
			}),
			block('totals', ['totals', 'roundOff'], { locked: ['totals'], required: true }),
			block('words', ['amountInWords']),
			block('note', ['gstNote', 'reason'], { locked: ['gstNote'], required: true }),
			block('payment', ['refundTo']),
			text,
			block('signature', ['signature'], { locked: ['signature'], required: true }),
			footer,
		],
	},
	receipt: {
		doc: 'receipt',
		group: 'sales',
		gst: true,
		blocks: [
			sellerBlock('gst'),
			block('title', []),
			block('facts', ['receiptNo', 'date', 'orderNo', 'placeOfSupply'], {
				locked: ['receiptNo', 'date', 'placeOfSupply'],
				required: true,
			}),
			block('parties', ['payer'], { locked: ['payer'], required: true }),
			block('payment', ['amount', 'method', 'reference', 'taxOnAdvance'], {
				locked: ['amount', 'taxOnAdvance'],
				required: true,
			}),
			block('words', ['amountInWords']),
			text,
			block('signature', ['signature'], { locked: ['signature'], required: true }),
			footer,
		],
	},
	refundVoucher: {
		doc: 'refundVoucher',
		group: 'sales',
		gst: true,
		blocks: [
			sellerBlock('gst'),
			block('title', []),
			block('facts', ['voucherNo', 'date', 'receiptNo'], {
				locked: ['voucherNo', 'date', 'receiptNo'],
				required: true,
			}),
			block('parties', ['payee'], { locked: ['payee'], required: true }),
			block('payment', ['amount', 'taxReversed', 'method', 'reference'], {
				locked: ['amount', 'taxReversed'],
				required: true,
			}),
			block('note', ['reason']),
			text,
			block('signature', ['signature'], { locked: ['signature'], required: true }),
			footer,
		],
	},
	deliveryChallan: {
		doc: 'deliveryChallan',
		group: 'sales',
		gst: true,
		blocks: [
			sellerBlock('gst'),
			block('title', []),
			block('facts', ['challanNo', 'date', 'purpose', 'transport'], {
				locked: ['challanNo', 'date', 'purpose'],
				required: true,
			}),
			block('parties', ['consignee'], { locked: ['consignee'], required: true }),
			block('table', ['index', 'item', 'hsn', 'qty', 'value'], {
				locked: ['item', 'hsn', 'qty', 'value'],
				required: true,
			}),
			block('totals', ['totals'], { locked: ['totals'] }),
			text,
			block('signature', ['signature'], { locked: ['signature'], required: true }),
			footer,
		],
	},
	stockOutNote: {
		doc: 'stockOutNote',
		group: 'parcels',
		gst: false,
		blocks: [
			sellerBlock('party'),
			block('title', []),
			block('facts', ['noteNo', 'orderNo', 'date', 'takeFrom', 'pieces'], { required: true }),
			block('parties', ['shipTo']),
			block('table', ['good', 'cantGo', 'index', 'item', 'qty', 'wrong'], {
				locked: ['good', 'cantGo', 'item', 'qty'],
				required: true,
			}),
			text,
			block('signature', ['checkedPackedBy']),
			footer,
		],
	},
	packingSlip: {
		doc: 'packingSlip',
		group: 'parcels',
		gst: false,
		blocks: [
			sellerBlock('party'),
			block('title', []),
			block('facts', ['parcelNo', 'orderNo', 'date', 'courier', 'awb'], { required: true }),
			block('parties', ['shipTo']),
			block('table', ['check', 'index', 'item', 'qty', 'cameWith'], { locked: ['item', 'qty'], required: true }),
			text,
			block('signature', ['packedBy']),
			footer,
		],
	},
	returnNote: {
		doc: 'returnNote',
		group: 'parcels',
		gst: false,
		blocks: [
			sellerBlock('party'),
			block('title', []),
			block('facts', ['returnNo', 'orderNo', 'date'], { required: true }),
			block('parties', ['customer']),
			block('table', ['index', 'item', 'qty', 'condition'], { locked: ['item', 'qty'], required: true }),
			block('note', ['reason']),
			block('payment', ['refund']),
			text,
			// PD-D11 (approved 2 Dec 2026): a signature block, not signed, so it can print the computer-made line.
			block('signature', []),
			footer,
		],
	},
	purchaseOrder: {
		doc: 'purchaseOrder',
		group: 'purchases',
		gst: false,
		blocks: [
			sellerBlock('party'),
			block('title', []),
			block('facts', ['poNo', 'date', 'expectedBy'], { required: true }),
			block('parties', ['supplier', 'deliverTo']),
			block('table', ['index', 'item', 'supplierCode', 'qty', 'rate', 'gstRate', 'amount'], {
				locked: ['item', 'qty'],
				required: true,
			}),
			block('totals', ['totals']),
			block('note', ['noteToSupplier']),
			text,
			block('signature', ['signature']),
			footer,
		],
	},
	purchaseEntry: {
		doc: 'purchaseEntry',
		group: 'purchases',
		gst: false,
		blocks: [
			sellerBlock('party'),
			block('title', []),
			block('facts', ['entryNo', 'billNo', 'billDate', 'receivedOn', 'poNo'], { required: true }),
			block('parties', ['supplier']),
			block('table', ['index', 'item', 'hsn', 'ordered', 'received', 'rate', 'taxable', 'gstRate', 'amount'], {
				locked: ['item', 'received'],
				required: true,
			}),
			block('totals', ['totals']),
			text,
			block('signature', ['receivedBy']),
			footer,
		],
	},
	/**
	 * Numbering review, 23 Dec 2026 (N3; owner: "Their own series"): the paper a purchase return is sent on, in its own
	 * PR series. Our own commercial paper, not a GST debit note (the supplier's credit note is the GST paper), so no
	 * line is locked by law; it carries the supplier's bill, the HSN and the tax of each line, which the supplier needs
	 * to raise that credit note and which the return printed on the Debit note format until then.
	 */
	purchaseReturnNote: {
		doc: 'purchaseReturnNote',
		group: 'purchases',
		gst: false,
		blocks: [
			sellerBlock('party'),
			block('title', []),
			block('facts', ['returnNo', 'date', 'entryNo', 'billNo', 'billDate'], { required: true }),
			block('parties', ['supplier']),
			block('table', ['index', 'item', 'hsn', 'qty', 'rate', 'taxable', 'gstRate', 'tax', 'amount'], {
				locked: ['item', 'qty'],
				required: true,
			}),
			block('totals', ['totals']),
			block('note', ['reason']),
			text,
			block('signature', ['signature']),
			footer,
		],
	},
	selfInvoice: {
		doc: 'selfInvoice',
		group: 'purchases',
		gst: true,
		blocks: [
			sellerBlock('gst'),
			block('title', []),
			block('facts', ['selfInvoiceNo', 'date', 'placeOfSupply'], {
				locked: ['selfInvoiceNo', 'date', 'placeOfSupply'],
				required: true,
			}),
			block('parties', ['supplier'], { locked: ['supplier'], required: true }),
			block('table', ['index', 'item', 'hsn', 'qty', 'rate', 'taxable', 'tax'], {
				locked: ['item', 'hsn', 'qty', 'taxable', 'tax'],
				required: true,
			}),
			block('totals', ['totals'], { locked: ['totals'], required: true }),
			block('note', ['rcmNote'], { locked: ['rcmNote'], required: true }),
			text,
			block('signature', ['signature'], { locked: ['signature'], required: true }),
			footer,
		],
	},
	paymentVoucher: {
		doc: 'paymentVoucher',
		group: 'purchases',
		gst: true,
		blocks: [
			sellerBlock('payer'),
			block('title', []),
			block('facts', ['voucherNo', 'date', 'against'], { locked: ['voucherNo', 'date'], required: true }),
			block('parties', ['payee'], { locked: ['payee'], required: true }),
			// Revision 6, C4: the bill and the TDS deducted from it print above what was paid, only when there was TDS.
			block('payment', ['billAmount', 'tdsDeducted', 'amount', 'method', 'reference', 'rcmTax'], {
				locked: ['amount'],
				required: true,
			}),
			text,
			block('signature', ['signature'], { locked: ['signature'], required: true }),
			footer,
		],
	},
	stockAdjustment: {
		doc: 'stockAdjustment',
		group: 'stock',
		gst: false,
		blocks: [
			sellerBlock('shop'),
			block('title', []),
			block('facts', ['adjustmentNo', 'date'], { required: true }),
			block('table', ['index', 'item', 'before', 'change', 'after', 'reason'], {
				locked: ['item', 'change'],
				required: true,
			}),
			text,
			block('signature', ['approvedBy']),
			footer,
		],
	},
	stockCount: {
		doc: 'stockCount',
		group: 'stock',
		gst: false,
		blocks: [
			sellerBlock('shop'),
			block('title', []),
			block('facts', ['countNo', 'date', 'area'], { required: true }),
			block('table', ['index', 'item', 'expected', 'counted', 'difference'], {
				locked: ['item', 'counted'],
				required: true,
			}),
			text,
			block('signature', ['countedBy', 'checkedBy']),
			footer,
		],
	},
	openingStock: {
		doc: 'openingStock',
		group: 'stock',
		gst: false,
		blocks: [
			sellerBlock('shop'),
			block('title', []),
			block('facts', ['openingNo', 'date'], { required: true }),
			block('table', ['index', 'item', 'qty', 'cost', 'value'], { locked: ['item', 'qty'], required: true }),
			block('totals', ['totals']),
			text,
			block('signature', ['preparedBy']),
			footer,
		],
	},
	journal: {
		doc: 'journal',
		group: 'stock',
		gst: false,
		blocks: [
			sellerBlock('shop'),
			block('title', []),
			block('facts', ['voucherNo', 'date'], { required: true }),
			block('table', ['account', 'debit', 'credit'], { locked: ['account', 'debit', 'credit'], required: true }),
			block('note', ['narration']),
			text,
			block('signature', ['preparedBy', 'approvedBy']),
			footer,
		],
	},
	/** Brief 26 SR2: the revision letter: who, from when, each head now and new, and the letter's own words. */
	revisionLetter: {
		doc: 'revisionLetter',
		group: 'payroll',
		gst: false,
		blocks: [
			sellerBlock('payroll'),
			block('title', ['effectiveFrom', 'letterDate'], { locked: ['effectiveFrom'], required: true }),
			block('facts', ['employeeName', 'employeeCode', 'designation', 'department', 'location'], {
				locked: ['employeeName'],
				required: true,
			}),
			// Payroll documents brief PD3 (approved 2 Dec 2026): the letter's words, and a signatory or the
			// computer-made line, never both (ours is signed).
			block('letter', []),
			text,
			block('revision', ['head', 'before', 'after', 'change'], {
				locked: ['head', 'after'],
				required: true,
			}),
			block('signature', ['computerMade', 'signatory'], { ours: ['signatory', 'computerMade'] }),
			block('footer', ['pageNumber', 'formatName']),
		],
	},
	/**
	 * Revision 6, C6: Form 16 Part B: the year's salary, what is exempt and deducted, the tax and the TDS by quarter,
	 * worked out from the payroll; Part A comes from TRACES once the 24Q is filed.
	 */
	form16: {
		doc: 'form16',
		group: 'payroll',
		gst: false,
		blocks: [
			sellerBlock('payroll'),
			block('title', ['financialYear', 'taxRegime'], { locked: ['financialYear'], required: true }),
			block(
				'facts',
				['employeeName', 'employeeCode', 'employeePan', 'designation', 'employerPan', 'employerTan'],
				{
					locked: ['employeeName', 'employeePan', 'employerTan'],
					required: true,
				},
			),
			block('taxWorking', ['label', 'value'], { locked: ['label', 'value'], required: true }),
			block('note', ['partANote']),
			text,
			block('signature', ['signatory']),
			footer,
		],
	},
	payslip: {
		doc: 'payslip',
		group: 'payroll',
		gst: false,
		blocks: [
			sellerBlock('payroll'),
			block('title', ['month', 'payslipNo', 'paidOn'], { locked: ['month'], required: true }),
			block(
				'facts',
				[
					'employeeName',
					'employeeCode',
					'designation',
					'department',
					'location',
					'joinedOn',
					'pan',
					'uan',
					'esiNumber',
					'paidTo',
					'taxRegime',
					'stateRules',
					'dateOfBirth',
					'leftOn',
				],
				{
					locked: ['employeeName'],
					required: true,
					ours: [
						'employeeName',
						'employeeCode',
						'designation',
						'department',
						'location',
						'joinedOn',
						'pan',
						'uan',
						'esiNumber',
						'paidTo',
						'taxRegime',
						'stateRules',
					],
				},
			),
			block('attendance', ['daysInMonth', 'paidDays', 'lossOfPay']),
			block('earnings', ['head', 'monthlyRate', 'thisMonth', 'yearToDate', 'zeroHeads'], {
				locked: ['head', 'thisMonth'],
				required: true,
				ours: ['head', 'monthlyRate', 'thisMonth', 'yearToDate'],
			}),
			block('deductions', ['head', 'thisMonth', 'yearToDate', 'zeroHeads'], {
				locked: ['head', 'thisMonth'],
				required: true,
				ours: ['head', 'thisMonth', 'yearToDate'],
			}),
			block('words', ['netPay'], { locked: ['netPay'], required: true }),
			block('employerShare', ['head', 'thisMonth']),
			// Payroll documents brief PD2 (approved 2 Dec 2026): each tax row has its own tick.
			block('taxWorking', ['label', 'value', ...PAYSLIP_TAX_ROWS]),
			block('leaveBalance', ['kind', 'taken'], { hiddenInOurs: true }),
			text,
			// PD-D9 (approved 2 Dec 2026): our payslip is signed.
			block('signature', ['computerMade', 'signatory'], { ours: ['signatory', 'computerMade'] }),
			block('footer', ['rulesUsed', 'pageNumber', 'formatName']),
		],
	},
	/**
	 * Salesman and commission brief, pictures d1 and d2 (owner, 23 Dec 2026): one person's sales commission for a payroll
	 * month. Who it is for, each sale's line (the bill, the piece, the rule that worked it out, its pay date, the payroll
	 * month it reaches and where it stands), then the month's figures closing with what is due in the month. It is a
	 * statement of what the books hold when it is printed, so ours carries the computer-made line and no signatory.
	 */
	commissionStatement: {
		doc: 'commissionStatement',
		group: 'payroll',
		gst: false,
		blocks: [
			sellerBlock('payroll'),
			block('title', ['month'], { locked: ['month'], required: true }),
			block('facts', ['employeeName', 'employeeCode', 'designation', 'location', 'commissionRuleSet'], {
				locked: ['employeeName'],
				required: true,
			}),
			block(
				'table',
				[
					'saleDate',
					'bill',
					'commissionItem',
					'taxable',
					'commissionRule',
					'amount',
					'payDate',
					'payrollMonth',
					'standing',
				],
				{ locked: ['bill', 'amount'], required: true },
			),
			block('totals', ['totals']),
			text,
			block('signature', ['computerMade', 'signatory'], { ours: ['computerMade'] }),
			block('footer', ['pageNumber', 'formatName']),
		],
	},
	profitAndLoss: statementSpec('profitAndLoss'),
	balanceSheet: statementSpec('balanceSheet'),
	plByLocation: statementSpec('plByLocation'),
};

/** §9: whether a document is a financial statement (its formats make a PDF or an Excel workbook). */
export const isStatementDoc = (doc: DocumentKind): doc is 'profitAndLoss' | 'balanceSheet' | 'plByLocation' =>
	DOCUMENT_SPECS[doc].group === 'statements';

/** PD6: the computer-made line's words when a format leaves them empty. */
export const COMPUTER_MADE_LINE = 'This is a computer-generated document and needs no signature.';
/** …and on a document with lines a person signs by hand, which still need those signatures. */
export const COMPUTER_MADE_LINE_HAND = 'This is a computer-generated document.';

/** The computer-made line a document prints by default (PD6, revision 5). */
export function computerMadeDefault(doc: DocumentKind): string {
	// Every document but a statement has a signature block (PD-D11 gave the return note one).
	const sign = DOCUMENT_SPECS[doc].blocks.find((item) => item.type === 'signature');
	if (!sign) return COMPUTER_MADE_LINE;
	const hand = sign.fields.some(
		(field) => field !== 'computerMade' && field !== 'declaration' && !SIGNATORY_FIELDS.includes(field),
	);
	return hand ? COMPUTER_MADE_LINE_HAND : COMPUTER_MADE_LINE;
}

/**
 * The document's spec as the API serves it (the builder's own list of what it may offer), with the seller lines the
 * document-line rules lock on the day given (today, for the builder).
 */
export function documentSpec(doc: DocumentKind, rules: DocumentFieldRules | null = null): DocumentSpec {
	const spec = specOn(doc, rules);
	return {
		...spec,
		tree: spec.tree ?? false,
		outputs: spec.outputs ?? ['pdf'],
		blocks: spec.blocks.map(({ ours: _ours, hiddenInOurs: _hidden, seller: _seller, ...rest }) => rest),
		computerMadeLine: computerMadeDefault(doc),
	};
}
