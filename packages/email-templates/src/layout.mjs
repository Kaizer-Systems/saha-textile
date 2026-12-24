// One shared layout for every Saha Textile email, written for MSG91 templates:
// - inline CSS on every element (MSG91: "If you are set on using CSS, your best bet is to use inline code");
//   the one <style> block only adapts the 600 px column to phones (clients that drop it still work);
// - tables for layout, no JavaScript, no forms, no background images, no web fonts (colours only: Gmail and Outlook
//   drop background images, so the page, the bands and the gold lines are plain colours);
// - images are absolute https PNG/JPG links (MSG91 accepts PNG, JPG, GIF up to 1 MB);
// - Handlebars only as MSG91 supports it: {{var}}, {{#if}}/{{else}}, {{#unless}}, {{#each}}, {{@root.x}};
//   anything conditional is a true/false flag sent by our server (no comparison helpers exist there);
// - [[token]] marks are filled by our build per environment before the template is registered
//   (shop origin, admin origin, the logo and seal addresses, the online shop's trade name, GSTIN and address, and the
//   brand's store list), from that environment's values file (values/<env>.json, read by register.mjs), so no
//   hostname, address or GSTIN lives in the API or in this file;
// - one-time codes are tap-to-select (TAP_TO_SELECT), and `format-detection` stops iOS from turning a code's digits
//   into a phone link, which a tap would dial instead of selecting.
//
// The look (email design brief, 22 Dec 2026): a soft silk-cream page around a white 600 px card; the shop's blue top
// bar; the FULL logo (seal, name and tagline) centred on a white header, never on colour; a double gold "zari" rule
// under it; clear headings, warm panels, the shop's red Pay button; a help strip; and a footer with the small seal on a
// white round plate, why the email was sent, who runs the online shop and the brand's stores.

export const C = {
	ink: '#2b2624', // body text: a warm near-black
	head: '#231f20', // headings: the logo's own black
	muted: '#6b6158', // secondary text: warm grey (4.9:1 on the page colour, 5.9:1 on white)
	line: '#ece4d8', // hairlines
	bg: '#f4efe6', // the page around the card: soft silk cream
	panel: '#faf7f2', // panels and the help strip
	panelLine: '#eee5d7',
	brand: '#417394', // the shop's top bar
	button: '#d22e2d', // the shop's Pay button
	buttonEdge: '#a91f1e',
	gold: '#c9a55a', // zari lines
	warn: '#7a4a00',
	warnBg: '#fff6e0',
	warnLine: '#f1dba8',
	warnEdge: '#e0a526',
};
export const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "'SFMono-Regular', Menlo, Consolas, 'Liberation Mono', monospace";

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** A spacer or coloured band of a fixed height that Outlook does not stretch. */
const band = (height, colour) =>
	`<tr><td height="${height}" style="height:${height}px;line-height:${height}px;font-size:0;mso-line-height-rule:exactly${colour ? `;background:${colour}` : ''}"${colour ? ` bgcolor="${colour}"` : ''}>&nbsp;</td></tr>`;

/** A bulletproof button (table cell with a background colour), readable when images are off; full width on phones. */
export const button = (href, label) =>
	`<table role="presentation" class="st-btn" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 8px"><tr><td align="center" bgcolor="${C.button}" style="border-radius:8px;background:${C.button};border-bottom:2px solid ${C.buttonEdge}"><a href="${href}" target="_blank" style="display:inline-block;padding:14px 32px;font-family:${FONT};font-size:16px;font-weight:700;line-height:20px;letter-spacing:0.2px;color:#ffffff;text-decoration:none;border-radius:8px">${label}</a></td></tr></table>`;

export const h1 = (t) =>
	`<h1 class="st-h1" style="margin:0 0 14px;font-family:${FONT};font-size:24px;line-height:32px;font-weight:700;letter-spacing:-0.2px;color:${C.head}">${t}</h1>`;
export const p = (t, o = {}) =>
	`<p style="margin:0 0 ${o.mb ?? 14}px;font-family:${FONT};font-size:${o.size ?? 15}px;line-height:${o.lh ?? 24}px;color:${o.color ?? C.ink}">${t}</p>`;
export const small = (t) => p(t, { size: 13, lh: 20, color: C.muted });

/**
 * Makes a code one tap (or long press) to select whole, so the phone's own Copy takes it in one go: no email app runs
 * scripts, so a real copy button cannot exist (owner, 22 Dec 2026: "Code first in subject + tap-to-select"). The code is
 * one text node with no spaces or inner tags, so every app's word selection also takes it whole; the letter spacing is
 * only drawn, never copied.
 */
export const TAP_TO_SELECT = 'user-select:all;-webkit-user-select:all;-moz-user-select:all;-ms-user-select:all';

/** A one-time code, large, centred and tap-to-select, in a gold-edged box. */
export const code = (v) =>
	`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px"><tr><td align="center" class="st-code" style="background:${C.panel};border:1px dashed ${C.gold};border-radius:10px;padding:18px 12px 18px 22px;font-family:${MONO};font-size:34px;line-height:40px;letter-spacing:10px;font-weight:700;color:${C.head};${TAP_TO_SELECT}">${v}</td></tr></table>`;

/** A soft panel for addresses, payment lines and notes; `warn` adds an amber edge. */
export const panel = (inner, tone = 'plain') =>
	`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px"><tr><td style="background:${tone === 'warn' ? C.warnBg : C.panel};border:1px solid ${tone === 'warn' ? C.warnLine : C.panelLine};${tone === 'warn' ? `border-left:4px solid ${C.warnEdge};` : ''}border-radius:10px;padding:16px 18px;font-family:${FONT};font-size:14px;line-height:22px;color:${tone === 'warn' ? C.warn : C.ink}">${inner}</td></tr></table>`;

/** Label / value rows inside a panel. */
export const rows = (list) =>
	`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${list
		.map(
			([k, v]) =>
				`<tr><td valign="top" width="1%" style="padding:4px 20px 4px 0;font-family:${FONT};font-size:13px;line-height:20px;color:${C.muted};white-space:nowrap">${k}</td><td valign="top" style="padding:4px 0;font-family:${FONT};font-size:14px;line-height:20px;color:${C.ink}">${v}</td></tr>`,
		)
		.join('')}</table>`;

/** Ordered items, cart style (OD19). `{{#each items}}` with image (3:4, as the shop's photos), name, options, quantity, price, total. */
export const items = (list = 'items') =>
	`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 8px;border-top:1px solid ${C.line}">{{#each ${list}}}<tr><td width="74" valign="top" style="padding:14px 14px 14px 0;border-bottom:1px solid ${C.line}"><img src="{{image}}" width="60" height="80" alt="" style="display:block;width:60px;height:80px;border-radius:6px;object-fit:cover;background:${C.panel}"></td><td valign="top" style="padding:14px 0;border-bottom:1px solid ${C.line};font-family:${FONT}"><div style="font-size:15px;line-height:21px;font-weight:600;color:${C.head}">{{name}}</div>{{#if options}}<div style="font-size:13px;line-height:19px;color:${C.muted}">{{options}}</div>{{/if}}<div style="font-size:13px;line-height:19px;color:${C.muted}">{{quantity}} × {{price}}</div>{{#if note}}<div style="font-size:13px;line-height:19px;color:${C.warn}">{{note}}</div>{{/if}}</td><td valign="top" align="right" style="padding:14px 0 14px 12px;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:15px;line-height:21px;font-weight:600;color:${C.head};white-space:nowrap">{{total}}</td></tr>{{/each}}</table>`;

/** The rows of a totals() table on their own, to stand inside an `{{#if}}` of that table. */
export const totalRows = (list) =>
	list
		.map(([k, v, strong, note]) => {
			const cell = `font-family:${FONT};font-size:${strong ? 17 : 14}px;line-height:22px;font-weight:${strong ? 700 : 400};${strong ? `padding:12px 0 4px;border-top:1px solid ${C.line}` : 'padding:4px 0'}`;
			return `${note ? `{{#if ${note}}}` : ''}<tr><td valign="top" style="${cell};color:${strong ? C.head : C.muted}">${k}</td><td align="right" valign="top" style="${cell};color:${C.head};white-space:nowrap">${v}</td></tr>${note ? '{{/if}}' : ''}`;
		})
		.join('');

/**
 * Order totals. Every figure arrives formatted by our server, in the order's currency. The strong row gets a rule above
 * it. `more` is what follows the list in the same table: totalRows() inside a condition of its own.
 */
export const totals = (list, more = '') =>
	`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px">${totalRows(list)}${more}</table>`;

/**
 * The `[[store_list]]` mark's value (owner, 22 Dec 2026: the full addresses cluttered the footer): one line naming the
 * brand's stores, said to be run separately from the online shop (they are a separate business, so the footer never
 * says the online shop's company runs them), and a "Store addresses" link to the Contact page's stores section on the
 * shop. Built at fill time from the values file's `stores` and `shop_origin`, never typed here; '' when there are no
 * stores, so the line goes too.
 */
export const storeList = (stores, shopOrigin = '') =>
	stores.length
		? `<p style="margin:12px 0 0;font-family:${FONT};font-size:11px;line-height:17px;color:${C.muted}">Visit a Saha Textile store in ${stores
				.map((s) => `<span style="color:${C.ink};font-weight:600">${esc(s.name)}</span>`)
				.join(
					' · ',
				)}<br>(run separately from the online shop) · <a href="${esc(shopOrigin)}/en/contact-us#stores" target="_blank" style="color:${C.muted};text-decoration:underline">Store addresses</a></p>`
		: '';

/**
 * The page around a body. `kind` decides the footer: transactional mail says why it was sent and never
 * carries an unsubscribe link; marketing mail (newsletter, sale and launch news) carries one.
 */
export function layout({ title, preheader, body, kind = 'transactional', why }) {
	const footerWhy =
		kind === 'marketing'
			? `You’re getting this because you agreed to hear about new arrivals and offers from Saha Textile. <a href="{{unsubscribe_url}}" style="color:${C.muted};text-decoration:underline">Unsubscribe</a>.`
			: (why ?? 'You’re getting this email about your Saha Textile account or order.');
	const foot = `font-family:${FONT};font-size:12px;line-height:18px;color:${C.muted}`;
	return `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(title)}</title>
<style>:root{color-scheme:light}@media only screen and (max-width:620px){.st-col{width:100%!important}.st-out{padding:14px 8px 24px!important}.st-pad{padding-left:20px!important;padding-right:20px!important}.st-h1{font-size:22px!important;line-height:29px!important}.st-btn{width:100%!important}.st-btn a{display:block!important}.st-code{font-size:30px!important;letter-spacing:7px!important}}</style>
</head>
<body style="margin:0;padding:0;background:${C.bg};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.bg};font-size:1px;line-height:1px">${preheader}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.bg}" style="background:${C.bg}"><tr><td align="center" class="st-out" style="padding:32px 12px 36px">
<table role="presentation" class="st-col" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:600px;max-width:600px;background:#ffffff;border:1px solid #e8dfd0;border-radius:12px;border-collapse:separate;overflow:hidden">
<tr><td height="6" bgcolor="${C.brand}" style="height:6px;line-height:6px;font-size:0;mso-line-height-rule:exactly;background:${C.brand};border-radius:11px 11px 0 0">&nbsp;</td></tr>
<tr><td align="center" class="st-pad" bgcolor="#ffffff" style="padding:28px 32px 22px;background:#ffffff"><a href="[[shop_origin]]" target="_blank" style="text-decoration:none"><img src="[[logo_url]]" width="480" alt="Saha Textile" style="display:block;width:480px;max-width:100%;height:auto;border:0;outline:none;color:${C.head};font-family:${FONT};font-size:22px;font-weight:700"></a></td></tr>
<tr><td class="st-pad" style="padding:0 32px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${band(1, C.gold)}${band(3)}${band(1, C.gold)}</table></td></tr>
<tr><td class="st-pad" style="padding:30px 32px 14px">${body}</td></tr>
<tr><td class="st-pad" bgcolor="${C.panel}" style="padding:18px 32px 20px;background:${C.panel};border-top:1px solid ${C.panelLine};border-radius:0 0 11px 11px">${p(`Questions? Reply to this email or write to <a href="mailto:wecare@sahatextile.com" style="color:${C.brand};text-decoration:underline">wecare@sahatextile.com</a>.`, { size: 13, lh: 20, color: C.muted, mb: 0 })}</td></tr>
</table>
<table role="presentation" class="st-col" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px">
<tr><td align="center" style="padding:26px 16px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="#ffffff" style="background:#ffffff;border:1px solid #e8dfd0;border-radius:31px;padding:6px"><a href="[[shop_origin]]" target="_blank" style="text-decoration:none"><img src="[[seal_url]]" width="48" height="48" alt="Saha Textile" style="display:block;width:48px;height:48px;border:0"></a></td></tr></table></td></tr>
<tr><td align="center" style="padding:14px 16px 0;${foot}">${footerWhy}</td></tr>
<tr><td align="center" style="padding:12px 16px 0;${foot}">Saha Textile’s online shop, <a href="[[shop_origin]]" target="_blank" style="color:${C.muted};text-decoration:underline">sahatextile.com</a>, is run by <span style="white-space:nowrap">[[legal_name]] (GSTIN [[gstin]]).</span><br>[[shop_address]][[store_list]]</td></tr>
</table>
</td></tr></table>
</body>
</html>
`;
}
