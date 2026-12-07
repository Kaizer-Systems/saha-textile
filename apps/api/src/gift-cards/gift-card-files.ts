import type { GiftCard, GiftCardEntry } from '@saha-textile/contracts';
import { formatCode } from '@saha-textile/core-domain';
import ExcelJS from 'exceljs';

import { noticeMoney } from '../admin-orders/order-notices.service';
import { cardDay } from './gift-card-notices';

/** The card's own size for an email and the printable card: 1600 wide, the shape of a bank card. */
export const CARD_PICTURE = { width: 1600, height: 1009 } as const;

const escapeXml = (text: string): string =>
	text.replace(
		/[&<>"']/g,
		(char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char] as string,
	);

/**
 * The words laid over a sent card's art (brief S1/S4): the wordmark, the occasion, the amount, who it is for and from,
 * and the code; white over dark art, dark over light. Without art, the plain brand card with its dotted borders.
 */
export function cardOverlaySvg(
	card: Pick<GiftCard, 'amountINR' | 'recipientName' | 'fromName' | 'designName' | 'textTone'>,
	code: string | null,
	plain: boolean,
	size: { width: number; height: number } = CARD_PICTURE,
): string {
	const { width: w, height: h } = size;
	const ink = plain || card.textTone === 'light' ? '#fff8ee' : '#2b2b2b';
	const gold = plain || card.textTone === 'light' ? '#f2c14e' : '#7a4b00';
	const x = Math.round(w * 0.07);
	const right = Math.round(w * 0.93);
	const px = (share: number) => Math.round(h * share);
	const font = "font-family=\"'Public Sans', 'Helvetica Neue', Arial, sans-serif\"";
	const dots = plain
		? `<line x1="0" y1="${px(0.06)}" x2="${w}" y2="${px(0.06)}" stroke="${gold}" stroke-width="${px(0.012)}" stroke-dasharray="${px(0.012)} ${px(0.02)}"/><line x1="0" y1="${px(0.94)}" x2="${w}" y2="${px(0.94)}" stroke="${gold}" stroke-width="${px(0.012)}" stroke-dasharray="${px(0.012)} ${px(0.02)}"/>`
		: '';
	const background = plain
		? `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7d1418"/><stop offset="1" stop-color="#c44d1f"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/>`
		: '';
	const occasion = card.designName['en'] ?? '';
	const forLine = card.recipientName
		? `<text x="${x}" y="${px(0.66)}" ${font} font-size="${px(0.065)}" fill="${ink}">For <tspan font-weight="700">${escapeXml(card.recipientName)}</tspan></text>`
		: '';
	const fromLine = card.fromName
		? `<text x="${x}" y="${px(0.76)}" ${font} font-size="${px(0.06)}" fill="${ink}" opacity="0.9">with love from ${escapeXml(card.fromName)}</text>`
		: '';
	const codeLine = code
		? `<text x="${right}" y="${px(0.86)}" text-anchor="end" font-family="'DejaVu Sans Mono', Menlo, monospace" font-weight="700" font-size="${px(0.052)}" fill="${ink}">${formatCode(code)}</text>`
		: '';
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${background}${dots}<text x="${x}" y="${px(0.2)}" ${font} font-weight="700" letter-spacing="${px(0.012)}" font-size="${px(0.045)}" fill="${gold}">SAHA TEXTILE · GIFT CARD</text><text x="${right}" y="${px(0.17)}" text-anchor="end" ${font} font-size="${px(0.04)}" fill="${ink}">${escapeXml(occasion)}</text><text x="${x}" y="${px(0.48)}" ${font} font-weight="800" font-size="${px(0.17)}" fill="${ink}">${escapeXml(noticeMoney(card.amountINR, 'INR'))}</text>${forLine}${fromLine}${codeLine}</svg>`;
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
@page{size:A5;margin:12mm}body{font-family:'Public Sans',sans-serif;color:#1f2933;margin:0}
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
	const rows = entries
		.map(
			(entry) =>
				`<tr><td>${cardDay(entry.at.slice(0, 10))}</td><td>${escapeXml(entryWords(entry))}${entry.until ? ` (until ${cardDay(entry.until)})` : ''}</td><td>${entry.last4}</td><td class="n">${signed(statementAmount(entry))}</td><td class="n">${escapeXml(noticeMoney(entry.balanceINR, 'INR'))}</td></tr>`,
		)
		.join('');
	return `<!doctype html><html><head><meta charset="utf-8"><style>${fontFaces}
body{font-family:'Public Sans',sans-serif;color:#1f2933;font-size:10pt}h1{font-size:15pt;margin:0 0 2mm}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:2.2mm 2mm;border-bottom:1px solid #d9e2ec}.n{text-align:right;white-space:nowrap}</style></head>
<body><h1>Gift card statement</h1><p>${escapeXml(name)}</p><table><thead><tr><th>Date</th><th>What happened</th><th>Card</th><th class="n">Amount</th><th class="n">Balance</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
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
			entry.at.slice(0, 10),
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
