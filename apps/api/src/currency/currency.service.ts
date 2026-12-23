import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { type Currency, FxSettings, type ShopCurrency } from '@saha-textile/contracts';
import {
	type CurrencyRepository,
	type SiteSettingsRepository,
	convertFromINR,
	foreignAmountFromINR,
	roundMoney,
} from '@saha-textile/core-domain';

import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { gatewayKeysOf } from '../infra/payment-gateway-factory';
import { CURRENCY_REPOSITORY, SITE_SETTINGS_REPOSITORY } from '../infra/tokens';

export interface ConversionResult {
	amountINR: number;
	currency: string;
	rateFromINR: number;
	/** The PayPal markup included (DEC-PAYPAL-FX: 6% on every currency but rupees). */
	markupPercent: number;
	amount: number;
}

const HOME_CURRENCY = 'INR';

@Injectable()
export class CurrencyService {
	constructor(
		@Inject(CURRENCY_REPOSITORY) private readonly currencies: CurrencyRepository,
		@Optional()
		@Inject(SITE_SETTINGS_REPOSITORY)
		private readonly settings: Pick<SiteSettingsRepository, 'get'> | null = null,
		@Optional() @Inject(APP_CONFIG) private readonly config: AppConfig | null = null,
	) {}

	listEnabled(): Promise<Currency[]> {
		return this.currencies.listEnabled();
	}

	/**
	 * The enabled currencies with the rate the shop shows prices at (the markup on all but rupees). Revision 6, C5:
	 * while PayPal's keys are missing nothing but rupees can be paid, so the chooser offers only rupees and a shopper
	 * abroad meets the checkout's notice before paying, not a refusal after.
	 */
	async listForShop(): Promise<ShopCurrency[]> {
		const foreignPayable = !this.config || gatewayKeysOf(this.config).paypal;
		const [enabled, fx] = await Promise.all([
			this.currencies.listEnabled(),
			this.settings?.get('fx').then((value) => FxSettings.parse(value ?? {})) ??
				Promise.resolve(FxSettings.parse({})),
		]);
		const rows = foreignPayable ? enabled : enabled.filter((row) => row.code === HOME_CURRENCY);
		return rows.map((row) => ({
			...row,
			shopRateFromINR:
				row.code === HOME_CURRENCY ? row.rateFromINR : row.rateFromINR * (1 + fx.paypalMarkupPercent / 100),
		}));
	}

	/**
	 * A rupee amount in another currency, the way a shopper paying in it sees it: the stored rate
	 * with the PayPal markup on top (shipping rules brief fx01). Rupees are returned as they are.
	 */
	async convert(amountINR: number, code: string): Promise<ConversionResult> {
		if (!Number.isFinite(amountINR) || amountINR < 0) {
			throw new BadRequestException('amountINR must be a non-negative number');
		}
		const currency = await this.currencies.findByCode(code.toUpperCase());
		if (!currency) throw new NotFoundException(`Currency not found: ${code}`);
		if (currency.code === HOME_CURRENCY) {
			const amount = roundMoney(convertFromINR(amountINR, currency.rateFromINR));
			return { amountINR, currency: currency.code, rateFromINR: currency.rateFromINR, markupPercent: 0, amount };
		}
		const fx = FxSettings.parse((await this.settings?.get('fx')) ?? {});
		const amount = foreignAmountFromINR(amountINR, currency.rateFromINR, fx.paypalMarkupPercent);
		return {
			amountINR,
			currency: currency.code,
			rateFromINR: currency.rateFromINR,
			markupPercent: fx.paypalMarkupPercent,
			amount,
		};
	}
}
