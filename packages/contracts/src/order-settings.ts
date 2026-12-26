import { z } from 'zod';

import { IsoDateTime } from './common';

/**
 * Named order settings (brief § "Named settings, so other businesses aren't disturbed"). A shop
 * with export, PayPal or business accounts switched off sees none of those steps, blocks or
 * columns. Saha Textile's choices are the defaults where the owner decided them.
 */
export const OrderSettings = z.object({
	/** Payment methods offered on the admin checkout; each on or off. */
	adminPaymentMethods: z
		.object({
			paymentLink: z.boolean(),
			upi: z.boolean(),
			bankTransfer: z.boolean(),
			cashOnDelivery: z.boolean(),
			onAccount: z.boolean(),
		})
		.default({ paymentLink: true, upi: true, bankTransfer: true, cashOnDelivery: true, onAccount: true }),
	/** Payments typed by staff: in the home currency only (K3), or in the order's currency. */
	manualPaymentCurrency: z.enum(['homeCurrencyOnly', 'orderCurrency']).default('homeCurrencyOnly'),
	/** Business accounts (credit, on account) on or off. */
	businessAccounts: z.boolean().default(true),
	/** How long a rupee payment request and its link work. */
	paymentLinkDays: z.number().int().min(1).max(30).default(7),
	/**
	 * £ and $ links (PayPal; owner, 1 Dec 2026): one price, fixed for this many hours from when it is sent. No screen yet,
	 * like `paymentLinkDays`.
	 */
	foreignLinkHours: z.number().int().min(1).max(72).default(24),
	/**
	 * A shop order still awaiting payment this many hours after Pay was last pressed is cancelled ("Not paid"), once
	 * the gateway has been asked one last time about every attempt; null never cancels it (owner, 2026-11-27: "Cancel
	 * after 24 hours"). Admin orders follow their payment request's expiry instead, and open orders never cancel.
	 */
	cancelUnpaidShopOrdersAfterHours: z.number().int().min(1).max(720).nullable().default(24),
	/** Pieces on admin orders: held from save until removed or cancelled (K7), or only while a request is open. */
	holdAdminOrderPieces: z.enum(['fromSave', 'whileRequestOpen']).default('fromSave'),
	/**
	 * Whether the INR gateway takes cards issued abroad (S5/S7, brief shop09). Off until HDFC confirms it
	 * for the account: a buyer billed abroad who picks ₹ is shown the currency picker with their own
	 * currency first.
	 */
	inrGatewayForeignCards: z.boolean().default(false),
	/** Warn before a foreign-currency request to a buyer billed in India (K2). */
	warnIndiaBillingForeignCurrency: z.boolean().default(true),
	/** Open orders built up over weeks; an optional reminder after N days. */
	openOrders: z
		.object({ enabled: z.boolean(), remindAfterDays: z.number().int().min(1).max(365).nullable() })
		.default({ enabled: true, remindAfterDays: null }),
	/** Import duty notice at checkout (OD10): off for Saha Textile (export off). */
	importDutyNotice: z.enum(['off', 'buyerPaysOnDelivery', 'wePay']).default('off'),
	/**
	 * E-invoice and e-way bill before Shipped (`DEC-EDOCS-GATE`, owner 2026-11-20: "Block when required").
	 * Shipped stays off, with the reason, until the IRN is in while `eInvoiceRequired` is on (business
	 * orders; the CA confirms the turnover test), and, for goods of Rule 138's limit or more (RS-GST, by the
	 * movement's day and States), the e-way bill number (shop orders included).
	 */
	eInvoiceRequired: z.boolean().default(true),
	/**
	 * Not read since 12 Dec 2026 (owner lock): Rule 138's limit is RS-GST data by the movement's day and States
	 * (`EDocsService.eWayBillLimit`). Kept so saved settings still parse.
	 */
	eWayBillThresholdINR: z.number().int().nonnegative().nullable().default(null),
	/**
	 * Kept when an order paid through PayPal, or some of its pieces, is cancelled before it ships: "PayPal charges"
	 * (owner, 28 Nov; kept 29 Nov). The rest goes to the customer's wallet. Shown before payment and on the cancel screen;
	 * only a super admin changes it. Rupee orders cancel free; a problem with a shipment always refunds in full.
	 */
	paypalCancelChargePercent: z.number().min(0).max(25).default(6),
	/**
	 * A refund still waiting for its gateway's answer (audit L-09, built 23 Dec 2026): the timed re-ask reads the
	 * gateway's own refund list for it again once this many minutes have passed since it was last asked, and saves the
	 * answer on the same refund voucher. No screen yet, like `paymentLinkDays`.
	 */
	refundReaskAfterMinutes: z.number().int().min(5).max(1440).default(60),
	/**
	 * Payment reminders for a tax invoice on credit, by email with the invoice attached. They follow the day the tax
	 * invoice was first sent to the buyer ("Send tax invoice"); an invoice nobody has sent gets none.
	 *
	 * - `weeklyEveryDays`: one every this many days counted from the first send, for as long as that day falls before
	 *   the earliest of the days below.
	 * - `beforeDueDays`: one this many days before the due day, for each number listed (an empty list sends none).
	 * - `onDueDay`: one on the due day.
	 * - `overdueEveryDays`: past the due day, one every this many days until nothing is due.
	 * - `sendFromHour`, `sendUntilHour`: the hours of the day, India time, between which the timed round sends them
	 *   (from the first, up to and not including the second).
	 *
	 * An invoice never gets two messages on one day, so a reminder that falls on the day of the first send is left
	 * out. The message itself is switched in Settings › Communications ("Payment reminder"). No screen yet, like
	 * `paymentLinkDays`: changed through the order settings API. Every figure here is a starting value kept in the
	 * settings, never in code.
	 */
	creditReminders: z
		.object({
			weeklyEveryDays: z.number().int().min(1).max(60).default(7),
			beforeDueDays: z.array(z.number().int().min(1).max(60)).max(6).default([7, 3]),
			onDueDay: z.boolean().default(true),
			overdueEveryDays: z.number().int().min(1).max(60).default(2),
			sendFromHour: z.number().int().min(0).max(23).default(9),
			sendUntilHour: z.number().int().min(1).max(24).default(20),
		})
		.default({
			weeklyEveryDays: 7,
			beforeDueDays: [7, 3],
			onDueDay: true,
			overdueEveryDays: 2,
			sendFromHour: 9,
			sendUntilHour: 20,
		}),
	/** A refund with no answer from its gateway this many days after its voucher was made goes on the Worklist. */
	refundWaitingWorklistAfterDays: z.number().int().min(1).max(60).default(3),
	/** "Out for delivery" shows only when a connected courier reports it. */
	outForDeliveryOnlyFromCourier: z.boolean().default(true),
	revision: z.number().int().nonnegative().default(0),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: z.string().nullable().default(null),
});
export type OrderSettings = z.infer<typeof OrderSettings>;

/** One named order setting. */
export type OrderSettingName = keyof OrderSettings;

/** The saved order settings as they read: each setting that cannot be read is named, and holds its starting value. */
export interface OrderSettingsRead {
	settings: OrderSettings;
	unreadable: OrderSettingName[];
	/** What is wrong with them, in the shape's own words (never the saved value); empty when every one reads. */
	reason: string;
}

const SETTING_NAMES = Object.keys(OrderSettings.shape) as OrderSettingName[];

/**
 * Reads a saved record setting by setting, so one that cannot be read leaves the others as the owner saved them. Nothing
 * saved yet (null, undefined) is the starting values; a record that is not a set of settings leaves all of them unread.
 */
export function readOrderSettings(saved: unknown): OrderSettingsRead {
	const whole = OrderSettings.safeParse(saved ?? {});
	if (whole.success) return { settings: whole.data, unreadable: [], reason: '' };
	const record = typeof saved === 'object' && !Array.isArray(saved) ? (saved as Record<string, unknown>) : null;
	const settings = OrderSettings.parse({});
	const unreadable: OrderSettingName[] = [];
	for (const name of SETTING_NAMES) {
		const one = record ? OrderSettings.shape[name].safeParse(record[name]) : null;
		if (one?.success) Object.assign(settings, { [name]: one.data });
		else unreadable.push(name);
	}
	const reason = whole.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`.trim()).join('; ');
	return { settings, unreadable, reason };
}

/**
 * The order settings as `GET /admin/order-settings` answers them. `unreadable`: the names of saved settings that cannot
 * be read, each shown here at its starting value and used nowhere until it is saved again.
 */
export const OrderSettingsView = OrderSettings.extend({ unreadable: z.array(z.string()) });
export type OrderSettingsView = z.infer<typeof OrderSettingsView>;

export const OrderSettingsWrite = OrderSettings.omit({ updatedAt: true, updatedBy: true });
export type OrderSettingsWrite = z.infer<typeof OrderSettingsWrite>;
