import type { DocumentBlock, DocumentPaper } from '@saha-textile/contracts';
import {
	DOCUMENT_SPECS,
	PAYSLIP_TAX_ROWS,
	SIGNATORY_FIELDS,
	SIGNATURE_SIZES_MM,
	computerMadeDefault,
	cutBetweenRows,
	cutInside,
	onItsOwnPage,
	pageHeadRule,
	pageNumberRule,
} from '@saha-textile/core-domain';

import { escapeHtml } from '../purchasing/purchase-order-document';
import type { DocumentData, DocumentRow, PayTableBlock } from './document-data';
import { DOCUMENT_FONT } from './document-fonts';
import { issuerLines, SELLER_LINES } from './document-issuers';

/**
 * A format + a document's data → one HTML page (bundle builder brief F, approved 2026-11-22). Blocks print in the
 * format's order; a hidden block prints nothing; a block shows only the fields the format chose. The same HTML feeds
 * the builder's live preview and, through the Chromium adapter, the PDF. Every value is escaped; scripts never run.
 */

/** Printed names of facts, parties, payment and note fields (documents print in English). */
export const FIELD_LABELS: Record<string, string> = {
	invoiceNo: 'Invoice no.',
	invoiceDate: 'Invoice date',
	orderNo: 'Order',
	orderDate: 'Order date',
	salesman: 'Salesman',
	placeOfSupply: 'Place of supply',
	reverseCharge: 'Reverse charge',
	noteNo: 'Note no.',
	noteDate: 'Note date',
	originalInvoiceNo: 'Against invoice',
	originalInvoiceDate: 'Invoice date',
	// Order to Invoice brief, picture 24: the tax invoice a supplementary invoice adds to, with its date.
	forTaxInvoice: 'For tax invoice',
	receiptNo: 'Receipt no.',
	voucherNo: 'Voucher no.',
	date: 'Date',
	challanNo: 'Challan no.',
	purpose: 'Purpose',
	transport: 'Transport',
	parcelNo: 'Parcel',
	takeFrom: 'Take from',
	pieces: 'Pieces',
	courier: 'Courier',
	awb: 'AWB',
	returnNo: 'Return no.',
	poNo: 'Purchase order',
	expectedBy: 'Needed by',
	entryNo: 'Entry no.',
	billNo: 'Supplier bill',
	billDate: 'Bill date',
	receivedOn: 'Received on',
	selfInvoiceNo: 'Self-invoice no.',
	against: 'Against',
	adjustmentNo: 'Adjustment no.',
	countNo: 'Count no.',
	area: 'Area',
	openingNo: 'Opening no.',
	irn: 'IRN',
	ackNo: 'Ack no.',
	ackDate: 'Ack date',
	ewayBill: 'E-way bill',
	copyLabel: 'Copy',
	payment: 'Payment',
	refundTo: 'Refund to',
	amount: 'Amount',
	method: 'Paid by',
	reference: 'Reference',
	taxOnAdvance: 'Tax on this advance',
	taxReversed: 'Tax reversed',
	rcmTax: 'Reverse-charge tax',
	billAmount: 'Bill amount',
	tdsDeducted: 'TDS deducted',
	refund: 'Refund',
	reason: 'Reason',
	noteToSupplier: 'Note to the supplier',
	rcmNote: 'Reverse charge',
	// Date rules, QG: a commercial note's statement that it reduces no GST.
	gstNote: 'GST',
	narration: 'Narration',
	// Brief 25 PS2: a payslip's facts and its attendance strip.
	employeeName: 'Employee',
	employeeCode: 'Code',
	designation: 'Designation',
	department: 'Department',
	location: 'Location',
	joinedOn: 'Joined',
	pan: 'PAN',
	uan: 'UAN',
	esiNumber: 'ESI number',
	paidTo: 'Paid to',
	taxRegime: 'Tax regime',
	// Revision 6, C6: Form 16 Part B.
	financialYear: 'Financial year',
	employeePan: 'Employee’s PAN',
	employerPan: 'Employer’s PAN',
	employerTan: 'Employer’s TAN',
	partANote: 'Part A',
	stateRules: 'State rules',
	dateOfBirth: 'Date of birth',
	leftOn: 'Left on',
	daysInMonth: 'Days in month',
	paidDays: 'Paid days',
	lossOfPay: 'Loss of pay',
	// A sales commission statement: the shop's commission rule set the person sells under.
	commissionRuleSet: 'Commission rule set',
};

/** A payslip table's headings: the first column carries the block's own title. */
const PAY_TITLES: Record<PayTableBlock, string> = {
	earnings: 'Earnings',
	deductions: 'Deductions',
	employerShare: 'Paid by the employer (not part of take-home)',
	taxWorking: 'Income tax for the year',
	leaveBalance: 'Leave',
	revision: 'Your salary a month',
};
const PAY_COLUMNS: Record<string, string> = {
	monthlyRate: 'Monthly rate',
	thisMonth: 'This month',
	yearToDate: 'Year to date',
	value: '',
	taken: 'This month',
	before: 'Now',
	after: 'From the date above',
	change: 'Change',
};
const PAY_FIRST = new Set(['head', 'label', 'kind']);

/** Column headings of the lines table. `tax` takes the document's own heading (CGST + SGST or IGST). */
export const COLUMN_LABELS: Record<string, string> = {
	index: '#',
	item: 'Item',
	hsn: 'HSN',
	qty: 'Qty',
	rate: 'Rate',
	discount: 'Discount',
	taxable: 'Taxable value',
	gstRate: 'GST',
	tax: 'Tax',
	amount: 'Amount',
	value: 'Value',
	check: '✓',
	good: 'Good',
	cantGo: 'Can’t go',
	wrong: 'If it can’t go: what is wrong',
	cameWith: 'Came with',
	condition: 'Condition',
	supplierCode: 'Your code',
	ordered: 'Ordered',
	received: 'Received',
	before: 'Before',
	change: 'Change',
	after: 'After',
	expected: 'Expected',
	counted: 'Counted',
	difference: 'Difference',
	cost: 'Cost',
	account: 'Account',
	debit: 'Debit',
	credit: 'Credit',
	// A sales commission statement's lines.
	saleDate: 'Sale',
	bill: 'Bill',
	commissionItem: 'Item',
	commissionRule: 'Rule',
	payDate: 'Pay date',
	payrollMonth: 'Payroll',
	standing: 'Status',
};

/** Signature lines' captions. */
const SIGNATURE_LABELS: Record<string, string> = {
	signature: 'Authorised signatory',
	signatory: 'Authorised signatory',
	packedBy: 'Packed by',
	checkedPackedBy: 'Checked and packed by',
	receivedBy: 'Received by',
	approvedBy: 'Approved by',
	countedBy: 'Counted by',
	checkedBy: 'Checked by',
	preparedBy: 'Prepared by',
};

/** Numeric columns line up on the right. */
const NUMERIC = new Set([
	'qty',
	'rate',
	'discount',
	'taxable',
	'gstRate',
	'tax',
	'amount',
	'value',
	'ordered',
	'received',
	'before',
	'change',
	'after',
	'expected',
	'counted',
	'difference',
	'cost',
	'debit',
	'credit',
]);

export interface RenderBrand {
	/** The logo as the HTML will load it: an asset path for the PDF, a data: address for the live preview. */
	logoSrc: string | null;
	themeColor: string | null;
	/** `@font-face` rules for the PDF (the preview uses the system's sans). */
	fontFaces: string;
	/** PD6: the signature this document is stamped with, as a data: address; none prints a blank line to sign. */
	signatureSrc?: string | null;
}

const PAGE: Record<DocumentPaper, { size: string; margin: string; base: string }> = {
	a4: { size: 'A4', margin: '14mm 12mm 16mm', base: '9.5pt' },
	a5: { size: 'A5', margin: '10mm 9mm 12mm', base: '8pt' },
	roll80: { size: '80mm 297mm', margin: '4mm 4mm 6mm', base: '7.5pt' },
};

/** The page foot left for the e-invoice band (signed QR about 31 mm square, its facts and the page number). */
const BAND_MARGIN_MM = 47;

/**
 * The e-invoice band (accounts brief addendum 2, EI8; AE4): the IRP's signed QR, the IRN, the acknowledgement and
 * the e-way bill, repeated at the foot of every page — only when the document has an IRN, its format keeps the
 * e-invoice block and the signed QR prints in it. Chromium's footer template: inline styles only, its own font size.
 * Audit V-08 (review P8): the band says the invoice is signed by the IRP, which only the signed QR shows (rule 48(4)),
 * so an IRN typed by hand without the signed file prints no band; the QR still to come is a to-do for us on the
 * admin's e-invoice card ("QR pending"), never on the copy the buyer gets.
 */
export function eInvoiceBand(format: { blocks: readonly DocumentBlock[] }, data: DocumentData): string | null {
	const block = format.blocks.find((b) => b.type === 'einvoice' && !b.hidden);
	const irn = data.values['irn'];
	if (!block || !irn || !has(block, 'signedQr') || !data.qrSvg) return null;
	const footer = format.blocks.find((b) => b.type === 'footer' && !b.hidden);
	const pageNumber = footer && has(footer, 'pageNumber');
	const qr = data.qrSvg.replace('<svg ', '<svg style="width:31mm;height:31mm;display:block" ');
	const fact = (label: string, value: string | undefined) =>
		value ? `<div><span style="color:#7b8794">${e(label)}</span><br><b>${e(value)}</b></div>` : '';
	return `<div style="width:100%;margin:0 12mm;font-family:Arial,sans-serif;font-size:7.4pt;color:#1f2933;-webkit-print-color-adjust:exact">
<div style="display:flex;gap:4mm;align-items:stretch;border:1px solid #cbd2d9;border-radius:3px;padding:2mm;background:#f7fbf9">${qr}
<div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:1.4mm">
<div style="font-weight:700;color:#0e7c66;letter-spacing:.04em">E-INVOICE · SIGNED BY THE IRP</div>
<div><span style="color:#7b8794">IRN</span><br><b style="font-family:monospace;font-size:7.2pt;word-break:break-all">${e(irn)}</b></div>
<div style="display:flex;gap:8mm">${fact(fieldLabel('ackNo'), data.values['ackNo'])}${fact(fieldLabel('ackDate'), data.values['ackDate'])}${fact(fieldLabel('ewayBill'), data.values['ewayBill'])}</div>
</div></div>${pageNumber ? '<div style="text-align:right;color:#777;font-size:7pt;margin-top:1.5mm">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>' : ''}</div>`;
}

const e = escapeHtml;
const has = (block: DocumentBlock, field: string) => block.fields.includes(field);
/** A field's printed name; a field the labels don't know prints as its own key. */
const fieldLabel = (field: string): string => FIELD_LABELS[field] ?? field;

/**
 * PD5 (payroll documents brief, approved 2 Dec 2026): the heading's phone and email as the format ticks them, each the
 * format's own or the shop's; a payroll document's email starts as accounts@ the shop's domain, for staff, not customers.
 */
function contactLine(block: DocumentBlock, data: DocumentData): string {
	const shopEmail = data.seller.email ?? '';
	const payroll = DOCUMENT_SPECS[data.doc].group === 'payroll';
	const staff = payroll && shopEmail.includes('@');
	// §9b: a document's phone and email are its location's (else the company's), never a fixed text in the format;
	// only a payroll document keeps the format's own (PD5: accounts@ for staff).
	const own = payroll || !data.seller.issuer;
	const phone = has(block, 'phone') ? (own && block.contactPhone) || data.seller.phone || '' : '';
	const email = has(block, 'email')
		? (own && block.contactEmail) || (staff ? `accounts@${shopEmail.split('@')[1]}` : shopEmail)
		: '';
	const line = [phone, email].filter(Boolean).join(' · ');
	return line ? `<div>${e(line)}</div>` : '';
}

function brandBlock(block: DocumentBlock, data: DocumentData, brand: RenderBrand, title: DocumentBlock | null): string {
	const logo =
		has(block, 'logo') && brand.logoSrc
			? `<img class="dz-logo" src="${e(brand.logoSrc)}" alt="${e(data.seller.name)}">`
			: '';
	const contact = contactLine(block, data);
	// §9b: the seller lines, each from the document's own location, its GST registration or the company.
	const issuer = data.seller.issuer;
	const own =
		issuer &&
		block.fields.some((f) => (SELLER_LINES as readonly string[]).includes(f) && f !== 'phone' && f !== 'email')
			? issuerLines(block, issuer)
			: null;
	const party = own
		? `<div class="dz-seller">${own.bold ? `<b>${e(own.bold)}</b>` : ''}${own.lines.map((line) => `<div>${e(line)}</div>`).join('')}${contact}</div>`
		: block.fields.some((f) => f !== 'logo' && f !== 'phone' && f !== 'email')
			? `<div class="dz-seller"><b>${e(data.seller.name)}</b>${data.seller.lines.map((line) => `<div>${e(line)}</div>`).join('')}${contact}</div>`
			: contact
				? `<div class="dz-seller">${contact}</div>`
				: '';
	const right = title ? titleBlock(title, data) : '';
	return `<header class="dz-head"><div class="dz-head-left">${logo}${party}</div>${right}</header>`;
}

function titleBlock(block: DocumentBlock, data: DocumentData): string {
	const copy =
		has(block, 'copyLabel') && data.values['copyLabel']
			? `<div class="dz-copy">${e(data.values['copyLabel'])}</div>`
			: '';
	// PD3: a letter prints when its new pay starts, and its own date only when the format ticks it.
	const effective =
		has(block, 'effectiveFrom') && data.values['effectiveFrom']
			? `With effect from ${data.values['effectiveFrom']}`
			: data.number;
	const date = data.doc === 'revisionLetter' && !has(block, 'letterDate') ? '' : data.date;
	return `<div class="dz-title"><h1>${e(data.title)}</h1>${copy}<div class="dz-number">${e(effective)}</div><div class="dz-date">${e(date)}</div></div>`;
}

function factsGrid(fields: readonly string[], data: DocumentData, cls = 'dz-facts'): string {
	const cells = fields
		.filter((field) => data.values[field])
		.map(
			(field) => `<div class="dz-fact"><span>${e(fieldLabel(field))}</span><b>${e(data.values[field])}</b></div>`,
		)
		.join('');
	return cells ? `<section class="${cls}">${cells}</section>` : '';
}

function partiesBlock(block: DocumentBlock, data: DocumentData): string {
	const boxes = block.fields
		.map((field) => data.parties[field])
		.filter((box): box is { heading: string; lines: string[] } => Boolean(box))
		.map(
			(box) =>
				`<div class="dz-box"><span class="dz-label">${e(box.heading)}</span>${box.lines.map((line, at) => (at === 0 ? `<b>${e(line)}</b>` : `<div>${e(line)}</div>`)).join('')}</div>`,
		)
		.join('');
	return boxes ? `<section class="dz-parties">${boxes}</section>` : '';
}

function rowHtml(row: DocumentRow, columns: readonly string[], block: DocumentBlock): string {
	const sizes = block.sizes ?? {};
	const size =
		row.kind === 'set' ? sizes.heading : row.kind === 'free' ? sizes.free : row.depth > 0 ? sizes.piece : undefined;
	const style = size ? ` style="font-size:${size}pt"` : '';
	const tag =
		row.kind === 'set'
			? '<i class="dz-tag dz-tag-set">SET</i>'
			: row.kind === 'free'
				? '<i class="dz-tag dz-tag-free">FREE</i>'
				: row.kind === 'extra'
					? '<i class="dz-tag dz-tag-extra">EXTRA</i>'
					: '';
	const cells = columns
		.map((column) => {
			if (column === 'item') {
				const elbow = row.depth > 0 ? '<span class="dz-elbow">└</span>' : '';
				const sku = row.sku
					? `<div class="dz-sub">${e(row.sku)}${row.sub ? ` · ${e(row.sub)}` : ''}</div>`
					: row.sub
						? `<div class="dz-sub">${e(row.sub)}</div>`
						: '';
				return `<td class="dz-item dz-depth-${row.depth}">${elbow}<span>${e(row.cells['item'] ?? '')}${tag}${sku}</span></td>`;
			}
			if (column === 'check') return '<td class="dz-check"><span class="dz-tick"></span></td>';
			// The stock-out note's boxes: empty to tick by hand, ticked once the piece was marked on screen.
			if (column === 'good' || column === 'cantGo')
				return `<td class="dz-check"><span class="dz-tick">${row.cells[column] ? '✓' : ''}</span></td>`;
			// "What is wrong": a line to write on, or what the screen recorded.
			if (column === 'wrong' && !row.cells[column]) return '<td><div class="dz-write"></div></td>';
			// A set's heading row carries no amount or tax (owner, brief F): only its name and number.
			if (row.kind === 'set' && column !== 'index') return '<td></td>';
			const value = e(row.cells[column] ?? '');
			const struck = column === 'rate' && row.struck ? `<div class="dz-struck">${e(row.struck)}</div>` : '';
			return `<td class="${NUMERIC.has(column) ? 'dz-num' : ''}">${value}${struck}</td>`;
		})
		.join('');
	return `<tr class="dz-row dz-${row.kind}"${style}>${cells}</tr>`;
}

function tableBlock(block: DocumentBlock, data: DocumentData): string {
	const columns = block.fields.filter((column) => !data.hideColumns?.includes(column));
	if (!columns.length || !data.rows?.length) return '';
	const head = columns
		.map((column) => {
			const label =
				column === 'tax' ? (data.taxHeading ?? COLUMN_LABELS['tax']) : (COLUMN_LABELS[column] ?? column);
			return `<th class="${NUMERIC.has(column) ? 'dz-num' : ''}">${e(label)}</th>`;
		})
		.join('');
	return cutBetweenRows(
		`<table class="dz-table"><thead><tr>${head}</tr></thead><tbody>`,
		data.rows.map((row) => rowHtml(row, columns, block)),
		'</tbody></table>',
	);
}

function hsnBlock(data: DocumentData): string {
	if (!data.hsnSummary?.length) return '';
	const rows = data.hsnSummary
		.map(
			(row) =>
				`<tr><td>${e(row.hsn)}</td><td class="dz-num">${e(row.taxable)}</td><td class="dz-num">${e(row.rate)}</td><td class="dz-num">${e(row.tax)}</td></tr>`,
		)
		.join('');
	return `<table class="dz-hsn"><thead><tr><th>HSN</th><th class="dz-num">Taxable</th><th class="dz-num">Rate</th><th class="dz-num">${e(data.taxHeading ?? 'Tax')}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function totalsBlock(block: DocumentBlock, data: DocumentData): string {
	// The sums, then the round off, then the total itself, which closes the box.
	const sums = has(block, 'totals') ? (data.totals?.['totals'] ?? []) : [];
	const roundOff = has(block, 'roundOff') ? (data.totals?.['roundOff'] ?? []) : [];
	const rows = sums.length ? [...sums.slice(0, -1), ...roundOff, sums[sums.length - 1]!] : roundOff;
	if (!rows.length) return '';
	const last = rows.length - 1;
	return `<section class="dz-totals">${rows.map((row, at) => `<div class="${at === last ? 'dz-total' : ''}"><span>${e(row.label)}</span><b>${e(row.value)}</b></div>`).join('')}</section>`;
}

function labelledBox(heading: string, body: string): string {
	return `<section class="dz-box dz-note"><span class="dz-label">${e(heading)}</span><div>${body}</div></section>`;
}

/**
 * The declaration and the signature lines (PD6, payroll documents brief revisions 5–6, approved 2 Dec 2026). A format
 * signed by an authorised signatory stamps its signature image on that line at its size on paper (or leaves the line
 * blank to sign by hand) with the signatory's name and designation under it; one that isn't prints the computer-made
 * line, in the format's words, when ticked. Lines a person signs by hand never take an image (PD-D8).
 */
function signatureBlock(
	block: DocumentBlock,
	data: DocumentData,
	brand: RenderBrand,
	{ paper, closing }: { paper: DocumentPaper; closing: string },
	outlined = false,
): string {
	const signed = block.fields.some((field) => SIGNATORY_FIELDS.includes(field));
	const declaration =
		has(block, 'declaration') && data.signatures?.['declaration']
			? `<p class="dz-declaration">${e(data.signatures['declaration'])}</p>`
			: '';
	const computerMade =
		!signed && has(block, 'computerMade')
			? `<p class="dz-declaration">${e(block.computerMadeText || computerMadeDefault(data.doc))}</p>`
			: '';
	const [width, height] = SIGNATURE_SIZES_MM[block.signatureSize ?? 'standard'];
	const scale = paper === 'roll80' ? 0.8 : 1;
	const lines = block.fields
		.filter((field) => field !== 'declaration' && field !== 'computerMade')
		.map((field) => {
			if (!SIGNATORY_FIELDS.includes(field)) {
				const who = data.signatures?.[field] ?? '';
				return `<div class="dz-sign"><b>${e(who)}</b><div class="dz-sign-line"></div><span>${e(SIGNATURE_LABELS[field] ?? field)}</span></div>`;
			}
			const top = field === 'signature' ? `<b>For ${e(data.seller.name)}</b>` : '';
			const size = `width:${(width * scale).toFixed(1)}mm;height:${(height * scale).toFixed(1)}mm`;
			const stamp = brand.signatureSrc
				? `<img class="dz-sig-img" src="${e(brand.signatureSrc)}" alt="Signature" style="${size}">`
				: `<div class="dz-sig-space" style="${size}">${outlined ? 'Signature goes here' : ''}</div>`;
			// Revision 6: the builder outlines the chosen block's box at the size it prints, its size beside it.
			const image = outlined
				? `<div class="dz-sig-outline" data-size="${width * scale} × ${height * scale} mm">${stamp}</div>`
				: stamp;
			// §9b: a location that signs its own documents names its signatory.
			const own = data.seller.issuer?.signature;
			const who = (own ? [own.name, own.title] : [block.signatoryName ?? '', block.signatoryTitle ?? ''])
				.filter(Boolean)
				.join(' · ');
			return `<div class="dz-sign">${top}${image}<div class="dz-sign-line dz-sign-line-on"></div><span>Authorised signatory</span>${who ? `<span class="dz-sign-who">${e(who)}</span>` : ''}</div>`;
		})
		.join('');
	const close = closing ? `<p class="dz-closing">${e(closing)}</p>` : '';
	if (!declaration && !computerMade && !lines && !close) return '';
	// The builder's page picks this block when its area is clicked.
	return `${close}<section class="dz-signature" data-block="${e(block.id)}">${declaration || computerMade || '<span></span>'}<div class="dz-signs">${lines}</div></section>`;
}

/** PD3: a letter's own words, `{name}` and `{date}` filled in, one paragraph per blank line. */
function letterBlock(block: DocumentBlock, data: DocumentData): string {
	const filled = block.text
		.replaceAll('{name}', data.values['employeeName'] ?? '')
		.replaceAll('{date}', data.values['effectiveFromLong'] ?? data.values['effectiveFrom'] ?? '');
	const paragraphs = filled
		.split(/\n\s*\n/)
		.map((part) => part.trim())
		.filter(Boolean)
		.map((part) => `<p>${e(part).replace(/\n/g, '<br>')}</p>`)
		.join('');
	return paragraphs ? `<section class="dz-letter">${paragraphs}</section>` : '';
}

/** Brief 25 PS3: one of a payslip's tables, with the format's columns; heads with nothing this month only on request. */
/** The payslip's tax rows a format ticks (payroll documents brief PD2); they are rows, not columns. */
const TAX_ROW_TICKS: ReadonlySet<string> = new Set(PAYSLIP_TAX_ROWS);

function payTableBlock(block: DocumentBlock & { type: PayTableBlock }, data: DocumentData): string {
	const table = data.payTables?.[block.type];
	const columns = block.fields.filter((field) => field !== 'zeroHeads' && !TAX_ROW_TICKS.has(field));
	const ticked = new Set(block.fields);
	const rows = (table?.rows ?? []).filter(
		(row) =>
			(has(block, 'zeroHeads') || !row.zero) &&
			(!row.field || ticked.has(row.field)) &&
			!(row.hideWith && ticked.has(row.hideWith)),
	);
	if (!columns.length || !rows.length) return '';
	const head = columns
		.map((column) =>
			PAY_FIRST.has(column)
				? `<th>${e(PAY_TITLES[block.type])}</th>`
				: `<th class="dz-num">${e(table?.columns?.[column] ?? PAY_COLUMNS[column] ?? column)}</th>`,
		)
		.join('');
	const body = rows
		.map(
			(row) =>
				`<tr class="${row.total ? 'dz-pay-total' : ''}">${columns.map((column) => `<td class="${PAY_FIRST.has(column) ? '' : 'dz-num'}">${e(row.cells[column] ?? '')}</td>`).join('')}</tr>`,
		)
		.join('');
	return `<table class="dz-table dz-pay"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function blockHtml(
	block: DocumentBlock,
	data: DocumentData,
	brand: RenderBrand,
	formatName: string,
	title: DocumentBlock | null,
	page: { paper: DocumentPaper; closing: string; outline?: string | undefined },
): string {
	switch (block.type) {
		case 'brand':
			return brandBlock(block, data, brand, title);
		case 'title':
			return titleBlock(block, data);
		case 'facts':
			return factsGrid(block.fields, data);
		case 'parties':
			return partiesBlock(block, data);
		case 'einvoice': {
			const facts = factsGrid(
				block.fields.filter((f) => f !== 'signedQr'),
				data,
				'dz-facts dz-facts-tight',
			);
			const qr = has(block, 'signedQr') && data.qrSvg ? `<div class="dz-qr">${data.qrSvg}</div>` : '';
			return facts || qr ? `<section class="dz-einvoice">${facts}${qr}</section>` : '';
		}
		case 'eway':
			return factsGrid(block.fields, data, 'dz-facts dz-facts-tight');
		case 'table':
			return tableBlock(block, data);
		case 'hsnSummary':
			return hsnBlock(data);
		case 'totals':
			return totalsBlock(block, data);
		case 'words':
			// A payslip's net pay box: the amount and its words.
			if (has(block, 'netPay'))
				return data.values['netPay']
					? `<section class="dz-net"><b>Net pay ${e(data.values['netPay'])}</b><span>${e(data.values['amountInWords'] ?? '')}</span></section>`
					: '';
			return data.values['amountInWords']
				? `<p class="dz-words">Amount in words: <b>${e(data.values['amountInWords'])}</b></p>`
				: '';
		case 'attendance': {
			const items = block.fields.filter((field) => data.values[field] !== undefined);
			return items.length
				? `<section class="dz-strip">${items.map((field) => `<span>${e(fieldLabel(field))} <b>${e(data.values[field] as string)}</b></span>`).join('')}</section>`
				: '';
		}
		case 'earnings':
		case 'deductions':
		case 'employerShare':
		case 'taxWorking':
		case 'leaveBalance':
		case 'revision':
			return payTableBlock(block as DocumentBlock & { type: PayTableBlock }, data);
		case 'payment':
		case 'note': {
			const items = block.fields.filter((field) => data.values[field]);
			if (!items.length) return '';
			if (items.length === 1) return labelledBox(fieldLabel(items[0]!), e(data.values[items[0]!]));
			return factsGrid(items, data, 'dz-facts dz-facts-tight');
		}
		case 'text':
			return block.text ? labelledBox(block.heading || 'Note', e(block.text).replace(/\n/g, '<br>')) : '';
		case 'signature':
			return signatureBlock(block, data, brand, page, page.outline === block.id);
		case 'letter':
			return letterBlock(block, data);
		case 'footer': {
			const rules =
				has(block, 'rulesUsed') && data.values['rulesUsed']
					? `<span>${e(data.values['rulesUsed'])}</span>`
					: '';
			// A document with no number of its own (a revision letter) names only its format.
			const named = data.number ? `${e(data.number)} · ${e(formatName)}` : e(formatName);
			// §9b: the document's location's jurisdiction, when it has one.
			const court = data.seller.issuer?.jurisdiction;
			const jurisdiction =
				has(block, 'jurisdiction') && court ? `<span>Subject to ${e(court)} jurisdiction</span>` : '';
			// PD-D10: the computer-made line is the signature block's own, in the format's words; the footer has none.
			return `<footer class="dz-foot">${jurisdiction}${rules}${has(block, 'formatName') ? `<span>${named}</span>` : ''}</footer>`;
		}
		// §9: a statement's blocks are drawn by the statement printer (reports), never on a document's page.
		default:
			return '';
	}
}

/** The whole page: the format's paper, the brand colour, then each visible block in order. */
/** The documents' type, also in the page's margin boxes, which don't inherit the body's (PD3: "Page 1 of 1"). */
const FONT = DOCUMENT_FONT;

export function documentHtml(
	format: { name: string; paper: DocumentPaper; blocks: readonly DocumentBlock[] },
	data: DocumentData,
	brand: RenderBrand,
	options: { band?: boolean; pageNumbers?: boolean; outline?: string } = {},
): string {
	// With the e-invoice band (AE4) the e-invoice and e-way bill blocks print in the page foot instead (EI8), and the foot carries the page numbers.
	const visible = format.blocks.filter(
		(block) => !block.hidden && !(options.band && (block.type === 'einvoice' || block.type === 'eway')),
	);
	const base = PAGE[format.paper];
	const page = options.band ? { ...base, margin: base.margin.replace(/\s\S+$/, ` ${BAND_MARGIN_MM}mm`) } : base;
	const footer = visible.find((block) => block.type === 'footer');
	const pageNumbers =
		options.pageNumbers !== false && !options.band && footer && has(footer, 'pageNumber')
			? `@bottom-right{content:"Page " counter(page) " of " counter(pages);font-family:${FONT};font-size:7pt;color:#777}`
			: '';
	// Pages after the first repeat a slim header (brief F: "the header repeated"): the document, its number, the shop.
	// Inside <style>: quotes and backslashes escaped for CSS, and "<" as a CSS escape so no text can close the element.
	const cssText = (value: string) =>
		value
			.replace(/[\\"]/g, '\\$&')
			.replace(/</g, '\\3c ')
			.replace(/[\r\n]+/g, ' ');
	const running = `@top-left{content:"${cssText(`${data.title} ${data.number}`)}";font-family:${FONT};font-size:7.5pt;font-weight:700;color:#3e4c59}@top-right{content:"${cssText(data.seller.name)}";font-family:${FONT};font-size:7.5pt;color:#7b8794}`;
	const colour = brand.themeColor ?? '#0e6b5c';
	// PD3: a letter's closing prints above its signature.
	const closing = visible.find((block) => block.type === 'letter')?.heading ?? '';
	const parts: string[] = [];
	for (let at = 0; at < visible.length; at += 1) {
		const block = visible[at]!;
		// A title right after the brand sits on its right, as drawn (F05); on its own it prints full width.
		const next = visible[at + 1];
		const title = block.type === 'brand' && next?.type === 'title' ? next : null;
		parts.push(
			blockHtml(block, data, brand, format.name, title, {
				paper: format.paper,
				closing,
				outline: options.outline,
			}),
		);
		if (title) at += 1;
	}
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${e(`${data.title} ${data.number}`)}</title>
<style>${brand.fontFaces}
@page{size:${page.size};margin:${page.margin};${pageNumberRule(pageNumbers)}${pageHeadRule(running)}}
@page:first{@top-left{content:none}@top-right{content:none}}
@media screen{body{padding:${page.margin}}}
:root{--dz:${e(colour)}}
*{box-sizing:border-box}
body{margin:0;font-family:${FONT};font-size:${page.base};color:#1f2933;line-height:1.35}
.dz-paper-roll80 .dz-facts,.dz-paper-roll80 .dz-parties{grid-template-columns:1fr}
.dz-head{display:flex;justify-content:space-between;gap:12px;padding-bottom:8px;border-bottom:2px solid var(--dz);margin-bottom:8px}
.dz-head-left{display:flex;flex-direction:column;gap:4px;min-width:0}
.dz-logo{max-height:38px;max-width:180px;object-fit:contain;align-self:flex-start}
.dz-seller{font-size:.88em;color:#52606d}.dz-seller b{color:#1f2933;font-size:1.05em}
.dz-title{text-align:right;flex:none}.dz-title h1{margin:0;color:var(--dz);font-size:1.6em}
.dz-copy{display:inline-block;margin:3px 0;padding:1px 6px;border:1px solid #cbd2d9;border-radius:3px;font-size:.72em;letter-spacing:.06em;text-transform:uppercase;color:#52606d}
.dz-number{font-weight:700}.dz-date{color:#52606d;font-size:.9em}
.dz-facts{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid #e4e7eb;border-radius:4px;margin:0 0 8px}
.dz-facts-tight{grid-template-columns:repeat(3,1fr)}
.dz-fact{padding:4px 6px;border-right:1px solid #e4e7eb}.dz-fact:last-child{border-right:0}
.dz-fact span,.dz-label{display:block;font-size:.72em;letter-spacing:.05em;text-transform:uppercase;color:#7b8794}
.dz-label{color:var(--dz);font-weight:700;margin-bottom:2px}
.dz-parties{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin:0 0 8px}
.dz-box{border:1px solid #e4e7eb;border-radius:4px;padding:6px 8px;font-size:.92em}
.dz-einvoice{display:flex;gap:8px;align-items:flex-start;margin:0 0 8px}.dz-einvoice .dz-facts{flex:1;margin:0}
.dz-qr svg{width:70px;height:70px}
.dz-table,.dz-hsn{width:100%;border-collapse:collapse;margin:0 0 8px}
.dz-table thead{display:table-header-group}
.dz-table th,.dz-hsn th{background:#f0f4f8;font-size:.75em;letter-spacing:.04em;text-transform:uppercase;text-align:left;padding:4px 5px;color:#3e4c59}
.dz-table td,.dz-hsn td{padding:4px 5px;border-bottom:1px solid #eef2f6;vertical-align:top}
/* A number column's heading sits over its numbers, on the right (a heading's own left rule is the stronger one). */
.dz-num,.dz-table th.dz-num,.dz-hsn th.dz-num{text-align:right;white-space:nowrap}
.dz-item{display:flex;gap:4px}.dz-depth-1{padding-left:16px!important}.dz-depth-2{padding-left:32px!important}
.dz-elbow{color:#9aa5b1}.dz-sub{font-size:.8em;color:#7b8794}
.dz-set td{background:#f8fafc;font-weight:700}
.dz-free td{color:#1e7b4a;font-style:italic}
.dz-struck{text-decoration:line-through;color:#9aa5b1;font-size:.85em}
.dz-tag{display:inline-block;margin-left:5px;padding:0 4px;border-radius:2px;font-size:.66em;font-style:normal;font-weight:700;letter-spacing:.05em;vertical-align:1px}
.dz-tag-set{background:#fde8ec;color:#b42343}.dz-tag-free{background:#e3f6ec;color:#1e7b4a}.dz-tag-extra{background:#e6f0fb;color:#1d5fa8}
.dz-check{width:22px}.dz-tick{display:inline-block;width:11px;height:11px;border:1.2px solid #52606d;border-radius:2px}
.dz-tick{font-size:9px;line-height:10px;text-align:center;vertical-align:middle}.dz-write{border-bottom:1px dotted #9aa5b1;height:22px}
.dz-hsn{width:55%;font-size:.88em}
.dz-totals{margin:0 0 8px auto;width:45%;border:1px solid #e4e7eb;border-radius:4px;padding:6px 8px}
.dz-strip{display:flex;flex-wrap:wrap;gap:4px 18px;background:#f6f8f7;border-radius:4px;padding:6px 10px;margin:0 0 8px}
.dz-pay{margin:0 0 8px}.dz-pay td,.dz-pay th{padding-top:2px;padding-bottom:2px}.dz-pay-total td{font-weight:700;background:#f6f8f7}
.dz-net{display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;border:2px solid var(--dz-brand,#0e6b5c);border-radius:4px;padding:8px 12px;margin:0 0 8px}
.dz-paper-roll80 .dz-totals,.dz-paper-roll80 .dz-hsn{width:100%}
.dz-paper-roll80 .dz-table{font-size:.86em}.dz-paper-roll80 .dz-table th,.dz-paper-roll80 .dz-table td{padding:3px 2px}
.dz-paper-roll80 .dz-sub,.dz-paper-roll80 .dz-elbow{display:none}.dz-paper-roll80 .dz-depth-1{padding-left:6px!important}.dz-paper-roll80 .dz-depth-2{padding-left:10px!important}
.dz-paper-roll80 .dz-head{flex-direction:column}.dz-paper-roll80 .dz-title{text-align:left}
.dz-totals div{display:flex;justify-content:space-between;padding:1px 0}
.dz-total{border-top:1px solid var(--dz);margin-top:4px;padding-top:4px!important;color:var(--dz);font-size:1.15em}
.dz-words{margin:0 0 8px}
.dz-note{margin:0 0 8px}
.dz-signature{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;margin:8px 0 4px;break-inside:avoid}
.dz-declaration{margin:0;max-width:55%;font-size:.85em;color:#52606d}
.dz-signs{display:flex;gap:18px}.dz-sign{text-align:center;min-width:120px}
.dz-sign-line{border-top:1px solid #9aa5b1;margin:28px 0 3px}.dz-sign span{font-size:.8em;color:#52606d}
.dz-sign-line-on{margin-top:0}.dz-sig-outline{position:relative;width:max-content;margin:0 auto;outline:1.5px dashed #a8620c;outline-offset:1px}
.dz-sig-outline::before{content:attr(data-size);position:absolute;right:calc(100% + 6px);top:50%;transform:translateY(-50%);background:#a8620c;color:#fff;font-size:6.5pt;font-weight:700;padding:0 4px;border-radius:2px;white-space:nowrap}
.dz-sig-outline .dz-sig-space{display:grid;place-items:center;color:#8a9692;font-size:7pt}.dz-sig-img{display:block;margin:0 auto -2mm;object-fit:contain;position:relative}.dz-sig-space{margin:0 auto}
.dz-sign-who{display:block;color:#1f2933!important}.dz-closing{margin:6px 0 0}
.dz-letter{margin:4px 0 10px}.dz-letter p{margin:0 0 6px}
.dz-foot{display:flex;justify-content:space-between;font-size:.75em;color:#7b8794;border-top:1px solid #e4e7eb;padding-top:4px;margin-top:8px}
</style></head><body class="dz-paper-${format.paper}">${parts.join('\n')}</body></html>`;
}

/** A format as the renderer reads it. */
export type PrintFormat = { name: string; paper: DocumentPaper; blocks: readonly DocumentBlock[] };

/**
 * Several copies of one document in one file, each from a new page (accounts brief EI10, "All three, one after
 * another"). A page counter would run across the copies ("Page 2 of 3" on the duplicate), so the copies print
 * without it; the copy label under the title tells them apart.
 */
export function documentHtmlCopies(
	format: PrintFormat,
	copies: readonly DocumentData[],
	brand: RenderBrand,
	options: { band?: boolean } = {},
): string {
	return documentHtmlPages(
		copies.map((data) => ({ format, data })),
		brand,
		format.paper,
		options,
	);
}

/**
 * Documents in one file, each from a new page on its own format (the copies of one document, or the accounts picks
 * bar's documents, where a supplementary invoice prints on its format beside debit notes on theirs). `paper` is the
 * file's (the first page's); a page on other paper gets a named page of its own size and margins and its own type
 * size, and then every page carries its own paper's class (the roll's narrow rules apply to the roll's pages only).
 */
export function documentHtmlPages(
	pages: ReadonlyArray<{ format: PrintFormat; data: DocumentData }>,
	brand: RenderBrand,
	paper: DocumentPaper,
	options: { band?: boolean } = {},
): string {
	const rendered = pages.map(({ format, data }) => ({
		own: format.paper,
		html: documentHtml(format, data, brand, { ...options, pageNumbers: false }),
	}));
	const first = rendered[0]?.html ?? '';
	const others = [...new Set(rendered.map(({ own }) => own).filter((own) => own !== paper))];
	const mixed = others.length > 0;
	const named = others.map((own) => `@page dz-${own}{size:${PAGE[own].size};margin:${PAGE[own].margin}}\n`).join('');
	const styleEnd = first.indexOf('</style>');
	const head = mixed
		? `${first.slice(0, styleEnd)}${named}${first.slice(styleEnd, first.indexOf('<body'))}`
		: first.slice(0, first.indexOf('<body'));
	const joined = rendered
		.map(({ own, html }, index) => {
			const body = html.slice(html.indexOf('>', html.indexOf('<body')) + 1, html.lastIndexOf('</body>'));
			const style = [
				index ? 'break-before:page' : '',
				own === paper ? '' : `page:dz-${own};font-size:${PAGE[own].base}`,
			].filter(Boolean);
			const attrs = `${mixed ? ` class="dz-paper-${own}"` : ''}${style.length ? ` style="${style.join(';')}"` : ''}`;
			if (!attrs) return body;
			const paperOfOne = cutInside(`<div${attrs}>`, body, '</div>');
			return index ? onItsOwnPage(paperOfOne) : paperOfOne;
		})
		.join('\n');
	return `${head}<body${mixed ? '' : ` class="dz-paper-${paper}"`}>${joined}</body></html>`;
}
