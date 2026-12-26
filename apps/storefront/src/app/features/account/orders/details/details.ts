import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterModule } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';
import { firstValueFrom, map } from 'rxjs';

import { quantityIn, quantityText } from '@core/catalog/metre-length';
import { orderGiftWords } from '@core/gift-cards/gift-card-words';
import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { injectMyOrderQuery } from '@data-access/queries/order.queries';
import { OrderService } from '@data-access/services/order.service';
import { ORDER_STEPS, orderEndedUndelivered, orderStepRank } from '@shared/ui/order-progress/order-steps';

import { orderSaved } from '../order-lines/order-line-groups';
import { OrderLines } from '../order-lines/order-lines';
import { orderMoney, parcelPill, roundOffMoney } from '../order-money';
import { isSplit, parcelBlocks, splitFact, wherePieces } from '../order-parcels';
import { lineParts, notSentKey, piecesNotSent } from '../order-trail';

import type { OrderStatus, ShopOrderLine, ShopOrderView } from '@saha-textile/contracts';

/** A sentence's or a button's amount (SC4): "₹150", "₹150.50" with paise, "£1.42"; no space, no needless ".00". */
export function shortMoney(amount: number, currency: string): string {
	const digits = Number.isInteger(Math.round(amount * 100) / 100) ? 0 : 2;
	const fraction = { minimumFractionDigits: digits, maximumFractionDigits: digits };
	if (currency === 'INR') return `₹${amount.toLocaleString('en-IN', fraction)}`;
	try {
		return new Intl.NumberFormat('en-GB', { style: 'currency', currency, ...fraction }).format(amount);
	} catch {
		return `${currency} ${amount.toFixed(digits)}`;
	}
}

/** One sentence of the Summary's "Still to pay" note, as a translation key and its words. */
export interface DueSentence {
	key: string;
	params: Record<string, string>;
}

/**
 * SC4 (delivery charges brief, approved 2026-11-30): why something is still to pay and how. A split's extra delivery
 * reads as drawn ("Your order is coming in two parcels, and the second one carries ₹150 extra for delivery."), or, for
 * a third parcel or more than one charge, as the later parcels; then, while a payment request is open, that its link
 * went by email and SMS, or by email alone for a £ or $ link.
 */
export function dueSentences(order: ShopOrderView): DueSentence[] {
	const out: DueSentence[] = [];
	const extra = order.extraDelivery;
	if (extra.length) {
		const amount = shortMoney(
			extra.reduce((sum, row) => sum + row.amount, 0),
			order.currency,
		);
		const second = extra.length === 1 && extra.every((row) => row.parcel === 2) && order.parcels.length <= 2;
		out.push({ key: second ? 'my_order_extra_due_second' : 'my_order_extra_due_later', params: { amount } });
	}
	// PayPal sends a £ or $ link by email only (owner, 1 Dec); the rupee gateway sends it by email and SMS.
	if (order.payRequest)
		out.push({
			key: order.payRequest.currency === 'INR' ? 'my_order_link_sent' : 'my_order_link_sent_email',
			params: {},
		});
	return out;
}

/**
 * One of the shopper's own orders (bundle builder brief E05, approved 2026-11-22): the steps so far, every line with
 * a set's pieces, their free items and its extras beneath it, the money in the currency paid, and the delivery
 * address. Phones and tablets draw the lines as cards (OrderLines; owner, 22 Nov 2026), laptops as the theme's table.
 */
@Component({
	selector: 'app-order-details',
	templateUrl: './details.html',
	styleUrls: ['./details.scss'],
	imports: [DatePipe, NgTemplateOutlet, RouterModule, TranslocoModule, OrderLines],
})
export class OrderDetails {
	private readonly route = inject(ActivatedRoute);

	private readonly orderNumber = toSignal(this.route.params.pipe(map((params) => params['id'] as string)));
	private readonly query = injectMyOrderQuery(() => this.orderNumber());
	readonly order = computed(() => this.query.data());
	readonly missing = computed(() => this.query.isError());

	private readonly locale = inject(ACTIVE_LOCALE);
	/** Gift cards on the order: what the balance paid, what refunds gave back, the cards bought (brief "Gift cards"). */
	readonly gift = computed(() => {
		const order = this.order();
		return order ? orderGiftWords(order, this.locale) : { paid: [], back: [], bought: [] };
	});

	readonly steps = ORDER_STEPS;
	readonly money = orderMoney;
	/** Picture 26: the Summary's "Round off" amount, "− ₹ 0.25" or "+ ₹ 0.10". */
	readonly roundOffMoney = roundOffMoney;
	/** One parcel's pill on a phone: come back or lost reads as Cancelled does. */
	readonly parcelPill = parcelPill;
	/** The order stopped without reaching the buyer (cancelled, or every parcel came back or was lost). */
	readonly endedUndelivered = orderEndedUndelivered;

	reached(step: OrderStatus): boolean {
		const at = orderStepRank(this.order()?.status ?? 'placed');
		const rank = orderStepRank(step);
		return at !== null && rank !== null && rank <= at;
	}

	/** OD11 S1–S2: a parcel's own steps (the order's tracking panel, smaller). */
	readonly parcelSteps = [
		{ status: 'shipped', icon: 'out-for-delivery' },
		{ status: 'out_for_delivery', icon: 'shipped' },
		{ status: 'delivered', icon: 'delivered' },
	] as const;
	/** One block per parcel, and one for pieces still being packed. */
	readonly blocks = computed(() => {
		const order = this.order();
		return order ? parcelBlocks(order) : [];
	});
	readonly split = computed(() => {
		const order = this.order();
		return !!order && isSplit(order);
	});
	/** Which parcel holds each line's pieces, for a split order. */
	readonly where = computed(() => {
		const order = this.order();
		return order ? wherePieces(order) : {};
	});
	/** "2 of 5 items shipped · 2 parcels" in place of "in one parcel". */
	readonly splitFact = computed(() => {
		const order = this.order();
		return order ? splitFact(order) : null;
	});

	/** The order holds a set or free items, so some lines sit under others. */
	readonly hasTree = computed(() => (this.order()?.lines ?? []).some((line) => line.parentLineId));

	/** Everything saved on the order (sets, coupon, free items' printed price). */
	readonly saved = computed(() => {
		const order = this.order();
		return order ? orderSaved(order) : 0;
	});

	/** SC4: the Summary's total with the extra delivery a split added (the order's own total leaves it out). */
	readonly total = computed(() => {
		const order = this.order();
		if (!order) return 0;
		return Math.round((order.total + order.extraDelivery.reduce((sum, row) => sum + row.amount, 0)) * 100) / 100;
	});

	/** SC4: Paid and Still to pay, while something is still due on an order that was paid for. */
	readonly balance = computed(() => {
		const order = this.order();
		return order?.paid && order.stillToPay > 0 ? { paid: order.paid, due: order.stillToPay } : null;
	});

	/** SC4: the plain sentence under Still to pay. */
	readonly dueNote = computed(() => {
		const order = this.order();
		return order && this.balance() ? dueSentences(order) : [];
	});

	/** Q2: the Pay button's words, "Pay ₹150", while a payment request is open. */
	readonly payAmount = computed(() => {
		const request = this.order()?.payRequest;
		return request ? shortMoney(request.amount, request.currency) : null;
	});

	/** A phone number as a dialable link: digits and the leading plus only. */
	telOf(phone: string): string {
		return phone.replace(/[^\d+]/g, '');
	}

	/** Order to Invoice brief, picture 6: a line's rows (two when some of its pieces couldn't be sent). */
	readonly parts = lineParts;
	readonly notSentKey = notSentKey;
	readonly quantityIn = quantityIn;
	readonly quantityText = quantityText;
	/** Pieces that couldn't be sent, and the pieces that go (the parcel chip counts only those). */
	readonly notSentPieces = computed(() => piecesNotSent(this.order()?.lines ?? []));
	readonly sentPieces = computed(() => (this.order()?.pieces ?? 0) - this.notSentPieces());

	/**
	 * Picture 10: "Together they come to what you paid" is said only when it is so: a rupee order, nothing left out,
	 * and the invoices adding up to what was paid.
	 */
	readonly invoicesAreAllPaid = computed(() => {
		const order = this.order();
		return (
			!!order &&
			!order.notSent &&
			order.currency === 'INR' &&
			order.paid !== null &&
			order.paid === order.invoicedINR
		);
	});

	private readonly orders = inject(OrderService);
	/** The invoice being fetched (its link waits), and whether the last download failed. */
	readonly downloading = signal<string | null>(null);
	readonly downloadFailed = signal(false);

	/** Pictures 6 and 10: saves one of the order's tax invoices as a PDF, read with the shopper's own session. */
	async download(invoice: { id: string; number: string }): Promise<void> {
		const order = this.order();
		if (!order || this.downloading()) return;
		this.downloading.set(invoice.id);
		this.downloadFailed.set(false);
		try {
			const file = await firstValueFrom(this.orders.invoiceFile(order.orderNumber, invoice.id));
			const url = URL.createObjectURL(file);
			const link = document.createElement('a');
			link.href = url;
			link.download = `${invoice.number.replace(/\//g, '-')}.pdf`;
			link.click();
			URL.revokeObjectURL(url);
		} catch {
			this.downloadFailed.set(true);
		} finally {
			this.downloading.set(null);
		}
	}

	/** Lines of their own and free items: the parcel's item count. */
	readonly itemCount = computed(() => (this.order()?.lines ?? []).filter((line) => !line.parentLineId).length);

	depthOf(line: ShopOrderLine): number {
		if (!line.parentLineId) return 0;
		const parent = this.order()?.lines.find((row) => row.lineId === line.parentLineId);
		return parent?.parentLineId ? 2 : 1;
	}

	pieceNumber(line: ShopOrderLine): number {
		const siblings = (this.order()?.lines ?? []).filter(
			(row) => row.parentLineId === line.parentLineId && row.role === 'piece',
		);
		return siblings.indexOf(line) + 1;
	}

	/** "3 pieces + 1 extra" for a set; "2 free items" for a product with free items. */
	childCounts(line: ShopOrderLine): { pieces: number; extras: number; free: number } {
		const children = (this.order()?.lines ?? []).filter((row) => row.parentLineId === line.lineId);
		return {
			pieces: children.filter((row) => row.role === 'piece').length,
			extras: children.filter((row) => row.role === 'extra').length,
			free: children.filter((row) => row.role === 'free').length,
		};
	}
}
