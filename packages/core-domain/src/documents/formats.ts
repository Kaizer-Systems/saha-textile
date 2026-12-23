import type {
	DocumentBlock,
	DocumentFormat,
	DocumentFormatProblem,
	DocumentKind,
	DocumentOutput,
	DocumentPaper,
	DocumentSheet,
	SheetColumnShows,
} from '@saha-textile/contracts';

import {
	DOCUMENT_SPECS,
	OLD_PARTY_FIELDS,
	PAYSLIP_TAX_ROWS,
	specOn,
	type CoreBlockSpec,
	type DocumentFieldRules,
} from './specs';

/**
 * Document formats' rules (bundle builder brief F01–F05, approved 2026-11-22): our own format for every document,
 * a blank start, the checks a saved format must pass, and "exactly one active format per document".
 */

const blockOf = (
	type: DocumentBlock['type'],
	fields: string[],
	extra: Partial<Pick<DocumentBlock, 'id' | 'heading' | 'text' | 'sizes' | 'hidden'>> = {},
): DocumentBlock => ({
	id: extra.id ?? type,
	type,
	hidden: extra.hidden ?? false,
	fields,
	heading: extra.heading ?? '',
	text: extra.text ?? '',
	sizes: extra.sizes ?? {},
});

/**
 * Locations brief §9 (9.1, approved 7 Dec 2026): what a statement's own Excel blocks are set to, so the starter
 * workbook is the approved sample: the header rows (trade name 16 bold; the owner line, the address and the GSTINs 10;
 * a blank row; the title 12 bold; the unit 10 italic) merged across the data columns and centred; the headings on row
 * 9 filled #E7F0EC; the columns 50 / 8 / 22 / 22 (P&L by location: 50, 22 for each location, 22 for the total); the
 * figures as 1,234.50 · (1,234.50) · –; portrait (P&L by location: landscape past four locations).
 */
export function starterSheet(doc: DocumentKind, type: DocumentBlock['type']): DocumentSheet | undefined {
	const byLocation = doc === 'plByLocation';
	if (type === 'sheetHeader') {
		return {
			rows: [
				{ shows: 'tradeName', size: 16, bold: true, italic: false },
				{ shows: 'owner', size: 10, bold: false, italic: false },
				{ shows: 'address', size: 10, bold: false, italic: false },
				{ shows: 'gstins', size: 10, bold: false, italic: false },
				{ shows: 'blank', size: 10, bold: false, italic: false },
				{ shows: 'title', size: 12, bold: true, italic: false },
				{ shows: 'unit', size: 10, bold: false, italic: true },
			],
			merge: 'data',
		};
	}
	if (type === 'sheetHeadings') {
		const columns: Array<{ shows: SheetColumnShows; width: number }> = byLocation
			? [
					{ shows: 'particulars', width: 50 },
					{ shows: 'location', width: 22 },
					{ shows: 'total', width: 22 },
				]
			: [
					{ shows: 'particulars', width: 50 },
					{ shows: 'note', width: 8 },
					{ shows: 'thisPeriod', width: 22 },
					{ shows: 'yearBefore', width: 22 },
				];
		return { headingRow: 9, fill: '#E7F0EC', columns };
	}
	if (type === 'sheetRows') return { numbers: 'brackets' };
	if (type === 'printSetup') return { orientation: byLocation ? 'auto' : 'portrait' };
	return undefined;
}

/** A block as ours starts it: its fields, a centred statement header showing every GSTIN, a sheet's settings. */
function startBlock(doc: DocumentKind, item: CoreBlockSpec, fields: string[]): DocumentBlock {
	const made = blockOf(item.type, fields);
	const sheet = starterSheet(doc, item.type);
	if (sheet) made.sheet = sheet;
	if (item.type === 'companyHeader') {
		made.align = 'centre';
		made.gstinsOf = 'all';
	}
	if (item.type === 'sheetHeader') made.align = 'centre';
	return made;
}

/** §9: the blocks a format making this output may hold (a PDF format the PDF blocks, an Excel one the sheet's). */
const specBlocksFor = (doc: DocumentKind, output: DocumentOutput, rules: DocumentFieldRules | null): CoreBlockSpec[] =>
	specOn(doc, rules).blocks.filter((item) => item.output === output);

/** Words our tax invoice prints under its lines (F05): the returns note and how sets are billed. */
const INVOICE_TEXTS: DocumentBlock[] = [
	blockOf('text', [], {
		id: 'text-returns',
		heading: 'Notes: returns',
		text: 'Unused items with their tags can be returned within 7 days of delivery. A piece of a set is refunded at its share of the set price.',
	}),
	blockOf('text', [], {
		id: 'text-sets',
		heading: 'How sets are billed',
		text: 'A set is a heading, not a sale of its own: each piece is billed with its own HSN, rate and its share of the set price. The shares add up to the set price.',
	}),
];

/**
 * Our revision letter's words (payroll documents brief PD3, approved 2 Dec 2026): the greeting and the sentence
 * before the table, and the closing above the signature; `{name}` and `{date}` fill in with the person and the date.
 */
export const LETTER_WORDS: DocumentBlock = blockOf('letter', [], {
	text: 'Dear {name},\n\nWe are pleased to revise your salary as below, with effect from {date}. All other terms of your employment stay the same.',
	heading: 'With best wishes,',
});

/**
 * Our format's blocks for a document: every block in order with the fields ours shows (F01: "Ours, made for this
 * shop"); the seller lines the document-line rules lock or tick on the rules' day are among them (owner lock).
 */
export function ourBlocks(
	doc: DocumentKind,
	output: DocumentOutput = 'pdf',
	rules: DocumentFieldRules | null = null,
): DocumentBlock[] {
	const spec = DOCUMENT_SPECS[doc];
	const out: DocumentBlock[] = [];
	for (const item of specBlocksFor(doc, output, rules)) {
		if (item.type === 'text') {
			if (doc === 'taxInvoice') out.push(...INVOICE_TEXTS);
			continue;
		}
		if (item.type === 'letter') {
			out.push({ ...LETTER_WORDS });
			continue;
		}
		const sizes = item.type === 'table' && spec.tree ? { heading: 11, piece: 10, free: 10 } : {};
		const made = { ...startBlock(doc, item, [...(item.ours ?? item.fields)]), sizes };
		out.push(item.hiddenInOurs ? { ...made, hidden: true } : made);
	}
	return out;
}

/**
 * Release step 0020 (payroll documents brief, revisions 4–6, approved 2 Dec 2026): a format saved before gains what
 * ours now has and keeps everything it chose: the heading's phone and email (it printed both), the payslip's tax rows,
 * the computer-made line's tick (it printed the footer's sentence), the letter's own words and the return note's
 * signature block. Null when the format already has them all.
 */
export function upgradeFormatBlocks(doc: DocumentKind, blocks: readonly DocumentBlock[]): DocumentBlock[] | null {
	const taxRows: readonly string[] = PAYSLIP_TAX_ROWS;
	let changed = false;
	const out = blocks.map((item) => {
		let fields = item.fields;
		if (item.type === 'brand' && !fields.includes('phone') && !fields.includes('email'))
			fields = [...fields, 'phone', 'email'];
		if (item.type === 'taxWorking' && doc === 'payslip' && !fields.some((field) => taxRows.includes(field)))
			fields = [...fields, ...taxRows];
		if (item.type === 'signature' && !fields.includes('computerMade')) fields = [...fields, 'computerMade'];
		if (fields === item.fields) return item;
		changed = true;
		return { ...item, fields };
	});
	if (doc === 'revisionLetter' && !out.some((item) => item.type === 'letter')) {
		out.splice(out.findIndex((item) => item.type === 'facts') + 1, 0, { ...LETTER_WORDS });
		changed = true;
	}
	if (doc === 'returnNote' && !out.some((item) => item.type === 'signature')) {
		const footer = out.findIndex((item) => item.type === 'footer');
		out.splice(footer < 0 ? out.length : footer, 0, blockOf('signature', ['computerMade']));
		changed = true;
	}
	return changed ? out : null;
}

/**
 * Locations brief §9b (9.2, approved 7 Dec 2026): a format saved before has one party tick on its seller block
 * ("seller", "buying shop", "payer" or "shop"), which printed the company's name, address and GSTIN. It becomes the
 * seller lines ours ticks (the logo, phone and email stay as they were chosen). Null when the block has no old tick.
 */
export function upgradeSellerLines(
	doc: DocumentKind,
	blocks: readonly DocumentBlock[],
	rules: DocumentFieldRules | null = null,
): DocumentBlock[] | null {
	const spec = specOn(doc, rules).blocks.find((item) => item.type === 'brand');
	const ourFields = ourBlocks(doc, 'pdf', rules).find((item) => item.type === 'brand')?.fields;
	if (!spec || !ourFields) return null;
	let changed = false;
	const out = blocks.map((item) => {
		if (item.type !== 'brand' || !item.fields.some((field) => OLD_PARTY_FIELDS.includes(field))) return item;
		changed = true;
		const kept = new Set(item.fields.filter((field) => field === 'logo' || field === 'phone' || field === 'email'));
		const ours = ourFields.filter((field) => field !== 'logo' && field !== 'phone' && field !== 'email');
		const chosen = new Set([...kept, ...ours, ...spec.lockedFields]);
		return { ...item, fields: spec.fields.filter((field) => chosen.has(field)) };
	});
	return changed ? out : null;
}

/**
 * Owner lock (12 Dec 2026): the blocks a document prints with on its own date. A seller line the document-line rules
 * lock that day prints even when the format was saved before the rule (in the block's own order); every other line
 * prints as the format ticks it.
 */
export function printedBlocks(
	doc: DocumentKind,
	blocks: readonly DocumentBlock[],
	rules: DocumentFieldRules,
): readonly DocumentBlock[] {
	const spec = specOn(doc, rules).blocks.find((item) => item.seller === 'gst');
	const locked = spec?.lockedFields ?? [];
	if (!spec || !blocks.some((item) => item.type === 'brand' && locked.some((field) => !item.fields.includes(field))))
		return blocks;
	return blocks.map((item) => {
		if (item.type !== 'brand') return item;
		const shown = new Set([...item.fields, ...locked]);
		return { ...item, fields: spec.fields.filter((field) => shown.has(field)) };
	});
}

/** A blank start (F04 "Blank"): only the blocks the document can't do without, with the fields the law needs. */
export function blankBlocks(
	doc: DocumentKind,
	output: DocumentOutput = 'pdf',
	rules: DocumentFieldRules | null = null,
): DocumentBlock[] {
	return specBlocksFor(doc, output, rules)
		.filter((item) => item.required)
		.map((item) =>
			startBlock(doc, item, item.lockedFields.length ? [...item.lockedFields] : [...(item.ours ?? item.fields)]),
		);
}

/** The next free id for an added text block: `text-2`, `text-3`… */
export function nextTextBlockId(blocks: readonly DocumentBlock[]): string {
	const taken = new Set(blocks.map((item) => item.id));
	for (let n = 2; ; n += 1) if (!taken.has(`text-${n}`)) return `text-${n}`;
}

/**
 * What stops a format from being saved: a block or field its document doesn't have, a field the law needs left
 * off, a block the document needs missing or hidden, a block twice (only text blocks may repeat), an id twice.
 */
export function checkFormatBlocks(
	doc: DocumentKind,
	blocks: readonly DocumentBlock[],
	output: DocumentOutput = 'pdf',
	rules: DocumentFieldRules | null = null,
): DocumentFormatProblem[] {
	const spec = specOn(doc, rules);
	const problems: DocumentFormatProblem[] = [];
	const problem = (code: DocumentFormatProblem['code'], blockId: string | null, field: string | null = null) =>
		problems.push({ code, blockId, field });
	const ids = new Set<string>();
	const types = new Set<string>();
	for (const item of blocks) {
		if (ids.has(item.id)) problem('duplicate_id', item.id);
		ids.add(item.id);
		const allowed = spec.blocks.find((row) => row.type === item.type);
		if (!allowed) {
			problem('unknown_block', item.id);
			continue;
		}
		if (allowed.output !== output) {
			problem('wrong_output', item.id);
			continue;
		}
		if (item.type !== 'text') {
			if (types.has(item.type)) problem('duplicate_block', item.id);
			types.add(item.type);
		}
		for (const field of item.fields) {
			if (!allowed.fields.includes(field)) problem('field_not_allowed', item.id, field);
		}
		for (const field of allowed.lockedFields) {
			if (!item.fields.includes(field)) problem('locked_field_missing', item.id, field);
		}
		if (allowed.required && item.hidden) problem('required_block_hidden', item.id);
	}
	for (const item of specBlocksFor(doc, output, rules).filter((row) => row.required)) {
		if (!blocks.some((row) => row.type === item.type)) problem('required_block_missing', null, item.type);
	}
	if (output === 'xlsx') problems.push(...checkSheet(doc, blocks));
	return problems;
}

/** §9: the columns each statement's sheet may show. */
const SHEET_COLUMNS: Record<'statement' | 'byLocation', readonly SheetColumnShows[]> = {
	statement: ['particulars', 'note', 'thisPeriod', 'yearBefore'],
	byLocation: ['particulars', 'location', 'total'],
};

/**
 * §9: a workbook's own checks. The column headings sit below the header rows; the columns start with the line's words,
 * name each thing once, and only what this statement has.
 */
function checkSheet(doc: DocumentKind, blocks: readonly DocumentBlock[]): DocumentFormatProblem[] {
	const problems: DocumentFormatProblem[] = [];
	const header = blocks.find((item) => item.type === 'sheetHeader');
	const headings = blocks.find((item) => item.type === 'sheetHeadings');
	const rows = header?.sheet?.rows?.length ?? 0;
	if (headings && (headings.sheet?.headingRow ?? rows + 2) <= rows)
		problems.push({ code: 'heading_row_overlaps', blockId: headings.id, field: null });
	const columns = headings?.sheet?.columns ?? [];
	const offered = SHEET_COLUMNS[doc === 'plByLocation' ? 'byLocation' : 'statement'];
	const shows = columns.map((column) => column.shows);
	if (
		headings &&
		(shows[0] !== 'particulars' ||
			new Set(shows).size !== shows.length ||
			shows.some((item) => !offered.includes(item)))
	)
		problems.push({ code: 'columns_invalid', blockId: headings.id, field: null });
	return problems;
}

/** Switching a format on (F02): it becomes the document's active format and the one that was active goes off. */
export function switchOnPlan(
	formats: readonly DocumentFormat[],
	id: string,
): { on: DocumentFormat; off: DocumentFormat | null } | null {
	const on = formats.find((row) => row.id === id);
	if (!on) return null;
	// §9: a statement's PDF and Excel formats are on at the same time; switching one on replaces its own kind only.
	const off =
		formats.find(
			(row) =>
				row.doc === on.doc && (row.output ?? 'pdf') === (on.output ?? 'pdf') && row.active && row.id !== id,
		) ?? null;
	return { on, off };
}

/**
 * Switching the active format off is always refused (F03): a document needs one active format. With only one format
 * the shop must make another layout first; with others it switches one of them on instead.
 */
export function switchOffRefusal(formats: readonly DocumentFormat[], id: string): 'only_format' | 'switch_another' {
	const format = formats.find((row) => row.id === id);
	const siblings = formats.filter(
		(row) => row.doc === format?.doc && (row.output ?? 'pdf') === (format?.output ?? 'pdf'),
	);
	return siblings.length <= 1 ? 'only_format' : 'switch_another';
}

/**
 * Brief 26 N12 (approved 2026-11-27): documents that may keep more than one format of the same output switched on at
 * once. None does; every document keeps exactly one active format per output (§9: a statement one PDF and one Excel).
 */
export const MULTI_ACTIVE_DOCS: readonly DocumentKind[] = [];

/** N12: why a format can't be deleted: it is the one in use, or the last one the document has; null when it can. */
export function deleteRefusal(
	formats: readonly DocumentFormat[],
	id: string,
): 'active' | 'only_format' | 'seeded' | null {
	const format = formats.find((row) => row.id === id);
	if (!format) return null;
	// Ours, written by the release step: copied and switched off, never deleted (it would only come back).
	if (format.seeded) return 'seeded';
	if (format.active && !MULTI_ACTIVE_DOCS.includes(format.doc)) return 'active';
	return formats.filter((row) => row.doc === format.doc && (row.output ?? 'pdf') === (format.output ?? 'pdf'))
		.length <= 1
		? 'only_format'
		: null;
}

type SeedKey = 'standard' | 'compact' | 'counter' | 'excel';

/** Seeded formats have fixed ids, so every environment's release step writes the same records. */
export const seededFormatId = (doc: DocumentKind, key: SeedKey): string => `dfm_${doc}_${key}`;

const PAPER_ABOUT: Record<SeedKey, { name: string; about: string; paper: DocumentPaper; output: DocumentOutput }> = {
	standard: { name: 'Saha Textile standard', about: 'Ours, made for this shop', paper: 'a4', output: 'pdf' },
	compact: { name: 'Compact', about: 'Copy of the standard, smaller', paper: 'a5', output: 'pdf' },
	counter: { name: 'Counter receipt', about: 'For a shop counter printer', paper: 'roll80', output: 'pdf' },
	// §9: a statement's starter workbook, the approved sample.
	excel: { name: 'Saha Textile standard', about: 'Ours, made for this shop', paper: 'a4', output: 'xlsx' },
};

/**
 * Our formats (F01): "Saha Textile standard" for every document, switched on; the tax invoice also has "Compact"
 * (A5) and "Counter receipt" (80 mm roll), and the payslip "Compact" (A5), switched off, to choose between. The seller
 * lines follow the document-line rules on the rules' day (owner lock, 12 Dec 2026).
 */
export function seedDocumentFormats(rules: DocumentFieldRules | null = null): DocumentFormat[] {
	const out: DocumentFormat[] = [];
	const make = (doc: DocumentKind, key: SeedKey, blocks: DocumentBlock[]) =>
		out.push({
			id: seededFormatId(doc, key),
			doc,
			...PAPER_ABOUT[key],
			blocks,
			active: key === 'standard' || key === 'excel',
			seeded: true,
			version: 1,
			updatedAt: null,
			updatedBy: null,
		});
	for (const doc of Object.keys(DOCUMENT_SPECS) as DocumentKind[]) {
		make(doc, 'standard', ourBlocks(doc, 'pdf', rules));
		// §9: a statement's Excel format, on beside its PDF.
		if (DOCUMENT_SPECS[doc].outputs?.includes('xlsx')) make(doc, 'excel', ourBlocks(doc, 'xlsx', rules));
	}
	make(
		'taxInvoice',
		'compact',
		ourBlocks('taxInvoice', 'pdf', rules).map((item) =>
			item.type === 'table' ? { ...item, sizes: { heading: 10, piece: 9, free: 9 } } : item,
		),
	);
	// Brief 25 PS1: a payslip on A5 as well, without the employer's share and the tax working, switched off.
	make(
		'payslip',
		'compact',
		ourBlocks('payslip', 'pdf', rules).map((item) =>
			item.type === 'employerShare' || item.type === 'taxWorking' ? { ...item, hidden: true } : item,
		),
	);
	// A counter roll is narrow: the lines keep only what the law needs, the notes and e-documents stay off.
	const counterHidden = new Set(['einvoice', 'eway', 'hsnSummary', 'words', 'text']);
	make(
		'taxInvoice',
		'counter',
		ourBlocks('taxInvoice', 'pdf', rules).map((item) => {
			if (item.type === 'table') {
				return { ...item, fields: ['item', 'hsn', 'qty', 'taxable', 'gstRate', 'tax', 'amount'], sizes: {} };
			}
			if (item.type === 'parties') return { ...item, fields: ['billTo', 'buyerGstin'] };
			return counterHidden.has(item.type) ? { ...item, hidden: true } : item;
		}),
	);
	return out;
}
