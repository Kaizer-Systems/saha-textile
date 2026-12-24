import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
	TAP_TO_SELECT,
	TEMPLATES,
	checkTemplate,
	fillTokens,
	registeredName,
	registrable,
	render,
	renderSample,
	storeList,
	tokenValues,
} from '../src/index.mjs';
import { layout, totals } from '../src/layout.mjs';
import { SUBJECT_MAX } from '../src/register.mjs';

/** The production values file, exactly as the build reads it. */
const PRODUCTION = JSON.parse(readFileSync(new URL('../values/production.json', import.meta.url), 'utf8'));
const OTP = ['otp_register', 'otp_login', 'otp_step_up', 'otp_change_contact'];

const PROD = {
	shop_origin: 'https://sahatextile.com',
	legal_name: 'Saha Textile Private Limited',
	shop_address: '00 Example Street, Kolkata, West Bengal 700000, India',
	gstin: '19AAAAA0000A1Z5',
	logo_url: 'https://cdn.example.com/email/saha-textile-logo-960.png',
	seal_url: 'https://cdn.example.com/email/saha-textile-seal-192.png',
	store_list: storeList(
		[
			{ name: 'Barasat', address: 'No. 29, Example Road, Barasat, Kolkata, West Bengal 700124' },
			{ name: 'Agartala', address: 'Example Para, Agartala, Tripura 799001' },
		],
		'https://sahatextile.com',
	),
	preview_assets: 'https://sahatextile.com/media',
};

describe('the 30 MSG91 email templates', () => {
	it('has every template once, including order_payment_link, payment_receipt and order_extra_delivery', () => {
		const names = TEMPLATES.map((template) => template.name);
		expect(names).toHaveLength(30);
		expect(new Set(names).size).toBe(30);
		expect(names).toEqual(
			expect.arrayContaining([
				'order_payment_link',
				'payment_receipt',
				'order_extra_delivery',
				'order_confirmed',
				'otp_login',
				'gift_card_received',
				'gift_card_to_give',
				'gift_card_reminder',
				'newsletter_confirm',
				'payment_reminder',
			]),
		);
	});

	it('keeps every subject within the 255 characters MSG91 takes', () => {
		for (const template of TEMPLATES)
			expect(template.subject.length, template.name).toBeLessThanOrEqual(SUBJECT_MAX);
	});

	it('passes MSG91’s Handlebars subset and our email rules, subjects included', () => {
		const problems = TEMPLATES.flatMap((template) => [
			...checkTemplate(template.name, render(template)),
			...checkTemplate(`${template.name} subject`, template.subject),
		]);
		expect(problems).toEqual([]);
	});

	it('refuses what MSG91 or our rules forbid', () => {
		expect(checkTemplate('x', '{{#with a}}{{/with}}')).toEqual(['x: helper “with” is not available on MSG91']);
		expect(checkTemplate('x', '<script>alert(1)</script>')).toEqual(['x: script, form or iframe found']);
		expect(checkTemplate('x', '<img src="logo.webp">')).toEqual(
			expect.arrayContaining(['x: WebP image (use PNG or JPG)']),
		);
	});

	it('keeps marketing mail alone with an unsubscribe link', () => {
		for (const template of TEMPLATES) {
			const source = render(template);
			expect(source.includes('{{unsubscribe_url}}'), template.name).toBe(template.kind === 'marketing');
		}
	});

	it('says in fixed words what each marketing email is and why it is sent (MSG91 refused it otherwise)', () => {
		const fixedWords = (name) =>
			render(TEMPLATES.find((template) => template.name === name))
				.replace(/\{\{\{?[^}]*\}?\}\}/g, ' ')
				.replace(/<[^>]+>/g, ' ')
				.replace(/\s+/g, ' ');
		expect(fixedWords('newsletter_issue')).toContain(
			'The Saha Textile newsletter New arrivals, offers and news from our online shop and our stores.',
		);
		expect(fixedWords('newsletter_issue')).toContain(
			'We send the Saha Textile newsletter only to people who signed up for it.',
		);
		expect(fixedWords('shop_event_announcement')).toContain(
			'News from Saha Textile Here’s the latest from our online shop, sahatextile.com .',
		);
		expect(fixedWords('shop_event_announcement')).toContain(
			'We send these emails when Saha Textile has a sale or a new collection, only to people who signed up for them.',
		);
	});

	it('keeps a 25-line order confirmation under Gmail’s ~102 KB clipping limit', () => {
		const confirmed = TEMPLATES.find((template) => template.name === 'order_confirmed');
		const many = Array.from({ length: 25 }, (_, n) => ({
			image: 'https://cdn.sahatextile.com/media/products/red-banarasi-katan-silk-saree-gold-zari-160w-0a1b2c3d.jpg',
			name: `Red Banarasi Katan Silk Saree with Gold Zari Border, piece ${n + 1}`,
			options: 'Colour: Deep Red · Blouse: Unstitched · Fall and pico: Yes',
			quantity: '2',
			price: '₹10,200',
			total: '₹20,400',
			note: 'Made to order: dispatch by 5 Dec',
		}));
		// Sample values carry their own image marks, so the marks are filled after rendering too, as the brief's build did.
		const html = fillTokens(
			renderSample(fillTokens(render(confirmed), PROD), {
				...confirmed.sample,
				items: many,
				has_cancel_note: true,
			}),
			PROD,
		);
		expect(Buffer.byteLength(html) / 1024).toBeLessThan(102);
		expect(html).toContain('piece 25');
		expect(html).not.toMatch(/\[\[[a-z_]+\]\]/);
	});
});

describe('template validation and previews', () => {
	it.each([
		['{{#if ready}}{{/each}}', '{{/each}} closes {{#if}}'],
		['{{#unless ready}}', 'unclosed {{#unless}}'],
		['{{> footer}}', '“>” (partials, inverse) is not supported'],
		['{{^ hidden}}', '“^” (partials, inverse) is not supported'],
		['{{profile.name}}', 'odd variable “profile.name”'],
		['<img src="logo.png">', 'an image without an absolute address'],
		['<td style="background-image:none">', 'background image found'],
	])('refuses invalid template source %#', (source, problem) => {
		expect(checkTemplate('preview', source)).toEqual([`preview: ${problem}`]);
	});

	it('keeps a placeholder for missing environment values', () => {
		expect(fillTokens('[[shop_origin]] [[legal_name]]', { shop_origin: PROD.shop_origin })).toBe(
			`${PROD.shop_origin} [[legal_name]]`,
		);
	});

	it('escapes values in previews and supports root names from each row', () => {
		const source = '{{#each entries}}[{{@root.heading}}:{{name}}|{{{trusted}}}]{{/each}}{{missing}}';
		const data = { heading: 'Ready', entries: [{ name: 'A&B <"C">', trusted: '<b>1</b>' }, { name: 'Second' }] };
		expect(renderSample(source, data)).toBe('[Ready:A&amp;B &lt;&quot;C&quot;&gt;|<b>1</b>][Ready:Second|]');
		expect(renderSample(`${source}done`, { ...data, entries: null })).toBe('done');
		expect(renderSample(`${source}done`, { ...data, entries: [] })).toBe('done');
	});

	it('chooses the correct branch for present values, missing values and empty lists', () => {
		const source = '{{#if lines}}ready{{else}}wait{{/if}} {{#unless blocked}}send{{else}}hold{{/unless}}';
		expect(renderSample(source, { lines: [{}], blocked: false })).toBe('ready send');
		expect(renderSample(source, { lines: [], blocked: true })).toBe('wait hold');
		expect(renderSample(source, {})).toBe('wait send');
	});

	it('explains why a transactional message arrived when the caller supplies no footer', () => {
		const html = layout({ title: 'Receipt', preheader: 'Your receipt', body: '<p>Paid.</p>' });
		expect(html).toContain('about your Saha Textile account or order');
		expect(html).not.toContain('unsubscribe_url');
	});

	it('renders variables in an else branch and hides totals that do not apply', () => {
		const source = '{{#if sent}}Sent{{else}}{{status}}{{/if}}';
		expect(renderSample(source, { sent: false, status: 'Waiting' })).toBe('Waiting');
		const rows = totals([
			['Order total', '₹1,000', true],
			['Discount', '₹100', false, 'hasDiscount'],
		]);
		expect(renderSample(rows, { hasDiscount: false })).not.toContain('Discount');
		expect(renderSample(rows, { hasDiscount: true })).toContain('Discount');
	});
});

describe('the footer', () => {
	it('names who runs the online shop and lists the stores as run separately', () => {
		const html = fillTokens(layout({ title: 'Receipt', preheader: 'Your receipt', body: '<p>Paid.</p>' }), PROD);
		expect(html).toContain(
			'is run by <span style="white-space:nowrap">Saha Textile Private Limited (GSTIN 19AAAAA0000A1Z5).</span>',
		);
		expect(html).toContain('Visit a Saha Textile store in <span');
		expect(html).toContain('Barasat</span> · <span');
		expect(html).toContain(
			'(run separately from the online shop) · <a href="https://sahatextile.com/en/contact-us#stores"',
		);
		expect(html).not.toContain('Tripura 799001');
		expect(html).not.toMatch(/\[\[[a-z_]+\]\]/);
	});

	it('leaves the store heading out when there are no stores, and escapes store data', () => {
		expect(storeList([])).toBe('');
		const one = storeList([{ name: 'A & B', address: '1 <Road>, Town 700001' }], 'https://shop.example');
		expect(one).toContain('A &amp; B</span><br>');
		expect(one).toContain('href="https://shop.example/en/contact-us#stores"');
		expect(storeList([{ name: 'C', address: 'D' }])).toContain('href="/en/contact-us#stores"');
	});
});

describe('order_confirmed: the business row (OD7 B5)', () => {
	it('shows the business in the payment panel only for an order bought as a business', () => {
		const t = TEMPLATES.find((x) => x.name === 'order_confirmed');
		const line = 'Rang Mahal Textiles · GSTIN 29AAKFR1234M1ZU';
		expect(renderSample(render(t), { ...t.sample, business_line: line })).toContain(line);
		expect(renderSample(render(t), t.sample)).not.toContain('>Business<');
	});
});

describe('codes: first in the subject and tap-to-select (owner, 22 Dec 2026)', () => {
	it('starts each one-time code subject with the code, and keeps the code out of the page title', () => {
		for (const name of OTP) {
			const template = TEMPLATES.find((t) => t.name === name);
			expect(template.subject, name).toMatch(/^\{\{code\}\} is your Saha Textile /);
			const title = render(template).match(/<title>(.*)<\/title>/)[1];
			expect(title, name).not.toContain('{{');
			expect(title, name).toMatch(/^(Your Saha Textile|Confirm) /);
		}
	});

	it('draws every code as one tap-to-select text node: one-time codes and gift card codes', () => {
		const withCode = TEMPLATES.filter((t) => render(t).includes('{{code}}'));
		expect(withCode.map((t) => t.name)).toEqual([...OTP, 'gift_card_received', 'gift_card_to_give']);
		for (const template of withCode) {
			expect(render(template), template.name).toContain(`;${TAP_TO_SELECT}">{{code}}</`);
			expect(render(template).split('{{code}}'), template.name).toHaveLength(2);
		}
		expect(TAP_TO_SELECT).toContain('-webkit-user-select:all');
	});

	it('never puts a gift card code, or any other variable but a one-time code, first in a subject', () => {
		for (const template of TEMPLATES.filter((t) => !OTP.includes(t.name)))
			expect(template.subject, template.name).not.toContain('{{code}}');
	});

	it('stops iOS from turning a code into a phone link', () => {
		expect(layout({ title: 'Code', preheader: 'Code', body: '' })).toContain(
			'<meta name="format-detection" content="telephone=no">',
		);
	});
});

describe('account links sent by our server (owner, 23 Dec 2026: “Code sends the link”)', () => {
	const LINKS = {
		customer_activation: 'activate_url',
		password_reset: 'reset_url',
		verify_email: 'verify_url',
		admin_invite: 'invite_url',
	};

	it.each(Object.entries(LINKS))('%s’s button opens the link our server sends, %s', (key, variable) => {
		const template = TEMPLATES.find((one) => one.name === key);
		const html = render(template);
		expect(html).toContain(`href="{{${variable}}}"`);
		// The page header and footer still link to the shop's home; only the button's page comes from our server.
		expect(html).not.toMatch(/\[\[shop_origin\]\]\/auth|\[\[admin_origin\]\]/);
		expect(html).not.toContain('{{token}}');
		// The token is still sent on its own while the version that built the link from it is active at MSG91.
		expect(Object.keys(template.variables)).toEqual(expect.arrayContaining([variable, 'token']));
		const { index } = registrable(PRODUCTION);
		const entry = index.find((one) => one.key === key);
		expect(entry.variables).toContain(variable);
		expect(entry.variables).not.toContain('token');
	});

	it('leaves no template linking to the admin, so no values file needs its address', () => {
		expect(TEMPLATES.some((template) => render(template).includes('[[admin_origin]]'))).toBe(false);
		const { problems } = tokenValues({ ...PRODUCTION, admin_origin: undefined });
		expect(problems).toEqual([]);
	});
});

describe('registering with MSG91', () => {
	it('names every template saha_textile_email_<key>, with no version suffix', () => {
		expect(registeredName('otp_login')).toBe('saha_textile_email_otp_login');
	});

	it('lists the templates in the brief’s order, C1 to C30', () => {
		expect(TEMPLATES.map((t) => t.c).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, n) => n + 1));
		const { index } = registrable();
		expect(index.map((entry) => entry.c)).toEqual(Array.from({ length: 30 }, (_, n) => `C${n + 1}`));
		expect(index.slice(0, 2).map((entry) => entry.key)).toEqual(['otp_register', 'otp_login']);
		expect(index.at(-1).key).toBe('payment_reminder');
	});

	it('keeps the environment marks without values, and lists each file once with index.json last', () => {
		const { files, problems } = registrable();
		expect(problems).toEqual([]);
		expect(files).toHaveLength(31);
		expect(files.at(-1)[0]).toBe('index.json');
		expect(files[0]).toEqual(['saha_textile_email_otp_register.html', render(TEMPLATES[0])]);
		expect(files[0][1]).toContain('[[logo_url]]');
	});

	it('fills every mark from the production values, ready to paste into MSG91', () => {
		const { files, index, problems } = registrable(PRODUCTION);
		expect(problems).toEqual([]);
		for (const [file, html] of files.slice(0, -1)) {
			expect(html, file).not.toMatch(/\[\[[a-z_]+\]\]/);
			expect(html, file).toContain(`src="${PRODUCTION.logo_url}"`);
			expect(html, file).toContain(`src="${PRODUCTION.seal_url}"`);
			expect(html, file).toContain(`${PRODUCTION.legal_name} (GSTIN ${PRODUCTION.gstin}).`);
			expect(html, file).toContain(PRODUCTION.shop_address);
			for (const store of PRODUCTION.stores) expect(html, file).toContain(`>${store.name}</span>`);
		}
		expect(JSON.parse(files.at(-1)[1])).toEqual(index);
		const login = index.find((entry) => entry.key === 'otp_login');
		expect(login).toEqual({
			key: 'otp_login',
			name: 'saha_textile_email_otp_login',
			c: 'C2',
			subject: '{{code}} is your Saha Textile sign-in code',
			variables: ['code'],
			file: 'saha_textile_email_otp_login.html',
			bytes: Buffer.byteLength(files.find(([file]) => file === 'saha_textile_email_otp_login.html')[1]),
		});
		expect(
			index.every((entry) => entry.name.startsWith('saha_textile_email_') && entry.file === `${entry.name}.html`),
		).toBe(true);
	});

	it('lists the variables each template uses, as MSG91 finds them', () => {
		const { index } = registrable(PRODUCTION);
		const of = (key) => index.find((entry) => entry.key === key).variables;
		expect(of('order_confirmed')).toEqual(expect.arrayContaining(['items', 'business_line', 'has_cancel_note']));
		expect(of('gift_card_received')).toEqual(expect.arrayContaining(['has_message', 'message', 'card_image_url']));
		expect(of('gift_card_to_give')).not.toContain('add_url');
		expect(of('newsletter_issue')).toEqual(['subject', 'preheader', 'content', 'unsubscribe_url']);
	});

	it('declares every variable a template uses outside its lists', () => {
		for (const template of TEMPLATES) {
			let source = `${template.subject} ${template.preheader} ${render(template)}`;
			for (let before = ''; before !== source;) {
				before = source;
				source = source.replace(/\{\{#each ([a-z_]+)\}\}((?!\{\{#each)[\s\S])*?\{\{\/each\}\}/g, '{{$1}}');
			}
			const used = [...source.matchAll(/\{\{\{?(?:#(?:if|unless|each) )?([a-z][a-z0-9_]*)\}/g)]
				.map((m) => m[1])
				.filter((name) => name !== 'else');
			for (const name of used)
				expect(Object.keys(template.variables), `${template.name} ${name}`).toContain(name);
		}
	});

	it('escapes the trade name and address, and leaves the store list out when there are no stores', () => {
		const { tokens, problems } = tokenValues({ ...PRODUCTION, legal_name: 'A & B <Traders>', stores: [] });
		expect(problems).toEqual([]);
		expect(tokens.legal_name).toBe('A &amp; B &lt;Traders>');
		expect(tokens.store_list).toBe('');
		expect(tokens.logo_url).toBe(PRODUCTION.logo_url);
	});

	it.each([
		[null, 7],
		['production', 7],
		[{ ...PRODUCTION, logo_url: 'http://example.com/logo.png' }, ['logo_url must be an https address']],
		[{ ...PRODUCTION, seal_url: ['https://example.com/seal.png'] }, ['seal_url must be an https address']],
		[{ ...PRODUCTION, gstin: '  ' }, ['gstin must be text']],
		[{ ...PRODUCTION, stores: undefined }, ['stores must be a list of { name, address }']],
		[{ ...PRODUCTION, stores: [null] }, ['stores must be a list of { name, address }']],
		[{ ...PRODUCTION, stores: [{ name: 'Barasat' }] }, ['stores must be a list of { name, address }']],
	])('refuses a values file that lacks a value %#', (values, expected) => {
		const { tokens, problems } = tokenValues(values);
		expect(tokens).toBeNull();
		if (typeof expected === 'number') expect(problems).toHaveLength(expected);
		else expect(problems).toEqual(expected.map((problem) => `values: ${problem}`));
		expect(registrable(values)).toEqual({ files: [], index: [], problems });
	});
});

describe('the newsletter confirmation email (consent brief, 23 Dec 2026)', () => {
	const confirm = TEMPLATES.find((template) => template.name === 'newsletter_confirm');

	it('is transactional, says why it came, and carries no Unsubscribe', () => {
		const html = render(confirm);
		expect(confirm.kind).toBeUndefined();
		expect(html).toContain('this address was entered in the newsletter box on sahatextile.com');
		expect(html).not.toContain('unsubscribe_url');
		expect(Object.keys(confirm.variables)).toEqual(['confirm_url', 'has_welcome_coupon']);
	});

	it('shows the coupon line only while a welcome coupon is offered, naming no code or amount', () => {
		const html = render(confirm);
		const withCoupon = renderSample(html, { confirm_url: '#', has_welcome_coupon: true });
		const without = renderSample(html, { confirm_url: '#', has_welcome_coupon: false });
		expect(withCoupon).toContain('we’ll show you your welcome coupon');
		expect(without).not.toContain('welcome coupon');
		expect(without).toContain('Confirm my email');
	});
});

/** A template's words as a reader sees them: tags out, spaces folded, none before a comma or full stop. */
const wordsOf = (html) =>
	html
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.replace(/ ([,.])/g, '$1')
		.trim();

describe('the payment link email (templates brief j3, version 1.1, approved 24 Dec 2026)', () => {
	const link = TEMPLATES.find((template) => template.name === 'order_payment_link');
	const html = render(link);
	/** Version 1.0, as registered on 22 Dec 2026: three fixed rows where 1.1 has its own; nothing else differs. */
	const TOTALS_1_0 = totals([
		['Subtotal', '{{subtotal}}'],
		['Shipping', '{{shipping}}'],
		['Total to pay', '{{total}}', true],
	]);
	const from = html.indexOf(TOTALS_1_0.slice(0, TOTALS_1_0.indexOf('{{subtotal}}')));
	const until = html.indexOf('</table>', from) + '</table>'.length;
	const html10 = html.slice(0, from) + TOTALS_1_0 + html.slice(until);
	const row = (name, options, price) => ({ image: '', name, options, quantity: '1', price, total: price, note: '' });
	/** What version 1.0 reads, as the server sent it before. */
	const RUPEES = {
		name: 'Kavita',
		order_number: 'ST-2612-810894',
		items: [
			row('Ivory Tussar Silk Saree, Pink Border', '', '₹6,800'),
			row('Bottle Green Katan Silk Saree', '', '₹8,900'),
			row('Grey Paithani Silk Saree', 'With blouse piece', '₹7,250'),
		],
		subtotal: '₹22,950',
		shipping: '₹100',
		total: '₹23,050',
		pays_by: 'card, UPI or net banking',
		pay_url: 'https://sahatextile.com/pay/k8Qz2a',
		valid_until: '30 Dec 2026, 10:42 India time',
	};
	const POUNDS = {
		...RUPEES,
		items: [
			row('Ivory Tussar Silk Saree, Pink Border', '', '£65.45'),
			row('Bottle Green Katan Silk Saree', '', '£85.66'),
			row('Grey Paithani Silk Saree', 'With blouse piece', '£69.78'),
		],
		subtotal: '£220.89',
		shipping: '£23.10',
		total: '£243.99',
		pays_by: 'PayPal balance or card',
	};
	/** What the server adds for version 1.1 when none of its rows applies. */
	const NONE = { discount: '', extra_delivery: '', order_total: '', paid: '', left_later: '', is_part: false };
	const PART = { ...RUPEES, order_total: '₹23,050', paid: '−₹5,000', left_later: '₹8,050', total: '₹10,000' };
	const read = (data, source = html) => wordsOf(renderSample(source, data));

	it.each([
		['rupees', { ...RUPEES, ...NONE, to_pay: '₹23,050' }],
		['pounds', { ...POUNDS, ...NONE, to_pay: '£243.99' }],
		['pounds, for an order in rupees', { ...RUPEES, ...NONE, to_pay: '', total: '£221.86' }],
	])('renders a full payment in %s exactly as version 1.0 does', (_, data) => {
		expect(renderSample(html, data)).toBe(renderSample(html10, data));
		expect(read(data)).toContain(`Shipping ${data.shipping} Total to pay ${data.total} Pay ${data.total}`);
	});

	it('leaves version 1.0 as it was while 1.1 waits: none of the new values reaches it', () => {
		const { order_total: _total, paid: _paid, left_later: _left, ...before } = PART;
		const sent = { ...PART, discount: '−₹500', extra_delivery: '₹150', to_pay: '₹10,000', is_part: true };
		expect(renderSample(html10, sent)).toBe(renderSample(html10, before));
		expect(read(sent, html10)).toContain('Subtotal ₹22,950 Shipping ₹100 Total to pay ₹10,000 Pay ₹10,000');
	});

	it('shows a part payment’s rows, the last one the same as the button', () => {
		expect(read({ ...PART, to_pay: '₹10,000', is_part: true })).toContain(
			'Subtotal ₹22,950 Shipping ₹100 Order total ₹23,050 Already paid −₹5,000 Left to pay later ₹8,050 To pay now ₹10,000 Pay ₹10,000 The link works until',
		);
	});

	it('shows a coupon under Subtotal and a split order’s extra delivery under Shipping', () => {
		expect(
			read({ ...PART, discount: '−₹500', extra_delivery: '₹150', order_total: '₹22,700', is_part: true }),
		).toContain(
			'Subtotal ₹22,950 Discount −₹500 Shipping ₹100 Extra delivery ₹150 Order total ₹22,700 Already paid',
		);
	});

	it('holds the last line of a rupee order’s pound link, for the owner to decide (brief j2)', () => {
		const pounds = { ...RUPEES, ...NONE, shipping: '₹2,400', to_pay: '₹25,350', total: '£243.99' };
		expect(read({ ...pounds, other_currency: true })).toContain(
			'Subtotal ₹22,950 Shipping ₹2,400 Total to pay ₹25,350 You pay £243.99 Pay £243.99',
		);
		expect(read(pounds)).not.toContain('You pay');
	});

	it('draws one strong row, the last, in every case', () => {
		for (const data of [RUPEES, { ...PART, is_part: true }, { ...POUNDS, other_currency: true, to_pay: '₹1' }]) {
			const drawn = renderSample(html, data);
			const table = drawn.slice(drawn.indexOf('>Subtotal<'));
			const rowsDrawn = table.slice(0, table.indexOf('</table>')).split('</tr>').slice(0, -1);
			expect(rowsDrawn.map((one) => one.includes('font-weight:700'))).toEqual([
				...rowsDrawn.slice(1).map(() => false),
				true,
			]);
		}
	});

	it('is registered with its new variables under the same name and subject', () => {
		const { index } = registrable(PRODUCTION);
		expect(index.find((entry) => entry.key === 'order_payment_link')).toMatchObject({
			name: 'saha_textile_email_order_payment_link',
			c: 'C23',
			subject: 'Pay for your Saha Textile order {{order_number}}',
			variables: [
				'name',
				'order_number',
				'items',
				'subtotal',
				'discount',
				'shipping',
				'extra_delivery',
				'order_total',
				'paid',
				'left_later',
				'to_pay',
				'total',
				'is_part',
				'other_currency',
				'pays_by',
				'pay_url',
				'valid_until',
			],
		});
	});
});

describe('the tax invoice email (templates brief round 11, k, approved 24 Dec 2026)', () => {
	const invoice = TEMPLATES.find((template) => template.name === 'tax_invoice');
	const html = render(invoice);
	const PAID = {
		order_number: 'ST-2612-810894',
		invoice_number: 'TI/26-27/000005',
		invoice_date: '23 Dec 2026',
		order_url: 'https://sahatextile.com/account/orders/ST-2612-810894',
		several_invoices: false,
		is_unpaid: false,
		amount: '',
		credit_days: '',
		due_date: '',
		pay_url: '',
	};
	const CREDIT = {
		...PAID,
		order_number: 'ST-2612-632974',
		invoice_number: 'TI/26-27/000006',
		invoice_date: '22 Dec 2026',
		order_url: '',
		is_unpaid: true,
		amount: '₹11,548',
		credit_days: 30,
		due_date: '21 Jan 2027',
	};
	const read = (data) => wordsOf(renderSample(html, data));

	it('tells a paid order its invoice was made after the check, before it ships', () => {
		expect(renderSample(invoice.subject, PAID)).toBe('Tax invoice for your Saha Textile order ST-2612-810894');
		expect(read(PAID)).toContain(
			'Your order ST-2612-810894 has been checked and packed. Its tax invoice is attached to this email as a PDF. We’ll email you again when it ships. Invoice number TI/26-27/000005 Invoice date 23 Dec 2026 You can also download it any time from your order page.',
		);
		expect(read(PAID)).not.toMatch(/dispatched|Amount due|Not paid yet|Pay online|payment link|more than one/);
	});

	it('tells a business on credit what is due and by when, and how to pay without a link', () => {
		expect(renderSample(invoice.subject, CREDIT)).toBe(
			'Saha Textile tax invoice TI/26-27/000006: ₹11,548 due by 21 Jan 2027',
		);
		expect(read(CREDIT)).toContain(
			'Invoice number TI/26-27/000006 Invoice date 22 Dec 2026 Amount due ₹11,548 Payment Not paid yet, on 30 days’ credit Due by 21 Jan 2027 To pay online, reply to this email and we’ll send you a payment link.',
		);
		// A business order has no shop account, so no order page line.
		expect(read(CREDIT)).not.toContain('your order page');
		expect(read(CREDIT)).not.toContain('Pay online ');
	});

	it('shows the pay button only while a payment link is out', () => {
		const withLink = renderSample(html, { ...CREDIT, pay_url: 'https://sahatextile.com/pay/k8Qz2a' });
		expect(withLink).toContain('href="https://sahatextile.com/pay/k8Qz2a"');
		expect(wordsOf(withLink)).toContain('Pay online');
		expect(wordsOf(withLink)).not.toContain('reply to this email');
		// A paid order never shows it, even if a link was left out.
		expect(read({ ...PAID, pay_url: 'https://sahatextile.com/pay/k8Qz2a' })).not.toContain('Pay online');
	});

	it('says so when the order has one invoice for each place it leaves from', () => {
		const sentence =
			'Your order leaves from more than one of our places, so it has one tax invoice for each place. This email carries one of them.';
		expect(read({ ...PAID, several_invoices: true })).toContain(sentence);
		expect(read({ ...CREDIT, several_invoices: true })).toContain(sentence);
		expect(read(PAID)).not.toContain(sentence);
	});

	it('keeps v1.0’s page title and is registered with its new variables', () => {
		expect(html).toContain('<title>Tax invoice for your Saha Textile order</title>');
		const { index } = registrable(PRODUCTION);
		expect(index.find((entry) => entry.key === 'tax_invoice')).toMatchObject({
			name: 'saha_textile_email_tax_invoice',
			c: 'C18',
			variables: [
				'order_number',
				'invoice_number',
				'invoice_date',
				'order_url',
				'several_invoices',
				'is_unpaid',
				'amount',
				'credit_days',
				'due_date',
				'pay_url',
			],
		});
	});
});

describe('the payment reminder email (templates brief round 11, l, schedule set 24 Dec 2026)', () => {
	const reminder = TEMPLATES.find((template) => template.name === 'payment_reminder');
	const html = render(reminder);
	const REM = {
		name: 'Nandini Boutique',
		invoice_number: 'TI/26-27/000006',
		invoice_date: '22 Dec 2026',
		order_number: 'ST-2612-632974',
		amount: '₹11,548',
		due_date: '21 Jan 2027',
		pay_url: '',
	};
	const before = (days) => ({ ...REM, days, is_due_today: false, is_overdue: false });
	const TODAY = { ...REM, days: '0 days', is_due_today: true, is_overdue: false };
	const overdue = (days) => ({ ...REM, days, is_due_today: false, is_overdue: true });
	const read = (data) => wordsOf(renderSample(html, data));
	const BOX =
		'Invoice number TI/26-27/000006 Invoice date 22 Dec 2026 Order ST-2612-632974 Amount due ₹11,548 Due date 21 Jan 2027';

	it.each(['23 days', '21 days', '14 days', '7 days', '3 days', '1 day'])(
		'reads right %s before the due day (weekly, then 7 and 3 days before)',
		(days) => {
			expect(renderSample(reminder.subject, before(days))).toBe(
				'Reminder: ₹11,548 due on 21 Jan 2027 for Saha Textile invoice TI/26-27/000006',
			);
			expect(read(before(days))).toContain(
				`Payment reminder Hello Nandini Boutique, payment for invoice TI/26-27/000006 is due in ${days}, on 21 Jan 2027. ${BOX} A copy of the invoice is attached to this email as a PDF.`,
			);
			expect(read(before(days))).not.toMatch(/Overdue by|soon/);
		},
	);

	it('reads right on the due day, without the days', () => {
		expect(renderSample(reminder.subject, TODAY)).toBe(
			'Due today: ₹11,548 for Saha Textile invoice TI/26-27/000006',
		);
		expect(read(TODAY)).toContain(
			`A payment is due today Hello Nandini Boutique, payment for invoice TI/26-27/000006 is due today, 21 Jan 2027. ${BOX} A copy`,
		);
		expect(read(TODAY)).not.toMatch(/0 days|Overdue by|due in/);
	});

	it.each(['1 day', '2 days', '4 days'])('reads right %s past the due day (every other day)', (days) => {
		expect(renderSample(reminder.subject, overdue(days))).toBe(
			'Overdue: ₹11,548 for Saha Textile invoice TI/26-27/000006',
		);
		expect(read(overdue(days))).toContain(
			`A payment is overdue Hello Nandini Boutique, payment for invoice TI/26-27/000006 was due on 21 Jan 2027, ${days} ago. ${BOX} Overdue by ${days} A copy`,
		);
	});

	it('offers the pay button only while a payment link is out, else the reply line', () => {
		expect(read(before('3 days'))).toContain(
			'To pay online, reply to this email and we’ll send you a payment link.',
		);
		const withLink = renderSample(html, { ...overdue('2 days'), pay_url: 'https://sahatextile.com/pay/k8Qz2a' });
		expect(withLink).toContain('href="https://sahatextile.com/pay/k8Qz2a"');
		expect(wordsOf(withLink)).not.toContain('reply to this email and we’ll send you a payment link');
	});

	it('is a transactional C30 email that says why it came, with no Unsubscribe', () => {
		expect(reminder.kind).toBeUndefined();
		expect(html).not.toContain('unsubscribe_url');
		expect(wordsOf(html)).toContain(
			'You’re getting this email because this address is the accounts contact of a business that buys from Saha Textile on credit.',
		);
		expect(wordsOf(html)).toContain(
			'We send these reminders before and after a credit invoice’s due date until it is paid. Already paid? Thank you: a payment can take a day or two to reach our books. Reply with its reference and we’ll match it.',
		);
		expect(html).toContain('<title>Payment reminder from Saha Textile</title>');
		const { index } = registrable(PRODUCTION);
		expect(index.find((entry) => entry.key === 'payment_reminder')).toMatchObject({
			name: 'saha_textile_email_payment_reminder',
			c: 'C30',
			variables: [
				'name',
				'invoice_number',
				'invoice_date',
				'order_number',
				'amount',
				'due_date',
				'days',
				'is_due_today',
				'is_overdue',
				'pay_url',
			],
		});
	});
});
