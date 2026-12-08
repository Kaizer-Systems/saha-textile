import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { SettingStore } from '@core/state/setting.store';

import { GiftCardBagLine } from './gift-card-bag-line';

import type { CartGiftCard } from '@saha-textile/contracts';

const CARD = {
	amount: 100,
	currency: 'GBP',
	recipientName: 'Riya',
	sendAt: null,
	designName: 'Durga Puja',
	delivery: 'send',
} as CartGiftCard;

const render = (currency: { symbol?: string } | null) => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: SettingStore, useValue: { selectedCurrency: () => currency } },
			{ provide: ACTIVE_LOCALE, useValue: 'en' },
			{ provide: TranslocoService, useValue: {} },
		],
	});
	TestBed.overrideComponent(GiftCardBagLine, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(GiftCardBagLine);
	fixture.componentRef.setInput('card', CARD);
	return fixture.componentInstance;
};

describe('a gift card’s line in the bag', () => {
	it('words who it is for, when it goes and its design, in the shop’s currency sign', () => {
		const line = render({ symbol: '£' });
		expect(line.key()).toBe('gc_bag_line_now');
		expect(line.params()).toEqual({ amount: '£100', name: 'Riya', when: '', design: 'Durga Puja' });
		expect(render(null).params().amount).toBe('100');
	});
});
