import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { NEVER, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { refusedByCode, refusedScreen, refusedStep, said } from '@core/accounts/refused-screen.testing';
import { CustomerAddressBookGateway } from '@core/admin-customers/customer-address-book.gateway';
import { AdminAuthGateway } from '@core/auth/auth-gateway';
import { BrandGateway } from '@core/brand/brand.gateway';
import { BusinessesGateway } from '@core/business/businesses.gateway';
import { CommissionGateway } from '@core/commission/commission.gateway';
import { FxGateway } from '@core/fx/fx.gateway';
import { MediaGateway } from '@core/media/media.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { ShippingGateway } from '@core/shipping/shipping.gateway';
import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';
import { Account } from '@features/account/account';
import { AcceptInvite } from '@features/auth/accept-invite/accept-invite';
import { BusinessForm } from '@features/business/business-form';
import { CommissionRuleSets } from '@features/commission/rule-sets/commission-rule-sets';
import { Currency } from '@features/currency/currency';
import { CustomerAddressPopup } from '@features/customer/form-customer/customer-address-popup';
import { BrandKit } from '@features/setting/brand-kit/brand-kit';
import { PaymentRouting } from '@features/setting/payment-routing/payment-routing';
import { SrbTry } from '@features/shipping/builder/srb-try';
import { ShippingRuleSets } from '@features/shipping/rule-sets/rule-sets';

import { ADDRESS_SENTENCES } from './said-refusals.testing';

import type { OwnAddressBook } from '@features/customer/form-customer/customer-address-popup';

vi.mock('@features/purchasing/shared/popups', () => ({ askConfirm: async () => true }));

/**
 * The refusals `said-refusals.ts` turns into a sentence, each on the page that shows it, in the shipped words of both
 * languages. The order page's are in `order-steps-refused.spec.ts`, the company's in `company-refused.spec.ts`.
 */

const CHOICES = [
	'A product here needs choices, which Try it can’t make. Use another product.',
	'এখানে একটি প্রোডাক্টে কিছু বেছে নিতে হয়, যা পরখ করার সময় করা যায় না। অন্য প্রোডাক্ট নিন।',
] as const;
const TRY_IT: [code: string, en: string, bn: string][] = [
	['bundle_incomplete', ...CHOICES],
	['size_needed', ...CHOICES],
	['free_choice_needed', ...CHOICES],
	['unknown_option', ...CHOICES],
	['measurement_out_of_range', ...CHOICES],
	[
		'no_price',
		'A product here has no price. Give it one, or use another product.',
		'এখানে একটি প্রোডাক্টের দাম নেই। দাম দিন, বা অন্য প্রোডাক্ট নিন।',
	],
];
const PAYMENTS: [code: string, en: string, bn: string][] = [
	[
		'gateway_not_built',
		'That gateway can’t be used yet. Choose another.',
		'ওই গেটওয়ে এখনও ব্যবহার করা যায় না। অন্য একটা বাছুন।',
	],
	[
		'pay_bank_needed',
		'A gateway that takes payments needs the bank account it pays into. Choose one, then save.',
		'যে গেটওয়ে পেমেন্ট নেয়, তার টাকা কোন ব্যাংক অ্যাকাউন্টে যাবে তা লাগবে। একটি বেছে নিয়ে সেভ করুন।',
	],
	[
		'pay_bank_unknown',
		'One of the bank accounts chosen here is switched off or was removed. Choose another, then save.',
		'এখানে বেছে নেওয়া একটি ব্যাংক অ্যাকাউন্ট বন্ধ করা বা মুছে ফেলা হয়েছে। অন্য একটি বেছে নিয়ে সেভ করুন।',
	],
	['unheard_of', 'The payment settings couldn’t be saved.', 'পেমেন্টের সেটিংস সেভ করা গেল না।'],
];
const PASSWORDS: [code: string, params: Record<string, number>, en: string, bn: string][] = [
	['password_too_short', { least: 12 }, 'Use at least 12 characters.', 'অন্তত 12টি অক্ষর দিন।'],
	['password_too_long', { most: 256 }, 'Use at most 256 characters.', 'সর্বোচ্চ 256টি অক্ষর দিন।'],
	[
		'password_repeated',
		{},
		'Choose a password that does not repeat the same characters.',
		'একই অক্ষর বারবার নেই এমন পাসওয়ার্ড বেছে নিন।',
	],
	[
		'password_common',
		{},
		'That password is too commonly chosen. Choose another.',
		'এই পাসওয়ার্ডটি অনেকেই ব্যবহার করেন। অন্য একটি বেছে নিন।',
	],
];

const settle = async () => {
	for (let i = 0; i < 8; i++) await Promise.resolve();
};

afterEach(() => vi.useRealTimers());

describe.each(['en', 'bn'] as const)('a refusal said the same way on every page, in %s', (lang) => {
	const its = (en: string, bn: string) => (lang === 'en' ? en : bn);

	it.each(ADDRESS_SENTENCES)('the customer’s and the business’s address: %s', async (code, en, bn) => {
		const { page: popup } = refusedScreen(CustomerAddressPopup, lang, refusedByCode(code), {
			gateways: [[CustomerAddressBookGateway]],
		});
		popup.start({ customerId: 'cus_1', customerName: 'Kavita Iyer' });
		popup.label.set('Home');
		popup.address.set({} as never);
		await popup.save();
		expect(popup.error()).toBe(its(en, bn));

		// A business keeps the address from the same window, which says it itself and stays open.
		const told: string[] = [];
		const start = async ({ own }: { own: OwnAddressBook }) =>
			told.push(await own.save({ label: 'Shop' } as never).then(() => '', own.said));
		const read = {
			...{ id: 'biz_1', legalName: 'Roy', registeredAddress: { line: '1 Road', city: 'Kolkata', pin: '700001' } },
			...{ roles: { supplier: false }, contacts: [], setOff: { mode: 'never' }, addresses: [], revision: 2 },
		};
		const { page: form, notices } = refusedScreen(BusinessForm, lang, refusedByCode(code), {
			gateways: [[BusinessesGateway, { get: () => of(read) }], [PurchasingGateway]],
			providers: [
				{
					provide: NgbModal,
					useValue: { open: () => ({ componentInstance: { start }, result: Promise.resolve(null) }) },
				},
			],
			id: 'biz_1',
		});
		await settle();
		await form.openAddress();
		await settle();
		expect([told, notices]).toEqual([[its(en, bn)], []]);
	});

	it.each(TRY_IT)('a test cart of the shipping rules: %s', async (code, en, bn) => {
		vi.useFakeTimers();
		const { page } = refusedScreen(SrbTry, lang, refusedStep(code), {
			gateways: [[ShippingGateway], [FxGateway, { overview: () => NEVER }]],
		});
		page.pick({ id: 'p1', title: 'Silk' } as never);
		TestBed.tick();
		await vi.advanceTimersByTimeAsync(450);
		expect(said(lang, String(page.problem()))).toBe(its(en, bn));
	});

	it.each(PAYMENTS)('Settings › Payment method: %s', async (code, en, bn) => {
		const { page, notices } = refusedScreen(PaymentRouting, lang, refusedStep(code), {
			gateways: [
				[FxGateway, { routing: () => NEVER }],
				[BanksGateway, { choices: () => NEVER }],
			],
		});
		page.draft.set({ paysInto: { ccavenue: [], razorpay: [], paypal: [] } } as never);
		Object.defineProperty(page, 'changed', { value: () => true });
		await page.save();
		expect(notices).toEqual([its(en, bn)]);
	});

	it.each(PASSWORDS)('Account › Security and an invitation: %s', async (code, params, en, bn) => {
		const refusal = new HttpErrorResponse({ status: 400, ...refusedStep(code, params) });
		const { page: account } = refusedScreen(Account, lang, refusal, {
			gateways: [[AdminAuthGateway]],
			providers: [{ provide: AuthStore, useValue: { user: () => null, email: () => 'a@saha-textile.test' } }],
		});
		account.securityPasswordForm.setValue({
			current_password: 'pw',
			password: 'a password to refuse',
			password_confirmation: 'a password to refuse',
		});
		account.changeAdminPassword();
		expect(account.securityError()).toBe(its(en, bn));

		const { page: invitation } = refusedScreen(AcceptInvite, lang, refusal, { gateways: [[AdminAuthGateway]] });
		invitation.token.set('invitation');
		invitation.form.setValue({ newPassword: 'a password to refuse', confirmPassword: 'a password to refuse' });
		await invitation.submit();
		expect(invitation.error()).toBe(its(en, bn));
	});

	it('the picture of a Brand Kit: the one notice for a failed call says it, and the page nothing more', () => {
		const refusal = refusedStep('not_a_brand_image');
		const { page, notices } = refusedScreen(BrandKit, lang, refusal, {
			gateways: [[BrandGateway, { settings: () => of({}) }], [MediaGateway]],
		});
		page.save();
		expect(notices).toEqual([]);
		expect(TestBed.inject(ErrorService).getClientErrorMessage(refusal)).toBe(
			its(
				'One of the pictures can’t be used as a logo or icon. Choose it here again, then save.',
				'একটি ছবি লোগো বা আইকন হিসেবে ব্যবহার করা যাচ্ছে না। এখানে আবার বেছে নিয়ে সেভ করুন।',
			),
		);
	});

	it('a currency the shop doesn’t know', async () => {
		const { page, notices } = refusedScreen(Currency, lang, refusedStep('unknown_currency'), {
			gateways: [[FxGateway]],
		});
		page.editing.set({ row: { code: 'XXX', inrPerUnit: null }, inrPerUnit: 2, enabled: true } as never);
		await page.saveRate();
		expect(notices).toEqual([
			its(
				'That currency isn’t on the list. Reload the page and choose it again.',
				'ওই মুদ্রাটি তালিকায় নেই। পেজটা রিলোড করে আবার বেছে নিন।',
			),
		]);
	});

	it('a rule set of shipping or commission deleted without saying which copy of it was read', async () => {
		const refusal = refusedStep('revision_required');
		const row = { ruleSet: { id: 'rs_1', name: 'Festive', revision: 1 }, usedBy: [] } as never;
		const shipping = refusedScreen(ShippingRuleSets, lang, refusal, { gateways: [[ShippingGateway]] });
		await shipping.page.remove(row);
		const commission = refusedScreen(CommissionRuleSets, lang, refusal, { gateways: [[CommissionGateway]] });
		vi.spyOn(commission.page, 'inUse').mockReturnValue(false);
		await commission.page.remove(row);
		await settle();
		const words = its('Reload the page, then delete it again.', 'পেজটা রিলোড করে আবার মুছুন।');
		expect([shipping.notices, commission.notices]).toEqual([[words], [words]]);
	});
});
