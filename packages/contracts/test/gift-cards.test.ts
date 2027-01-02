import { describe, expect, it } from 'vitest';

import {
	AdminOrderDetail,
	CancelAndRefundWrite,
	CheckoutPlace,
	CheckoutRequest,
	GiftCardAddWrite,
	GiftCardChoice,
	GiftCardDesignUpdate,
	GiftCardDesignWrite,
	GiftCardOccasionWrite,
	GiftCardSeason,
	GiftCardSettings,
	GiftCardSettingsWrite,
	OrderBalance,
	PaymentMethod,
	PromotionalGiftCardWrite,
	RefundVoucherHow,
	StatementCheck,
	isEmailContact,
} from '../src/index';

/** Gift cards brief (approved 7 Dec 2026): the shapes the shop, admin and API share. */

const issueOf = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
	result.success ? null : (result.error?.issues[0]?.message ?? null);

describe('adding a card', () => {
	it('takes a typed code or the card’s own link, and refuses neither', () => {
		expect(GiftCardAddWrite.safeParse({ code: 'K9TM-4WQ2' }).success).toBe(true);
		expect(GiftCardAddWrite.safeParse({ link: 'gc_1.abc' }).success).toBe(true);
		expect(issueOf(GiftCardAddWrite.safeParse({ code: ' ' }))).toBe('gift_card_code_needed');
	});
});

describe('gift card settings', () => {
	it('defaults to the approved rules: on sale, 12 months, ₹1,000–₹10,000 chips, ₹500–₹50,000 typed', () => {
		expect(GiftCardSettings.parse({})).toEqual({
			sellOnWebsite: true,
			validityMonths: 12,
			amountsINR: [1_000, 2_500, 5_000, 10_000],
			minINR: 500,
			maxINR: 50_000,
			updatedAt: null,
			updatedBy: null,
		});
	});

	it('takes whole hundreds, a from below the to, and chips between them', () => {
		const rules = { sellOnWebsite: true, validityMonths: 24, amountsINR: [1_000], minINR: 500, maxINR: 50_000 };
		// A save that doesn't say which settings it was made from is none.
		expect(GiftCardSettingsWrite.safeParse(rules).success).toBe(false);
		const write = { ...rules, expectedUpdatedAt: null };
		expect(GiftCardSettingsWrite.safeParse(write).success).toBe(true);
		expect(GiftCardSettingsWrite.safeParse({ ...write, validityMonths: 18 }).success).toBe(false);
		expect(issueOf(GiftCardSettingsWrite.safeParse({ ...write, amountsINR: [1_050] }))).toBe('gift_card_hundreds');
		expect(issueOf(GiftCardSettingsWrite.safeParse({ ...write, minINR: 550 }))).toBe('gift_card_hundreds');
		expect(issueOf(GiftCardSettingsWrite.safeParse({ ...write, maxINR: 50_050 }))).toBe('gift_card_hundreds');
		expect(issueOf(GiftCardSettingsWrite.safeParse({ ...write, minINR: 60_000 }))).toBe('gift_card_min_below_max');
		expect(issueOf(GiftCardSettingsWrite.safeParse({ ...write, amountsINR: [100] }))).toBe(
			'gift_card_chip_outside_range',
		);
	});
});

describe('gift card occasions and their designs (owner, 7 Dec 2026)', () => {
	it('needs an occasion’s English name; a season runs forwards unless it comes back every year', () => {
		const write = { name: { en: 'Durga Puja', bn: 'দুর্গাপূজা' }, kind: 'festival' };
		expect(GiftCardOccasionWrite.parse(write)).toMatchObject({ live: false, season: null });
		expect(issueOf(GiftCardOccasionWrite.safeParse({ ...write, name: { bn: 'x' } }))).toBe(
			'gift_card_occasion_name_needed',
		);
		expect(GiftCardSeason.safeParse({ from: '2026-12-20', to: '2027-01-05', everyYear: false }).success).toBe(true);
		expect(issueOf(GiftCardSeason.safeParse({ from: '2027-01-05', to: '2026-12-20', everyYear: false }))).toBe(
			'gift_card_season_order',
		);
		expect(GiftCardSeason.safeParse({ from: '2027-12-20', to: '2026-01-05', everyYear: true }).success).toBe(true);
	});

	it('puts a design under an occasion, its own name optional', () => {
		expect(GiftCardDesignWrite.parse({ occasionId: 'go_puja', textTone: 'light' })).toEqual({
			occasionId: 'go_puja',
			name: {},
			textTone: 'light',
			// Gift card face (11 Dec 2026): the words sit on the left unless the design says otherwise.
			wordsSide: 'left',
			live: false,
		});
		expect(GiftCardDesignWrite.safeParse({ textTone: 'light' }).success).toBe(false);
	});

	it('takes a design’s picture with its save, and a change only from the copy it was made from', () => {
		const write = { occasionId: 'go_puja', textTone: 'light', artKey: 'gift-cards/uploads/1' };
		expect(GiftCardDesignWrite.parse(write).artKey).toBe('gift-cards/uploads/1');
		expect(GiftCardDesignWrite.safeParse({ ...write, artKey: '' }).success).toBe(false);
		expect(GiftCardDesignUpdate.safeParse(write).success).toBe(false);
		const expectedUpdatedAt = '2027-01-02T04:30:00.000Z';
		expect(GiftCardDesignUpdate.parse({ ...write, expectedUpdatedAt })).toMatchObject({ expectedUpdatedAt });
	});
});

describe('a gift card in the bag', () => {
	const send = {
		designId: 'gd_puja',
		amount: 5_000,
		delivery: 'send',
		recipientName: 'Riya',
		recipientContact: 'riya.sen@example.com',
		recipientMobile: { countryCallingCode: '91', number: '98300 12345' },
	};

	it('sends to someone by email and to their mobile, or is given by the buyer themselves', () => {
		expect(GiftCardChoice.parse(send)).toMatchObject({
			currency: 'INR',
			message: '',
			fromName: '',
			sendAt: null,
			// As the address book keeps a mobile: digits only, Bengali digits and a leading 0 read as typed.
			recipientMobile: { countryCallingCode: '91', number: '9830012345' },
		});
		expect(
			GiftCardChoice.parse({ ...send, recipientMobile: { countryCallingCode: '44', number: '০৭৭০০ ৯০০১২৩' } })
				.recipientMobile,
		).toEqual({ countryCallingCode: '44', number: '7700900123' });
		// The email is the card's address: a mobile number in its place is refused (owner, 22–23 Dec 2026).
		expect(issueOf(GiftCardChoice.safeParse({ ...send, recipientContact: '+91 90000 00001' }))).toBe(
			'gift_card_recipient_contact_needed',
		);
		// Both are required to send it to someone (owner, 23 Dec 2026, question h).
		expect(issueOf(GiftCardChoice.safeParse({ ...send, recipientMobile: null }))).toBe(
			'gift_card_recipient_mobile_needed',
		);
		expect(issueOf(GiftCardChoice.safeParse({ ...send, recipientMobile: undefined }))).toBe(
			'gift_card_recipient_mobile_needed',
		);
		expect(
			issueOf(GiftCardChoice.safeParse({ ...send, recipientMobile: { countryCallingCode: '91', number: '12' } })),
		).toBe('phone_digits');
		expect(
			GiftCardChoice.safeParse({ designId: 'gd', amount: 500, delivery: 'self' }).data?.recipientMobile,
		).toBeNull();
		expect(issueOf(GiftCardChoice.safeParse({ ...send, amount: 2_550 }))).toBe('gift_card_hundreds');
		expect(issueOf(GiftCardChoice.safeParse({ ...send, recipientName: '' }))).toBe(
			'gift_card_recipient_name_needed',
		);
		expect(issueOf(GiftCardChoice.safeParse({ ...send, recipientContact: 'riya' }))).toBe(
			'gift_card_recipient_contact_needed',
		);
		expect(isEmailContact(' riya@example.com ')).toBe(true);
		expect(isEmailContact('+919000000001')).toBe(false);
	});

	it('is paid for like anything else, and its balance pays the rest of an order first', () => {
		expect(PaymentMethod.parse('giftCard')).toBe('giftCard');
		expect(RefundVoucherHow.parse('gift_card')).toBe('gift_card');
		const request = CheckoutRequest.parse({
			delivery: { kind: 'saved', savedAddressId: 'a' },
			billing: null,
			currency: 'INR',
			expected: { total: 10, walletTakes: 0 },
		});
		expect(request.useGiftCards).toBeUndefined();
		expect(request.expected?.giftCardTakes).toBeUndefined();
		const place = {
			...request,
			useGiftCards: true,
			expected: null,
			idempotencyKey: 'k'.repeat(20),
			seen: 'a'.repeat(43),
		};
		expect(issueOf(CheckoutPlace.safeParse(place))).toBe('checkout_expected_needed');
		expect(
			OrderBalance.parse({
				goodsINR: 1,
				couponINR: 0,
				shippingINR: 0,
				totalINR: 1,
				paidINR: 0,
				dueINR: 1,
				paidAheadINR: 0,
			}).giftCardsINR,
		).toBeUndefined();
	});
});

describe('promotional cards and the books', () => {
	it('issues whole hundreds with a reason', () => {
		const write = { amountINR: 500, reason: 'Puja offer to regulars', expiresOn: '2026-12-31' };
		expect(PromotionalGiftCardWrite.parse(write)).toMatchObject({ customerId: null, recipientName: '' });
		expect(issueOf(PromotionalGiftCardWrite.safeParse({ ...write, amountINR: 550 }))).toBe('gift_card_hundreds');
	});

	it('says on the balance sheet whether the open lots agree with the ledger', () => {
		const check = { kind: 'giftCardsApart', column: 'this', paise: 100, line: null, cleared: null, lotsPaise: 90 };
		expect(StatementCheck.parse(check).lotsPaise).toBe(90);
		expect(
			StatementCheck.parse({ ...check, kind: 'giftCardsAgree', lotsPaise: undefined }).lotsPaise,
		).toBeUndefined();
	});
});

describe('a gift card payment refunded from Cancel and refund (brief "Gift cards" A3)', () => {
	it('names the gift card balance as the way back, alone or as the rest of a set-off', () => {
		const write = { comment: null, cancel: { reason: 'customerAsked', note: null }, revision: 3 };
		expect(CancelAndRefundWrite.parse({ ...write, refund: { how: 'gift_card' } }).refund).toEqual({
			how: 'gift_card',
		});
		expect(
			CancelAndRefundWrite.parse({ ...write, refund: { how: 'set_off', rest: { how: 'gift_card' } } }).refund,
		).toEqual({ how: 'set_off', rest: { how: 'gift_card' } });
		expect(() => CancelAndRefundWrite.parse({ ...write, refund: { how: 'gift_cards' } })).toThrow();
	});

	it('gives the order page each gift card payment’s new lots, dated with why', () => {
		const lots = AdminOrderDetail.shape.giftCardRefunds.parse({
			pay_gc: [
				{
					cardId: 'gc_1',
					last4: '7Q4R',
					paidINR: 750,
					backINR: 750,
					until: '2027-03-12',
					why: { rule: 'grace', cardExpiresOn: '2027-01-10', days: 90 },
				},
			],
		});
		expect(lots?.['pay_gc']?.[0]?.until).toBe('2027-03-12');
		expect(AdminOrderDetail.shape.giftCardRefunds.parse(undefined)).toBeUndefined();
		expect(() => AdminOrderDetail.shape.giftCardRefunds.parse({ pay_gc: [{ last4: '7Q4R' }] })).toThrow();
	});
});
