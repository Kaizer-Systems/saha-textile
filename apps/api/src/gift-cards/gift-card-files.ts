import type { GiftCard, GiftCardEntry } from '@saha-textile/contracts';
import { cutBetweenRows, formatCode, istDay } from '@saha-textile/core-domain';
import ExcelJS from 'exceljs';

import { noticeMoney } from '../admin-orders/order-notices.service';
import { DOCUMENT_FONT } from '../documents/document-fonts';
import { cardDay } from './gift-card-notices';

/** The card's own size for an email and the printable card: 1600 wide, the shape of a bank card. */
export const CARD_PICTURE = { width: 1600, height: 1009 } as const;

const escapeXml = (text: string): string =>
	text.replace(
		/[&<>"']/g,
		(char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] as string,
	);

/** A box on the card, in pixels. */
export interface CardBox {
	left: number;
	top: number;
	width: number;
	height: number;
}

/**
 * Where the face's two picture parts sit at a size (gift card face brief, approved 11 Dec 2026; the same numbers as the
 * admin's and the shop's previews, in units of 1% of the card's width): the logo inside the woven label, from 7% (the
 * right side: 57%) and 7% down, 22 × 5 units; and the frosted code band across the bottom, 4.5 units in from each side
 * and 3.4 up, 9.3 tall, its corners 1.6.
 */
export function cardFaceBoxes(
	size: { width: number; height: number } = CARD_PICTURE,
	side: 'left' | 'right' = 'left',
): { logo: CardBox; band: CardBox & { radius: number }; label: CardBox; x: number; unit: number } {
	const unit = size.width / 100;
	const x = (side === 'right' ? 57 : 7) * unit;
	const label = { left: x, top: 7 * unit, width: 28.4 * unit, height: 7.2 * unit };
	const bandHeight = 9.3 * unit;
	return {
		unit,
		x,
		label,
		logo: { left: x + 3.2 * unit, top: 8.1 * unit, width: 22 * unit, height: 5 * unit },
		band: {
			left: 4.5 * unit,
			top: size.height - 3.4 * unit - bandHeight,
			width: size.width - 9 * unit,
			height: bandHeight,
			radius: 1.6 * unit,
		},
	};
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Dec 2027": the card's last month, as its code band writes it. */
export const cardMonth = (day: string): string => `${MONTHS[Number(day.slice(5, 7)) - 1] ?? ''} ${day.slice(0, 4)}`;

/**
 * The face laid over a sent card's art (gift card face brief, approved 11 Dec 2026): the woven label (pure white, two
 * gold lines, notched ends; the logo itself is laid in by the picture tool at `cardFaceBoxes().logo`, else the shop's
 * name is written on it), "Gift card" in the soft italic serif, the amount, "For … · from …", and the code band's tint,
 * line and words (CARD CODE, the code in four spaced groups, Valid till <month>) over the band the picture tool frosts.
 * No occasion name. Light lettering over dark art and on the plain card (with its dotted borders), dark over light.
 */
export function cardOverlaySvg(
	card: Pick<GiftCard, 'amountINR' | 'recipientName' | 'fromName' | 'textTone' | 'expiresOn'> & {
		wordsSide?: 'left' | 'right';
	},
	code: string | null,
	plain: boolean,
	size: { width: number; height: number } = CARD_PICTURE,
	brand: { hasLogo: boolean; shopName: string } = { hasLogo: false, shopName: 'Saha Textile' },
): string {
	const { width: w, height: h } = size;
	const light = plain || card.textTone === 'light';
	const ink = light ? '#fff6e3' : '#3b2412';
	const tint = light ? 'rgba(20,6,6,0.42)' : 'rgba(255,255,255,0.62)';
	const line = light ? 'rgba(227,195,122,0.55)' : 'rgba(168,130,42,0.55)';
	const { unit: u, x, label, band } = cardFaceBoxes(size, card.wordsSide ?? 'left');
	const n = (value: number) => Math.round(value * 10) / 10;
	const sans = "font-family=\"'Public Sans', 'Helvetica Neue', Arial, sans-serif\"";
	const serif = 'font-family="Gelasio, Georgia, \'DejaVu Serif\', serif" font-style="italic"';
	const background = plain
		? `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7d1418"/><stop offset="1" stop-color="#c44d1f"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/>`
		: '';
	const dots = plain
		? [2.45, h / u - 1.85]
				.map(
					(at) =>
						`<line x1="0" y1="${n(at * u)}" x2="${w}" y2="${n(at * u)}" stroke="#f2c14e" stroke-width="${n(0.9 * u)}" stroke-dasharray="${n(1.1 * u)} ${n(1.1 * u)}"/>`,
				)
				.join('')
		: '';
	const L = label;
	const notch = [
		[0, 0],
		[L.width, 0],
		[L.width * 0.965, L.height / 2],
		[L.width, L.height],
		[0, L.height],
		[L.width * 0.035, L.height / 2],
	]
		.map(([px, py]) => `${n(L.left + (px as number))},${n(L.top + (py as number))}`)
		.join(' ');
	const zari = [0.45 + 0.125, 7.2 - 0.45 - 0.125]
		.map(
			(at) =>
				`<line x1="${n(L.left + 1.7 * u)}" y1="${n(L.top + at * u)}" x2="${n(L.left + L.width - 1.7 * u)}" y2="${n(L.top + at * u)}" stroke="#c9a227" stroke-width="${n(0.25 * u)}"/>`,
		)
		.join('');
	const name = brand.hasLogo
		? ''
		: `<text x="${n(L.left + 3.2 * u)}" y="${n(L.top + 5 * u)}" ${sans} font-weight="800" font-size="${n(3.2 * u)}" fill="#b3121a">${escapeXml(brand.shopName)}</text>`;
	const forPart = card.recipientName ? `For <tspan font-weight="700">${escapeXml(card.recipientName)}</tspan>` : '';
	const fromPart = card.fromName ? `from ${escapeXml(card.fromName)}` : '';
	const names =
		forPart && fromPart
			? `${forPart}<tspan dx="${n(1.45 * u)}">·</tspan><tspan dx="${n(1.45 * u)}">${fromPart}</tspan>`
			: forPart || fromPart;
	const namesLine = names
		? `<text x="${n(x)}" y="${n(39.7 * u)}" ${serif} font-weight="500" font-size="${n(3 * u)}" fill="${ink}">${names}</text>`
		: '';
	const inner = band.left + 0.2 * u + 2.6 * u;
	const right = band.left + band.width - 0.2 * u - 2.6 * u;
	const middle = band.top + band.height / 2;
	// The code in groups of four, a space between them.
	const shownCode = code ? code.replace(/(.{4})(?=.)/g, '$1 ') : 'XXXX XXXX XXXX XXXX';
	const codeBand =
		`<rect x="${n(band.left + 0.1 * u)}" y="${n(band.top + 0.1 * u)}" width="${n(band.width - 0.2 * u)}" height="${n(band.height - 0.2 * u)}" rx="${n(band.radius)}" fill="${tint}" stroke="${line}" stroke-width="${n(0.2 * u)}"/>` +
		`<text x="${n(inner)}" y="${n(middle - 1.6 * u)}" ${sans} font-weight="600" font-size="${n(1.6 * u)}" letter-spacing="${n(0.5 * u)}" fill="${ink}" opacity="0.8">CARD CODE</text>` +
		`<text x="${n(inner)}" y="${n(middle + 2.4 * u)}" font-family="'DejaVu Sans Mono', Menlo, monospace" font-weight="600" font-size="${n(3.6 * u)}" letter-spacing="${n(u)}" fill="${ink}">${escapeXml(shownCode)}</text>` +
		`<text x="${n(right)}" y="${n(middle - 0.6 * u)}" text-anchor="end" ${sans} font-weight="500" font-size="${n(1.9 * u)}" fill="${ink}" opacity="0.9">Valid till</text>` +
		`<text x="${n(right)}" y="${n(middle + 1.95 * u)}" text-anchor="end" ${sans} font-weight="700" font-size="${n(1.9 * u)}" fill="${ink}" opacity="0.9">${cardMonth(card.expiresOn)}</text>`;
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${background}${dots}` +
		`<polygon points="${notch}" fill="#ffffff"/>${zari}${name}` +
		`<text x="${n(x)}" y="${n(18.6 * u)}" ${serif} font-weight="600" font-size="${n(3.4 * u)}" letter-spacing="${n(0.15 * u)}" fill="${ink}">Gift card</text>` +
		`<text x="${n(x)}" y="${n(34.4 * u)}" ${sans} font-weight="800" font-size="${n(9 * u)}" letter-spacing="${n(-0.1 * u)}" fill="${ink}">${escapeXml(noticeMoney(card.amountINR, 'INR'))}</text>` +
		`${namesLine}${codeBand}</svg>`
	);
}

/** The printable card (give it yourself): A5, the card, the code as text, until when, and how to add it. */
export function printableCardHtml(
	card: Pick<GiftCard, 'amountINR' | 'expiresOn' | 'message' | 'recipientName' | 'fromName'>,
	code: string,
	picture: Uint8Array,
	fontFaces: string,
): string {
	const image = `data:image/png;base64,${Buffer.from(picture).toString('base64')}`;
	const message = card.message ? `<p class="message">“${escapeXml(card.message)}”</p>` : '';
	return `<!doctype html><html><head><meta charset="utf-8"><style>${fontFaces}
@page{size:A5;margin:12mm}body{font-family:${DOCUMENT_FONT};color:#1f2933;margin:0}
img{width:100%;border-radius:14px}.message{font-size:13pt;margin:0 0 6mm}.code{font-family:monospace;font-size:15pt;font-weight:700;letter-spacing:1px}
ul{padding-left:5mm;font-size:10.5pt;line-height:1.6}</style></head><body>${message}<img src="${image}" alt="Gift card ${escapeXml(noticeMoney(card.amountINR, 'INR'))}">
<p>Code: <span class="code">${formatCode(code)}</span></p><ul><li>For anything on sahatextile.com</li><li>Use it in parts</li><li>Valid until ${cardDay(card.expiresOn)}</li></ul>
<p style="font-size:9.5pt;color:#52606d">Add it at sahatextile.com › My account › Gift cards and wallet, or type the code at checkout. It works once; keep it private until it is added.</p></body></html>`;
}

/** "What happened", as the account's statement and its files say it. */
export function entryWords(entry: Pick<GiftCardEntry, 'kind' | 'orderNumber' | 'party' | 'promotional'>): string {
	const order = entry.orderNumber ?? '';
	switch (entry.kind) {
		case 'added':
			return entry.party ? `Added gift card from ${entry.party}` : 'Added gift card';
		case 'spent':
			return `Paid for order ${order}`;
		case 'spend_returned':
			return `Given back from order ${order}, not paid`;
		case 'refund':
			return `Refund from order ${order}`;
		case 'expired':
			return 'Expired';
		case 'blocked':
			return 'Card stopped';
		case 'promo_issued':
			return 'Promotional gift card';
		case 'refunded_to_buyer':
			return 'Refunded to its buyer';
		case 'refund_undone':
			return `Refund taken back from order ${order}`;
		default:
			return entry.party ? `Sold to ${entry.party}` : 'Sold';
	}
}

/** The amount an account's statement shows: an added card's balance comes in; everything else as it moved. */
export const statementAmount = (entry: Pick<GiftCardEntry, 'kind' | 'amountINR' | 'cardBalanceINR'>): number =>
	entry.kind === 'added' ? entry.cardBalanceINR : entry.amountINR;

const signed = (amount: number): string => `${amount < 0 ? '−' : '+'}${noticeMoney(Math.abs(amount), 'INR')}`;

/** The statement as a PDF page: the shopper's name, then every row, newest first. */
export function statementHtml(name: string, entries: readonly GiftCardEntry[], fontFaces: string): string {
	const rows = entries.map(
		(entry) =>
			`<tr><td>${cardDay(istDay(entry.at))}</td><td>${escapeXml(entryWords(entry))}${entry.until ? ` (until ${cardDay(entry.until)})` : ''}</td><td>${entry.last4}</td><td class="n">${signed(statementAmount(entry))}</td><td class="n">${escapeXml(noticeMoney(entry.balanceINR, 'INR'))}</td></tr>`,
	);
	const table = cutBetweenRows(
		'<table><thead><tr><th>Date</th><th>What happened</th><th>Card</th><th class="n">Amount</th><th class="n">Balance</th></tr></thead><tbody>',
		rows,
		'</tbody></table>',
	);
	return `<!doctype html><html><head><meta charset="utf-8"><style>${fontFaces}
body{font-family:${DOCUMENT_FONT};color:#1f2933;font-size:10pt}h1{font-size:15pt;margin:0 0 2mm}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:2.2mm 2mm;border-bottom:1px solid #d9e2ec}.n{text-align:right;white-space:nowrap}</style></head>
<body><h1>Gift card statement</h1><p>${escapeXml(name)}</p>${table}</body></html>`;
}

/** The statement as an Excel workbook: a heading row with filters, then every row. */
export async function statementWorkbook(name: string, entries: readonly GiftCardEntry[]): Promise<Uint8Array> {
	const book = new ExcelJS.Workbook();
	const sheet = book.addWorksheet('Gift card statement');
	sheet.addRow([`Gift card statement · ${name}`]);
	sheet.addRow([]);
	sheet.addRow(['Date', 'What happened', 'Card', 'Until', 'Amount (₹)', 'Balance (₹)']);
	for (const entry of entries)
		sheet.addRow([
			istDay(entry.at),
			entryWords(entry),
			entry.last4,
			entry.until ?? '',
			statementAmount(entry),
			entry.balanceINR,
		]);
	sheet.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + entries.length, column: 6 } };
	sheet.views = [{ state: 'frozen', ySplit: 3 }];
	sheet.getRow(3).font = { bold: true };
	sheet.columns.forEach((column, index) => {
		column.width = [12, 44, 8, 12, 14, 14][index] as number;
	});
	return new Uint8Array(await book.xlsx.writeBuffer());
}
