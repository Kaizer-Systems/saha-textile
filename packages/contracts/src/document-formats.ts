import { z } from 'zod';

import { Id, IsoDateTime } from './common';

/**
 * Document formats (bundle builder brief section F, approved 2026-11-22; owner: the layout builders are in this
 * build). Every printable document has its own list of formats and exactly one active format. A format is data:
 * blocks in order, each naming only fields its document has, so the builder and the renderer read the same record.
 */

/** Every printable document, in the order Settings › Document formats lists them (F01). */
export const DocumentKind = z.enum([
	'taxInvoice',
	'creditNote',
	'debitNote',
	/**
	 * Order to Invoice brief, picture 24 (owner, 23 Dec 2026: "a separate supplemental invoice document format"): an extra
	 * charge on a tax invoice already issued (a later parcel's extra delivery). It is a debit note in law and in the books
	 * (its DN number, series and entries); only the paper is its own.
	 */
	'supplementaryInvoice',
	/**
	 * Date rules, QG (developer, 26 Dec 2026): a credit note issued after the last day it can lower GST, and the debit note
	 * undoing one. Neither is a note under section 34, so neither prints on the GST formats above.
	 */
	'commercialNote',
	'receipt',
	'refundVoucher',
	'deliveryChallan',
	'packingSlip',
	/** Order to Invoice brief, picture 21: a place's pieces checked off the shelf before the tax invoice. */
	'stockOutNote',
	'returnNote',
	'purchaseOrder',
	'purchaseEntry',
	'purchaseReturnNote',
	'selfInvoice',
	'paymentVoucher',
	'stockAdjustment',
	'stockCount',
	'openingStock',
	'journal',
	/** Brief 25 PS1: a person's month of pay. */
	'payslip',
	/** Brief 26 SR2: the letter telling a person of their new salary. */
	'revisionLetter',
	/** Revision 6, C6: Form 16 Part B, a person's salary and the tax deducted from it over a year. */
	'form16',
	/**
	 * Salesman and commission brief, pictures d1 and d2 (owner, 23 Dec 2026): one person's sales commission for a payroll
	 * month, sale by sale, with what is on hold, due, paid and taken back.
	 */
	'commissionStatement',
	/**
	 * Locations brief §9 (9.1, approved 7 Dec 2026): the financial statements, made in the builder like every other
	 * document, each with one active PDF format and one active Excel format.
	 */
	'profitAndLoss',
	'balanceSheet',
	'plByLocation',
]);
export type DocumentKind = z.infer<typeof DocumentKind>;

export const DocumentGroup = z.enum(['sales', 'parcels', 'purchases', 'stock', 'payroll', 'statements']);
export type DocumentGroup = z.infer<typeof DocumentGroup>;

/** Paper a format prints on: A4 or A5 portrait, or an 80 mm counter-printer roll. */
export const DocumentPaper = z.enum(['a4', 'a5', 'roll80']);
export type DocumentPaper = z.infer<typeof DocumentPaper>;

/**
 * §9 (9.1): what a format makes, set when it is made. Every format makes one output; a statement keeps one active PDF
 * format and one active Excel format, every other document one active (PDF) format.
 */
export const DocumentOutput = z.enum(['pdf', 'xlsx']);
export type DocumentOutput = z.infer<typeof DocumentOutput>;

/**
 * What a block draws. `facts` is a grid of the document's own details, `parties` its address boxes, `table` its
 * lines, `note` one of its own written fields (a reason, a narration), `text` words the shop types once.
 */
export const DocumentBlockType = z.enum([
	'brand',
	'title',
	'facts',
	'parties',
	'einvoice',
	'eway',
	'table',
	'hsnSummary',
	'totals',
	'words',
	'payment',
	'note',
	'text',
	'signature',
	'footer',
	/**
	 * Brief 25 PS3, the payslip's own: the month's days, the earnings and deductions tables, what the employer pays
	 * on top, the income-tax working, and leave. Their fields are the columns (or, for attendance, the figures).
	 */
	'attendance',
	'earnings',
	'deductions',
	'employerShare',
	'taxWorking',
	'leaveBalance',
	/** Brief 26 SR2: the revision letter's table, each head now and new. */
	'revision',
	/**
	 * Payroll documents brief PD3 (approved 2 Dec 2026): a letter's own words, greeting and body in `text`, the
	 * closing in `heading`, printed above the signature; `{name}` and `{date}` fill in by themselves.
	 */
	'letter',
	/**
	 * §9 (9.1), a statement's PDF: the company header (its lines as ticks), the title with the period and the unit, the
	 * statement table, the notes from a new page, a firm's partners' accounts, and the CA's and the business's
	 * signatures. The footer is the documents' own `footer`.
	 */
	'companyHeader',
	'statementTitle',
	'statementTable',
	'statementNotes',
	'partners',
	'caSignatures',
	/**
	 * §9 (9.1), a statement's Excel workbook: the header rows (each one company fact or a blank line), the column
	 * headings row (filters, freeze, fill, the columns), the data rows (number style, indents, totals), the notes sheet
	 * and the print setup. Their settings are in `sheet`; their switches are `fields`.
	 */
	'sheetHeader',
	'sheetHeadings',
	'sheetRows',
	'notesSheet',
	'printSetup',
]);
export type DocumentBlockType = z.infer<typeof DocumentBlockType>;

/** Text sizes for the lines table (F05): a set's heading row, piece rows, free items (points). */
export const DocumentTableSizes = z.object({
	heading: z.number().int().min(8).max(16).optional(),
	piece: z.number().int().min(7).max(14).optional(),
	free: z.number().int().min(7).max(14).optional(),
});
export type DocumentTableSizes = z.infer<typeof DocumentTableSizes>;

/** §9: what one header row of a statement's sheet shows. */
export const SheetRowShows = z.enum(['tradeName', 'owner', 'address', 'gstins', 'contact', 'blank', 'title', 'unit']);
export type SheetRowShows = z.infer<typeof SheetRowShows>;

/** §9: a header row of the sheet: what it shows and its style (points, bold, italic). */
export const SheetHeaderRow = z.object({
	shows: SheetRowShows,
	size: z.number().int().min(6).max(28).default(10),
	bold: z.boolean().default(false),
	italic: z.boolean().default(false),
});
export type SheetHeaderRow = z.infer<typeof SheetHeaderRow>;

/**
 * §9: what a column of the sheet shows: the line's words, its note, this period's figure, the year before's; P&L by
 * location has one column per location (`location` stands for each of them) and the total.
 */
export const SheetColumnShows = z.enum(['particulars', 'note', 'thisPeriod', 'yearBefore', 'location', 'total']);
export type SheetColumnShows = z.infer<typeof SheetColumnShows>;

export const SheetColumn = z.object({
	shows: SheetColumnShows,
	/** Excel's column width (characters). */
	width: z.number().min(4).max(120),
});
export type SheetColumn = z.infer<typeof SheetColumn>;

/**
 * §9: an Excel block's settings, each block using its own: the header rows, how they merge and align; the headings'
 * row, fill and columns; the number style; the page's orientation (`auto`: landscape past four locations).
 */
export const DocumentSheet = z.object({
	rows: z.array(SheetHeaderRow).max(12).optional(),
	merge: z.enum(['data', 'none']).optional(),
	headingRow: z.number().int().min(1).max(30).optional(),
	fill: z
		.string()
		.regex(/^#[0-9a-fA-F]{6}$/)
		.optional(),
	columns: z.array(SheetColumn).max(8).optional(),
	/** `brackets`: 1,234.50 · (1,234.50) for a loss · – for zero; `minus`: -1,234.50 for a loss. */
	numbers: z.enum(['brackets', 'minus']).optional(),
	orientation: z.enum(['portrait', 'landscape', 'auto']).optional(),
});
export type DocumentSheet = z.infer<typeof DocumentSheet>;

export const DocumentBlock = z.object({
	/** Unique within its format; seeded blocks use their type, added text blocks `text-2`, `text-3`… */
	id: z.string().regex(/^[a-z][a-zA-Z0-9-]{0,39}$/),
	type: DocumentBlockType,
	hidden: z.boolean().default(false),
	/** The document's fields this block shows (columns for the table), in order. */
	fields: z.array(z.string().max(40)).max(30).default([]),
	/** A text block's heading and words; empty for every other block. */
	heading: z.string().trim().max(80).default(''),
	text: z.string().trim().max(2000).default(''),
	sizes: DocumentTableSizes.default({}),
	/**
	 * Payroll documents brief PD5 (approved 2 Dec 2026): the brand block's phone and email for this format; empty
	 * prints the shop's (Settings › Shop details), and a payroll document's email starts as accounts@ the shop's domain.
	 */
	contactPhone: z.string().trim().max(40).optional(),
	contactEmail: z.union([z.literal(''), z.string().trim().email().max(120)]).optional(),
	/**
	 * PD6 (payroll documents brief, revisions 4–6, approved 2 Dec 2026), the signature block: the computer-made line's
	 * own words (empty prints ours); the signatory, their designation and the signature's size on paper; and the
	 * saved signature it stamps, with when each one began, so a document keeps the signature it was issued with. Only
	 * the signature endpoint (a super admin) changes `signatureId` and `signatureHistory`.
	 */
	computerMadeText: z.string().trim().max(160).optional(),
	signatoryName: z.string().trim().max(80).optional(),
	signatoryTitle: z.string().trim().max(80).optional(),
	signatureSize: z.enum(['small', 'standard', 'large']).optional(),
	signatureId: z.string().max(60).nullable().optional(),
	signatureHistory: z
		.array(z.object({ id: z.string().max(60).nullable(), from: IsoDateTime }))
		.max(200)
		.optional(),
	/** §9: a statement's company header (PDF) or header rows (Excel): centred, as ours, or on the left. */
	align: z.enum(['centre', 'left']).optional(),
	/** §9: the company header's GSTIN line: every GSTIN with its State, or only the chosen location's. */
	gstinsOf: z.enum(['all', 'chosen']).optional(),
	/** §9: an Excel block's own settings. */
	sheet: DocumentSheet.optional(),
	/**
	 * §9b (9.2): the seller block's name line: as the document's location says (the company's name, or its own under
	 * the company's), or always the company's.
	 */
	nameFrom: z.enum(['location', 'company']).optional(),
});
export type DocumentBlock = z.infer<typeof DocumentBlock>;

export const DocumentFormat = z.object({
	id: Id,
	doc: DocumentKind,
	name: z.string().trim().min(1).max(60),
	about: z.string().trim().max(120).default(''),
	paper: DocumentPaper.default('a4'),
	/** §9: what it makes, set when it is made; none (every format made before) makes a PDF. */
	output: DocumentOutput.optional(),
	blocks: z.array(DocumentBlock).min(1).max(40),
	active: z.boolean().default(false),
	/** One of ours, written by the release step; it can be copied and switched off, never deleted. */
	seeded: z.boolean().default(false),
	version: z.number().int().positive().default(1),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: z.string().nullable().default(null),
});
export type DocumentFormat = z.infer<typeof DocumentFormat>;

/** What a document's builder may offer for one kind of block (F04: only that document's fields). */
export const DocumentBlockSpec = z.object({
	type: DocumentBlockType,
	/** Every field this block may show, in the order ours shows them. */
	fields: z.array(z.string()),
	/** Fields the law needs (GSTIN, HSN, the tax split, place of supply): always on. */
	lockedFields: z.array(z.string()).default([]),
	/** The block itself can't be hidden. */
	required: z.boolean().default(false),
	/** §9: the output whose formats hold this block (a statement's PDF and Excel blocks differ); none: the PDF. */
	output: DocumentOutput.optional(),
});
export type DocumentBlockSpec = z.infer<typeof DocumentBlockSpec>;

export const DocumentSpec = z.object({
	doc: DocumentKind,
	group: DocumentGroup,
	/** Numbered and kept under GST rules (Rule 46 and the rules naming each voucher). */
	gst: z.boolean(),
	/** Prints lines as a tree: a set's heading row, its pieces and free items indented (F, "How a set prints"). */
	tree: z.boolean().default(false),
	/** §9: what its formats may make; a statement makes a PDF or an Excel workbook, the rest (none said) a PDF. */
	outputs: z.array(DocumentOutput).optional(),
	blocks: z.array(DocumentBlockSpec),
	/** PD6: the computer-made line a format prints when it leaves the words empty. */
	computerMadeLine: z.string().optional(),
});
export type DocumentSpec = z.infer<typeof DocumentSpec>;

/** Settings › Document formats, one table per document (F01). */
export const DocumentFormatsView = z.object({
	groups: z.array(
		z.object({
			group: DocumentGroup,
			documents: z.array(
				z.object({
					doc: DocumentKind,
					/** "TI/26-27/000124", from Settings › Document numbers; null where the document has no series yet. */
					numberExample: z.string().nullable(),
					spec: DocumentSpec,
					formats: z.array(DocumentFormat),
				}),
			),
		}),
	),
});
export type DocumentFormatsView = z.infer<typeof DocumentFormatsView>;

/** Make new layout (F04): which document, from our format or blank, and a name. */
export const DocumentFormatCreate = z.object({
	doc: DocumentKind,
	from: z.enum(['ours', 'blank']).default('ours'),
	name: z.string().trim().min(1).max(60),
	/** §9: "Make new layout" asks PDF or Excel (none: PDF); only a statement may make Excel. */
	output: DocumentOutput.optional(),
});
export type DocumentFormatCreate = z.infer<typeof DocumentFormatCreate>;

/** Save format (F05). `version` must be the one the builder opened, so two people can't overwrite each other. */
export const DocumentFormatWrite = z.object({
	name: z.string().trim().min(1).max(60),
	about: z.string().trim().max(120).default(''),
	paper: DocumentPaper,
	blocks: z.array(DocumentBlock).min(1).max(40),
	version: z.number().int().positive(),
});
export type DocumentFormatWrite = z.infer<typeof DocumentFormatWrite>;

/** The builder's live preview: unsaved blocks and paper, drawn with the document's sample. */
export const DocumentFormatPreview = z.object({
	paper: DocumentPaper,
	blocks: z.array(DocumentBlock).min(1).max(40),
	/** PD6, revision 6: the block chosen in the builder; a chosen signature block outlines its box at its size. */
	selected: z.string().max(40).optional(),
	/** §9b (9.2): "Preview as": the location whose details fill the seller lines (none: the default stock location). */
	as: z.string().max(80).optional(),
});
export type DocumentFormatPreview = z.infer<typeof DocumentFormatPreview>;

/** Switching on (F02) says which format went off; switching off is refused (F03) with the reason. */
export const DocumentFormatSwitchResult = z.object({
	active: DocumentFormat,
	switchedOff: DocumentFormat.nullable(),
});
export type DocumentFormatSwitchResult = z.infer<typeof DocumentFormatSwitchResult>;

export const DocumentFormatProblem = z.object({
	code: z.enum([
		'unknown_block',
		'field_not_allowed',
		'locked_field_missing',
		'required_block_missing',
		'required_block_hidden',
		'duplicate_block',
		'duplicate_id',
		/** §9: a block of the other output (an Excel block in a PDF format, or the other way round). */
		'wrong_output',
		/** §9: the column headings sit on or above the header rows. */
		'heading_row_overlaps',
		/** §9: a sheet's columns must name each thing they show once, and start with the line's words. */
		'columns_invalid',
	]),
	blockId: z.string().nullable(),
	field: z.string().nullable(),
});
export type DocumentFormatProblem = z.infer<typeof DocumentFormatProblem>;

/**
 * Brief 26 N12: a document as it was issued (a salary revision letter): the format it was made on and its figures,
 * kept, so a later change of format never changes a letter already given.
 */
export const IssuedDocument = z.object({
	id: z.string(),
	employeeId: z.string(),
	kind: DocumentKind,
	/** The revision's day, for a revision letter. */
	ref: z.string(),
	issuedAt: z.string(),
	issuedBy: z.string().nullable(),
	formatName: z.string(),
	paper: DocumentPaper,
	blocks: z.array(DocumentBlock),
	data: z.record(z.string(), z.unknown()),
});
export type IssuedDocument = z.infer<typeof IssuedDocument>;

/**
 * PD6 (payroll documents brief, revisions 5–6, approved 2 Dec 2026): a signature saved for document formats, a
 * 900 × 300 PNG with clear paper in private storage. Formats point at it; it is never copied, and kept while used.
 */
export const DocumentSignature = z.object({
	id: z.string().regex(/^dsg_[a-zA-Z0-9-]{8,60}$/),
	name: z.string().trim().max(80).default(''),
	title: z.string().trim().max(80).default(''),
	savedAt: IsoDateTime,
	savedBy: z.string().max(80),
	savedByName: z.string().max(120).default(''),
});
export type DocumentSignature = z.infer<typeof DocumentSignature>;

/** "Use a saved signature" (revision 6): each signature, the formats using it, and a short-lived address to show it. */
export const DocumentSignatureView = DocumentSignature.extend({
	usedOn: z.array(z.string()),
	imageUrl: z.string(),
});
export type DocumentSignatureView = z.infer<typeof DocumentSignatureView>;

export const DocumentSignatureList = z.object({
	signatures: z.array(DocumentSignatureView),
	/** Only a super admin uploads, uses or removes a signature (PD-D7); the builder shows the buttons to them. */
	mayChange: z.boolean(),
});
export type DocumentSignatureList = z.infer<typeof DocumentSignatureList>;

/** The picker's cut (base64 PNG, 900 × 300), and whose signature it is. */
export const DocumentSignatureUpload = z.object({
	png: z.string().min(16).max(900_000),
	name: z.string().trim().max(80).default(''),
	title: z.string().trim().max(80).default(''),
});
export type DocumentSignatureUpload = z.infer<typeof DocumentSignatureUpload>;

/** Stamp a saved signature on a format's signature block, or take it off (null). */
export const DocumentSignatureUse = z.object({
	blockId: z.string().regex(/^[a-z][a-zA-Z0-9-]{0,39}$/),
	signatureId: z.string().max(60).nullable(),
});
export type DocumentSignatureUse = z.infer<typeof DocumentSignatureUse>;
