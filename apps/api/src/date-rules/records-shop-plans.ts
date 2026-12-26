import { Injectable } from '@nestjs/common';
import type {
	COMMISSION_DATE_FIELDS,
	DateFieldId,
	GIFT_CARD_ADMIN_DATE_FIELDS,
	OFFICE_DATE_FIELDS,
	PAGE_DATE_FIELDS,
	PermissionCode,
	SHOP_PLAN_DATE_FIELDS,
} from '@saha-textile/contracts';
import { comparable } from '@saha-textile/core-domain';

import type { DateReader } from './date-records';

type ShopPlanField = Extract<
	DateFieldId,
	(
		| typeof SHOP_PLAN_DATE_FIELDS
		| typeof PAGE_DATE_FIELDS
		| typeof OFFICE_DATE_FIELDS
		| typeof GIFT_CARD_ADMIN_DATE_FIELDS
		| typeof COMMISSION_DATE_FIELDS
	)[number]
>;

/**
 * A moment as it is kept: one text for it, in UTC, however it was sent. The engine and the database compare these texts,
 * so an end sent as `…T18:00+05:30` would otherwise hold until 6 pm in UTC.
 */
export const momentAsKept = (at: string | null): string | null => at && comparable(at, 'moment');

/**
 * When something of the shop or the office runs. Its two days stand in one form, which gives each calendar the other's
 * day, so a read here has nothing of its own to add.
 */
@Injectable()
export class ShopPlanDateRecords {
	readonly readers: Readonly<Record<ShopPlanField, DateReader>>;

	constructor() {
		const inTheForm = (enter: PermissionCode, ...ask: PermissionCode[]): DateReader => ({
			ask: [enter, ...ask],
			enter,
			place: null,
			read: async () => ({}),
		});
		const coupon = inTheForm('coupon.edit', 'coupon.create', 'coupon.index');
		const zoneRule = inTheForm('price_zone.edit', 'price_zone.create', 'price_zone.index');
		const banner = inTheForm('theme_option.edit', 'theme_option.index');
		const bundle = inTheForm('product.edit');
		const pageSwitch = inTheForm('page_builder.go_live', 'page_builder.go_live_home');
		const pageSection = inTheForm('theme_option.edit', 'page_builder.draft_home', 'theme_option.index');
		const mailbox = inTheForm('mailbox.use');
		const smsHours = inTheForm('setting.edit', 'setting.index');
		const season = inTheForm('insights.manage');
		const occasion = inTheForm('product.edit', 'product.index');
		const commissionRule = inTheForm('payroll.edit', 'payroll.post');
		this.readers = {
			'coupon.validFrom': coupon,
			'coupon.validUntil': coupon,
			'zoneRule.validFrom': zoneRule,
			'zoneRule.validUntil': zoneRule,
			'banner.startsAt': banner,
			'banner.endsAt': banner,
			'bundle.sellsFrom': bundle,
			'bundle.sellsUntil': bundle,
			'pageSwitch.from': pageSwitch,
			'pageSwitch.until': pageSwitch,
			'pageSection.from': pageSection,
			'pageSection.until': pageSection,
			'blogPost.publishedAt': inTheForm('blog.edit', 'blog.create', 'blog.index'),
			'shareLink.expiresAt': inTheForm('attachment.share'),
			'vacation.startTime': mailbox,
			'vacation.endTime': mailbox,
			'inboxSearch.date': mailbox,
			'smsHours.from': smsHours,
			'smsHours.to': smsHours,
			'smsHours.tryDay': smsHours,
			'insightSeason.from': season,
			'insightSeason.to': season,
			'insightNote.day': inTheForm('insights.create'),
			'giftCard.expiresOn': inTheForm('gift_card.promo'),
			'occasionSeason.from': occasion,
			'occasionSeason.to': occasion,
			'commissionRule.from': commissionRule,
			'commissionRule.to': commissionRule,
			'commissionRule.soldOn': commissionRule,
			'commissionRule.triedOn': commissionRule,
		};
	}
}
