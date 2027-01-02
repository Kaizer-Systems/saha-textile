import { describe, expect, it } from 'vitest';

import { emailWent, flowHistoryLine, HISTORY_WORDS, type FlowHistoryTools } from './order-history-words';

import type { OrderHistoryEntry } from '@saha-textile/contracts';

/** The Order to Invoice steps and the salesman change, worded in the order's history (OA-01, 23 Dec 2026). */

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;
const tools: FlowHistoryTools = {
	t,
	rupees: (amount) => `₹${amount}`,
	lineTitle: (lineId) => (lineId === 'l1' ? 'Tant Saree' : '?'),
};
const row = (kind: string, patch: Record<string, unknown> = {}) =>
	({ id: 'h1', kind, from: null, to: null, detail: {}, messages: [], ...patch }) as unknown as OrderHistoryEntry;
const words = (kind: string, patch: Record<string, unknown> = {}) => flowHistoryLine(row(kind, patch), tools);

describe('what became of an entry’s email', () => {
	it('is read from the newest entry asked for, and is not known without one', () => {
		const told = (to: string, went?: string) =>
			row('status', {
				to,
				messages: [
					{ channel: 'sms', went: 'failed' },
					{ channel: 'email', went },
				],
			});
		const cancelled = (entry: OrderHistoryEntry) => entry.to === 'cancelled';
		const history = [told('cancelled', 'failed'), told('cancelled', 'sent'), told('placed', 'waiting')];
		expect(emailWent({ history }, cancelled)).toBe('sent');
		expect(emailWent({ history: [told('cancelled')] }, cancelled)).toBeNull();
		expect(emailWent({ history: [row('status', { to: 'cancelled' })] }, cancelled)).toBeNull();
		expect(emailWent({ history: [] }, cancelled)).toBeNull();
		expect(emailWent(null, cancelled)).toBeNull();
	});
});

describe('the words of the order’s steps in History', () => {
	it('says where the order goes from, both places when both are known', () => {
		expect(words('shipsFrom', { from: 'Barasat warehouse', to: 'Madhyamgram shop' })).toEqual({
			lead: 'ships_from_title',
			text: 'Barasat warehouse → Madhyamgram shop',
		});
		expect(words('shipsFrom', { to: 'Madhyamgram shop', detail: { afterTransfer: true } })?.text).toBe(
			'Madhyamgram shop · ord_hist_after_transfer',
		);
		expect(words('shipsFrom', { from: 'Barasat warehouse' })?.text).toBe(
			'ord_hist_ships_from_cleared(Barasat warehouse)',
		);
		expect(words('shipsFrom')?.text).toBe('ord_hist_not_assigned');
	});

	it('names a piece left out or swapped, how many, why and on which note', () => {
		expect(
			words('pieceCheck', {
				detail: { lineId: 'l1', quantity: 2, reason: 'stained', note: 'SN/26-27/000001', outcome: 'leaveOut' },
			}),
		).toEqual({ lead: 'ord_left_out', text: '2 × Tant Saree · mi_why_stained · SN/26-27/000001' });
		expect(words('pieceCheck', { detail: { lineId: 'l1', outcome: 'swap' } })).toEqual({
			lead: 'ord_hist_swapped',
			text: '1 × Tant Saree',
		});
		expect(words('pieceCheck')).toEqual({ lead: 'ord_left_out', text: '' });
	});

	it('says a note was closed with nothing to invoice, and what is held for the buyer', () => {
		expect(
			words('pieceCheck', {
				detail: { closed: true, note: 'SN/26-27/000001', nothingToSend: true, leftINR: 2100 },
			}),
		).toEqual({
			lead: 'ord_hist_note_closed',
			text: 'ord_hist_note_nothing(SN/26-27/000001) · ord_hist_nothing_to_send · ord_hist_left_held(₹2100)',
		});
		expect(words('pieceCheck', { detail: { closed: true } })?.text).toBe('ord_hist_note_nothing()');
	});

	it('says which stock-out note was printed, as the approved picture words it', () => {
		expect(words('notePrinted', { detail: { note: 'SN/26-27/000006' } })).toEqual({
			lead: null,
			text: 'ord_hist_note_printed(SN/26-27/000006)',
		});
		expect(words('notePrinted')?.text).toBe(HISTORY_WORDS.notePrinted);
	});

	it('says the tax invoice’s number, the note it came from, its total and what is held', () => {
		expect(
			words('invoice', {
				to: 'TI/26-27/000002',
				detail: { note: 'SN/26-27/000001', totalINR: 4200, leftINR: 2100 },
			}),
		).toEqual({
			lead: 'mi_change_invoice',
			text: 'ord_hist_invoice_from(TI/26-27/000002|SN/26-27/000001) · ₹4200 · ord_hist_left_held(₹2100)',
		});
		expect(words('invoice', { to: 'TI/26-27/000003' })?.text).toBe('TI/26-27/000003');
		expect(words('invoice')?.text).toBe('');
	});

	it('says how held money went: another order, the wallet, a gift card, or back the way it was paid', () => {
		const left = (detail: Record<string, unknown>) => words('moneyLeft', { detail })?.text;
		expect(left({ amountINR: 2100, how: 'different_item', order: 'ST-2612-1' })).toBe(
			'ord_hist_money_used(₹2100|ST-2612-1)',
		);
		expect(left({ amountINR: 2100, how: 'wallet' })).toBe('ord_hist_money_back_wallet(₹2100)');
		expect(left({ amountINR: 2100, how: 'gift_card' })).toBe('ord_hist_money_back_gift_card(₹2100)');
		// Used on an order whose number was not kept, and an amount not kept: no number is made up.
		expect(left({ how: 'different_item' })).toBe('ord_hist_money_back(₹0)');
		expect(words('moneyLeft')?.lead).toBe('ord_hist_money_left');
	});

	it('says who sold a counter bill now, and who before', () => {
		expect(words('salesman', { from: 'Ratan Das', to: 'Mita Pal' })).toEqual({
			lead: null,
			text: 'ord_hist_salesman_changed(Ratan Das|Mita Pal)',
		});
		expect(words('salesman', { to: 'Mita Pal' })?.text).toBe('ord_hist_salesman_set(Mita Pal)');
		expect(words('salesman')?.text).toBe(HISTORY_WORDS.salesman);
	});

	it('leaves every other kind to its own plain words', () => {
		expect(words('comment')).toBeNull();
		// The day asked for is named as on the order's own page.
		const { shipOnOrAfter, ...others } = HISTORY_WORDS;
		expect(shipOnOrAfter).toBe('ord_ship_after');
		for (const [kind, key] of Object.entries(others)) expect(key).toBe(`ord_history_${kind}`);
	});
});
