import ExcelJS from 'exceljs';
import { NotFoundException } from '@nestjs/common';
import type {
	GiftCard,
	GiftCardDesign,
	GiftCardDesignUpdate,
	GiftCardDesignWrite,
	GiftCardEntry,
} from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { GiftCardNotices, cardDay, smsDay, smsName } from '../src/gift-cards/gift-card-notices';
import {
	cardFaceBoxes,
	cardMonth,
	cardOverlaySvg,
	entryWords,
	printableCardHtml,
	statementAmount,
	statementHtml,
	statementWorkbook,
} from '../src/gift-cards/gift-card-files';
import type { MadeArt } from '../src/gift-cards/gift-card-catalogue.service';
import { GiftCardPicturesService, checkArt } from '../src/gift-cards/gift-card-pictures.service';
import { GiftCardCodes } from '../src/gift-cards/gift-card-codes';
import { CODE_CONFIG } from './gift-card-store';

/** The gift card's pictures, files and messages (brief "Gift cards" § the image pipeline, "What the recipient gets"). */

const refusal = (code: string) => ({ response: { issues: [expect.objectContaining({ code })] } });

const card = (over: Partial<GiftCard> = {}): GiftCard =>
	({
		id: 'gc_1',
		last4: '7Q4R',
		kind: 'sold',
		status: 'not_added',
		amountINR: 5_000,
		currency: 'INR',
		amount: 5_000,
		designId: 'gcd_1',
		occasionId: 'gco_1',
		designVersion: 1,
		designName: { en: 'Durga Puja' },
		textTone: 'light',
		wordsSide: 'left',
		orderId: 'ord_1',
		orderNumber: 'ST-1',
		lineId: 'l1',
		boughtBy: { customerId: 'cus_b', name: 'Ananya Das' },
		promo: null,
		delivery: 'send',
		recipientName: 'Riya',
		recipientEmail: 'riya@example.com',
		recipientMobile: '+919000000001',
		message: 'Shubho Bijoya & love',
		fromName: 'Ananya',
		sendAt: null,
		sentAt: null,
		heldBy: null,
		addedAt: null,
		soldOn: '2026-12-07',
		expiresOn: '2027-12-07',
		nextExpiresOn: '2027-12-07',
		leftINR: 5_000,
		blocked: null,
		refundedAt: null,
		createdAt: 'x',
		updatedAt: 'x',
		...over,
	}) as GiftCard;

const entry = (over: Partial<GiftCardEntry>): GiftCardEntry => ({
	id: 'e',
	cardId: 'gc_1',
	last4: '7Q4R',
	lotId: null,
	customerId: 'cus_1',
	kind: 'spent',
	promotional: false,
	amountINR: -3_000,
	cardBalanceINR: 2_000,
	balanceINR: 2_000,
	orderId: 'ord_1',
	orderNumber: 'SO/26-27/000142',
	document: null,
	voucherNumber: null,
	until: null,
	party: null,
	note: '',
	key: 'k',
	at: '2027-01-02T05:00:00.000Z',
	by: null,
	...over,
});

describe('the words a sent card and the statement carry', () => {
	it('lays the face over the art: light or dark, plain with its dotted borders, with or without names and code', () => {
		const light = cardOverlaySvg(card(), 'K9TM4WQ2HX7B3PRS', false);
		// Gift card face (11 Dec 2026): the code in four spaced groups on the band, until its month.
		expect(light).toContain('>K9TM 4WQ2 HX7B 3PRS<');
		expect(light).toContain('>Valid till<');
		expect(light).toContain('>Dec 2027<');
		expect(light).toContain('>CARD CODE<');
		expect(light).toContain('>Gift card<');
		expect(light).toContain('>₹5,000<');
		expect(light).toContain('fill="#fff6e3"');
		expect(light).toContain('rgba(20,6,6,0.42)');
		expect(light).toContain(
			'For <tspan font-weight="700">Riya</tspan><tspan dx="23.2">·</tspan><tspan dx="23.2">from Ananya</tspan>',
		);
		// No logo in the Brand Kit: the shop's name on the label. No occasion name anywhere.
		expect(light).toContain('fill="#b3121a">Saha Textile</text>');
		expect(light).not.toContain('Durga Puja');
		expect(light).not.toContain('linearGradient');
		const dark = cardOverlaySvg(
			card({ textTone: 'dark', recipientName: '', fromName: '', designName: {} }),
			null,
			false,
		);
		expect(dark).toContain('fill="#3b2412"');
		expect(dark).toContain('rgba(255,255,255,0.62)');
		expect(dark).not.toContain('For ');
		expect(dark).not.toContain('from ');
		// No code yet (a preview): the placeholder.
		expect(dark).toContain('>XXXX XXXX XXXX XXXX<');
		const plain = cardOverlaySvg(card({ textTone: 'dark', fromName: '<A&B>', recipientName: '' }), 'X', true, {
			width: 320,
			height: 202,
		});
		// A plain card is always light lettering on the maroon gradient.
		expect(plain).toContain('linearGradient');
		expect(plain).toContain('fill="#fff6e3"');
		expect(plain).toContain('stroke-dasharray');
		expect(plain).toContain('>from &lt;A&amp;B&gt;</text>');
		expect(plain).not.toContain('For ');
		// A code that isn't a whole number of groups keeps its last short group.
		expect(cardOverlaySvg(card(), 'ABCDEF', false)).toContain('>ABCD EF<');
		const onlyFor = cardOverlaySvg(card({ fromName: '', wordsSide: undefined }), 'X', false);
		expect(onlyFor).toContain('<text x="112" y="297.6" ');
		expect(onlyFor).toContain('For <tspan font-weight="700">Riya</tspan></text>');
		// The Brand Kit's logo is laid in by the picture tool: no name on the label then.
		const branded = cardOverlaySvg(card(), 'X', false, undefined, { hasLogo: true, shopName: 'Saha Textile' });
		expect(branded).not.toContain('#b3121a');
		const named = cardOverlaySvg(card(), 'X', false, undefined, { hasLogo: false, shopName: 'K.R. & Co' });
		expect(named).toContain('>K.R. &amp; Co</text>');
	});

	it('places the face on the left or, mirrored, on the right of the card, in units of 1% of its width', () => {
		const left = cardFaceBoxes();
		expect(left).toEqual({
			unit: 16,
			x: 112,
			label: { left: 112, top: 112, width: 454.4, height: 115.2 },
			logo: { left: 163.2, top: 129.6, width: 352, height: 80 },
			band: { left: 72, top: 1009 - 54.4 - 148.8, width: 1456, height: 148.8, radius: 25.6 },
		});
		const right = cardFaceBoxes({ width: 1000, height: 631 }, 'right');
		expect(right.x).toBe(570);
		expect(right.logo.left).toBe(602);
		expect(right.band).toEqual({ left: 45, top: 631 - 34 - 93, width: 910, height: 93, radius: 16 });
		const svg = cardOverlaySvg(card({ wordsSide: 'right' }), 'X', false, { width: 1000, height: 631 });
		expect(svg).toContain('<text x="570" y="186" ');
	});

	it('writes the card’s last month as its band does', () => {
		expect(cardMonth('2027-12-07')).toBe('Dec 2027');
		expect(cardMonth('2028-01-31')).toBe('Jan 2028');
		expect(cardMonth('2028-13-01')).toBe(' 2028');
	});

	it('makes the printable card page and the statement in words', () => {
		const html = printableCardHtml(card(), 'K9TM4WQ2HX7B3PRS', new Uint8Array([1, 2]), '/*fonts*/');
		expect(html).toContain('data:image/png;base64,AQI=');
		expect(html).toContain('“Shubho Bijoya &amp; love”');
		expect(html).toContain('Valid until 7 Dec 2027');
		expect(printableCardHtml(card({ message: '' }), 'X', new Uint8Array(), '')).not.toContain('class="message"');
		expect([
			entryWords(entry({ kind: 'added', party: 'Rohan' })),
			entryWords(entry({ kind: 'added' })),
			entryWords(entry({ kind: 'spent' })),
			entryWords(entry({ kind: 'spend_returned' })),
			entryWords(entry({ kind: 'refund' })),
			entryWords(entry({ kind: 'expired' })),
			entryWords(entry({ kind: 'blocked' })),
			entryWords(entry({ kind: 'promo_issued' })),
			entryWords(entry({ kind: 'refunded_to_buyer' })),
			entryWords(entry({ kind: 'refund_undone' })),
			entryWords(entry({ kind: 'sold', party: 'Ananya Das' })),
			entryWords(entry({ kind: 'sold', orderNumber: null })),
		]).toEqual([
			'Added gift card from Rohan',
			'Added gift card',
			'Paid for order SO/26-27/000142',
			'Given back from order SO/26-27/000142, not paid',
			'Refund from order SO/26-27/000142',
			'Expired',
			'Card stopped',
			'Promotional gift card',
			'Refunded to its buyer',
			'Refund taken back from order SO/26-27/000142',
			'Sold to Ananya Das',
			'Sold',
		]);
		expect(statementAmount(entry({ kind: 'added', amountINR: 0, cardBalanceINR: 5_000 }))).toBe(5_000);
		expect(statementAmount(entry({}))).toBe(-3_000);
	});

	it('writes the statement as a page and a workbook with filters', async () => {
		const rows = [entry({}), entry({ kind: 'refund', amountINR: 1_200, until: '2027-04-05' })];
		const html = statementHtml('Priya <Sharma>', rows, '');
		expect(html).toContain('Priya &lt;Sharma&gt;');
		expect(html).toContain('−₹3,000');
		expect(html).toContain('+₹1,200');
		expect(html).toContain('(until 5 Apr 2027)');
		const book = new ExcelJS.Workbook();
		await book.xlsx.load((await statementWorkbook('Priya', rows)) as never);
		const sheet = book.worksheets[0] as ExcelJS.Worksheet;
		expect(sheet.getRow(3).getCell(2).value).toBe('What happened');
		expect(sheet.getRow(5).values).toEqual([
			undefined,
			'2027-01-02',
			'Refund from order SO/26-27/000142',
			'7Q4R',
			'2027-04-05',
			1_200,
			2_000,
		]);
		expect(sheet.getRow(4).getCell(4).value).toBe('');
		expect(cardDay('2027-04-05')).toBe('5 Apr 2027');
	});
});

describe('the card’s messages', () => {
	const sent = (status: string) => ({ status, providerMessageId: null, outboxEntryId: 'o' });
	const setup = (origin: string | null = 'https://shop.example/') => {
		const send = vi.fn(async () => sent('sent'));
		const notices = new GiftCardNotices(
			{ send, isChannelEnabled: vi.fn() } as never,
			{
				media: origin === null ? {} : { shopOrigin: origin },
			} as never,
		);
		return { send, notices };
	};

	it('sends the recipient an email with the card’s link, picture and code, and an SMS with its link', async () => {
		const { send, notices } = setup();
		const ok = await notices.sendCard(card(), {
			code: 'K9TM4WQ2HX7B3PRS',
			link: 'gc_1.sig',
			email: 'riya@example.com',
			mobile: '+919000000001',
			self: false,
		});
		expect(ok).toBe(true);
		expect(send).toHaveBeenNthCalledWith(1, {
			channel: 'email',
			category: 'transactional',
			templateKey: 'gift_card_received',
			destination: 'riya@example.com',
			variables: expect.objectContaining({
				code: 'K9TM-4WQ2-HX7B-3PRS',
				amount: '₹5,000',
				add_url: 'https://shop.example/en/gift-cards/add/gc_1.sig',
				card_image_url: 'https://shop.example/gift-cards/card/gc_1.sig.png',
				pdf_url: 'https://shop.example/gift-cards/card/gc_1.sig.pdf',
				valid_until: '7 Dec 2027',
				has_message: true,
				design_name: 'Durga Puja',
			}),
			idempotencyKey: 'giftCard:gc_1:email:first',
		});
		// The mobile gets the SMS too, as DLT template gift_card_received reads it (owner, 24 Dec 2026: every number).
		expect(send).toHaveBeenNthCalledWith(2, {
			channel: 'sms',
			category: 'transactional',
			templateKey: 'gift_card_received',
			destination: '+919000000001',
			variables: { from_name: 'Ananya', amount: '5000', link: 'https://shop.example/en/gift-cards/add/gc_1.sig' },
			idempotencyKey: 'giftCard:gc_1:sms:first',
		});
		expect(send).toHaveBeenCalledTimes(2);
		expect(notices.addUrl('a b')).toBe('https://shop.example/en/gift-cards/add/a%20b');
	});

	it('sends a card again under the key of the press that asked for it', async () => {
		const { send, notices } = setup();
		const to = { code: 'X', link: 'l', email: 'riya@example.com', mobile: '+919000000001', self: false };
		await notices.sendCard(card({ sentAt: '2026-12-08T06:00:00.000Z' }), { ...to, again: 'gift_card:press' });
		expect(
			(send.mock.calls as unknown as [{ idempotencyKey: string }][]).map(([message]) => message.idempotencyKey),
		).toEqual(['gift_card:press:email', 'gift_card:press:sms']);
	});

	it('sends the SMS to a mobile in any country, beside the email, with a sender’s name in English letters', async () => {
		const { send, notices } = setup();
		const to = { code: 'X', link: 'l', email: 'riya@example.com', self: false };
		const sms = () =>
			(send.mock.calls as unknown as Array<[{ channel: string }]>).filter(
				([message]) => message.channel === 'sms',
			);
		// A number from abroad gets the SMS too (owner, 24 Dec 2026), at the number as stored.
		send.mockClear();
		expect(await notices.sendCard(card(), { ...to, mobile: '+447700900123' })).toBe(true);
		expect(sms()[0]?.[0]).toMatchObject({ templateKey: 'gift_card_received', destination: '+447700900123' });
		expect(send).toHaveBeenCalledTimes(2);
		// None (a card bought on 23 Dec 2026 before the mobile came back), or one that cannot take an SMS: the email only.
		for (const mobile of [null, '+915830012345']) {
			send.mockClear();
			expect(await notices.sendCard(card(), { ...to, mobile })).toBe(true);
			expect(send).toHaveBeenCalledTimes(1);
		}
		// The From name in Bengali: the buyer's first name instead; with neither in English letters, no SMS.
		send.mockClear();
		await notices.sendCard(card({ fromName: 'শিঞ্জন', amountINR: 2_500.4 }), { ...to, mobile: '9000000001' });
		expect(sms()[0]?.[0]).toMatchObject({ variables: { from_name: 'Ananya', amount: '2500' } });
		send.mockClear();
		await notices.sendCard(card({ fromName: 'শিঞ্জন', boughtBy: { customerId: null, name: 'রিয়া' } }), {
			...to,
			mobile: '9000000001',
		});
		await notices.sendCard(card({ fromName: '', boughtBy: null }), { ...to, mobile: '9000000001' });
		expect(sms()).toHaveLength(0);
		expect(send).toHaveBeenCalledTimes(2);
		// The printable card to the buyer has no SMS, and without an email nothing goes at all.
		send.mockClear();
		expect(await notices.sendCard(card(), { ...to, mobile: '+919000000001', self: true })).toBe(true);
		expect(await notices.sendCard(card(), { ...to, email: null, mobile: '+919000000001' })).toBe(false);
		expect(send).toHaveBeenCalledTimes(1);
		// The email decides whether the card went: it carries the card and its code. A failed SMS changes nothing.
		send.mockClear();
		send.mockResolvedValueOnce(sent('sent')).mockResolvedValueOnce(sent('failed'));
		expect(await notices.sendCard(card(), { ...to, mobile: '+919000000001' })).toBe(true);
		send.mockResolvedValueOnce(sent('failed')).mockResolvedValueOnce(sent('sent'));
		expect(await notices.sendCard(card(), { ...to, mobile: '+919000000001' })).toBe(false);
		expect(send).toHaveBeenCalledTimes(4);
	});

	it('writes an SMS sender’s name and day as DLT’s letters-and-digits variable takes them', () => {
		expect(smsName(' Ananya Das ')).toBe('Ananya');
		expect(smsName("O'Brien-Smith & co")).toBe('OBrienSmith');
		expect(smsName('শিঞ্জন')).toBe('');
		expect(smsName(null)).toBe('');
		expect(smsName('A'.repeat(40))).toHaveLength(30);
		expect(smsDay('2027-01-10')).toBe('10Jan2027');
		expect(smsDay('2027-06-30')).toBe('30Jun2027');
	});

	it('sends the buyer the printable card, nothing without an address, and says when nothing went', async () => {
		const { send, notices } = setup(null);
		await notices.sendCard(card({ sentAt: '2026-12-08T00:00:00.000Z', designName: {}, message: '' }), {
			code: 'X',
			link: 'l',
			email: 'buyer@example.com',
			mobile: null,
			self: true,
			again: 'gift_card:press_1',
		});
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				templateKey: 'gift_card_to_give',
				idempotencyKey: 'gift_card:press_1:email',
				variables: expect.objectContaining({
					add_url: '/en/gift-cards/add/l',
					has_message: false,
					design_name: '',
				}),
			}),
		);
		send.mockClear();
		const none = { code: 'X', link: 'l', mobile: null, self: false };
		expect(await notices.sendCard(card(), { ...none, email: null })).toBe(false);
		expect(send).not.toHaveBeenCalled();
		send.mockResolvedValueOnce(sent('failed'));
		expect(await notices.sendCard(card(), { ...none, email: 'a@b.c' })).toBe(false);
		send.mockRejectedValueOnce(new Error('provider down'));
		expect(await notices.sendCard(card(), { ...none, email: 'a@b.c' })).toBe(false);
		send.mockRejectedValueOnce('not an error');
		expect(await notices.sendCard(card(), { ...none, email: 'a@b.c' })).toBe(false);
	});

	it('reminds the holder 30 and 7 days before a lot lapses, by email, and by SMS to their mobile anywhere', async () => {
		const { send, notices } = setup();
		const holder = { id: 'cus_1', displayName: 'Priya', email: 'priya@example.com', phone: '+919000000002' };
		const lot = { id: 'lot_1', leftINR: 2_000, expiresOn: '2027-01-10' };
		expect(await notices.remind(card(), lot as never, holder as never, { round: 30, days: 30 })).toBe('sent');
		expect(send).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				templateKey: 'gift_card_reminder',
				variables: expect.objectContaining({
					name: 'Priya',
					amount: '₹2,000',
					until: '10 Jan 2027',
					days: 30,
					last4: '7Q4R',
				}),
				idempotencyKey: 'giftCardLot:lot_1:remind:30:email',
			}),
		);
		// The account's mobile gets the SMS (DLT template gift_card_reminder): whole rupees, the day without spaces.
		expect(send).toHaveBeenNthCalledWith(2, {
			channel: 'sms',
			category: 'transactional',
			templateKey: 'gift_card_reminder',
			destination: '+919000000002',
			variables: { amount: '2000', until: '10Jan2027', link: 'https://shop.example/en/account/gift-cards' },
			userId: 'cus_1',
			idempotencyKey: 'giftCardLot:lot_1:remind:30:sms',
		});
		expect(send).toHaveBeenCalledTimes(2);
		// A mobile from abroad: the SMS too (owner, 24 Dec 2026). No email but a mobile: the SMS alone, and it counts.
		send.mockClear();
		const seven = { round: 7, days: 7 };
		expect(await notices.remind(card(), lot as never, { ...holder, phone: '+447700900123' } as never, seven)).toBe(
			'sent',
		);
		expect(send).toHaveBeenLastCalledWith(
			expect.objectContaining({ channel: 'sms', destination: '+447700900123' }),
		);
		expect(send).toHaveBeenCalledTimes(2);
		send.mockClear();
		expect(await notices.remind(card(), lot as never, { ...holder, email: null } as never, seven)).toBe('sent');
		expect(send).toHaveBeenCalledWith(expect.objectContaining({ channel: 'sms' }));
		expect(send).toHaveBeenCalledTimes(1);
		send.mockClear();
		expect(
			await notices.remind(
				card(),
				lot as never,
				{ id: 'c', displayName: null, email: null, phone: null } as never,
				seven,
			),
		).toBe('no_address');
		expect(send).not.toHaveBeenCalled();
		// The provider took neither.
		send.mockResolvedValue({ status: 'failed', providerMessageId: null, outboxEntryId: 'o' });
		expect(await notices.remind(card(), lot as never, holder as never, seven)).toBe('not_sent');
	});

	it('asks about each message’s switch first: only what is on is sent, and with both off nothing is tried', async () => {
		const send = vi.fn(async () => sent('sent'));
		const off = new Set<string>(['email']);
		const notices = new GiftCardNotices(
			{ send, stoppedNow: async (message: { channel: string }) => off.has(message.channel) } as never,
			{ media: { shopOrigin: 'https://shop.example' } } as never,
		);
		const holder = { id: 'cus_1', displayName: 'Priya', email: 'priya@example.com', phone: '+919000000002' };
		const lot = { id: 'lot_1', leftINR: 2_000, expiresOn: '2027-01-10' };
		const due = { round: 30, days: 30 };
		expect(await notices.remind(card(), lot as never, holder as never, due)).toBe('sent');
		expect((send.mock.calls as unknown[][]).map(([message]) => (message as { channel: string }).channel)).toEqual([
			'sms',
		]);
		off.add('sms');
		send.mockClear();
		expect(await notices.remind(card(), lot as never, holder as never, due)).toBe('switched_off');
		expect(send).not.toHaveBeenCalled();
	});
});

describe('a design’s art and a sent card’s picture', () => {
	it('checks a picture: a PNG or JPG, at most 10 MB, the card’s shape, at least 2048 wide', () => {
		expect(checkArt({ width: 2048, height: 1292, format: 'png', unpackedBytes: 0 }, 4_000_000)).toEqual({
			problem: null,
			width: 2048,
			height: 1292,
		});
		expect(checkArt({ width: 4096, height: 2584, format: 'jpeg', unpackedBytes: 0 }, 9_000_000).problem).toBeNull();
		expect(checkArt({ width: 2048, height: 1292, format: 'other', unpackedBytes: 0 }, 1).problem).toBe(
			'not_png_or_jpg',
		);
		expect(checkArt({ width: 2048, height: 1292, format: 'png', unpackedBytes: 0 }, 11 * 1024 * 1024).problem).toBe(
			'too_large',
		);
		expect(checkArt({ width: 1600, height: 1200, format: 'png', unpackedBytes: 0 }, 1).problem).toBe('wrong_shape');
		expect(checkArt({ width: 1024, height: 646, format: 'png', unpackedBytes: 0 }, 1).problem).toBe('too_small');
	});

	it.each([
		['read line by line, of 50 megapixels', 8_896, 5_612, 0, null],
		['read line by line, of more', 8_920, 5_627, 0, 'too_large'],
		['a JPEG in passes, of 16 megapixels', 5_032, 3_175, 3, null],
		['a JPEG in passes, of more', 5_056, 3_190, 3, 'too_large'],
		['a PNG in passes with transparency, of 12 megapixels', 4_352, 2_746, 4, null],
		['the same with sixteen bits a colour', 4_352, 2_746, 8, 'too_large'],
	])('checks what a picture takes unpacked, in the API’s own memory: %s', (_what, width, height, each, problem) => {
		const facts = { width, height, format: 'png' as const, unpackedBytes: width * height * each };
		expect(checkArt(facts, 2_000_000)).toEqual({ problem, width, height });
	});

	const design = (over: Partial<GiftCardDesign> = {}): GiftCardDesign => ({
		id: 'gcd_1',
		occasionId: 'gco_1',
		name: {},
		textTone: 'light',
		wordsSide: 'left',
		live: true,
		position: 0,
		art: null,
		history: [],
		createdAt: 'x',
		updatedAt: 'x',
		...over,
	});

	const setup = (options: { tools?: boolean; design?: GiftCardDesign | null } = {}) => {
		const codes = new GiftCardCodes(CODE_CONFIG);
		const sealed = codes.seal('K9TM4WQ2HX7B3PRS');
		const cards = new Map<string, GiftCard>([['gc_1', card()]]);
		const store = {
			getCard: vi.fn(async (id: string) => cards.get(id) ?? null),
			sealedCode: vi.fn(async (id: string) => (id === 'gc_1' ? sealed : id === 'gc_bad' ? 'v1.x' : null)),
			entriesOfCustomer: vi.fn(async () => ({ items: [entry({})], total: 1 })),
		};
		let current = options.design === undefined ? design() : options.design;
		const catalogue = {
			design: vi.fn(async () => {
				if (!current) throw new NotFoundException('gift_card_design_not_found');
				return current;
			}),
			occasion: vi.fn(async (id: string) => ({ id })),
			addDesign: vi.fn(
				async (
					write: GiftCardDesignWrite,
					_by: string | null,
					_now: Date,
					made?: { id: string; art: MadeArt },
				) => (current = design({ ...write, ...(made && { id: made.id, art: { ...made.art, version: 1 } }) })),
			),
			updateDesign: vi.fn(
				async (_id: string, write: GiftCardDesignUpdate, _by: string | null, _now: Date, art?: MadeArt) => {
					const stored = current as GiftCardDesign;
					const before = stored.art ? [stored.art, ...stored.history] : stored.history;
					const version = (before[0]?.version ?? 0) + 1;
					const pictures = art ? { art: { ...art, version }, history: before } : {};
					return (current = { ...stored, name: write.name, ...pictures });
				},
			),
		};
		const documents = {
			renderPage: vi.fn(async (page: { html: (f: string) => string }) =>
				new TextEncoder().encode(page.html('/*f*/')),
			),
			brandLogo: vi.fn(async (): Promise<{ bytes: Uint8Array | null; shopName: string }> => ({
				bytes: null,
				shopName: 'Saha Textile',
			})),
		};
		const art = {
			inspect: vi.fn(async () => ({ width: 2048, height: 1292, format: 'png' as const, unpackedBytes: 0 })),
			master: vi.fn(async () => new Uint8Array([9])),
			size: vi.fn(async (_b: Uint8Array, width: number, format: string) =>
				new TextEncoder().encode(`${width}.${format}`),
			),
			compose: vi.fn(async (_input: unknown) => new Uint8Array([7])),
		};
		const storage = {
			createSignedUploadUrl: vi.fn(async () => ({
				url: 'https://spaces/put',
				headers: { 'x-amz-acl': 'private' },
			})),
			listKeys: vi.fn(async function* (
				prefix: string,
			): AsyncGenerator<{ key: string; bytes: number; storedAt?: Date }> {
				yield { key: prefix, bytes: 3 };
			}),
			download: vi.fn(async () => new Uint8Array([1, 2, 3])),
			upload: vi.fn(async () => ({})),
			getUrl: vi.fn((key: string) => `https://cdn/${key}`),
			delete: vi.fn(async () => undefined),
			deleteMany: vi.fn(async (_keys: readonly string[]) => undefined),
		};
		const service =
			options.tools === false
				? new GiftCardPicturesService(store as never, codes, catalogue as never, documents as never)
				: new GiftCardPicturesService(
						store as never,
						codes,
						catalogue as never,
						documents as never,
						art as never,
						storage as never,
					);
		/** The design's form saved with the picture uploaded under `artKey`. */
		const change = (artKey: string, by: string | null = null, now?: Date) => {
			const { name, textTone, wordsSide, live, occasionId, updatedAt } = design();
			const write = { name, textTone, wordsSide, live, occasionId, artKey, expectedUpdatedAt: updatedAt };
			return service.updateDesign('gcd_1', write, by, now);
		};
		/** The files written for designs, by their last name, and the folders they stand in. */
		const written = () => (storage.upload.mock.calls as unknown as [{ key: string }][]).map(([{ key }]) => key);
		return {
			service,
			change,
			written,
			codes,
			cards,
			store,
			catalogue,
			documents,
			art,
			storage,
			current: () => current,
		};
	};

	const SIZES = ['1024.avif', '1024.webp', '512.avif', '512.webp', '256.avif', '256.webp', '1600.jpg'];
	const FOLDER = /^gift-cards\/designs\/gcd_1\/[0-9a-f-]{36}$/;
	const folderOf = (key: string) => key.slice(0, key.lastIndexOf('/'));

	it('gives a private upload address, then checks, keeps the master and makes the sizes for the design’s save', async () => {
		const made = setup();
		const upload = await made.service.artUpload('image/png');
		expect(upload).toEqual({
			key: expect.stringMatching(/^gift-cards\/uploads\/[0-9a-f-]{36}$/),
			url: 'https://spaces/put',
			headers: { 'x-amz-acl': 'private' },
		});
		// A store that signs no extra headers.
		made.storage.createSignedUploadUrl.mockResolvedValueOnce({ url: 'https://spaces/put' } as never);
		expect((await made.service.artUpload('image/jpeg')).headers).toEqual({});
		const now = new Date('2026-12-07T05:00:00.000Z');
		const saved = await made.change(upload.key, 'adm_1', now);
		const folder = folderOf(saved.art?.assetId ?? '');
		expect(folder).toMatch(FOLDER);
		expect(saved.art).toMatchObject({
			assetId: `${folder}/original.png`,
			masterKey: `${folder}/master.png`,
			at: now.toISOString(),
			by: 'adm_1',
		});
		expect(saved.art?.sizes.map(({ key }) => key)).toEqual(SIZES.map((name) => `${folder}/${name}`));
		expect(saved.art?.sizes[0]?.url).toBe(`https://cdn/${folder}/1024.avif`);
		expect(made.written()).toEqual(['original.png', 'master.png', ...SIZES].map((name) => `${folder}/${name}`));
		expect(made.storage.upload).toHaveBeenCalledWith(
			expect.objectContaining({ key: `${folder}/original.png`, visibility: 'private' }),
		);
		expect(made.storage.delete).toHaveBeenCalledExactlyOnceWith(upload.key);
		// A second picture, a JPEG: at an address of its own, so the first stays for the cards bought with it.
		made.art.inspect.mockResolvedValueOnce({
			width: 4096,
			height: 2584,
			format: 'jpeg' as never,
			unpackedBytes: 0,
		});
		const next = await made.change('gift-cards/uploads/2');
		expect(next.art?.assetId).toMatch(/\/original\.jpg$/);
		expect(folderOf(next.art?.assetId ?? '')).not.toBe(folder);
		expect(next.history.map(({ assetId }) => assetId)).toEqual([`${folder}/original.png`]);
		expect(made.storage.upload).toHaveBeenCalledWith(expect.objectContaining({ contentType: 'image/jpeg' }));
		expect(made.storage.deleteMany).not.toHaveBeenCalled();
	});

	it('adds a design with its picture in one save, and one without a picture as it is', async () => {
		const made = setup({ design: null });
		const write = { occasionId: 'gco_1', name: {}, textTone: 'light', wordsSide: 'left', live: true } as const;
		const now = new Date('2026-12-07T05:00:00.000Z');
		const added = await made.service.addDesign({ ...write, artKey: 'gift-cards/uploads/1' }, 'adm_1', now);
		expect(added.id).toMatch(/^gcd_/);
		expect(made.catalogue.addDesign).toHaveBeenCalledExactlyOnceWith(write, 'adm_1', now, {
			id: added.id,
			art: expect.objectContaining({ at: now.toISOString(), by: 'adm_1' }),
		});
		expect(added.art?.masterKey.startsWith(`gift-cards/designs/${added.id}/`)).toBe(true);
		const files = made.written().length;
		await made.service.addDesign(write, 'adm_1', now);
		expect(made.catalogue.addDesign).toHaveBeenLastCalledWith(write, 'adm_1', now);
		const { updatedAt } = made.current() as GiftCardDesign;
		await made.service.updateDesign('gcd_1', { ...write, expectedUpdatedAt: updatedAt }, 'adm_1', now);
		const change = { ...write, expectedUpdatedAt: updatedAt };
		expect(made.catalogue.updateDesign).toHaveBeenLastCalledWith('gcd_1', change, 'adm_1', now);
		expect(made.written()).toHaveLength(files);
	});

	it('makes no picture for a save that will be refused: no such occasion, or an older copy of the design', async () => {
		const made = setup();
		made.catalogue.occasion.mockRejectedValueOnce(new NotFoundException('gift_card_occasion_not_found'));
		const write = { occasionId: 'gone', name: {}, textTone: 'light', wordsSide: 'left', live: true } as const;
		await expect(made.service.addDesign({ ...write, artKey: 'gift-cards/uploads/1' }, null)).rejects.toThrow(
			'gift_card_occasion_not_found',
		);
		const older = { ...write, artKey: 'gift-cards/uploads/1', expectedUpdatedAt: '2026-12-01T00:00:00.000Z' };
		await expect(made.service.updateDesign('gcd_1', older, null)).rejects.toMatchObject({
			status: 409,
			...refusal('stale_revision'),
		});
		expect(made.storage.download).not.toHaveBeenCalled();
		expect(made.written()).toEqual([]);
		// The upload stays for the next press.
		expect(made.storage.delete).not.toHaveBeenCalled();
	});

	it('says that a second press comes from an older copy when the first one used the upload up', async () => {
		const made = setup();
		made.storage.download.mockImplementationOnce(async () => {
			made.catalogue.design.mockResolvedValue(design({ updatedAt: '2027-01-02T04:30:00.000Z' }));
			throw new Error('no such object');
		});
		await expect(made.change('gift-cards/uploads/1')).rejects.toMatchObject({
			status: 409,
			...refusal('stale_revision'),
		});
		expect(made.catalogue.updateDesign).not.toHaveBeenCalled();
	});

	it('deletes what it made for a save that failed, unless the design names it after all or can’t be asked', async () => {
		const made = setup();
		const failed = new Error('the server stopped');
		// Stopped while the sizes are made: those written by then go.
		made.art.size.mockResolvedValueOnce(new Uint8Array([1])).mockRejectedValueOnce(failed);
		await expect(made.change('gift-cards/uploads/1')).rejects.toBe(failed);
		expect(made.written().map((key) => key.slice(key.lastIndexOf('/') + 1))).toEqual([
			'original.png',
			'master.png',
			'1024.avif',
		]);
		expect(made.storage.deleteMany).toHaveBeenCalledExactlyOnceWith(made.written());
		// Refused in the step that saves it; storage that doesn't answer either changes nothing about the refusal.
		made.storage.upload.mockClear();
		made.storage.deleteMany.mockReset().mockRejectedValueOnce(new Error('storage is away'));
		made.catalogue.updateDesign.mockRejectedValueOnce(failed);
		await expect(made.change('gift-cards/uploads/1')).rejects.toBe(failed);
		expect(made.storage.deleteMany).toHaveBeenCalledExactlyOnceWith(made.written());
		expect(made.written()).toHaveLength(9);
		// A new design that was never saved has none to name them.
		const none = setup({ design: null });
		none.catalogue.addDesign.mockRejectedValueOnce(failed);
		const write = { occasionId: 'gco_1', name: {}, textTone: 'light', wordsSide: 'left', live: true } as const;
		await expect(none.service.addDesign({ ...write, artKey: 'gift-cards/uploads/1' }, null)).rejects.toBe(failed);
		expect(none.storage.deleteMany).toHaveBeenCalledExactlyOnceWith(none.written());
		// Saved, and only the answer was lost.
		made.storage.deleteMany.mockReset();
		const save = made.catalogue.updateDesign.getMockImplementation();
		made.catalogue.updateDesign.mockImplementationOnce(async (...sent) => {
			await save?.(...sent);
			throw failed;
		});
		await expect(made.change('gift-cards/uploads/1')).rejects.toBe(failed);
		// The database can't be asked.
		made.catalogue.updateDesign.mockImplementationOnce(async () => {
			made.catalogue.design.mockRejectedValueOnce(new Error('the database is away'));
			throw failed;
		});
		await expect(made.change('gift-cards/uploads/1')).rejects.toBe(failed);
		expect(made.storage.deleteMany).not.toHaveBeenCalled();
		// The upload is there for the next press until a save has used it; one that can't be deleted then does no harm.
		expect(made.storage.delete).not.toHaveBeenCalled();
		made.storage.delete.mockRejectedValueOnce(new Error('storage is away'));
		expect((await made.change('gift-cards/uploads/1')).art).not.toBeNull();
	});

	it('refuses what is no upload, a picture that can’t be a card, and works only with storage', async () => {
		const made = setup();
		await expect(made.change('gift-cards/designs/gcd_1/v1/master.png')).rejects.toMatchObject(
			refusal('gift_card_art_upload_unknown'),
		);
		made.art.inspect.mockRejectedValueOnce(new Error('not an image'));
		await expect(made.change('gift-cards/uploads/1')).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({
						code: 'not_png_or_jpg',
						params: { width: 0, height: 0, needWidth: 2048, needHeight: 1292 },
					}),
				],
			},
		});
		made.art.inspect.mockResolvedValueOnce({ width: 1600, height: 1200, format: 'png', unpackedBytes: 0 });
		await expect(made.change('gift-cards/uploads/1')).rejects.toMatchObject(refusal('wrong_shape'));
		expect(made.catalogue.updateDesign).not.toHaveBeenCalled();
		const none = setup({ tools: false });
		await expect(none.service.artUpload('image/png')).rejects.toMatchObject(
			refusal('gift_card_pictures_unavailable'),
		);
		await expect(none.change('gift-cards/uploads/1')).rejects.toMatchObject(
			refusal('gift_card_pictures_unavailable'),
		);
	});

	it('refuses an upload over 10 MB before it reads it', async () => {
		const made = setup();
		made.storage.listKeys.mockImplementationOnce(async function* (key: string) {
			yield { key, bytes: 100 * 1024 * 1024 };
		});
		await expect(made.change('gift-cards/uploads/1')).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({
						code: 'too_large',
						params: { width: 0, height: 0, needWidth: 2048, needHeight: 1292 },
					}),
				],
			},
		});
		expect(made.storage.listKeys).toHaveBeenCalledWith('gift-cards/uploads/1');
		expect(made.storage.download).not.toHaveBeenCalled();
	});

	it('asks for the file again when the upload never arrived, or is so old that the sweep is about to take it', async () => {
		const made = setup();
		const unknown = refusal('gift_card_art_upload_unknown');
		made.storage.listKeys.mockImplementationOnce(async function* () {});
		made.storage.download.mockRejectedValueOnce(new Error('no such object'));
		await expect(made.change('gift-cards/uploads/1')).rejects.toMatchObject(unknown);
		const now = new Date('2027-01-02T12:00:00.000Z');
		const storedAgo = (ms: number) =>
			made.storage.listKeys.mockImplementationOnce(async function* (key: string) {
				yield { key, bytes: 3, storedAt: new Date(now.getTime() - ms) };
			});
		storedAgo(23 * 3_600_000 + 1);
		made.storage.download.mockClear();
		await expect(made.change('gift-cards/uploads/2', null, now)).rejects.toMatchObject(unknown);
		expect(made.storage.download).not.toHaveBeenCalled();
		storedAgo(23 * 3_600_000);
		expect(await made.change('gift-cards/uploads/3', null, now)).toMatchObject({ art: { version: 1 } });
		// Storage that didn't answer is no lost picture: that failure keeps its own name.
		made.storage.download.mockRejectedValueOnce(new Error('storage is away'));
		await expect(made.change('gift-cards/uploads/4', null, now)).rejects.toThrow('storage is away');
	});

	it('makes one picture at a time, each in a version of its own, also after one that failed', async () => {
		const made = setup();
		let atOnce = 0;
		let most = 0;
		made.art.master.mockImplementation(async () => {
			most = Math.max(most, (atOnce += 1));
			await new Promise((wait) => setTimeout(wait, 5));
			atOnce -= 1;
			return new Uint8Array([9]);
		});
		made.art.inspect.mockRejectedValueOnce(new Error('not an image'));
		const saves = [1, 2, 3].map((n) => made.change(`gift-cards/uploads/${n}`));
		const [first, second, third] = await Promise.allSettled(saves);
		expect(first).toMatchObject({ status: 'rejected' });
		expect(second).toMatchObject({ status: 'fulfilled', value: { art: { version: 1 } } });
		expect(third).toMatchObject({ status: 'fulfilled', value: { art: { version: 2 } } });
		expect(most).toBe(1);
	});

	describe('sent cards asked for at the same moment', () => {
		/** Counts how many run at once and notes what was made, in order. */
		const counted = (made: ReturnType<typeof setup>) => {
			const said: string[] = [];
			const most = { cards: 0, prints: 0 };
			const now = { cards: 0, prints: 0 };
			const step = (what: 'cards' | 'prints', answer: number) => async () => {
				most[what] = Math.max(most[what], (now[what] += 1));
				await new Promise((wait) => setTimeout(wait, 5));
				now[what] -= 1;
				said.push(what);
				return new Uint8Array([answer]);
			};
			made.art.compose.mockImplementation(step('cards', 7));
			made.documents.renderPage.mockImplementation(step('prints', 8));
			return { said, most };
		};

		it('puts one together at a time and makes one print at a time, also after one that failed', async () => {
			const made = setup();
			const { most } = counted(made);
			made.documents.renderPage.mockRejectedValueOnce(new Error('the printer is busy'));
			made.art.compose.mockRejectedValueOnce(new Error('no memory'));
			const link = made.codes.link('gc_1');
			const { service } = made;
			const asked = [
				service.picture(link),
				...[1, 2, 3].map(() => service.printable(link)),
				service.picture(link),
				service.picture(link),
			];
			expect((await Promise.allSettled(asked)).map(({ status }) => status)).toEqual([
				'rejected',
				'rejected',
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
			]);
			expect(most).toEqual({ cards: 1, prints: 1 });
			// What the next one waits for says only that the last one is over: no picture stays in memory with it.
			const rows = service as unknown as Record<'making' | 'composing' | 'printing', Promise<unknown>>;
			await made.change('gift-cards/uploads/1');
			expect(await Promise.all([rows.making, rows.composing, rows.printing])).toEqual([
				undefined,
				undefined,
				undefined,
			]);
		});

		it('never has an email’s picture wait for a print in the worker, nor for a design’s sizes', async () => {
			const made = setup();
			const never = new Promise<Uint8Array<ArrayBuffer>>(() => {});
			made.documents.renderPage.mockReturnValue(never);
			made.art.master.mockReturnValue(never);
			const link = made.codes.link('gc_1');
			void made.change('gift-cards/uploads/1');
			void made.service.printable(link);
			void made.service.printable(link);
			await vi.waitFor(() => expect(made.documents.renderPage).toHaveBeenCalledTimes(1));
			await expect(made.service.picture(link)).resolves.toEqual(new Uint8Array([7]));
			expect(made.documents.renderPage).toHaveBeenCalledTimes(1);
		});

		it('makes none whose reader has gone: the shop’s server waits 15 seconds and then says so', async () => {
			const made = setup();
			const link = made.codes.link('gc_1');
			const clock = vi.spyOn(Date, 'now');
			for (const [kind, waited, answer] of [
				['picture', 15_000, 'fulfilled'],
				['picture', 15_001, 'rejected'],
				['printable', 15_001, 'rejected'],
			] as const) {
				made.art.compose.mockClear();
				let first = () => {};
				made.art.compose.mockReturnValueOnce(new Promise((done) => (first = () => done(new Uint8Array([7])))));
				clock.mockReturnValue(1_000);
				const before = made.service[kind](link);
				await vi.waitFor(() => expect(made.art.compose).toHaveBeenCalledTimes(1));
				const asked = made.service[kind](link);
				await new Promise((wait) => setTimeout(wait, 5));
				clock.mockReturnValue(1_000 + waited);
				first();
				const [, outcome] = await Promise.allSettled([before, asked]);
				expect(outcome).toMatchObject({ status: answer });
				if (answer === 'rejected')
					expect(outcome).toMatchObject({
						reason: { status: 503, response: { issues: [{ code: 'gift_card_pictures_unavailable' }] } },
					});
				expect(made.art.compose).toHaveBeenCalledTimes(answer === 'rejected' ? 1 : 2);
			}
			clock.mockRestore();
		});
	});

	it('puts a sent card together at the version it was bought with, or plain, and makes its A5 printable', async () => {
		const withArt = setup({
			design: design({
				art: {
					version: 2,
					assetId: 'a',
					masterKey: 'm2',
					width: 2048,
					height: 1292,
					sizes: [],
					at: 'x',
					by: null,
				},
				history: [
					{
						version: 1,
						assetId: 'a',
						masterKey: 'm1',
						width: 2048,
						height: 1292,
						sizes: [],
						at: 'x',
						by: null,
					},
				],
			}),
		});
		const link = withArt.codes.link('gc_1');
		expect(await withArt.service.picture(link)).toEqual(new Uint8Array([7]));
		expect(withArt.storage.download).toHaveBeenCalledWith('m1');
		// The art under the code band is frosted; with no logo in the Brand Kit there is none to lay in.
		expect(withArt.art.compose).toHaveBeenCalledWith({
			art: new Uint8Array([1, 2, 3]),
			width: 1600,
			height: 1009,
			overlaySvg: expect.stringContaining('fill="#b3121a">Saha Textile</text>'),
			frost: { left: 72, top: 805.8, width: 1456, height: 148.8, radius: 25.6, blur: 19.2 },
		});
		const pdf = await withArt.service.printable(link);
		expect(new TextDecoder().decode(pdf)).toContain('K9TM-4WQ2-HX7B-3PRS');
		expect(withArt.documents.renderPage).toHaveBeenCalledWith(
			expect.objectContaining({ size: 'A5', title: 'Saha Textile gift card' }),
		);
		// No art at that version, no design, a card with none: the plain card.
		const plain = setup({ design: null });
		await plain.service.picture(plain.codes.link('gc_1'));
		expect(plain.art.compose).toHaveBeenCalledWith(
			expect.objectContaining({ art: null, overlaySvg: expect.stringContaining('linearGradient') }),
		);
		plain.cards.set('gc_1', card({ designId: null }));
		await plain.service.picture(plain.codes.link('gc_1'));
		const unversioned = setup();
		await unversioned.service.picture(unversioned.codes.link('gc_1'));
		expect(unversioned.art.compose).toHaveBeenCalledWith(expect.objectContaining({ art: null }));
		expect(unversioned.art.compose.mock.calls[0]?.[0]).not.toHaveProperty('frost');
	});

	it('lays the Brand Kit’s logo into the label, on the card’s words side, and goes on without it when it can’t be read', async () => {
		const made = setup();
		made.documents.brandLogo.mockResolvedValueOnce({ bytes: new Uint8Array([4, 2]), shopName: 'Saha Textile' });
		made.cards.set('gc_1', card({ wordsSide: 'right' }));
		await made.service.picture(made.codes.link('gc_1'));
		const laid = made.art.compose.mock.calls[0]?.[0] as unknown as { logo: unknown; overlaySvg: string };
		expect(laid.logo).toEqual({ left: 963.2, top: 129.6, width: 352, height: 80, bytes: new Uint8Array([4, 2]) });
		expect(laid.overlaySvg).not.toContain('#b3121a');
		made.documents.brandLogo.mockRejectedValueOnce(new Error('no storage'));
		await made.service.picture(made.codes.link('gc_1'));
		const plain = made.art.compose.mock.calls[1]?.[0] as unknown as { overlaySvg: string };
		expect(plain).not.toHaveProperty('logo');
		expect(plain.overlaySvg).toContain('fill="#b3121a">Saha Textile</text>');
	});

	it('opens a card only by its own signed link, never a refunded one, never one whose code is lost', async () => {
		const made = setup();
		await expect(made.service.picture('gc_1.forged')).rejects.toMatchObject(refusal('gift_card_not_found'));
		await expect(made.service.picture(made.codes.link('gc_missing'))).rejects.toMatchObject(
			refusal('gift_card_not_found'),
		);
		made.cards.set('gc_bad', card({ id: 'gc_bad' }));
		await expect(made.service.picture(made.codes.link('gc_bad'))).rejects.toMatchObject(
			refusal('gift_card_not_found'),
		);
		made.cards.set('gc_none', card({ id: 'gc_none' }));
		await expect(made.service.picture(made.codes.link('gc_none'))).rejects.toMatchObject(
			refusal('gift_card_not_found'),
		);
		made.cards.set('gc_1', card({ refundedAt: 'x' }));
		await expect(made.service.printable(made.codes.link('gc_1'))).rejects.toMatchObject(
			refusal('gift_card_not_found'),
		);
	});

	it('downloads the account’s statement as a PDF or an Excel file, all of it or one card’s', async () => {
		const made = setup();
		const pdf = await made.service.statementFile('cus_1', 'Priya', 'pdf');
		expect(pdf).toMatchObject({ fileName: 'gift-card-statement.pdf', contentType: 'application/pdf' });
		expect(made.store.entriesOfCustomer).toHaveBeenCalledWith('cus_1', { page: 1, pageSize: 200 });
		const xlsx = await made.service.statementFile('cus_1', 'Priya', 'xlsx', 'gc_1');
		expect(xlsx.contentType).toContain('spreadsheetml');
		expect(made.store.entriesOfCustomer).toHaveBeenLastCalledWith('cus_1', {
			cardId: 'gc_1',
			page: 1,
			pageSize: 200,
		});
	});
});
