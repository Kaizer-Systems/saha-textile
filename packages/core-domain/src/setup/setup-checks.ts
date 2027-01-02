import type { MessagesNotReady } from '../communications/message-readiness';

/**
 * Brief 26 B7, B8: the setup steps still to finish, whichever order things were set up in. Each is one row on the
 * worklist's "Setup to finish" tab for administrators, naming what is missing; the facts are read where they are kept.
 * The go-live question on document numbers (opening numbers confirmed, or every series starts at 1) is one of them, so
 * is the day the books start, until a person has set or confirmed it, so is the Tax invoices switch left off by a
 * shop that has its GST registration, and so is every message with no approved template or provider id on a channel.
 * A saved order setting that cannot be read is one more: what needs it waits until it is saved again. So are the people a
 * new PF wage ceiling puts in PF, or in its pension scheme, until their tick is on, and last year's turnover, from the
 * first day of a new financial year until a person has confirmed it.
 */

export type SetupCheck =
	| 'location_no_bank'
	| 'store_no_gst'
	| 'state_no_payroll_rules'
	| 'gateway_keys_missing'
	| 'paypal_keys_missing'
	| 'gateway_bank_missing'
	| 'payment_method_bank_missing'
	| 'messages_not_set_up'
	| 'message_templates_missing'
	| 'pf_numbers_missing'
	| 'esi_numbers_missing'
	| 'pf_must_join'
	| 'pf_pension_must_join'
	| 'opening_numbers_not_confirmed'
	| 'books_start_not_set'
	| 'books_start_not_confirmed'
	| 'turnover_not_confirmed'
	| 'opening_pay_missing'
	| 'tax_invoices_off'
	| 'order_settings_unreadable';

export interface SetupFacts {
	locations: readonly {
		id: string;
		name: string;
		active: boolean;
		store: boolean;
		gstRegistrationId: string | null;
		/** No bank account linked where one is needed (B7). */
		needsBank: boolean;
	}[];
	/** Employees still on the books, each with their work location's State. */
	people: readonly { stateCode: string }[];
	/** The States the payroll rules in force cover. */
	ruleStates: readonly string[];
	/** Online payment in rupees, and PayPal for other currencies: whether their keys are set. */
	/**
	 * Revision 6, C5: whether each gateway's keys are set here, and the INR gateway's name for the row. Revision 8 (E2):
	 * whether each has a bank to pay into.
	 */
	gateway: { inr: boolean; inrName: string; paypal: boolean; inrBank: boolean; paypalBank: boolean };
	/**
	 * Brief 26 revision 9 (F6): the payment methods rows (a machine, a QR code, a courier, or a method with none inside)
	 * that can't take payments until a bank is chosen for them or a level above. Left out: none.
	 */
	paymentMethodsNeedingBank?: readonly { id: string; name: string }[];
	/** Messages really go out (MSG91 set up), not only to the server's log. */
	messages: boolean;
	/**
	 * Go-live (L-02): the messages with no approved template, or no provider id, by channel (`messagesNotReady`). They
	 * are recorded as failed and reach nobody. Left out: not asked here.
	 */
	messagesNotReady?: readonly MessagesNotReady[];
	/** People the latest payroll run took PF or ESI from, with no UAN or ESI number on their record. */
	pfMissing: number;
	esiMissing: number;
	/**
	 * The PF wage ceiling in force, the day it came, and the people it brings into PF or its pension scheme whose tick is
	 * still off (`pfToJoin`). Left out: PF is switched off, or the law doesn't put this company in it.
	 */
	pfCeiling?: { from: string; capPaise: number; pf: readonly string[]; pension: readonly string[] };
	/**
	 * Go-live (numbering review, 23 Dec 2026, N6): whether the Administrator has answered, on Settings › Document
	 * numbering, that every series starts at 1 or that the opening numbers saved are right. Left out: not asked here.
	 */
	openingNumbersConfirmed?: boolean;
	/**
	 * Go-live (audit DT-03): the day the books start on Settings › Company, and whether a person set or confirmed it (a
	 * day worked out from the books, or set by bringing the books in, waits for that once). Left out: not asked here.
	 */
	booksStart?: { on: string | null; confirmed: boolean };
	/**
	 * SA-02, MC-01: the financial year just ended, while nobody has confirmed its turnover: TDS is taken as required until
	 * then, and whether e-invoices are needed can't be read. Left out: confirmed, or not asked here.
	 */
	turnoverToConfirm?: string;
	/**
	 * Go-live (GL-1): how many people this company paid earlier in the financial year the books start in, whose pay and
	 * TDS of those months are not brought in: this year's tax, Form 16 and bonus are short of them until they are. Asked
	 * during that year only. Left out: not asked here.
	 */
	openingPayMissing?: { count: number; year: string };
	/**
	 * Owner, 23 Dec 2026 ("Tax invoices are obviously required"): a shop with an active GST registration and Settings ›
	 * Features › Tax invoices still off cannot invoice, pack or sell at the counter. `registered`: the company has an
	 * active GST registration; `on`: the switch. Left out: not asked here.
	 */
	taxInvoices?: { registered: boolean; on: boolean };
	/** The names of saved order settings that cannot be read. Left out: not asked here. */
	orderSettingsUnreadable?: readonly string[];
}

export interface SetupItem {
	check: SetupCheck;
	/** Stable: the same missing step keeps its key until it is done. */
	key: string;
	params: Record<string, string | number>;
	/** The record the row opens, when it names one. */
	recordId: string | null;
}

export function setupItems(facts: SetupFacts): SetupItem[] {
	const items: SetupItem[] = [];
	for (const l of facts.locations.filter((x) => x.active)) {
		if (l.needsBank) items.push({ check: 'location_no_bank', key: l.id, params: { name: l.name }, recordId: l.id });
		if (l.store && !l.gstRegistrationId)
			items.push({ check: 'store_no_gst', key: l.id, params: { name: l.name }, recordId: l.id });
	}
	const covered = new Set(facts.ruleStates);
	const missing = new Map<string, number>();
	for (const p of facts.people)
		if (!covered.has(p.stateCode)) missing.set(p.stateCode, (missing.get(p.stateCode) ?? 0) + 1);
	for (const [state, count] of [...missing].sort(([a], [b]) => a.localeCompare(b)))
		items.push({ check: 'state_no_payroll_rules', key: state, params: { state, count }, recordId: null });
	if (!facts.gateway.inr)
		items.push({
			check: 'gateway_keys_missing',
			key: 'inr',
			params: { gateway: facts.gateway.inrName },
			recordId: null,
		});
	if (!facts.gateway.paypal) items.push({ check: 'paypal_keys_missing', key: 'paypal', params: {}, recordId: null });
	// Revision 8 (E2): with its keys set, a gateway still can't take payments until a bank is chosen for it.
	if (facts.gateway.inr && !facts.gateway.inrBank)
		items.push({
			check: 'gateway_bank_missing',
			key: 'inr',
			params: { gateway: facts.gateway.inrName },
			recordId: null,
		});
	if (facts.gateway.paypal && !facts.gateway.paypalBank)
		items.push({ check: 'gateway_bank_missing', key: 'paypal', params: { gateway: 'PayPal' }, recordId: null });
	for (const row of facts.paymentMethodsNeedingBank ?? [])
		items.push({ check: 'payment_method_bank_missing', key: row.id, params: { name: row.name }, recordId: row.id });
	if (!facts.messages) items.push({ check: 'messages_not_set_up', key: 'msg91', params: {}, recordId: null });
	for (const { channel, messages } of facts.messagesNotReady ?? [])
		items.push({
			check: 'message_templates_missing',
			key: channel,
			// The names are put in the reader's language on the page.
			params: { channel, count: messages.length, messages: messages.join(',') },
			recordId: null,
		});
	if (facts.pfMissing)
		items.push({ check: 'pf_numbers_missing', key: 'uan', params: { count: facts.pfMissing }, recordId: null });
	if (facts.esiMissing)
		items.push({ check: 'esi_numbers_missing', key: 'esi', params: { count: facts.esiMissing }, recordId: null });
	if (facts.pfCeiling) {
		const { from, capPaise, pf, pension } = facts.pfCeiling;
		const row = (check: 'pf_must_join' | 'pf_pension_must_join', names: readonly string[]) => {
			if (!names.length) return;
			items.push({
				check,
				key: from,
				params: { day: from, cap: capPaise / 100, count: names.length, names: names.join(', ') },
				recordId: null,
			});
		};
		row('pf_must_join', pf);
		row('pf_pension_must_join', pension);
	}
	if (facts.openingNumbersConfirmed === false)
		items.push({ check: 'opening_numbers_not_confirmed', key: 'numbering', params: {}, recordId: null });
	if (facts.booksStart && !facts.booksStart.on)
		items.push({ check: 'books_start_not_set', key: 'company', params: {}, recordId: null });
	else if (facts.booksStart?.on && !facts.booksStart.confirmed)
		items.push({
			check: 'books_start_not_confirmed',
			key: 'company',
			params: { day: facts.booksStart.on },
			recordId: null,
		});
	if (facts.turnoverToConfirm)
		items.push({
			check: 'turnover_not_confirmed',
			key: facts.turnoverToConfirm,
			params: { year: facts.turnoverToConfirm },
			recordId: null,
		});
	if (facts.openingPayMissing?.count)
		items.push({
			check: 'opening_pay_missing',
			key: 'payroll',
			params: { ...facts.openingPayMissing },
			recordId: null,
		});
	if (facts.taxInvoices && facts.taxInvoices.registered && !facts.taxInvoices.on)
		items.push({ check: 'tax_invoices_off', key: 'features', params: {}, recordId: null });
	if (facts.orderSettingsUnreadable?.length)
		items.push({
			check: 'order_settings_unreadable',
			key: 'orders',
			params: { settings: facts.orderSettingsUnreadable.join(', ') },
			recordId: null,
		});
	return items;
}

/**
 * B7: the active locations that need a bank account: a store, or anywhere with an active cash box, with no active
 * bank account linked to it.
 */
export function locationsNeedingBank(
	locations: readonly { id: string; active: boolean; store: boolean }[],
	accounts: readonly { active: boolean; locationIds: readonly string[] }[],
	boxes: readonly { active: boolean; locationId: string }[],
): Set<string> {
	const withCash = new Set(boxes.filter((b) => b.active).map((b) => b.locationId));
	const linked = new Set(accounts.filter((a) => a.active).flatMap((a) => a.locationIds));
	return new Set(
		locations.filter((l) => l.active && (l.store || withCash.has(l.id)) && !linked.has(l.id)).map((l) => l.id),
	);
}
