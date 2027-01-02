import { CreditNote, type CreditNoteRefund, type GiftCardPromoBack, type Order } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ReturnsService } from '../src/returns/returns.service';

/**
 * B10-PROMO (owner, 22 Dec 2026: "Give it back to the card as promotional balance, usable until the promotion's own date;
 * no money entry"): a credit note's refund gives the promotional gift card share of its pieces back to their cards, with
 * the order's record of it and nothing posted; B7-ED5's Reverse this refund takes it back while it is unspent.
 */

const NOW = new Date('2026-12-23T06:00:00.000Z');

/** ST-2612-000064 as checkout made it: two pieces of line l1 at ₹2,500, ₹1,750 of the ₹5,000 promotional. */
const orderOf = (patch: Partial<Order> = {}): Order =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2612-000064',
		revision: 7,
		buyer: { kind: 'person', name: 'Priya Sharma', customerId: 'cus_1' },
		lines: [{ lineId: 'l1', quantity: 2, lineTotalINR: 5_000, couponINR: 1_750 }],
		giftCardDiscounts: [
			{
				lotId: 'lot_promo',
				cardId: 'gc_promo',
				last4: 'CZQP',
				lotKind: 'promotional',
				amountINR: 1_750,
				expiresOn: '2027-03-31',
				refundedINR: 0,
			},
		],
		...patch,
	}) as Order;

const noteOf = (patch: Record<string, unknown> = {}) =>
	CreditNote.parse({
		id: 'cn_4',
		number: 'CN/26-27/000004',
		status: 'issued',
		kind: 'goods_returned',
		date: '2026-12-23',
		invoiceId: 'ti_10',
		invoiceNumber: 'TI/26-27/000010',
		invoiceDate: '2026-12-20',
		gstRegistrationId: 'reg_wb',
		gstin: '19AAAAA0000A1Z5',
		locationId: 'loc_kol',
		orderId: 'ord_1',
		orderNumber: 'ST-2612-000064',
		returnId: null,
		buyer: { name: 'Priya Sharma', stateCode: '19' },
		placeOfSupply: '19',
		interState: false,
		reason: 'Wrong colour',
		refundTo: 'original_payment',
		lines: [
			{
				lineId: 'l1',
				sku: 'ST-SEM-3001',
				title: 'Maroon Temple Border Saree',
				hsn: '5407',
				quantity: 1,
				unitPriceINR: 1_625,
				ratePercent: 5,
				taxableINR: 1_547.62,
				totalINR: 1_625,
			},
			{
				lineId: '',
				sku: '',
				title: 'Delivery',
				hsn: '996812',
				quantity: 1,
				unitPriceINR: 0,
				ratePercent: 18,
				taxableINR: 0,
				totalINR: 0,
				delivery: true,
			},
		],
		taxableINR: 1_547.62,
		cgstINR: 38.69,
		sgstINR: 38.69,
		igstINR: 0,
		roundOffINR: 0,
		totalINR: 1_625,
		deadline: '2027-11-30',
		createdAt: '2026-12-23T05:30:00.000Z',
		issuedAt: '2026-12-23T05:40:00.000Z',
		refund: { status: 'due' },
		...patch,
	});

const back = (patch: Partial<GiftCardPromoBack> = {}): GiftCardPromoBack => ({
	drawLotId: 'lot_promo',
	cardId: 'gc_promo',
	last4: 'CZQP',
	amountINR: 875,
	until: '2027-03-31',
	ended: false,
	lotId: 'gcl_back',
	reason: 'credit_note',
	document: { type: 'creditNote', id: 'cn_4', number: 'CN/26-27/000004' },
	round: 0,
	valueINR: 1_625,
	on: '2026-12-23',
	at: NOW.toISOString(),
	by: 'adm_1',
	undoneAt: null,
	...patch,
});

interface Options {
	note?: CreditNote;
	/** Another credit note of the order, made before it. */
	earlier?: CreditNote;
	order?: Order;
	payments?: Record<string, unknown>[];
	/** No gift card service wired. */
	noGift?: boolean;
	/** Whether the promotional lots given back are still whole. */
	whole?: boolean;
}

function setup(o: Options = {}) {
	const notes = new Map([['cn_4', o.note ?? noteOf()]]);
	if (o.earlier) notes.set(o.earlier.id, o.earlier);
	let order = o.order ?? orderOf();
	const updates: { next: Order; revision: number }[] = [];
	const posted: Record<string, unknown>[] = [];
	const gift = {
		refundLotsWhole: vi.fn(async () => true),
		takeBackRefund: vi.fn(async (pays: unknown[]) => pays),
		refundToCards: vi.fn(async (payment: Record<string, unknown>, amountINR: number) => ({
			lots: [],
			payment: { ...payment, refunded: amountINR },
		})),
		givePromoBack: vi.fn(
			async (from: Order, sharePaise: number, input: { round?: number; valuePaise?: number }) => ({
				draws: (from.giftCardDiscounts ?? []).map((d) => ({
					...d,
					refundedINR: d.refundedINR + sharePaise / 100,
				})),
				backs: [
					back({ amountINR: sharePaise / 100, round: input.round, valueINR: (input.valuePaise ?? 0) / 100 }),
				],
			}),
		),
		promoLotsWhole: vi.fn(async () => o.whole ?? true),
		takeBackPromo: vi.fn(async (from: Order, backs: GiftCardPromoBack[]) => ({
			draws: (from.giftCardDiscounts ?? []).map((d) => ({
				...d,
				refundedINR: d.refundedINR - backs.reduce((sum, b) => sum + b.amountINR, 0),
			})),
			taken: backs.map((b) => b.amountINR * 100),
		})),
	};
	const service = new ReturnsService(
		{
			findById: async () => order,
			update: async (next: Order, revision: number) => {
				updates.push({ next, revision });
				order = { ...next, revision: revision + 1 };
				return order;
			},
		} as never,
		{} as never,
		{} as never,
		{ get: async () => null } as never,
		{
			get: async (id: string) => notes.get(id) ?? null,
			listForOrder: async () => [...notes.values()],
			save: async (note: CreditNote, version: number) => {
				const next = { ...note, version: version + 1 };
				notes.set(note.id, next);
				return next;
			},
		} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{ append: async () => undefined } as never,
		{ withTransaction: async <T>(work: (context: never) => Promise<T>) => work({} as never) } as never,
		{} as never,
		{
			entryHolds: async (ids: string[]) => ({ numbers: ids, bankMatched: false, cashSheetClosed: false }),
			dayOpenFor: async () => true,
			reverseForDocument: async (id: string) => ({ id: `rev_${id}`, number: `JV/rev/${id}` }),
			post: async (request: Record<string, unknown>) => (
				posted.push(request),
				{ id: `jv_${posted.length}`, number: `JV/26-27/00${posted.length}` }
			),
			ensureRoleLedger: async () => 'led_gc',
			chart: async () => ({
				ledgers: [{ id: 'led_hdfc', groupId: 'g_bank' }],
				groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
			}),
			nameOf: async () => 'Owner',
		} as never,
		{
			listByOrder: async () =>
				o.payments ?? [{ id: 'pay_upi', orderId: 'ord_1', method: 'upi', state: 'received', amountINR: 3_250 }],
			save: async () => undefined,
			claimRefund: async () => true,
		} as never,
		{ append: async (row: unknown) => row } as never,
		{ listForOrder: async () => [] } as never,
		null,
		null,
		null,
		(o.noGift ? null : gift) as never,
	);
	return { service, notes, gift, updates, posted, order: () => order };
}

const byHand = { how: 'by_hand', method: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'UTR998877' } as never;

describe('B10-PROMO: a credit note’s refund gives the promotional share of its pieces back', () => {
	it('gives back the share of the returned piece, keeps it on the order, and posts no money for it', async () => {
		const made = setup();
		await made.service.refund('cn_4', byHand, 'adm_1', NOW);
		// One of the two pieces cost ₹1,625 of the ₹3,250 the line cost: half the ₹1,750 out.
		expect(made.gift.givePromoBack).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'ord_1' }),
			87_500,
			{
				key: 'creditNote:cn_4:promo~0',
				reason: 'credit_note',
				by: 'adm_1',
				document: { type: 'creditNote', id: 'cn_4', number: 'CN/26-27/000004' },
				round: 0,
				valuePaise: 162_500,
			},
			{},
			NOW,
		);
		expect(made.updates[0]?.revision).toBe(7);
		expect(made.order().promoBacks).toEqual([expect.objectContaining({ amountINR: 875, valueINR: 1_625 })]);
		expect(made.order().giftCardDiscounts?.[0]?.refundedINR).toBe(875);
		// The only entry is the money's: ₹1,625 to the bank.
		expect(made.posted).toHaveLength(1);
		expect(JSON.stringify(made.posted[0])).toContain('162500');
	});

	it('a price agreed lower gives nothing', async () => {
		const lower = setup({ note: noteOf({ kind: 'price_adjustment', reason: 'Price agreed lower' }) });
		await lower.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(lower.gift.givePromoBack).not.toHaveBeenCalled();
	});

	/** The order once one of its two pieces was cancelled before it left: the other one is all its line holds. */
	const shrunk = (patch: Partial<Order> = {}) =>
		orderOf({ lines: [{ lineId: 'l1', quantity: 1, lineTotalINR: 2_500, couponINR: 875 }] as never, ...patch });

	it('pieces cancelled before they left got theirs from the cancel: the refund of their note gives none', async () => {
		const [draw] = orderOf().giftCardDiscounts ?? [];
		const order = shrunk({
			promoBacks: [back({ reason: 'pieces_cancelled' })],
			giftCardDiscounts: [{ ...(draw as NonNullable<typeof draw>), refundedINR: 875 }],
		});
		for (const kind of ['not_sent', 'price_adjustment']) {
			const made = setup({ note: noteOf({ kind, reason: 'Pieces cancelled before they left' }), order });
			await made.service.refund('cn_4', byHand, 'adm_1', NOW);
			expect(made.gift.givePromoBack).not.toHaveBeenCalled();
			expect(made.updates).toEqual([]);
		}
		// The other piece, returned later, takes what is left.
		const other = setup({ note: noteOf({ id: 'cn_4', returnId: 'ret_1' }), order: { ...order, promoBacks: [] } });
		await other.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(other.gift.givePromoBack.mock.calls[0]?.[1]).toBe(87_500);
	});

	it('a note for cancelled pieces with no share on record gives it with its refund, measured with its pieces still there', async () => {
		for (const kind of ['not_sent', 'price_adjustment']) {
			const made = setup({
				note: noteOf({ kind, reason: 'Pieces cancelled before they left' }),
				order: shrunk(),
			});
			await made.service.refund('cn_4', byHand, 'adm_1', NOW);
			expect(made.gift.givePromoBack).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'ord_1' }),
				87_500,
				expect.objectContaining({ reason: 'pieces_cancelled', round: 0, valuePaise: 162_500 }),
				{},
				NOW,
			);
		}
	});

	it('measures a returned piece by what promotional money paid of it, where the order’s lines say it', async () => {
		// Nothing was left to pay: a coupon paid the first piece, promotional money the second.
		const lines = [
			{ lineId: 'l1', quantity: 1, lineTotalINR: 2_000, couponINR: 2_000, promoINR: 0 },
			{ lineId: 'l2', quantity: 1, lineTotalINR: 1_750, couponINR: 1_750, promoINR: 1_750 },
		] as never;
		const order = orderOf({ lines });
		const first = setup({ order });
		await first.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(first.gift.givePromoBack).not.toHaveBeenCalled();
		expect(first.updates).toEqual([]);
		const second = setup({ order, note: noteOf({ lines: [{ ...noteOf().lines[0], lineId: 'l2' }] as never }) });
		await second.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(second.gift.givePromoBack.mock.calls[0]?.slice(1, 3)).toEqual([
			175_000,
			expect.objectContaining({ valuePaise: 175_000 }),
		]);
	});

	it('the last piece takes all that is left, to the paisa, once the others’ notes are refunded', async () => {
		const [draw] = orderOf().giftCardDiscounts ?? [];
		const order = orderOf({
			lines: [{ lineId: 'l1', quantity: 3, lineTotalINR: 5_000, couponINR: 100, promoINR: 100 }] as never,
			giftCardDiscounts: [{ ...(draw as NonNullable<typeof draw>), amountINR: 100, refundedINR: 66.66 }],
		});
		const two = {
			id: 'cn_3',
			number: 'CN/26-27/000003',
			returnId: 'ret_1',
			lines: [{ ...noteOf().lines[0], quantity: 2 }] as never,
		};
		// The two pieces before it had ₹66.66, as each was given its own rounded part: ₹33.34 is left.
		const last = setup({
			earlier: noteOf({ ...two, refund: { status: 'paid' } }),
			note: noteOf({ returnId: 'ret_2' }),
			order,
		});
		await last.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(last.gift.givePromoBack.mock.calls[0]?.slice(1, 3)).toEqual([
			3_334,
			expect.objectContaining({ valuePaise: 3_333 }),
		]);
		// While the two still wait for their refund it takes its own part only.
		const first = setup({
			earlier: noteOf(two),
			note: noteOf({ returnId: 'ret_2' }),
			order: { ...order, giftCardDiscounts: [{ ...(draw as NonNullable<typeof draw>), amountINR: 100 }] },
		});
		await first.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(first.gift.givePromoBack.mock.calls[0]?.[1]).toBe(3_333);
	});

	it('a note for cancelled pieces with no share on record, on lines that say their part: it paid nothing of them', async () => {
		const lines = [{ lineId: 'l1', quantity: 1, lineTotalINR: 2_500, couponINR: 1_750, promoINR: 1_750 }] as never;
		const made = setup({
			note: noteOf({ kind: 'not_sent', reason: 'Pieces cancelled before they left' }),
			order: orderOf({ lines }),
		});
		await made.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(made.gift.givePromoBack).not.toHaveBeenCalled();
	});

	it('what the buyer kept of a cancelled piece’s share never counts for the piece returned from the same line', async () => {
		// The cancel gave ₹875; a debit note undid its note and took ₹500 of it back: ₹375 had been spent.
		const undone = noteOf({ id: 'cn_3', number: 'CN/26-27/000003', kind: 'not_sent', debitNoteId: 'dn_1' });
		const document = { type: 'creditNote' as const, id: 'cn_3', number: 'CN/26-27/000003' };
		const reason = 'pieces_cancelled' as const;
		const promoBacks = [
			back({ document, reason, amountINR: 500, valueINR: 928.57, undoneAt: NOW.toISOString() }),
			back({ document, reason, amountINR: 375, valueINR: 696.43 }),
		];
		const [draw] = orderOf().giftCardDiscounts ?? [];
		const order = shrunk({
			promoBacks,
			giftCardDiscounts: [{ ...(draw as NonNullable<typeof draw>), refundedINR: 375 }],
		});
		const made = setup({ earlier: undone, note: noteOf({ returnId: 'ret_1' }), order });
		await made.service.refund('cn_4', byHand, 'adm_1', NOW);
		// Its own ₹875: not ₹500, and not the ₹1,375 that is out.
		expect(made.gift.givePromoBack.mock.calls[0]?.[1]).toBe(87_500);
	});

	it('gives nothing with no promotional money out, no gift card service, or no share for the pieces', async () => {
		const none = setup({ order: orderOf({ giftCardDiscounts: undefined }) });
		await none.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(none.gift.givePromoBack).not.toHaveBeenCalled();
		const noGift = setup({ noGift: true });
		await noGift.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(noGift.updates).toEqual([]);
		const unknown = setup({
			note: noteOf({ lines: [{ ...noteOf().lines[0], lineId: 'gone' }] }),
		});
		await unknown.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(unknown.gift.givePromoBack).not.toHaveBeenCalled();
		// A refund made again after an undo keys its own round, adding to what the order keeps.
		const again = setup({
			note: noteOf({
				refund: {
					status: 'due',
					undone: [
						{
							how: 'never_left',
							on: '2026-12-23',
							reason: 'x',
							at: NOW.toISOString(),
							by: null,
							method: null,
							reference: null,
							paidAt: null,
							amountINR: 1_625,
							voucherIds: [],
							voucherNumbers: [],
						},
					],
				},
			}),
			order: orderOf({ promoBacks: [back({ undoneAt: NOW.toISOString() })] }),
		});
		await again.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(again.gift.givePromoBack.mock.calls[0]?.[2]).toMatchObject({ key: 'creditNote:cn_4:promo~1', round: 1 });
		expect(again.order().promoBacks).toHaveLength(2);
	});

	it('of pieces credited again after a debit note, gives back what the buyer had not spent already', async () => {
		const undone = noteOf({ id: 'cn_3', number: 'CN/26-27/000003', debitNoteId: 'dn_1' });
		const document = { type: 'creditNote' as const, id: 'cn_3', number: 'CN/26-27/000003' };
		// The first note gave ₹875: the debit note took ₹500 of it off the card again, ₹375 had been spent.
		const promoBacks = [
			back({ document, amountINR: 500, valueINR: 928.57, undoneAt: NOW.toISOString() }),
			back({ document, amountINR: 375, valueINR: 696.43 }),
		];
		const [draw] = orderOf().giftCardDiscounts ?? [];
		const order = orderOf({
			promoBacks,
			giftCardDiscounts: [{ ...(draw as NonNullable<typeof draw>), refundedINR: 375 }],
		});
		const made = setup({ earlier: undone, order });
		await made.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(made.gift.givePromoBack.mock.calls[0]?.[1]).toBe(50_000);
		expect(made.gift.givePromoBack.mock.calls[0]?.[2]).toMatchObject({ valuePaise: 92_857 });
		expect(made.order().giftCardDiscounts?.[0]?.refundedINR).toBe(875);
		// Other pieces' note, undone too, takes nothing off this one's share.
		const other = setup({ earlier: { ...undone, returnId: 'ret_1' }, note: noteOf({ returnId: 'ret_2' }), order });
		await other.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(other.gift.givePromoBack.mock.calls[0]?.[2]).toMatchObject({ valuePaise: 162_500 });
		// What went back with the note itself does not go back once more with a refund of it.
		const given = setup({ order: orderOf({ promoBacks: [back()] }) });
		await given.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(given.gift.givePromoBack).not.toHaveBeenCalled();
	});

	it('gives it back on every way a refund is paid: one per payment, all to the gift cards, and paid elsewhere', async () => {
		const each = setup({
			payments: [
				{ id: 'pay_bt', orderId: 'ord_1', method: 'bank_transfer', state: 'received', amountINR: 3_250 },
			],
		});
		await each.service.refund(
			'cn_4',
			{
				how: 'each',
				payments: [
					{ paymentId: 'pay_bt', way: { how: 'bank_transfer', ledgerId: 'led_hdfc', reference: 'UTR1' } },
				],
			} as never,
			'adm_1',
			NOW,
		);
		expect(each.gift.givePromoBack).toHaveBeenCalledTimes(1);
		const cards = setup({
			payments: [
				{
					id: 'pay_gc',
					orderId: 'ord_1',
					method: 'giftCard',
					state: 'received',
					amountINR: 3_250,
					giftCardDraws: [],
				},
			],
		});
		await cards.service.refund('cn_4', byHand, 'adm_1', NOW);
		expect(cards.gift.givePromoBack).toHaveBeenCalledTimes(1);
		const elsewhere = setup();
		const note = elsewhere.notes.get('cn_4') as CreditNote;
		await elsewhere.service.paidElsewhere(
			note,
			{ ...(note.refund as CreditNoteRefund), status: 'paid', method: 'paypal' },
			{ way: 'paypal', amountINR: note.totalINR },
			'adm_1',
			NOW,
			{} as never,
		);
		expect(elsewhere.gift.givePromoBack).toHaveBeenCalledTimes(1);
	});
});

describe('B10-PROMO with B7-ED5: Reverse this refund takes the promotional balance back while unspent', () => {
	const paid = (round = 0) =>
		noteOf({
			refund: {
				status: 'paid',
				paidAt: '2026-12-23T05:50:00.000Z',
				paidBy: 'adm_1',
				method: 'bank_transfer',
				reference: 'UTR998877',
				voucherId: 'jv_62',
				...(round
					? {
							undone: [
								{
									how: 'never_left',
									on: '2026-12-23',
									reason: 'x',
									at: NOW.toISOString(),
									by: null,
									method: null,
									reference: null,
									paidAt: null,
									amountINR: 1_625,
									voucherIds: [],
									voucherNumbers: [],
								},
							],
						}
					: {}),
			},
		});
	// This round's part; an older round's, another note's, an undone one and one with no document are left alone.
	const backs = [
		back(),
		back({ lotId: null, ended: true, amountINR: 100 }),
		back({ round: 1, lotId: 'gcl_next' }),
		back({ document: { type: 'creditNote', id: 'cn_9', number: null } }),
		back({ undoneAt: '2026-12-22T00:00:00.000Z' }),
		back({ document: null, reason: 'order_cancelled' }),
		back({ document: { type: 'order', id: 'cn_4', number: null } }),
	];

	it('offers it never went out while the lots are whole, never “the buyer returned the money”', async () => {
		const made = setup({ note: paid(), order: orderOf({ promoBacks: backs }) });
		const checks = await made.service.refundUndoChecks('cn_4', '2026-12-23', NOW);
		expect(checks).toMatchObject({ giftCard: true, giftCardSpent: false, offered: ['never_left'] });
		expect(made.gift.promoLotsWhole).toHaveBeenCalledWith([backs[0]]);
		await made.service.undoRefund('cn_4', { how: 'never_left', reason: 'Bank bounced it' } as never, 'adm_1', NOW);
		expect(made.gift.takeBackPromo).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'ord_1' }),
			[backs[0], backs[1]],
			{ key: 'creditNote:cn_4:promo_undone~1', by: 'adm_1' },
			{},
			NOW,
		);
		const kept = made.order().promoBacks ?? [];
		expect(kept.map((b) => !!b.undoneAt)).toEqual([true, true, false, false, true, false, false]);
		expect(made.order().giftCardDiscounts?.[0]?.refundedINR).toBe(-975);
	});

	it('leaves the share of pieces cancelled before they left: they stay cancelled, and it stands in nobody’s way', async () => {
		const { refund } = paid();
		const note = noteOf({ kind: 'not_sent', reason: 'Cancelled before the goods left', refund });
		const order = orderOf({ promoBacks: [back({ reason: 'pieces_cancelled' })] });
		const made = setup({ note, order, whole: false });
		const checks = await made.service.refundUndoChecks('cn_4', '2026-12-23', NOW);
		expect(checks).toMatchObject({ giftCard: false, giftCardSpent: false, offered: ['never_left', 'came_back'] });
		await made.service.undoRefund('cn_4', { how: 'never_left', reason: 'Bank bounced it' } as never, 'adm_1', NOW);
		expect(made.gift.takeBackPromo).not.toHaveBeenCalled();
		expect(made.order().promoBacks).toEqual(order.promoBacks);
	});

	it('refuses once any of it is spent, and has nothing to take with none given back', async () => {
		const spent = setup({ note: paid(), order: orderOf({ promoBacks: backs }), whole: false });
		const checks = await spent.service.refundUndoChecks('cn_4', '2026-12-23', NOW);
		expect(checks).toMatchObject({ giftCard: true, giftCardSpent: true, offered: [] });
		await expect(
			spent.service.undoRefund('cn_4', { how: 'never_left', reason: 'x' } as never, 'adm_1', NOW),
		).rejects.toThrow('credit_note_refund_undo_refused:gift_card_spent');
		// The next round's part is the one a second undo looks at.
		const second = setup({ note: paid(1), order: orderOf({ promoBacks: backs }) });
		await second.service.refundUndoChecks('cn_4', '2026-12-23', NOW);
		expect(second.gift.promoLotsWhole).toHaveBeenCalledWith([backs[2]]);
		const none = setup({ note: paid(), order: orderOf({ promoBacks: undefined }) });
		await none.service.undoRefund('cn_4', { how: 'never_left', reason: 'x' } as never, 'adm_1', NOW);
		expect(none.gift.takeBackPromo).not.toHaveBeenCalled();
		expect(none.updates).toEqual([]);
	});
});
