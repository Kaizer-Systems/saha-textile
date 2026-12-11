import ExcelJS from 'exceljs';
import type { GiftCard, GiftCardDesign, GiftCardEntry } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { GiftCardNotices, cardDay } from '../src/gift-cards/gift-card-notices';
import {
	cardOverlaySvg,
	entryWords,
	printableCardHtml,
	statementAmount,
	statementHtml,
	statementWorkbook,
} from '../src/gift-cards/gift-card-files';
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
	it('lays the words over the art: light or dark, plain with its dotted borders, with or without names and code', () => {
		const light = cardOverlaySvg(card(), 'K9TM4WQ2HX7B3PRS', false);
		expect(light).toContain('K9TM-4WQ2-HX7B-3PRS');
		expect(light).toContain('#fff8ee');
		expect(light).toContain('For <tspan font-weight="700">Riya</tspan>');
		expect(light).not.toContain('linearGradient');
		const dark = cardOverlaySvg(
			card({ textTone: 'dark', recipientName: '', fromName: '', designName: {} }),
			null,
			false,
		);
		expect(dark).toContain('#2b2b2b');
		expect(dark).not.toContain('For ');
		expect(dark).not.toContain('with love');
		const plain = cardOverlaySvg(card({ textTone: 'dark', fromName: '<A&B>' }), 'X', true, {
			width: 320,
			height: 202,
		});
		expect(plain).toContain('linearGradient');
		expect(plain).toContain('stroke-dasharray');
		expect(plain).toContain('&lt;A&amp;B&gt;');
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

	it('sends the recipient an email and a text message with the card’s link, picture and code', async () => {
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
		expect(send).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				channel: 'sms',
				variables: {
					from_name: 'Ananya',
					amount: '5000',
					link: 'https://shop.example/en/gift-cards/add/gc_1.sig',
				},
			}),
		);
		expect(notices.addUrl('a b')).toBe('https://shop.example/en/gift-cards/add/a%20b');
	});

	it('sends the buyer the printable card, nothing without an address, and says when nothing went', async () => {
		const { send, notices } = setup(null);
		await notices.sendCard(card({ sentAt: '2026-12-08T00:00:00.000Z', designName: {}, message: '' }), {
			code: 'X',
			link: 'l',
			email: 'buyer@example.com',
			mobile: null,
			self: true,
		});
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				templateKey: 'gift_card_to_give',
				idempotencyKey: 'giftCard:gc_1:email:2026-12-08T00:00:00.000Z',
				variables: expect.objectContaining({
					add_url: '/en/gift-cards/add/l',
					has_message: false,
					design_name: '',
				}),
			}),
		);
		send.mockClear();
		expect(await notices.sendCard(card(), { code: 'X', link: 'l', email: null, mobile: null, self: false })).toBe(
			false,
		);
		expect(send).not.toHaveBeenCalled();
		send.mockResolvedValueOnce(sent('failed'));
		expect(
			await notices.sendCard(card(), { code: 'X', link: 'l', email: 'a@b.c', mobile: null, self: false }),
		).toBe(false);
		send.mockRejectedValueOnce(new Error('provider down'));
		expect(
			await notices.sendCard(card(), { code: 'X', link: 'l', email: 'a@b.c', mobile: null, self: false }),
		).toBe(false);
		send.mockRejectedValueOnce('not an error');
		expect(
			await notices.sendCard(card(), { code: 'X', link: 'l', email: 'a@b.c', mobile: null, self: false }),
		).toBe(false);
	});

	it('reminds the holder 30 and 7 days before a lot lapses, by email and text message', async () => {
		const { send, notices } = setup();
		const holder = { id: 'cus_1', displayName: 'Priya', email: 'priya@example.com', phone: '+919000000002' };
		const lot = { id: 'lot_1', leftINR: 2_000, expiresOn: '2027-01-10' };
		expect(await notices.remind(card(), lot as never, holder as never, 30)).toBe(true);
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
		expect(send).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				channel: 'sms',
				variables: { amount: '2000', until: '10 Jan 2027', link: 'https://shop.example/en/account/gift-cards' },
			}),
		);
		send.mockClear();
		expect(
			await notices.remind(
				card(),
				lot as never,
				{ id: 'c', displayName: null, email: null, phone: null } as never,
				7,
			),
		).toBe(false);
		expect(send).not.toHaveBeenCalled();
	});
});

describe('a design’s art and a sent card’s picture', () => {
	it('checks a picture: a PNG or JPG, at most 10 MB, the card’s shape, at least 2048 wide', () => {
		expect(checkArt({ width: 2048, height: 1292, format: 'png' }, 4_000_000)).toEqual({
			problem: null,
			width: 2048,
			height: 1292,
		});
		expect(checkArt({ width: 4096, height: 2584, format: 'jpeg' }, 9_000_000).problem).toBeNull();
		expect(checkArt({ width: 2048, height: 1292, format: 'webp' }, 1).problem).toBe('not_png_or_jpg');
		expect(checkArt({ width: 2048, height: 1292, format: 'png' }, 11 * 1024 * 1024).problem).toBe('too_large');
		expect(checkArt({ width: 1600, height: 1200, format: 'png' }, 1).problem).toBe('wrong_shape');
		expect(checkArt({ width: 1024, height: 646, format: 'png' }, 1).problem).toBe('too_small');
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
				if (!current) throw new Error('gift_card_design_not_found');
				return current;
			}),
			saveDesign: vi.fn(async (next: GiftCardDesign) => {
				current = next;
				return next;
			}),
		};
		const documents = {
			renderPage: vi.fn(async (page: { html: (f: string) => string }) =>
				new TextEncoder().encode(page.html('/*f*/')),
			),
		};
		const art = {
			inspect: vi.fn(async () => ({ width: 2048, height: 1292, format: 'png' as const })),
			master: vi.fn(async () => new Uint8Array([9])),
			size: vi.fn(async (_b: Uint8Array, width: number, format: string) =>
				new TextEncoder().encode(`${width}.${format}`),
			),
			compose: vi.fn(async () => new Uint8Array([7])),
		};
		const storage = {
			createSignedUploadUrl: vi.fn(async () => ({
				url: 'https://spaces/put',
				headers: { 'x-amz-acl': 'private' },
			})),
			download: vi.fn(async () => new Uint8Array([1, 2, 3])),
			upload: vi.fn(async () => ({})),
			getUrl: vi.fn((key: string) => `https://cdn/${key}`),
			delete: vi.fn(async () => undefined),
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
		return { service, codes, cards, store, catalogue, documents, art, storage, current: () => current };
	};

	it('gives a private upload address, then checks, keeps the master, makes the sizes and a new version', async () => {
		const made = setup();
		const upload = await made.service.artUpload('gcd_1', 'image/png');
		expect(upload).toEqual({
			key: expect.stringMatching(/^gift-cards\/uploads\/gcd_1\//),
			url: 'https://spaces/put',
			headers: { 'x-amz-acl': 'private' },
		});
		// A store that signs no extra headers.
		made.storage.createSignedUploadUrl.mockResolvedValueOnce({ url: 'https://spaces/put' } as never);
		expect((await made.service.artUpload('gcd_1', 'image/jpeg')).headers).toEqual({});
		const saved = await made.service.artSave('gcd_1', upload.key, 'adm_1', new Date('2026-12-07T05:00:00.000Z'));
		expect(saved.art).toMatchObject({
			version: 1,
			assetId: 'gift-cards/designs/gcd_1/v1/original.png',
			masterKey: 'gift-cards/designs/gcd_1/v1/master.png',
			by: 'adm_1',
		});
		expect(saved.art?.sizes.map((s) => `${s.width}.${s.format}`)).toEqual([
			'1024.avif',
			'1024.webp',
			'512.avif',
			'512.webp',
			'256.avif',
			'256.webp',
			'1600.jpeg',
		]);
		expect(made.storage.upload).toHaveBeenCalledWith(
			expect.objectContaining({ key: 'gift-cards/designs/gcd_1/v1/original.png', visibility: 'private' }),
		);
		expect(made.storage.delete).toHaveBeenCalledWith(upload.key);
		expect(saved.history).toEqual([]);
		// A second picture: a JPEG, a new version, the first kept for the cards bought with it.
		made.art.inspect.mockResolvedValueOnce({ width: 4096, height: 2584, format: 'jpeg' as never });
		const next = await made.service.artSave('gcd_1', 'gift-cards/uploads/gcd_1/2', null);
		expect(next.art).toMatchObject({ version: 2, assetId: 'gift-cards/designs/gcd_1/v2/original.jpg' });
		expect(next.history.map((a) => a.version)).toEqual([1]);
		expect(made.storage.upload).toHaveBeenCalledWith(expect.objectContaining({ contentType: 'image/jpeg' }));
	});

	it('refuses another design’s upload, a picture that can’t be a card, and works only with storage', async () => {
		const made = setup({
			design: design({
				history: [
					{
						version: 4,
						assetId: 'a',
						masterKey: 'm',
						width: 2048,
						height: 1292,
						sizes: [],
						at: 'x',
						by: null,
					},
				],
			}),
		});
		await expect(made.service.artSave('gcd_1', 'gift-cards/uploads/other/1', null)).rejects.toMatchObject(
			refusal('gift_card_art_upload_unknown'),
		);
		made.art.inspect.mockRejectedValueOnce(new Error('not an image'));
		await expect(made.service.artSave('gcd_1', 'gift-cards/uploads/gcd_1/1', null)).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({
						code: 'not_png_or_jpg',
						params: { width: 0, height: 0, needWidth: 2048, needHeight: 1292 },
					}),
				],
			},
		});
		made.art.inspect.mockResolvedValueOnce({ width: 1600, height: 1200, format: 'png' });
		await expect(made.service.artSave('gcd_1', 'gift-cards/uploads/gcd_1/1', null)).rejects.toMatchObject(
			refusal('wrong_shape'),
		);
		expect((await made.service.artSave('gcd_1', 'gift-cards/uploads/gcd_1/1', null)).art?.version).toBe(5);
		const none = setup({ tools: false });
		await expect(none.service.artUpload('gcd_1', 'image/png')).rejects.toMatchObject(
			refusal('gift_card_pictures_unavailable'),
		);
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
		expect(withArt.art.compose).toHaveBeenCalledWith(
			expect.objectContaining({ width: 1600, height: 1009, art: new Uint8Array([1, 2, 3]) }),
		);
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
		expect(made.store.entriesOfCustomer).toHaveBeenCalledWith('cus_1', { page: 1, pageSize: 5_000 });
		const xlsx = await made.service.statementFile('cus_1', 'Priya', 'xlsx', 'gc_1');
		expect(xlsx.contentType).toContain('spreadsheetml');
		expect(made.store.entriesOfCustomer).toHaveBeenLastCalledWith('cus_1', {
			cardId: 'gc_1',
			page: 1,
			pageSize: 5_000,
		});
	});
});
