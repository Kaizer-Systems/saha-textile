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

describe('the 29 MSG91 email templates', () => {
	it('has every template once, including order_payment_link, payment_receipt and order_extra_delivery', () => {
		const names = TEMPLATES.map((template) => template.name);
		expect(names).toHaveLength(29);
		expect(new Set(names).size).toBe(29);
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
			]),
		);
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

	it('lists the templates in the brief’s order, C1 to C29', () => {
		expect(TEMPLATES.map((t) => t.c).sort((a, b) => a - b)).toEqual(Array.from({ length: 29 }, (_, n) => n + 1));
		const { index } = registrable();
		expect(index.map((entry) => entry.c)).toEqual(Array.from({ length: 29 }, (_, n) => `C${n + 1}`));
		expect(index.slice(0, 2).map((entry) => entry.key)).toEqual(['otp_register', 'otp_login']);
		expect(index.at(-1).key).toBe('newsletter_confirm');
	});

	it('keeps the environment marks without values, and lists each file once with index.json last', () => {
		const { files, problems } = registrable();
		expect(problems).toEqual([]);
		expect(files).toHaveLength(30);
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
