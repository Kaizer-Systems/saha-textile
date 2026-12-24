// The 30 Saha Textile email templates (22 from the message-templates document + 8 new: order_payment_link,
// payment_receipt, order_extra_delivery, the gift card's three, the newsletter's confirmation and the payment
// reminder). Each has: name (registered in MSG91 as saha_textile_email_<name>, see register.mjs), c (its row in the
// MSG91 templates brief, C1–C30, the order it is registered in), subject, preheader, group, the variables our server
// sends, the body, and sample values used only for previews.
import {
	layout,
	h1,
	p,
	small,
	code,
	panel,
	rows,
	items,
	totals,
	totalRows,
	button,
	C,
	TAP_TO_SELECT,
} from './layout.mjs';

/** A rows() table whose last row shows only when the variable is set. */
const lastRowIf = (table, variable) => {
	const last = table.lastIndexOf('<tr>');
	return `${table.slice(0, last)}{{#if ${variable}}}${table.slice(last, -'</table>'.length)}{{/if}}</table>`;
};
const A = (href, t) => `<a href="${href}" style="color:${C.brand};text-decoration:underline">${t}</a>`;
/**
 * How a business on credit can pay an invoice: the pay button while staff have a payment link out for the order
 * (`pay_url`), else a line saying how to ask for one. Never a gateway's own address: `pay_url` is our /pay/ page.
 */
const payOnline =
	'{{#if pay_url}}' +
	button('{{pay_url}}', 'Pay online') +
	'{{else}}' +
	p('To pay online, reply to this email and we’ll send you a payment link.') +
	'{{/if}}';
/** The payment link email's last line: what the gateway takes, for all that is due or for a part of it. */
const TO_PAY = '{{#if is_part}}To pay now{{else}}Total to pay{{/if}}';
const IMG = (n) => `[[preview_assets]]/p${n}.jpg`;
const ITEMS = [
	{
		image: IMG(1),
		name: 'Red Banarasi Katan Silk Saree',
		options: 'Colour: Red · With blouse piece',
		quantity: '2',
		price: '₹10,200',
		total: '₹20,400',
		note: '',
	},
	{
		image: IMG(3),
		name: 'Bengal Cotton Tant Saree',
		options: '',
		quantity: '1',
		price: '₹2,450',
		total: '₹2,450',
		note: '',
	},
];
const ORDER = { order_number: 'ST-2611-503377', order_url: '[[shop_origin]]/account/orders/ST-2611-503377' };

/**
 * A one-time code email. The subject starts with the code, so the inbox line and the phone's notification show it
 * without opening the email (and mail apps that offer their own "copy code" find it); in the body it is tap-to-select
 * (owner, 22 Dec 2026: "Code first in subject + tap-to-select"). `title` is the page title, which never shows the code.
 */
const otp = (name, c, subject, title, heading, lead) => ({
	name,
	c,
	group: 'Account',
	subject,
	title,
	preheader: 'Your code is inside. It works for 10 minutes.',
	variables: { code: '6-digit code' },
	body:
		h1(heading) +
		p(lead) +
		code('{{code}}') +
		p('It works for 10 minutes. Never share it: Saha Textile staff will never ask you for it.') +
		small('If you didn’t ask for this code, you can ignore this email; nothing changes without it.'),
	sample: { code: '482913' },
});

/**
 * The fixed lines around a marketing email's own words: a name and a line on top, and why it is sent below. MSG91 rejected
 * the newsletter and the sale and launch email on 23 Dec 2026 (“Content Insufficient: Kindly add some more static content
 * to clarify the use-case of the template.”): a template must say in fixed words what it is and why the reader gets it.
 */
const masthead = (name, line) =>
	p(`<b style="color:${C.head}">${name}</b><br>${line}`, { size: 14, lh: 22, color: C.muted, mb: 18 });

/** A gift card's code as text: kept on one line and tap-to-select, like a one-time code (owner, 22 Dec 2026). */
const giftCode = `<b style="font-family:'SFMono-Regular', Menlo, Consolas, monospace;letter-spacing:1px;white-space:nowrap;${TAP_TO_SELECT}">{{code}}</b>`;

export const TEMPLATES = [
	otp(
		'otp_register',
		1,
		'{{code}} is your Saha Textile sign-up code',
		'Your Saha Textile sign-up code',
		'Finish signing up',
		'Use this code to finish creating your Saha Textile account:',
	),
	otp(
		'otp_login',
		2,
		'{{code}} is your Saha Textile sign-in code',
		'Your Saha Textile sign-in code',
		'Your sign-in code',
		'Use this code to sign in to Saha Textile:',
	),
	otp(
		'otp_step_up',
		3,
		'{{code}} is your Saha Textile code to confirm it is you',
		'Confirm it is you: your Saha Textile code',
		'Confirm it’s you',
		'You’re changing something important on your account. Use this code to confirm it’s you:',
	),
	otp(
		'otp_change_contact',
		4,
		'{{code}} is your Saha Textile code to confirm your new email address',
		'Confirm your new email address',
		'Confirm your new email address',
		'This address was added to a Saha Textile account. Use this code to confirm it:',
	),
	{
		name: 'contact_change_requested',
		c: 5,
		group: 'Account',
		subject: 'A change was requested on your Saha Textile account',
		preheader: 'If this wasn’t you, tell us straight away.',
		variables: { field: 'what is changing, e.g. “mobile number”', masked_value: 'the new value, partly hidden' },
		body:
			h1('A change was requested on your account') +
			p('Someone asked to change the {{field}} on your Saha Textile account to {{masked_value}}.') +
			panel(
				'<b>Was this you?</b> Then there’s nothing to do. If it wasn’t, reply to this email or call us straight away and we’ll stop the change.',
				'warn',
			) +
			small('We send this to your current details so a change can never happen without you knowing.'),
		sample: { field: 'mobile number', masked_value: '•••• •• 4417' },
	},
	{
		name: 'customer_activation',
		c: 6,
		group: 'Account',
		subject: 'Activate your Saha Textile account',
		preheader: 'Our team created an account for you. Set your password to start.',
		variables: {
			name: 'first name',
			activate_url: 'the shop’s activation page, with the token (sent by our server)',
			token: 'the token alone, for the version that built the link itself, until it is retired',
		},
		body:
			h1('Welcome, {{name}}') +
			p(
				'Our team created a Saha Textile account for you, so you can follow your orders and shop faster. Set a password to activate it.',
			) +
			button('{{activate_url}}', 'Activate my account') +
			small(
				'The link works for 48 hours. If you weren’t expecting this, ignore it and the account stays inactive.',
			),
		sample: { name: 'Kavita', activate_url: '#' },
	},
	{
		name: 'password_reset',
		c: 7,
		group: 'Account',
		subject: 'Reset your Saha Textile password',
		preheader: 'The link works for 30 minutes.',
		variables: {
			reset_url: 'the page to choose a new password, with the token: the shop’s, or the admin’s for staff',
			token: 'the token alone, for the version that built the link itself, until it is retired',
		},
		body:
			h1('Reset your password') +
			p('We got a request to reset the password on your Saha Textile account.') +
			button('{{reset_url}}', 'Choose a new password') +
			small(
				'The link works for 30 minutes. If you didn’t ask for this, ignore this email; your password stays the same.',
			),
		sample: { reset_url: '#' },
	},
	{
		name: 'verify_email',
		c: 8,
		group: 'Account',
		subject: 'Verify your email address for Saha Textile',
		preheader: 'One click and you’re done.',
		variables: {
			verify_url: 'the shop’s email check page, with the token (sent by our server)',
			token: 'the token alone, for the version that built the link itself, until it is retired',
		},
		body:
			h1('Verify your email address') +
			p('Please confirm this is your email address, so order updates reach you.') +
			button('{{verify_url}}', 'Verify my email') +
			small('The link works for 24 hours.'),
		sample: { verify_url: '#' },
	},
	{
		name: 'admin_invite',
		c: 9,
		group: 'Account',
		subject: 'You are invited to the Saha Textile admin',
		preheader: 'Accept within 7 days.',
		variables: {
			invite_url: 'the admin’s accept page, with the token (sent by our server)',
			token: 'the token alone, for the version that built the link itself, until it is retired',
			role: 'role name',
		},
		body:
			h1('You’re invited to the Saha Textile admin') +
			p('You’ve been invited to join the Saha Textile team as <b>{{role}}</b>.') +
			button('{{invite_url}}', 'Accept the invitation') +
			small('The invitation works for 7 days. If you weren’t expecting it, ignore this email.'),
		sample: { invite_url: '#', role: 'Store manager' },
	},
	{
		name: 'order_confirmed',
		c: 10,
		group: 'Orders',
		subject: 'Your Saha Textile order {{order_number}} is confirmed',
		preheader: 'Thank you! Here’s everything you ordered.',
		variables: {
			order_number: 'order number',
			order_date: 'date',
			items: 'each item: image, name, options, quantity, price, total, note',
			subtotal: 'formatted',
			shipping: 'formatted',
			shipping_note: 'why that shipping charge',
			gst_note: 'e.g. “Included”',
			total: 'formatted, in the paid currency',
			payment_line: 'how it was or will be paid',
			delivery_address: 'one line',
			business_line: 'bought as a business: its name and GSTIN or tax ID, one line; empty for a personal order',
			order_url: 'link to the order page',
			has_cancel_note: 'true when some items can’t be cancelled once work starts',
		},
		body:
			h1('Thank you for your order') +
			p('Order <b>{{order_number}}</b> · {{order_date}}. We’ll email you again when it ships.') +
			items() +
			totals([
				['Subtotal', '{{subtotal}}'],
				[`Shipping<br><span style="font-size:12px;color:${C.muted}">{{shipping_note}}</span>`, '{{shipping}}'],
				['GST', '{{gst_note}}'],
				['Total', '{{total}}', true],
			]) +
			panel(
				// OD7 B5 (approved 30 Nov): the Business row only for an order bought as a business, in the same table so
				// its value lines up with the rows above.
				lastRowIf(
					rows([
						['Payment', '{{payment_line}}'],
						['Delivering to', '{{delivery_address}}'],
						['Business', '{{business_line}}'],
					]),
					'business_line',
				),
			) +
			'{{#if has_cancel_note}}' +
			small('Made-to-order and stitched pieces can’t be cancelled once we start working on them.') +
			'{{/if}}' +
			button('{{order_url}}', 'View your order'),
		sample: {
			...ORDER,
			order_date: '18 Nov 2026',
			items: ITEMS,
			subtotal: '₹22,850',
			shipping: '₹200',
			shipping_note: '2 discounted pieces × ₹100; full-price pieces ship free',
			gst_note: 'Included',
			total: '₹23,050',
			payment_line: 'Paid ₹23,050 by card',
			delivery_address: 'Rina Das, 3 Southern Avenue, Kolkata 700029',
			business_line: '',
			has_cancel_note: false,
		},
	},
	{
		name: 'order_payment_link',
		c: 23,
		group: 'Orders',
		isNew: true,
		subject: 'Pay for your Saha Textile order {{order_number}}',
		preheader: 'Your order is ready. Pay securely with the link inside.',
		variables: {
			name: 'first name',
			order_number: 'order number',
			items: 'as in order_confirmed',
			subtotal: 'formatted, in the order’s currency, as every row but the last',
			discount: 'what coupons took off, “−₹500”; empty without one',
			shipping: 'formatted',
			extra_delivery: 'what a split order’s later parcels add for delivery; empty without any',
			order_total:
				'what the order comes to; empty when the link asks for exactly that, so a full payment shows one total',
			paid: 'what was paid already, less any refund, “−₹5,000”; empty when nothing was',
			left_later: 'what stays due after this link; empty when it asks for all that is due',
			to_pay: 'what the link asks, in the order’s currency; read only with other_currency',
			total: 'what the link asks, in the link’s own currency: the last line and the button',
			is_part: 'true when the link asks for a part of the order’s total (something was paid, or stays due)',
			other_currency:
				'true when the link’s currency is not the order’s; not sent yet (brief j2 waits for the owner)',
			pays_by: 'e.g. “card, UPI or net banking” or “PayPal balance or card”',
			pay_url: 'our pay page (sahatextile.com/pay/…)',
			valid_until: 'date and time',
		},
		body:
			h1('Your order is ready to pay') +
			p(
				'Hello {{name}}, here is the order we put together for you. Pay with {{pays_by}} using the button below.',
			) +
			items() +
			// Version 1.1 (templates brief j3, approved 24 Dec 2026): the rows add up to what the gateway takes. Each shows
			// only when the server gives it a value, so a full payment in the order's own currency reads word for word as
			// version 1.0. The last line is always the link's own amount, the same as the button.
			totals(
				[
					['Subtotal', '{{subtotal}}'],
					['Discount', '{{discount}}', false, 'discount'],
					['Shipping', '{{shipping}}'],
					['Extra delivery', '{{extra_delivery}}', false, 'extra_delivery'],
					['Order total', '{{order_total}}', false, 'order_total'],
					['Already paid', '{{paid}}', false, 'paid'],
					['Left to pay later', '{{left_later}}', false, 'left_later'],
				],
				// j2, a rupee order with a link in pounds, waits for the owner's answer: the server never sends
				// other_currency, so "You pay £…" never shows. It is here so that a yes needs no second MSG91 approval.
				`{{#if other_currency}}${totalRows([
					[TO_PAY, '{{to_pay}}'],
					['You pay', '{{total}}', true],
				])}{{else}}${totalRows([[TO_PAY, '{{total}}', true]])}{{/if}}`,
			) +
			button('{{pay_url}}', 'Pay {{total}}') +
			small(
				'The link works until {{valid_until}}, and the price stays as shown until then. It opens our own page at sahatextile.com; we never ask for card details by email.',
			),
		sample: {
			name: 'Kavita',
			order_number: 'ST-2611-810894',
			items: [
				{
					image: IMG(2),
					name: 'Blush Pink Georgette Saree',
					options: '',
					quantity: '1',
					price: '₹6,800',
					total: '₹6,800',
				},
				{
					image: IMG(1),
					name: 'Maroon Temple Border Silk',
					options: 'MRP ₹9,800',
					quantity: '1',
					price: '₹8,900',
					total: '₹8,900',
				},
			],
			subtotal: '₹15,700',
			shipping: '₹100',
			total: '₹15,800',
			pays_by: 'card, UPI or net banking',
			pay_url: '#',
			valid_until: '27 Nov, 3:02 pm',
		},
	},
	{
		// Delivery charges brief SC3 (approved 30 Nov; owner: add it to the templates to register): a split's extra
		// delivery charge, asked with our pay link. Until MSG91 approves it, order_payment_link goes instead.
		name: 'order_extra_delivery',
		c: 25,
		group: 'Orders',
		isNew: true,
		// As registered in the message-templates document (email 25, 30 Nov).
		subject: 'Extra delivery for your Saha Textile order {{order_number}}',
		preheader: 'Part of your order is coming in a separate parcel. Pay the extra delivery with the link inside.',
		variables: {
			name: 'first name',
			order_number: 'order number',
			first_shipped_on: 'the day the first parcel left',
			parcel_number: 'the parcel sent separately, e.g. “2”',
			parcel_items: 'what that parcel holds, e.g. “1 × Traditional Katan Banarasi Saree”',
			amount: 'the extra delivery charge, formatted',
			pay_url: 'our pay page (sahatextile.com/pay/…)',
			valid_until: 'date and time',
		},
		body:
			h1('Extra delivery for your order') +
			p(
				'Hello {{name}}, your order <b>{{order_number}}</b> is coming in more than one parcel. The first left on {{first_shipped_on}}. Sending the rest separately costs <b>{{amount}}</b> more for delivery.',
			) +
			panel(
				rows([
					['Order', '{{order_number}}'],
					['Parcel {{parcel_number}}', '{{parcel_items}}'],
					['Extra delivery', '{{amount}}'],
				]),
			) +
			button('{{pay_url}}', 'Pay {{amount}}') +
			small(
				'The link works until {{valid_until}}. It opens our own page at sahatextile.com; we never ask for card details by email.',
			),
		sample: {
			name: 'Kavya',
			order_number: 'ST-2611-775359',
			first_shipped_on: '30 Nov 2026',
			parcel_number: '2',
			parcel_items: '1 × Traditional Katan Banarasi Saree',
			amount: '₹150',
			pay_url: '#',
			valid_until: '7 Dec, 3:27 pm',
		},
	},
	{
		name: 'payment_not_completed',
		c: 11,
		group: 'Orders',
		subject: 'Your payment for order {{order_number}} did not go through',
		preheader: 'Your order isn’t confirmed yet. You can try again.',
		variables: { order_number: 'order number', retry_url: 'link back to pay' },
		body:
			h1('Your payment didn’t go through') +
			p(
				'The payment for order <b>{{order_number}}</b> wasn’t completed, so the order isn’t confirmed yet and the pieces aren’t held.',
			) +
			p('If your bank took any money, it returns it automatically.') +
			button('{{retry_url}}', 'Try again'),
		sample: { order_number: 'ST-2611-688796', retry_url: '#' },
	},
	{
		name: 'order_on_backorder',
		c: 12,
		group: 'Orders',
		subject: 'An item in your order {{order_number}} is on backorder',
		preheader: 'Here’s when it will be sent, and how to cancel it free.',
		variables: {
			order_number: 'order number',
			items: 'the backordered items',
			dispatch_date: 'expected dispatch date',
			order_url: 'link to the order page',
		},
		body:
			h1('An item is on backorder') +
			p('Thank you for order <b>{{order_number}}</b>. This piece is being made or restocked for you:') +
			items() +
			panel(
				rows([
					['Expected dispatch', '<b>{{dispatch_date}}</b>'],
					['Changed your mind?', 'You can cancel it free until it is packed.'],
				]),
			) +
			button('{{order_url}}', 'View or cancel'),
		sample: { ...ORDER, items: [ITEMS[0]], dispatch_date: '5 Dec 2026' },
	},
	{
		name: 'order_refunded_sold_out',
		c: 13,
		group: 'Orders',
		subject: 'Sorry, an item in your order {{order_number}} sold out',
		preheader: 'We’ve refunded you in full.',
		variables: {
			order_number: 'order number',
			amount: 'refunded amount',
			sold_out_items: 'the items that sold out',
			similar_url: 'one link to similar pieces',
		},
		body:
			h1('Sorry, it sold out') +
			p('Your payment for order <b>{{order_number}}</b> reached us after this piece sold out:') +
			items('sold_out_items') +
			panel(
				'We’ve refunded the full <b>{{amount}}</b> to the way you paid. Your bank may take a few working days to show it.',
			) +
			p(`Looking for something like it? ${A('{{similar_url}}', 'See similar pieces')}.`),
		sample: { ...ORDER, amount: '₹23,050', sold_out_items: [ITEMS[0]], similar_url: '#' },
	},
	{
		// OD11 (split shipments, brief approved 28 Nov, M1–M3): one parcel reads as before with its counts; each
		// parcel of a split order says how many of the order's items it holds, and the last says the rest has left.
		name: 'order_shipped',
		c: 14,
		group: 'Orders',
		subject:
			'{{#if is_split}}{{parcel_items}} of {{order_items}} items from order {{order_number}} have shipped{{else}}Your Saha Textile order {{order_number}} has shipped{{/if}}',
		preheader: 'It’s on its way. Tracking details inside.',
		variables: {
			order_number: 'order number',
			courier_name: 'courier',
			tracking_number: 'tracking number',
			has_tracking_url: 'true when a tracking link was given',
			tracking_url: 'tracking link',
			order_url: 'link to the order page',
			parcel_number: 'this parcel’s number (ST-2611-482190/P1)',
			parcel_items: 'items in this parcel',
			order_items: 'items on the order',
			done_items: 'items shipped so far',
			is_split: 'true when the order goes in more than one parcel',
			all_done: 'true when every item has now shipped',
		},
		body:
			'{{#if is_split}}' +
			h1('{{#if all_done}}The rest of your order is on its way{{else}}Part of your order is on its way{{/if}}') +
			p(
				'Order <b>{{order_number}}</b> is going in more than one parcel. This one holds <b>{{parcel_items}}</b> of your <b>{{order_items}}</b> items.',
			) +
			'{{else}}' +
			h1('Your order is on its way') +
			p('Order <b>{{order_number}}</b> has left our shop.') +
			'{{/if}}' +
			panel(
				rows([
					['Parcel', '{{parcel_number}}'],
					['Courier', '{{courier_name}}'],
					['Tracking number', '<b>{{tracking_number}}</b>'],
					['Shipped so far', '{{done_items}} of {{order_items}} items'],
				]),
			) +
			'{{#if is_split}}{{#if all_done}}' +
			small('Every item has now left our shop. Each parcel has its own tracking on your order page.') +
			'{{else}}' +
			small('We’ll email and text you again when the rest leave.') +
			'{{/if}}{{/if}}' +
			'{{#if has_tracking_url}}' +
			button('{{tracking_url}}', 'Track this parcel') +
			'{{else}}' +
			button('{{order_url}}', 'View your order') +
			'{{/if}}',
		sample: {
			...ORDER,
			courier_name: 'DTDC',
			tracking_number: 'D47512398',
			has_tracking_url: true,
			tracking_url: '#',
			parcel_number: 'ST-2611-482190/P1',
			parcel_items: 2,
			order_items: 5,
			done_items: 2,
			is_split: true,
			all_done: false,
		},
	},
	{
		// OD11 (M4–M5): a parcel of a split order says how many items have arrived; the last says the whole order has.
		name: 'order_delivered',
		c: 15,
		group: 'Orders',
		subject:
			'{{#if all_done}}Your Saha Textile order {{order_number}} was delivered{{else}}{{done_items}} of {{order_items}} items from order {{order_number}} delivered{{/if}}',
		preheader: 'We hope you love it.',
		variables: {
			order_number: 'order number',
			order_url: 'link to the order page',
			parcel_number: 'this parcel’s number',
			order_items: 'items on the order',
			done_items: 'items delivered so far',
			is_split: 'true when the order went in more than one parcel',
			all_done: 'true when every item has now been delivered',
		},
		body:
			'{{#if all_done}}' +
			h1('Delivered. We hope you love it!') +
			p(
				'{{#if is_split}}The last parcel of order <b>{{order_number}}</b> has arrived: all <b>{{order_items}}</b> items are with you.{{else}}Order <b>{{order_number}}</b> has been delivered. Thank you for shopping with Saha Textile.{{/if}}',
			) +
			'{{else}}' +
			h1('Part of your order has arrived') +
			p(
				'Parcel <b>{{parcel_number}}</b> of order <b>{{order_number}}</b> was delivered: <b>{{done_items}}</b> of your <b>{{order_items}}</b> items are with you. The rest are on their way.',
			) +
			'{{/if}}' +
			p('If anything isn’t right, reply to this email and we’ll help.') +
			button('{{order_url}}', 'View your order'),
		sample: {
			...ORDER,
			parcel_number: 'ST-2611-482190/P1',
			order_items: 5,
			done_items: 2,
			is_split: true,
			all_done: false,
		},
	},
	{
		name: 'order_cancelled',
		c: 16,
		group: 'Orders',
		subject: 'Your Saha Textile order {{order_number}} was cancelled',
		preheader: 'Here’s what happens to your payment.',
		variables: {
			order_number: 'order number',
			has_refund: 'true when money goes back',
			refund_line: 'e.g. “₹23,050 goes back to the card or UPI you paid with.”',
			order_url: 'link to the order page',
		},
		body:
			h1('Your order was cancelled') +
			p('Order <b>{{order_number}}</b> has been cancelled.') +
			'{{#if has_refund}}' +
			panel('{{refund_line}} We’ll email you again when the refund is processed.') +
			'{{/if}}' +
			button('{{order_url}}', 'View your order'),
		sample: { ...ORDER, has_refund: true, refund_line: '₹23,050 goes back to the card or UPI you paid with.' },
	},
	{
		name: 'refund_processed',
		c: 17,
		group: 'Orders',
		subject: 'Your refund for order {{order_number}} has been processed',
		preheader: 'Your bank may take a few working days to show it.',
		variables: { order_number: 'order number', amount: 'refunded amount', method_line: 'where it went' },
		body:
			h1('Your refund is on its way') +
			panel(
				rows([
					['Order', '{{order_number}}'],
					['Refund', '<b>{{amount}}</b>'],
					['Sent to', '{{method_line}}'],
				]),
			) +
			p('Your bank may take a few working days to show it.'),
		sample: { ...ORDER, amount: '₹23,050', method_line: 'the card you paid with' },
	},
	{
		// Templates brief round 11, k (approved 24 Dec 2026): the invoice is made from the checked stock-out note, before
		// dispatch, one per place the order leaves from. A business on credit gets it unpaid, with what is due and by when
		// (invoice date + its credit days); a pay button only while staff have a payment link out; the order page line
		// only when the order has a shop account (a business order has none).
		name: 'tax_invoice',
		c: 18,
		group: 'Orders',
		subject:
			'{{#if is_unpaid}}Saha Textile tax invoice {{invoice_number}}: {{amount}} due by {{due_date}}{{else}}Tax invoice for your Saha Textile order {{order_number}}{{/if}}',
		// The page title (never shown in the inbox) stays as v1.0's, made from its one subject.
		title: 'Tax invoice for your Saha Textile order',
		preheader: 'Your GST invoice is attached as a PDF.',
		variables: {
			order_number: 'order number',
			invoice_number: 'invoice number',
			invoice_date: 'date',
			order_url: 'link to the order page; empty for an order with no shop account (a business order)',
			several_invoices: 'true when the order leaves from more than one of our places (one invoice each)',
			is_unpaid: 'true for a business on credit whose invoice is not paid yet',
			amount: 'what is due on this invoice, formatted ₹',
			credit_days: 'the business’s credit days',
			due_date: 'invoice date plus the credit days',
			pay_url: 'the order’s live payment link (sahatextile.com/pay/…), only when staff made one',
		},
		body:
			h1('Your tax invoice') +
			p(
				'Your order <b>{{order_number}}</b> has been checked and packed. Its tax invoice is attached to this email as a PDF. We’ll email you again when it ships.',
			) +
			'{{#if several_invoices}}' +
			p(
				'Your order leaves from more than one of our places, so it has one tax invoice for each place. This email carries one of them.',
			) +
			'{{/if}}' +
			'{{#if is_unpaid}}' +
			panel(
				rows([
					['Invoice number', '{{invoice_number}}'],
					['Invoice date', '{{invoice_date}}'],
					['Amount due', '<b>{{amount}}</b>'],
					['Payment', 'Not paid yet, on {{credit_days}} days’ credit'],
					['Due by', '<b>{{due_date}}</b>'],
				]),
			) +
			payOnline +
			'{{else}}' +
			panel(
				rows([
					['Invoice number', '{{invoice_number}}'],
					['Invoice date', '{{invoice_date}}'],
				]),
			) +
			'{{/if}}' +
			'{{#if order_url}}' +
			p(`You can also download it any time from ${A('{{order_url}}', 'your order page')}.`) +
			'{{/if}}',
		sample: {
			...ORDER,
			invoice_number: 'TI/26-27/000006',
			invoice_date: '22 Dec 2026',
			order_url: '',
			several_invoices: false,
			is_unpaid: true,
			amount: '₹11,548',
			credit_days: 30,
			due_date: '21 Jan 2027',
			pay_url: '',
		},
	},
	{
		// Templates brief round 11, l (schedule set by the owner, 24 Dec 2026; the template left to our judgement): one
		// email for every reminder of a tax invoice on credit, worded by two flags. Before the due day (weekly from the
		// first send, then 7 and 3 days before) it reads "is due in {{days}}"; on the day, is_due_today; once past it
		// (every other day), is_overdue: "was due on …, {{days}} ago". `days` is the whole phrase, "1 day" or "3 days".
		// The heading before the due day is a plain "Payment reminder", not the drawn "A payment is due soon", because
		// the first weekly reminders go weeks ahead of the due day, where "soon" reads wrong.
		name: 'payment_reminder',
		c: 30,
		group: 'Orders',
		isNew: true,
		// The three subjects share their ending, written once: MSG91 takes at most 255 characters (SUBJECT_MAX).
		subject:
			'{{#if is_overdue}}Overdue: {{amount}} for{{else}}{{#if is_due_today}}Due today: {{amount}} for{{else}}Reminder: {{amount}} due on {{due_date}} for{{/if}}{{/if}} Saha Textile invoice {{invoice_number}}',
		title: 'Payment reminder from Saha Textile',
		preheader: 'A reminder about an invoice on credit. A copy of the invoice is attached.',
		variables: {
			name: 'the business’s name (trade name, else legal name), as the payment receipt uses it',
			invoice_number: 'invoice number',
			invoice_date: 'date',
			order_number: 'order number',
			amount: 'what is still due on this invoice, formatted ₹',
			due_date: 'invoice date plus the credit days',
			days: 'e.g. “3 days”, “1 day”: until the due date, or since it when overdue',
			is_due_today: 'true on the due date',
			is_overdue: 'true after the due date',
			pay_url: 'the order’s live payment link (sahatextile.com/pay/…), only when staff made one',
		},
		why: 'You’re getting this email because this address is the accounts contact of a business that buys from Saha Textile on credit.',
		body:
			'{{#if is_overdue}}' +
			h1('A payment is overdue') +
			p(
				'Hello {{name}}, payment for invoice <b>{{invoice_number}}</b> was due on <b>{{due_date}}</b>, {{days}} ago.',
			) +
			'{{else}}{{#if is_due_today}}' +
			h1('A payment is due today') +
			p('Hello {{name}}, payment for invoice <b>{{invoice_number}}</b> is due today, <b>{{due_date}}</b>.') +
			'{{else}}' +
			h1('Payment reminder') +
			p(
				'Hello {{name}}, payment for invoice <b>{{invoice_number}}</b> is due in {{days}}, on <b>{{due_date}}</b>.',
			) +
			'{{/if}}{{/if}}' +
			panel(
				lastRowIf(
					rows([
						['Invoice number', '{{invoice_number}}'],
						['Invoice date', '{{invoice_date}}'],
						['Order', '{{order_number}}'],
						['Amount due', '<b>{{amount}}</b>'],
						['Due date', '{{due_date}}'],
						['Overdue by', '<b>{{days}}</b>'],
					]),
					'is_overdue',
				),
			) +
			p('A copy of the invoice is attached to this email as a PDF.') +
			payOnline +
			small(
				'We send these reminders before and after a credit invoice’s due date until it is paid. Already paid? Thank you: a payment can take a day or two to reach our books. Reply with its reference and we’ll match it.',
			),
		sample: {
			name: 'Nandini Boutique',
			invoice_number: 'TI/26-27/000006',
			invoice_date: '22 Dec 2026',
			order_number: 'ST-2612-632974',
			amount: '₹11,548',
			due_date: '21 Jan 2027',
			days: '3 days',
			is_due_today: false,
			is_overdue: false,
			pay_url: '',
		},
	},
	{
		name: 'payment_receipt',
		c: 24,
		group: 'Orders',
		isNew: true,
		subject: 'Payment received: {{amount}}, thank you',
		preheader: 'Your payment receipt from Saha Textile.',
		variables: {
			name: 'name or business name',
			amount: 'formatted ₹ amount',
			method_line: 'e.g. “Bank transfer (NEFT) · UTR SBIN…”',
			received_on: 'date',
			for_line: 'the order(s) it pays',
			has_balance: 'true for business accounts',
			balance_line: 'e.g. “Balance on your account: ₹0”',
		},
		body:
			h1('Payment received, thank you') +
			p('Hello {{name}}, we’ve received your payment.') +
			panel(
				rows([
					['Amount', '<b>{{amount}}</b>'],
					['Paid by', '{{method_line}}'],
					['Received on', '{{received_on}}'],
					['For', '{{for_line}}'],
				]),
			) +
			'{{#if has_balance}}' +
			p('{{balance_line}}') +
			'{{/if}}' +
			small('Keep this email as your receipt.'),
		sample: {
			name: 'Bose Boutique',
			amount: '₹18,400',
			method_line: 'Bank transfer (NEFT) · UTR SBIN52026112000981',
			received_on: '20 Nov 2026',
			for_line: 'Order ST-2611-482190',
			has_balance: true,
			balance_line: 'Balance on your account: ₹0.',
		},
	},
	{
		name: 'product_question_answered',
		c: 19,
		group: 'Shop',
		subject: 'Your question about a Saha Textile product was answered',
		preheader: 'See our answer on the product page.',
		variables: { product_name: 'product name', question: 'the question asked', product_url: 'link to the answer' },
		body:
			h1('We answered your question') +
			p('You asked about <b>{{product_name}}</b>:') +
			panel('“{{question}}”') +
			button('{{product_url}}', 'Read the answer'),
		sample: {
			product_name: 'Red Banarasi Katan Silk Saree',
			question: 'Does it come with a blouse piece?',
			product_url: '#',
		},
	},
	{
		name: 'back_in_stock',
		c: 20,
		group: 'Shop',
		subject: '{{product_name}} is back in stock at Saha Textile',
		preheader: 'The piece you asked about is available again.',
		variables: { product_name: 'product name', image: 'product picture', product_url: 'link to the product' },
		body:
			h1('It’s back in stock') +
			`<img src="{{image}}" width="160" alt="" style="display:block;width:160px;height:auto;border-radius:6px;margin:4px 0 14px">` +
			p('<b>{{product_name}}</b>, which you asked us to tell you about, is available again.') +
			button('{{product_url}}', 'See it') +
			small('We only tell you once for each request.'),
		sample: { product_name: 'Red Banarasi Katan Silk Saree', image: IMG(1), product_url: '#' },
	},
	// Gift cards (brief "What the recipient gets", approved 7 Dec 2026): the card, one big button that adds it (it signs a
	// newcomer in with a code), the code as text too, three facts, and a note to keep the code private until it is added.
	{
		name: 'gift_card_received',
		c: 26,
		group: 'Shop',
		isNew: true,
		subject: '{{from_name}} sent you a Saha Textile gift card',
		preheader: 'A {{amount}} gift card for anything on sahatextile.com.',
		variables: {
			recipient_name: 'who it is for',
			from_name: 'who sent it',
			has_message: 'true when the sender wrote a message',
			message: 'the sender’s message',
			amount: 'formatted ₹ amount',
			card_image_url: 'the card put together (PNG, behind the card’s own link)',
			add_url: 'the card’s own page: Add to my account',
			code: 'the code, in four groups',
			valid_until: 'its last usable day',
		},
		body:
			h1('{{recipient_name}}, {{from_name}} sent you a gift card') +
			'{{#if has_message}}' +
			p('“{{message}}”', { color: C.muted }) +
			'{{/if}}' +
			`<img src="{{card_image_url}}" width="536" alt="Saha Textile gift card, {{amount}}" style="display:block;width:100%;max-width:536px;height:auto;border:0;border-radius:14px;margin:10px 0 4px">` +
			button('{{add_url}}', 'Add {{amount}} to my account') +
			p(`Or type the code at checkout: ${giftCode}`, { size: 14 }) +
			panel(
				'<span style="white-space:nowrap">✓ For anything on sahatextile.com</span> &nbsp;&nbsp; <span style="white-space:nowrap">✓ Use it in parts</span> &nbsp;&nbsp; <span style="white-space:nowrap">✓ Valid until <b>{{valid_until}}</b></span>',
			) +
			small(
				'This code works once. Keep it private until you add it. New to Saha Textile? The button signs you in with a code sent to this email; no password needed.',
			) +
			small(`Can’t see the card? ${A('{{add_url}}', 'Open it in your browser')}.`),
		sample: {
			recipient_name: 'Riya',
			from_name: 'Ananya',
			has_message: true,
			message: 'Shubho Bijoya! Pick the saree you have been eyeing all year. With love',
			amount: '₹5,000',
			card_image_url: IMG(1),
			add_url: '#',
			code: 'K9TM-4WQ2-HX7B-3PRS',
			valid_until: '21 Oct 2027',
		},
	},
	{
		name: 'gift_card_to_give',
		c: 27,
		group: 'Shop',
		isNew: true,
		subject: 'Your Saha Textile gift card to give, {{amount}}',
		preheader: 'Print it or forward it: the card and its code are inside.',
		variables: {
			recipient_name: 'who it is for (may be empty)',
			amount: 'formatted ₹ amount',
			card_image_url: 'the card put together (PNG, behind the card’s own link)',
			pdf_url: 'the printable A5 card (PDF, behind the card’s own link)',
			add_url: 'the card’s own page: Add to my account',
			code: 'the code, in four groups',
			valid_until: 'its last usable day',
		},
		body:
			h1('Your gift card to give') +
			p(
				'Here is the {{amount}} card you bought, ready to print or forward. Whoever has the code can add it once.',
			) +
			`<img src="{{card_image_url}}" width="536" alt="Saha Textile gift card, {{amount}}" style="display:block;width:100%;max-width:536px;height:auto;border:0;border-radius:14px;margin:10px 0 4px">` +
			button('{{pdf_url}}', 'Print the card (PDF)') +
			p(`Code: ${giftCode}`, { size: 14 }) +
			panel(
				'<span style="white-space:nowrap">✓ For anything on sahatextile.com</span> &nbsp;&nbsp; <span style="white-space:nowrap">✓ Use it in parts</span> &nbsp;&nbsp; <span style="white-space:nowrap">✓ Valid until <b>{{valid_until}}</b></span>',
			) +
			small(
				'Keep the code private until it is handed over. You can have the money back within 7 days, while nobody has added it.',
			),
		sample: {
			recipient_name: 'Riya',
			amount: '₹5,000',
			card_image_url: IMG(1),
			pdf_url: '#',
			add_url: '#',
			code: 'K9TM-4WQ2-HX7B-3PRS',
			valid_until: '21 Oct 2027',
		},
	},
	{
		name: 'gift_card_reminder',
		c: 28,
		group: 'Shop',
		isNew: true,
		subject: '{{amount}} on your Saha Textile gift card ends on {{until}}',
		preheader: 'Use it before it lapses: it pays at checkout first.',
		variables: {
			name: 'the holder’s name',
			amount: 'formatted ₹ amount left on the lot',
			last4: 'the card’s last four',
			until: 'its last usable day',
			days: '30 or 7',
			account_url: 'Account › Gift cards and wallet',
		},
		body:
			h1('Your gift card balance ends soon') +
			p(
				'Hello {{name}}, <b>{{amount}}</b> on your gift card ending {{last4}} can be used until <b>{{until}}</b>, {{days}} days from now.',
			) +
			p('It pays first at checkout; whatever is left after that day lapses.') +
			button('{{account_url}}', 'See my gift cards'),
		sample: { name: 'Priya', amount: '₹2,000', last4: '7Q4R', until: '10 Jan 2027', days: 30, account_url: '#' },
	},
	{
		name: 'shop_event_announcement',
		c: 21,
		group: 'Marketing',
		kind: 'marketing',
		subject: '{{title}} at Saha Textile',
		preheader: '{{message}}',
		variables: {
			title: 'event title',
			message: 'one or two lines',
			when_line: 'e.g. “Until 30 Nov”',
			link: 'link to the sale or collection',
			unsubscribe_url: 'one-click unsubscribe link',
		},
		body:
			masthead(
				'News from Saha Textile',
				`Here’s the latest from our online shop, ${A('[[shop_origin]]', 'sahatextile.com')}.`,
			) +
			h1('{{title}}') +
			p('{{message}}') +
			panel('<b>{{when_line}}</b>') +
			button('{{link}}', 'Shop now') +
			small(
				'We send these emails when Saha Textile has a sale or a new collection, only to people who signed up for them. To stop them, use the Unsubscribe link at the bottom of this email.',
			),
		sample: {
			title: 'Winter Wedding Sale',
			message: 'Lower prices on selected silk and Banarasi sarees.',
			when_line: '25–30 Nov 2026',
			link: '#',
			unsubscribe_url: '#',
		},
	},
	{
		name: 'newsletter_issue',
		c: 22,
		group: 'Marketing',
		kind: 'marketing',
		// MSG91 refuses a subject made only of variables (owner chose this form, 22 Dec 2026).
		subject: '{{subject}} | Saha Textile',
		preheader: '{{preheader}}',
		variables: {
			subject: 'issue subject',
			preheader: 'one line shown in the inbox',
			content: 'the issue written in our admin (HTML; see the open question)',
			unsubscribe_url: 'one-click unsubscribe link',
		},
		body:
			masthead(
				'The Saha Textile newsletter',
				'New arrivals, offers and news from our online shop and our stores.',
			) +
			'{{{content}}}' +
			small(
				'We send the Saha Textile newsletter only to people who signed up for it. To stop it, use the Unsubscribe link at the bottom of this email.',
			),
		sample: {
			subject: 'New in: handloom tant for winter',
			preheader: 'Five new weaves from Shantipur.',
			content:
				h1('New in: handloom tant') +
				p('Five new weaves from Shantipur, in soft winter colours.') +
				button('#', 'See the collection'),
			unsubscribe_url: '#',
		},
	},
	{
		// The newsletter's "confirm your email" for guests (consent brief, approved 23 Dec 2026). Transactional: no offers
		// and no Unsubscribe in it. Sent from the newsletter sender. The coupon line shows only while a welcome coupon is
		// on and inside its dates, and names no code or amount (the coupon shows only after the tap).
		name: 'newsletter_confirm',
		c: 29,
		group: 'Marketing',
		subject: 'Confirm your email for Saha Textile offers',
		preheader: 'One tap and you’re on the list.',
		variables: {
			confirm_url: 'the person’s own one-click confirm link (sent by our server), good for 7 days',
			has_welcome_coupon: 'true while a welcome coupon is on, inside its dates and not used up',
		},
		body:
			h1('Confirm your email') +
			p(
				'Tap the button to start getting new arrivals, festive collections and offers from Saha Textile at this address.',
			) +
			'{{#if has_welcome_coupon}}' +
			p('Once you confirm, we’ll show you your welcome coupon.') +
			'{{/if}}' +
			button('{{confirm_url}}', 'Confirm my email') +
			small(
				'The link works for 7 days. If you didn’t ask for this, ignore this email: you won’t get anything else from us.',
			),
		why: 'You’re getting this one email because this address was entered in the newsletter box on sahatextile.com.',
		sample: { confirm_url: '#', has_welcome_coupon: true },
	},
];

export const render = (t) =>
	layout({
		title: t.title ?? t.subject.replace(/\{\{[^}]+\}\}/g, '').trim(),
		preheader: t.preheader,
		body: t.body,
		kind: t.kind ?? 'transactional',
		why: t.why,
	});
