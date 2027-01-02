import { Inject, Injectable, Logger } from '@nestjs/common';
import {
	type Business,
	type LedgerEntry,
	type MessageWent,
	messageWent,
	type Order,
	type OrderAddress,
	type OrderPayment,
	type Shipment,
} from '@saha-textile/contracts';
import {
	businessLine,
	documentQuantityText,
	itemsIn,
	messageForm,
	nextStatusPlace,
	orderNoticeKey,
	plannedNotices,
	roundMoney,
	shipmentProgress,
	statusNoticePlace,
	statusNotices,
	type MessageOutcomes,
	type NotificationListRow,
	type NotificationPort,
	type NotificationVariable,
	type OrderNotice,
	type OrderNoticeContact,
	type PlacedOrderNotice,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { MESSAGE_OUTBOX_REPOSITORY, NOTIFICATION_PORT } from '../infra/tokens';
import { WaitingMessages } from '../infra/waiting-messages';
import { OrderPictures } from '../orders/order-pictures';

/** What a message needs beyond the order itself. */
export interface OrderNoticeFacts {
	/** order_shipped: the parcel as staff typed it. */
	shipment?: { courierName: string; trackingNumber: string; trackingUrl?: string | null };
	/** OD11, order_shipped and order_delivered: this parcel and the order ("2 of 5 items shipped"). */
	parcel?: { number: string; items: number; orderItems: number; shippedItems: number; deliveredItems: number };
	/** payment_receipt: the payment just recorded. */
	payment?: OrderPayment;
	/** order_refunded_sold_out, refund_processed: the lines that sold out and the amount refunded. */
	soldOutLineIds?: readonly string[];
	refundedINR?: number;
	/** order_cancelled (wallet brief W24): what of the paid money is set off against unpaid invoices, never paid back. */
	setOffINR?: number;
	/** order_cancelled: the rupees go to the buyer's shop wallet because they asked (owner, 7 Dec 2026). */
	toWalletAtRequest?: boolean;
}

/** What a message still to be sent names beside its order; everything it says is read from these when it goes. */
export interface OrderNoticeNames {
	shipmentId?: string;
	paymentId?: string;
	/** The shop payment that was given back, or did not go through. */
	attemptId?: string;
	refundVoucherId?: string;
}

/** What the parcel messages carry: this parcel and the order ("2 of 5 items shipped"). */
export function parcelFactsOf(
	order: Pick<Order, 'lines'>,
	parcels: readonly Shipment[],
	parcel: Shipment | null | undefined,
): Pick<OrderNoticeFacts, 'shipment' | 'parcel'> {
	if (!parcel) return {};
	const progress = shipmentProgress(order.lines, parcels);
	return {
		shipment: {
			courierName: parcel.courierName,
			trackingNumber: parcel.trackingNumber,
			trackingUrl: parcel.trackingUrl ?? null,
		},
		parcel: {
			number: parcel.number,
			items: itemsIn(order.lines, parcel),
			orderItems: progress.orderItems,
			shippedItems: progress.shippedItems,
			deliveredItems: progress.deliveredItems,
		},
	};
}

const DAY = new Intl.DateTimeFormat('en-IN', {
	day: 'numeric',
	month: 'short',
	year: 'numeric',
	timeZone: 'Asia/Kolkata',
});

const METHOD_WORDS: Readonly<Record<OrderPayment['method'], string>> = {
	gateway: 'Online payment',
	upi: 'UPI',
	bankTransfer: 'Bank transfer',
	cashOnDelivery: 'Cash on delivery',
	onAccount: 'On account',
	setOff: 'Set-off',
	cash: 'Cash',
	card: 'Card',
	wallet: 'Wallet',
	giftCard: 'Gift card balance',
	heldMoney: 'Money held on an earlier order',
};

/** ₹23,050 · £280.97: whole rupees, two decimals for other currencies. */
export function noticeMoney(amount: number, currency: string): string {
	const whole = currency === 'INR';
	return new Intl.NumberFormat('en-IN', {
		style: 'currency',
		currency,
		minimumFractionDigits: whole ? 0 : 2,
		maximumFractionDigits: whole ? 0 : 2,
	}).format(amount);
}

/**
 * The shipping line's reason in the email, in the shop checkout's own English words
 * (chk_ship_*), from the rule trace kept on the order.
 */
export function shippingNote(trace: readonly string[]): string {
	const entries = trace.flatMap((raw) => {
		try {
			const entry = JSON.parse(raw) as {
				result?: string;
				units?: number;
				furtherUnits?: number;
				unitAmountINR?: number;
				amountINR?: number;
			};
			return entry && typeof entry.result === 'string' ? [entry] : [];
		} catch {
			return [];
		}
	});
	const abroad = entries.find((entry) => entry.result === 'firstAndFurther');
	if (abroad) return `Sent abroad: first piece, then ${abroad.furtherUnits ?? 0} more`;
	const charged = entries.filter((entry) => entry.result === 'productCharge' && (entry.amountINR ?? 0) > 0);
	if (!charged.length) return entries.length ? 'Every piece ships free' : '';
	const units = charged.reduce((sum, entry) => sum + (entry.units ?? 1), 0);
	// Every charged entry has an amount above nothing (the filter above).
	const first = charged[0] as (typeof charged)[number];
	const unit = first.unitAmountINR ?? (first.amountINR as number);
	const words = `${units} discounted ${units === 1 ? 'piece' : 'pieces'} × ${noticeMoney(unit, 'INR')}`;
	return entries.some((entry) => entry.result === 'free') ? `${words}; full-price pieces ship free` : words;
}

/**
 * OD11: the parcel's counts for order_shipped and order_delivered. `parcel_items` items in this parcel, `order_items`
 * on the order, `done_items` shipped (or delivered) so far; `is_split` when the order goes in more than one parcel, so
 * the message can say "2 of 5 items". Without a parcel (an older change) the message reads as one parcel.
 */
export function parcelVariables(
	parcel: OrderNoticeFacts['parcel'],
	stage: 'shipped' | 'delivered',
): Record<string, NotificationVariable> {
	// No parcel recorded: the order went (or arrived) whole, so the message speaks for all of it.
	if (!parcel) {
		return {
			parcel_number: '',
			parcel_items: '',
			order_items: '',
			done_items: '',
			is_split: false,
			all_done: true,
		};
	}
	const done = stage === 'shipped' ? parcel.shippedItems : parcel.deliveredItems;
	return {
		parcel_number: parcel.number,
		parcel_items: String(parcel.items),
		order_items: String(parcel.orderItems),
		done_items: String(done),
		is_split: parcel.items < parcel.orderItems,
		// Every item has now shipped (or been delivered): the last parcel's message speaks for the whole order.
		all_done: done >= parcel.orderItems,
	};
}

const oneLine = (address: OrderAddress | undefined): string =>
	address
		? [address.fullName, address.line1, address.line2, `${address.city} ${address.postalCode}`.trim()]
				.filter((part) => !!part && part.trim())
				.join(', ')
		: '';

/** A line's quantity beside its price: "2", or a length of cloth in metres, which its price is for ("2.3 m"). */
const noticeQuantity = (line: Pick<Order['lines'][number], 'quantity' | 'soldBy'>): string =>
	line.soldBy === 'metre' ? documentQuantityText({ quantity: line.quantity, unit: 'MTR' }) : String(line.quantity);

/**
 * The order's rows as the emails list them (order_confirmed, order_refunded_sold_out, order_payment_link). A set's line
 * shows its price from its pieces; its pieces (numbered, "Included"), their free items and its extras follow beneath it,
 * marked "↳", as on the order pages (bundle builder brief E05, approved 2026-11-22). A product's free items follow it at
 * "Free".
 */
export function noticeItems(
	order: Order,
	keep: (line: Order['lines'][number]) => boolean = () => true,
): NotificationListRow[] {
	const byId = new Map(order.lines.map((line) => [line.lineId ?? '', line]));
	const childrenOf = (line: Order['lines'][number]) =>
		order.lines.filter((row) => row.parentLineId && row.parentLineId === line.lineId);
	return order.lines.filter(keep).map((line) => {
		// The order schema gives every line its attributes ({} when none).
		const options = Object.values(line.attributes).join(' · ');
		if (line.role === 'bundle') {
			const total = childrenOf(line).reduce((sum, row) => sum + row.lineTotalPaid, 0);
			return {
				image: line.imageUrl ?? '',
				name: line.title.en,
				options: 'Set',
				quantity: noticeQuantity(line),
				price: noticeMoney(total / line.quantity, order.currency),
				total: noticeMoney(total, order.currency),
				note: '',
			};
		}
		const parent = line.parentLineId ? byId.get(line.parentLineId) : undefined;
		if (parent) {
			const depth = parent.parentLineId ? 2 : 1;
			const number =
				line.role === 'piece'
					? `${
							childrenOf(parent)
								.filter((row) => row.role === 'piece')
								.indexOf(line) + 1
						}. `
					: '';
			return {
				image: line.imageUrl ?? '',
				name: `${'  '.repeat(depth - 1)}↳ ${number}${line.title.en}`,
				options,
				quantity: noticeQuantity(line),
				price:
					line.role === 'free'
						? 'Free'
						: line.role === 'extra'
							? `+${noticeMoney(line.unitPricePaid, order.currency)}`
							: 'Included',
				total: line.role === 'extra' ? noticeMoney(line.lineTotalPaid, order.currency) : '',
				note: line.madeToOrder ? 'Made to order' : '',
			};
		}
		return {
			image: line.imageUrl ?? '',
			name: line.title.en,
			options,
			quantity: noticeQuantity(line),
			price: noticeMoney(line.unitPricePaid, order.currency),
			total: noticeMoney(line.lineTotalPaid, order.currency),
			note: line.madeToOrder ? 'Made to order' : '',
		};
	});
}

/** The id a message of an order waits under until it is sent, by which the order's history finds it. */
export const noticeWaitingId = (orderId: string, template: string, place: string): string =>
	`order:${orderId}:${template}:${place}`;

type HistoryMessage = Order['history'][number]['messages'][number];
const isPlaced = (message: HistoryMessage): message is HistoryMessage & PlacedOrderNotice =>
	message.place !== undefined;

/**
 * Sends the customer messages an order change tells (orders brief 2026-11-20). Runs only after the
 * change is saved, so a message never goes out for a change that didn't happen; a message that
 * fails is recorded in the message outbox by the sender and never undoes the order change. Every
 * message obeys Settings › Communications and the channel switches inside `NotificationPort`.
 *
 * Each message is written down in the change's own step first (`wait`), so one is not lost when the server stops
 * before it is sent: `LateOrderNotices` sends it then.
 */
@Injectable()
export class OrderNoticesService {
	private readonly logger = new Logger('OrderNotices');

	constructor(
		@Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		private readonly waiting: WaitingMessages,
		/** The pictures of the lines by their photos; the app always wires it: a missing provider stops the start. */
		@Inject(OrderPictures) private readonly pictures: Pick<OrderPictures, 'today'> | null = null,
		/** What became of each message; the app always wires it, as above. */
		@Inject(MESSAGE_OUTBOX_REPOSITORY) private readonly outcomes: MessageOutcomes | null = null,
	) {}

	/** The billing contact: email from the buyer, mobile from the billing address (owner, message 16). */
	contactOf(order: Order): OrderNoticeContact {
		const mobile = order.addresses?.billing.mobile ?? order.buyer?.mobile ?? null;
		return {
			email: order.buyer?.email ?? null,
			mobile: mobile ? `+${mobile.countryCallingCode}${mobile.number}` : null,
		};
	}

	/**
	 * What the history records as "Customer told": only messages that have somewhere to go, each with the `place` it is
	 * sent under (the one `wait` and `send` are given), so that `withOutcomes` finds what became of it. By default the
	 * place of the status the order is about to take.
	 */
	plan(
		order: Order,
		templates: readonly string[],
		earlierParcel = false,
		place = nextStatusPlace(order),
	): PlacedOrderNotice[] {
		return this.going(order, templates, earlierParcel).map((notice) => ({ ...notice, place }));
	}

	private going(order: Order, templates: readonly string[], earlierParcel = false): OrderNotice[] {
		return plannedNotices(templates, this.contactOf(order), earlierParcel);
	}

	/**
	 * The order's history with what became of each message: sent, still waiting, refused, or held back. Read from the
	 * outbox each time and never stored, so a delivery report that comes later shows as well. A message that is in
	 * neither list never went (`neverWent`): it was not true any more when its turn came, or could not go in time. One
	 * held back on purpose is in the outbox. An entry from before the places were kept is shown as it is.
	 */
	async withOutcomes({ id, history }: Pick<Order, 'id' | 'history'>): Promise<Order['history']> {
		const placed = history.flatMap(({ messages }) => messages).filter(isPlaced);
		if (!this.outcomes || !placed.length) return history;
		// The waiting ones are read first: a message leaves that list only once the outbox has it, so one sent between
		// the two reads is found in the outbox.
		const waiting = await this.waiting.stillWaiting(
			placed.map(({ template, place }) => noticeWaitingId(id, template, place)),
		);
		const statuses = await this.outcomes.statusesOf(placed.map((message) => orderNoticeKey(id, message)));
		const wentOf = (message: PlacedOrderNotice): { went: MessageWent; neverWent?: boolean } => {
			const status = statuses[orderNoticeKey(id, message)];
			if (status) return { went: messageWent(status) };
			return waiting.includes(noticeWaitingId(id, message.template, message.place))
				? { went: 'waiting' }
				: { went: 'not_sent', neverWent: true };
		};
		return history.map((entry) => ({
			...entry,
			messages: entry.messages.map((message) =>
				isPlaced(message) ? { ...message, ...wentOf(message) } : message,
			),
		}));
	}

	/** OD11 Q4: this parcel is part of a split order and not its last for this message. */
	private earlierParcel(facts: OrderNoticeFacts, template: string): boolean {
		const parcel = facts.parcel;
		if (!parcel) return false;
		const done = template === 'order_delivered' ? parcel.deliveredItems : parcel.shippedItems;
		return parcel.items < parcel.orderItems && done < parcel.orderItems;
	}

	/** The messages a saved status change tells; nothing when the status didn't move. */
	async afterChange(before: Order, after: Order, facts: OrderNoticeFacts = {}): Promise<void> {
		const templates = statusNotices(before.status, after.status);
		if (templates.length) await this.send(after, templates, facts);
	}

	/**
	 * In the step of the change: writes down each message `send` sends right after it, under the same `place`. One that
	 * has nowhere to go is not written down.
	 */
	async wait(
		order: Order,
		templates: readonly string[],
		names: OrderNoticeNames,
		context: TransactionContext,
		place?: string,
	): Promise<void> {
		for (const template of templates) {
			if (!this.going(order, [template]).length) continue;
			const at = place ?? statusNoticePlace(order, template);
			await this.waiting.keep(
				{
					id: noticeWaitingId(order.id, template, at),
					kind: 'order',
					recordId: order.id,
					about: { ...names, template, place: at },
				},
				context,
			);
		}
	}

	/**
	 * Tries each planned message once and takes it off the waiting list. `place` makes a retry of the same change safe
	 * (the sender keeps one message per key); by default it is the status's place in the order's timeline.
	 */
	async send(
		order: Order,
		templates: readonly string[],
		facts: OrderNoticeFacts = {},
		place?: string,
	): Promise<void> {
		for (const template of templates) {
			const at = place ?? statusNoticePlace(order, template);
			if ((await this.deliver(order, template, facts, at)) === 'done')
				await this.waiting.done(noticeWaitingId(order.id, template, at));
		}
	}

	/**
	 * One message by each of its channels, tried once. `done` when nothing is left to do, refused or switched off
	 * included; `held` while another copy is sending it; `stopped` when our own side failed before it went.
	 */
	async deliver(
		order: Order,
		template: string,
		facts: OrderNoticeFacts,
		place: string,
	): Promise<'done' | 'held' | 'stopped'> {
		const contact = this.contactOf(order);
		let outcome: 'done' | 'held' | 'stopped' = 'done';
		for (const notice of this.going(order, [template], this.earlierParcel(facts, template))) {
			// The plan keeps only messages with somewhere to go.
			const destination = (notice.channel === 'email' ? contact.email : contact.mobile) as string;
			try {
				const result = await this.notifications.send({
					channel: notice.channel,
					category: 'transactional',
					templateKey: notice.template,
					destination,
					variables: this.variables((await this.pictures?.today(order)) ?? order, notice, facts),
					...(order.userId ? { userId: order.userId } : {}),
					idempotencyKey: orderNoticeKey(order.id, { ...notice, place }),
				});
				if (result.status === 'failed') {
					this.logger.warn(`${notice.template} by ${notice.channel} for ${order.orderNumber} failed`);
				}
				if (result.status === 'queued') outcome = 'held';
			} catch (error) {
				outcome = 'stopped';
				this.logger.warn(
					`${notice.template} by ${notice.channel} for ${order.orderNumber} not sent: ${
						error instanceof Error ? error.message : 'unknown'
					}`,
				);
			}
		}
		return outcome;
	}

	/** The template's variables, every figure formatted here (the emails take no logic). */
	variables(order: Order, notice: OrderNotice, facts: OrderNoticeFacts): Record<string, NotificationVariable> {
		// K6: the SMS form drops the hyphens (MSG91's variable takes letters and digits only).
		const sms = notice.channel === 'sms';
		const number = sms ? messageForm(order.orderNumber) : order.orderNumber;
		const base = { order_number: number, order_url: this.orderUrl(order) };
		// SMS amounts are whole rupees: DLT's #numeric# takes no decimal point (templates note 3).
		const rupees = (amountINR: number): string =>
			sms ? String(Math.round(amountINR)) : noticeMoney(amountINR, 'INR');
		switch (notice.template) {
			case 'order_confirmed':
				if (sms) return { ...base, amount: rupees(order.totalINR) };
				return {
					...base,
					order_date: DAY.format(new Date(order.createdAt ?? Date.now())),
					items: noticeItems(order),
					subtotal: noticeMoney(order.subtotalPaid, order.currency),
					shipping: noticeMoney(order.shipping?.value ?? 0, order.shipping?.currency ?? order.currency),
					shipping_note: shippingNote(order.shipping?.trace ?? []),
					gst_note: 'Included',
					total: noticeMoney(order.totalPaid, order.currency),
					payment_line: this.paymentLine(order),
					delivery_address: oneLine(order.addresses?.delivery),
					// OD7 B5: empty for a personal order, so the template's row stays out.
					business_line: businessLine(order.buyer) ?? '',
					has_cancel_note: order.lines.some((line) => line.madeToOrder === true),
				};
			case 'order_shipped':
				return {
					...base,
					courier_name: facts.shipment?.courierName ?? '',
					tracking_number: facts.shipment?.trackingNumber ?? '',
					has_tracking_url: !!facts.shipment?.trackingUrl,
					tracking_url: facts.shipment?.trackingUrl ?? '',
					...parcelVariables(facts.parcel, 'shipped'),
				};
			case 'order_delivered':
				return { ...base, ...parcelVariables(facts.parcel, 'delivered') };
			case 'order_cancelled': {
				// W24: money set off against unpaid invoices isn't paid back, so the line names only the rest.
				const backINR = roundMoney((order.balance?.paidINR ?? 0) - (facts.setOffINR ?? 0));
				return {
					...base,
					has_refund: backINR > 0,
					refund_line:
						backINR > 0
							? facts.toWalletAtRequest
								? `${noticeMoney(backINR, 'INR')} refunded to your shop wallet at your request.`
								: `${noticeMoney(backINR, 'INR')} goes back to the way you paid.`
							: '',
				};
			}
			case 'order_refunded_sold_out': {
				const sold = new Set(facts.soldOutLineIds ?? []);
				return {
					...base,
					amount: rupees(facts.refundedINR ?? order.totalINR),
					...(sms
						? {}
						: { sold_out_items: noticeItems(order, (line) => !!line.lineId && sold.has(line.lineId)) }),
					similar_url: this.shopUrl(order, 'collections'),
				};
			}
			case 'refund_processed':
				return {
					...base,
					amount: rupees(facts.refundedINR ?? order.balance?.refundedINR ?? 0),
					method_line: 'the way you paid',
				};
			case 'payment_receipt': {
				const payment = facts.payment;
				return {
					name: order.buyer?.name ?? order.addresses?.billing.fullName ?? '',
					amount: noticeMoney(payment?.amountINR ?? 0, 'INR'),
					method_line: payment
						? [METHOD_WORDS[payment.method], payment.reference ? `ref ${payment.reference}` : '']
								.filter(Boolean)
								.join(' · ')
						: '',
					received_on: payment?.receivedOn
						? DAY.format(new Date(`${payment.receivedOn}T12:00:00+05:30`))
						: DAY.format(new Date()),
					for_line: `Order ${order.orderNumber}`,
					has_balance: false,
					balance_line: '',
				};
			}
			case 'payment_not_completed':
				return { order_number: number, retry_url: this.shopUrl(order, 'checkout') };
			default:
				return base;
		}
	}

	/**
	 * bz06: a receipt on a business's customer account, emailed to its accounts contact (or the
	 * first contact with an email) with the orders it paid and the balance left on the account.
	 */
	async sendBusinessReceipt(
		business: Business,
		receipt: Pick<LedgerEntry, 'id' | 'method' | 'amountINR' | 'reference' | 'at'>,
		orderNumbers: readonly string[],
		balanceINR: number,
	): Promise<'done' | 'held'> {
		const contact =
			business.contacts.find((row) => row.isAccounts && row.email) ??
			business.contacts.find((row) => !!row.email);
		if (!contact?.email) return 'done';
		const words: Readonly<Record<NonNullable<LedgerEntry['method']>, string>> = {
			upi: 'UPI',
			bankTransfer: 'Bank transfer',
			cash: 'Cash',
			cheque: 'Cheque',
			card: 'Card',
		};
		const how = [receipt.method && words[receipt.method], receipt.reference && `ref ${receipt.reference}`];
		const { status } = await this.notifications.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'payment_receipt',
			destination: contact.email,
			variables: {
				name: business.tradeName || business.legalName,
				// Its row takes what was received off the account.
				amount: noticeMoney(-receipt.amountINR, 'INR'),
				method_line: how.filter(Boolean).join(' · '),
				received_on: DAY.format(new Date(receipt.at)),
				for_line: orderNumbers.length
					? orderNumbers.map((number) => `Order ${number}`).join(', ')
					: 'Your account with us',
				has_balance: true,
				balance_line: `Balance on your account: ${noticeMoney(Math.max(0, balanceINR), 'INR')}.`,
			},
			idempotencyKey: `receipt:${receipt.id}:email`,
		});
		return status === 'queued' ? 'held' : 'done';
	}

	/** How it was or will be paid, as order_confirmed says it. */
	private paymentLine(order: Order): string {
		const total = noticeMoney(order.totalPaid, order.currency);
		switch (order.paymentStatus) {
			case 'paid':
				return `Paid ${total}`;
			case 'due_on_delivery':
				return `Cash on delivery: ${noticeMoney(order.totalINR, 'INR')}`;
			case 'on_account':
				return order.onAccountDueOn
					? `On account, due by ${DAY.format(new Date(`${order.onAccountDueOn}T12:00:00+05:30`))}`
					: 'On account';
			default:
				return `${total} due`;
		}
	}

	private orderUrl(order: Order): string {
		return this.shopUrl(order, `account/order/details/${encodeURIComponent(order.orderNumber)}`);
	}

	/** A shop page in the language the order was placed in (emails are in English; links keep the shopper's). */
	private shopUrl(order: Order, path: string): string {
		const origin = this.config.media.shopOrigin?.replace(/\/$/, '') ?? '';
		return `${origin}/${order.locale ?? 'en'}/${path}`;
	}
}
