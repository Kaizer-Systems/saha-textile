import { shortDate } from '@core/purchasing/purchasing-format';

import type { MessageWent, Order, OrderHistoryEntry } from '@saha-textile/contracts';

type Kind = OrderHistoryEntry['kind'];
type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * The plain words of every kind of history row the server can send (OA-01, audit verdict 23 Dec 2026). The map is over
 * the contract's own list of kinds, so a kind added there and not here stops the build: a history row can never print
 * a raw code again. A kind with more to say (a status, a payment, the Order to Invoice steps below) is worded from its
 * own detail first; these words are what is left when a row carries none.
 */
export const HISTORY_WORDS: Record<Kind, string> = {
	created: 'ord_history_created',
	status: 'ord_history_status',
	comment: 'ord_history_comment',
	payment: 'ord_history_payment',
	paymentRequest: 'ord_history_paymentRequest',
	message: 'ord_history_message',
	lineAdded: 'ord_history_lineAdded',
	lineRemoved: 'ord_history_lineRemoved',
	invoiceAddress: 'ord_history_invoiceAddress',
	eDocument: 'ord_history_eDocument',
	shipment: 'ord_history_shipment',
	closed: 'ord_history_closed',
	coupon: 'ord_history_coupon',
	dispute: 'ord_history_dispute',
	shipsFrom: 'ord_history_shipsFrom',
	pieceCheck: 'ord_history_pieceCheck',
	notePrinted: 'ord_history_notePrinted',
	invoice: 'ord_history_invoice',
	moneyLeft: 'ord_history_moneyLeft',
	salesman: 'ord_history_salesman',
	shipOnOrAfter: 'ord_ship_after',
};

/** What became of the email of the newest entry asked for; null when it had none, or the order could not be read. */
export const emailWent = (
	order: Pick<Order, 'history'> | null | undefined,
	asked: (entry: OrderHistoryEntry) => boolean,
): MessageWent | null =>
	order?.history
		.filter(asked)
		.at(-1)
		?.messages.find(({ channel }) => channel === 'email')?.went ?? null;

/** What the order page gives the words below: its language, its money and a line's name by its id. */
export interface FlowHistoryTools {
	t: Translate;
	rupees: (amount: number) => string;
	lineTitle: (lineId: string) => string;
}

/** A history row's bold lead and its words. */
export interface FlowHistoryLine {
	lead: string | null;
	text: string;
}

const joined = (parts: readonly (string | null | false | undefined)[]): string => parts.filter(Boolean).join(' · ');

/** "Barasat warehouse → Madhyamgram shop", or the one side that is known. */
function shipsFrom(entry: OrderHistoryEntry, t: Translate): FlowHistoryLine {
	const { from, to } = entry;
	const places =
		from && to
			? `${from} → ${to}`
			: to
				? to
				: from
					? t('ord_hist_ships_from_cleared', { from })
					: t('ord_hist_not_assigned');
	return {
		lead: t('ships_from_title'),
		text: joined([places, entry.detail['afterTransfer'] === true && t('ord_hist_after_transfer')]),
	};
}

/** A piece a stock-out note left out or swapped, or a note closed with nothing to invoice. */
function pieceCheck(entry: OrderHistoryEntry, tools: FlowHistoryTools): FlowHistoryLine {
	const { t } = tools;
	const detail = entry.detail;
	const note = typeof detail['note'] === 'string' ? detail['note'] : '';
	const left = typeof detail['leftINR'] === 'number' ? detail['leftINR'] : 0;
	if (detail['closed'] === true) {
		return {
			lead: t('ord_hist_note_closed'),
			text: joined([
				t('ord_hist_note_nothing', { note }),
				detail['nothingToSend'] === true && t('ord_hist_nothing_to_send'),
				left > 0 && t('ord_hist_left_held', { amount: tools.rupees(left) }),
			]),
		};
	}
	const lineId = typeof detail['lineId'] === 'string' ? detail['lineId'] : '';
	const quantity = typeof detail['quantity'] === 'number' ? detail['quantity'] : 1;
	const reason = typeof detail['reason'] === 'string' ? detail['reason'] : '';
	return {
		lead: t(detail['outcome'] === 'swap' ? 'ord_hist_swapped' : 'ord_left_out'),
		text: joined([
			lineId && `${quantity} × ${tools.lineTitle(lineId)}`,
			// The invoice pop-up's own words for each reason (mi_why_damaged, mi_why_stained, …).
			reason && t(`mi_why_${reason}`),
			note,
		]),
	};
}

/** "Stock-out note SN/26-27/000006 printed" (picture 5). */
const notePrinted = ({ detail }: OrderHistoryEntry, t: Translate): FlowHistoryLine => ({
	lead: null,
	text: detail['note'] ? t('ord_hist_note_printed', { note: detail['note'] }) : t(HISTORY_WORDS.notePrinted),
});

/** "TI/26-27/000002 made from SN/26-27/000001 · ₹4,200 · ₹2,100 held for the buyer". */
function invoice(entry: OrderHistoryEntry, tools: FlowHistoryTools): FlowHistoryLine {
	const { t } = tools;
	const detail = entry.detail;
	const number = entry.to ?? '';
	const note = typeof detail['note'] === 'string' ? detail['note'] : '';
	const total = typeof detail['totalINR'] === 'number' ? detail['totalINR'] : null;
	const left = typeof detail['leftINR'] === 'number' ? detail['leftINR'] : 0;
	return {
		lead: t('mi_change_invoice'),
		text: joined([
			number && note ? t('ord_hist_invoice_from', { number, note }) : number,
			total !== null && tools.rupees(total),
			left > 0 && t('ord_hist_left_held', { amount: tools.rupees(left) }),
		]),
	};
}

/** Held money given back, or used on another order of the same buyer. */
function moneyLeft(entry: OrderHistoryEntry, tools: FlowHistoryTools): FlowHistoryLine {
	const { t } = tools;
	const detail = entry.detail;
	const amount = tools.rupees(typeof detail['amountINR'] === 'number' ? detail['amountINR'] : 0);
	const how = detail['how'];
	const order = typeof detail['order'] === 'string' ? detail['order'] : '';
	const text =
		how === 'different_item' && order
			? t('ord_hist_money_used', { amount, order })
			: how === 'wallet'
				? t('ord_hist_money_back_wallet', { amount })
				: how === 'gift_card'
					? t('ord_hist_money_back_gift_card', { amount })
					: t('ord_hist_money_back', { amount });
	return { lead: t('ord_hist_money_left'), text };
}

/** "Salesman changed from Ratan Das to Mita Pal"; the reason follows as the row's comment. */
function salesman(entry: OrderHistoryEntry, t: Translate): FlowHistoryLine {
	const { from, to } = entry;
	const text =
		from && to
			? t('ord_hist_salesman_changed', { from, to })
			: to
				? t('ord_hist_salesman_set', { to })
				: t(HISTORY_WORDS.salesman);
	return { lead: null, text };
}

/** "Ship on or after · 12 May 2026", or that the day was cleared. */
const shipOnOrAfter = (entry: OrderHistoryEntry, t: Translate): FlowHistoryLine => ({
	lead: t(HISTORY_WORDS.shipOnOrAfter),
	text: entry.to ? shortDate(entry.to) : t('ord_hist_ship_after_cleared'),
});

/**
 * The Order to Invoice steps and the salesman change, worded from what the server kept with each (who did it and when
 * come from the row itself): where the order goes from, a note printed, a piece left out or swapped, a note closed, the
 * tax invoice made from a note, held money given back or used, a counter bill's salesman changed. Null for every other
 * kind.
 */
export function flowHistoryLine(entry: OrderHistoryEntry, tools: FlowHistoryTools): FlowHistoryLine | null {
	switch (entry.kind) {
		case 'shipsFrom':
			return shipsFrom(entry, tools.t);
		case 'pieceCheck':
			return pieceCheck(entry, tools);
		case 'notePrinted':
			return notePrinted(entry, tools.t);
		case 'invoice':
			return invoice(entry, tools);
		case 'moneyLeft':
			return moneyLeft(entry, tools);
		case 'salesman':
			return salesman(entry, tools.t);
		case 'shipOnOrAfter':
			return shipOnOrAfter(entry, tools.t);
		default:
			return null;
	}
}
