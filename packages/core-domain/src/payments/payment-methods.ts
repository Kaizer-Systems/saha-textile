import type {
	ChartTemplateGroup,
	GatewayCharge,
	PaymentChargeWay,
	PaymentChoiceOff,
	PaymentInstrumentChoice,
	PaymentInstrumentLabel,
	PaymentMethodChoice,
	PaymentMethodKind,
	PaymentMethodNode,
	PaymentMethodWrite,
	PaymentScreen,
	PaymentUsedAt,
} from '@saha-textile/contracts';

import { gatewayBankOn } from '../ledger/gateway-clearing';

/*
 * Brief 26 revision 9 (owner, 30 Nov 2026): "primary method name and type and its inner methods all should be user
 * editable". Rows of any depth; a setting left empty comes from the nearest level above that has it, so "banks would
 * be tied to the deeper level instrument if set up".
 */

type Node = Pick<
	PaymentMethodNode,
	| 'id'
	| 'parentId'
	| 'kind'
	| 'systemKey'
	| 'name'
	| 'order'
	| 'on'
	| 'takenAt'
	| 'usedAt'
	| 'provider'
	| 'paysInto'
	| 'charges'
	| 'gateway'
	| 'used'
>;

/** The kinds whose money waits in a clearing account until a payout or a bank line: they need a bank (F6). */
export function kindNeedsBank(kind: PaymentMethodKind): boolean {
	return kind === 'upi' || kind === 'card' || kind === 'cashOnDelivery' || kind === 'gateway';
}

/** The kinds a row can be added inside of; cash has no instruments and a transfer's are the bank accounts (R9-D6). */
export function kindHoldsRows(kind: PaymentMethodKind): boolean {
	return kind === 'upi' || kind === 'card' || kind === 'cashOnDelivery';
}

/** F4: the second field's name where a payment is marked, by kind; null when the kind asks for none. */
export function instrumentLabel(kind: PaymentMethodKind): PaymentInstrumentLabel | null {
	switch (kind) {
		case 'upi':
			return 'paid_to';
		case 'card':
			return 'machine';
		case 'bankTransfer':
			return 'into';
		case 'cashOnDelivery':
			return 'courier';
		default:
			return null;
	}
}

/** F2 "Charges we expect": the way of paying a payment of this kind is expected at (R9-D7: a card at the debit rate). */
export function chargeWay(kind: PaymentMethodKind): PaymentChargeWay | null {
	switch (kind) {
		case 'card':
			return 'debitCard';
		case 'upi':
			return 'upi';
		case 'cashOnDelivery':
			return 'collection';
		default:
			return null;
	}
}

/** The row and every level above it, nearest first. A broken parent link ends the chain. */
export function chainOf<T extends Pick<Node, 'id' | 'parentId'>>(rows: readonly T[], id: string): T[] {
	const byId = new Map(rows.map((row) => [row.id, row]));
	const chain: T[] = [];
	const seen = new Set<string>();
	let at = byId.get(id);
	while (at && !seen.has(at.id)) {
		chain.push(at);
		seen.add(at.id);
		at = at.parentId ? byId.get(at.parentId) : undefined;
	}
	return chain;
}

/** The method a row belongs to: the top of its chain. */
export function methodOf<T extends Pick<Node, 'id' | 'parentId'>>(rows: readonly T[], id: string): T | null {
	return chainOf(rows, id).at(-1) ?? null;
}

/** The nearest level, from the row up, whose own setting is given. */
function nearest<T extends Pick<Node, 'id' | 'parentId'>, V>(
	rows: readonly T[],
	id: string,
	pick: (row: T) => V | null | undefined,
): V | null {
	for (const row of chainOf(rows, id)) {
		const value = pick(row);
		if (value !== null && value !== undefined) return value;
	}
	return null;
}

/**
 * R9-D3: the level that holds the bank a row pays into, the row itself or the nearest one above with a bank of its
 * own; its clearing account is where the row's money waits. Null while no level has a bank.
 */
export function bankHolder<T extends Pick<Node, 'id' | 'parentId' | 'paysInto'>>(
	rows: readonly T[],
	id: string,
): T | null {
	return chainOf(rows, id).find((row) => row.paysInto.length > 0) ?? null;
}

/** The bank account a row pays into on a day (the holder's last bank from that day or before). */
export function bankOn(
	rows: readonly Pick<Node, 'id' | 'parentId' | 'paysInto'>[],
	id: string,
	day: string,
): string | null {
	const holder = bankHolder(rows, id);
	return holder ? gatewayBankOn(holder.paysInto, day) : null;
}

/** Where a row is used: its own setting or the nearest above; null on every level means everywhere. */
export function usedAtOf(rows: readonly Node[], id: string): PaymentUsedAt | null {
	return nearest(rows, id, (row) => row.usedAt);
}

/** A card machine's provider, typed on the row or a level above. */
export function providerOf(rows: readonly Node[], id: string): string | null {
	return nearest(rows, id, (row) => row.provider);
}

/** The charge expected for a way of paying: the nearest level whose charges give that way. */
export function methodChargeFor(rows: readonly Node[], id: string, way: PaymentChargeWay): GatewayCharge | null {
	return nearest(rows, id, (row) => row.charges?.[way] ?? null);
}

/**
 * Whether a row is offered at a place. The counter passes its store; orders and receipts pass the order's store or
 * none. A row used everywhere, or not tied to a store, is offered anywhere except where only stores are asked for.
 */
export function usedHere(usedAt: PaymentUsedAt | null, screen: PaymentScreen, locationId?: string): boolean {
	if (!usedAt) return true;
	if (locationId && usedAt.locationIds.includes(locationId)) return true;
	if (screen === 'counter') return usedAt.locationIds.length === 0 && !usedAt.online;
	return usedAt.online || usedAt.locationIds.length === 0;
}

/** Why a row can't take a payment now: switched off here or above, or no bank on any level when its kind needs one. */
export function rowOff(rows: readonly Node[], id: string): PaymentChoiceOff | null {
	const chain = chainOf(rows, id);
	if (chain.some((row) => !row.on)) return 'switched_off';
	const top = chain.at(-1);
	if (top && kindNeedsBank(top.kind) && !bankHolder(rows, id)) return 'no_bank';
	return null;
}

const byOrder = (a: Pick<Node, 'order' | 'name'>, b: Pick<Node, 'order' | 'name'>) =>
	a.order - b.order || a.name.en.localeCompare(b.name.en);

/** The rows directly inside one, in their set order. */
export function childrenOf<T extends Pick<Node, 'parentId' | 'order' | 'name'>>(
	rows: readonly T[],
	id: string | null,
): T[] {
	return rows.filter((row) => row.parentId === id).sort(byOrder);
}

/** The rows with nothing inside them, below a method: what staff pick from (Card › Pine Labs › Plutus 1). */
export function instrumentsOf<T extends Node>(rows: readonly T[], methodId: string): T[] {
	const out: T[] = [];
	const walk = (id: string) => {
		for (const child of childrenOf(rows, id)) {
			if (rows.some((row) => row.parentId === child.id)) walk(child.id);
			else out.push(child);
		}
	};
	walk(methodId);
	return out;
}

/**
 * F6: the rows Setup to finish lists, those that can't take a payment until a bank is chosen: a row with nothing inside
 * it (or a method with nothing inside), of a kind that needs a bank, with no bank on any level, while every level
 * above it is switched on (a row switched off for want of a bank still counts; a method switched off on purpose
 * doesn't). Online gateways have their own rows.
 */
export function rowsNeedingBank(rows: readonly Node[]): Node[] {
	return rows.filter((row) => {
		if (rows.some((other) => other.parentId === row.id)) return false;
		const chain = chainOf(rows, row.id);
		const top = chain.at(-1) as Node;
		if (!kindNeedsBank(top.kind) || top.kind === 'gateway') return false;
		if (chain.slice(1).some((level) => !level.on)) return false;
		return !bankHolder(rows, row.id);
	});
}

/**
 * F5: the rows a payout file comes from, for one kind: every row below the method that holds its own bank or has rows
 * inside, switched on, with its machines (itself when it has none inside).
 */
export function payoutProviders<T extends Node & { merchantId: string | null; terminalId: string | null }>(
	rows: readonly T[],
	kind: PaymentMethodKind,
): { row: T; path: string[]; machines: T[] }[] {
	const out: { row: T; path: string[]; machines: T[] }[] = [];
	for (const row of rows) {
		const chain = chainOf(rows, row.id);
		const top = chain.at(-1) as T;
		if (row.parentId === null || top.kind !== kind || chain.some((level) => !level.on)) continue;
		const inside = instrumentsOf(rows, row.id);
		if (!row.paysInto.length && !inside.length) continue;
		const path = chain
			.slice(0, -1)
			.reverse()
			.map((level) => level.name.en);
		out.push({ row, path, machines: inside.length ? inside : [row] });
	}
	return out;
}

/** A bank account a transfer can land in, as Accounts › Banks lists it. */
export interface BankChoice {
	id: string;
	shortName: string;
	active: boolean;
	locationIds: readonly string[];
}

/**
 * F3/F4: the methods a screen offers at a place, each with its instruments. Switched-off rows and rows used elsewhere
 * are left out; a row with no bank is listed greyed with the reason (F6). A transfer's instruments are the bank
 * accounts (R9-D6). Online gateways are never marked by hand.
 */
export function paymentChoices(
	rows: readonly Node[],
	banks: readonly BankChoice[],
	screen: PaymentScreen,
	locationId: string | undefined,
	placeName: (locationId: string) => string,
): PaymentMethodChoice[] {
	const out: PaymentMethodChoice[] = [];
	for (const method of childrenOf(rows, null)) {
		if (method.kind === 'gateway' || !method.on || !method.takenAt?.[screen]) continue;
		if (!usedHere(usedAtOf(rows, method.id), screen, locationId)) continue;
		const instruments =
			method.kind === 'bankTransfer'
				? bankInstruments(banks, screen, locationId)
				: rowInstruments(rows, method, screen, locationId, placeName);
		// A method whose machines or QR codes are all used elsewhere isn't offered here at all.
		if (method.kind !== 'bankTransfer' && !instruments.length && instrumentsOf(rows, method.id).length) continue;
		const own = rowOff(rows, method.id);
		const off = instruments.length ? (instruments.some((row) => !row.off) ? null : 'no_bank') : own;
		out.push({
			id: method.id,
			kind: method.kind,
			systemKey: method.systemKey,
			name: method.name,
			label: instrumentLabel(method.kind),
			instruments,
			off,
		});
	}
	return out;
}

function rowInstruments(
	rows: readonly Node[],
	method: Node,
	screen: PaymentScreen,
	locationId: string | undefined,
	placeName: (locationId: string) => string,
): PaymentInstrumentChoice[] {
	const out: PaymentInstrumentChoice[] = [];
	for (const row of instrumentsOf(rows, method.id)) {
		const off = rowOff(rows, row.id);
		if (off === 'switched_off') continue;
		const usedAt = usedAtOf(rows, row.id);
		if (!usedHere(usedAt, screen, locationId)) continue;
		const path = chainOf(rows, row.id)
			.slice(0, -1)
			.reverse()
			.map((level) => level.name.en);
		out.push({ id: row.id, path, places: (usedAt?.locationIds ?? []).map(placeName), bankAccount: false, off });
	}
	return out;
}

function bankInstruments(
	banks: readonly BankChoice[],
	screen: PaymentScreen,
	locationId: string | undefined,
): PaymentInstrumentChoice[] {
	return banks
		.filter((bank) => bank.active)
		.filter(
			(bank) =>
				screen !== 'counter' ||
				!locationId ||
				!bank.locationIds.length ||
				bank.locationIds.includes(locationId),
		)
		.map((bank) => ({ id: bank.id, path: [bank.shortName], places: [], bankAccount: true, off: null }));
}

/** Why a pick can't be recorded: the method isn't offered there, or the instrument isn't one of its usable ones. */
export function pickRefusal(
	choices: readonly PaymentMethodChoice[],
	methodId: string,
	instrumentId: string | null,
): string | null {
	const method = choices.find((choice) => choice.id === methodId);
	if (!method) return 'payment_method_not_here';
	if (!method.instruments.length)
		return instrumentId ? 'payment_instrument_unknown' : method.off ? `payment_method_${method.off}` : null;
	const usable = method.instruments.filter((row) => !row.off);
	if (!instrumentId) return usable.length === 1 ? null : 'payment_instrument_needed';
	const picked = method.instruments.find((row) => row.id === instrumentId);
	if (!picked) return 'payment_instrument_unknown';
	return picked.off ? `payment_method_${picked.off}` : null;
}

/** The instrument a pick stands for: the one given, or the only usable one, which is picked by itself. */
export function pickedInstrument(choice: PaymentMethodChoice, instrumentId: string | null): string | null {
	if (instrumentId) return instrumentId;
	const usable = choice.instruments.filter((row) => !row.off);
	return usable.length === 1 ? (usable[0] as PaymentInstrumentChoice).id : null;
}

/** The deepest rows the books can tell apart, when the first payment of a row arrives. Max depth, for sanity. */
export const PAYMENT_METHOD_MAX_DEPTH = 6;

/**
 * F2's checks on Add and Save, in words: a row inside a method has its method's kind; a method's name is printed,
 * so it needs বাংলা too; the kind is fixed once a payment used the row; a row moves only under one of the same kind,
 * never under itself; only UPI, card machine and courier methods hold rows; switching on needs a bank (F6).
 */
export function methodWriteRefusal(
	rows: readonly Node[],
	write: PaymentMethodWrite,
	editing: Node | null,
): string | null {
	const parent = write.parentId ? rows.find((row) => row.id === write.parentId) : null;
	if (write.parentId && !parent) return 'payment_method_parent_unknown';
	if (editing?.gateway || write.kind === 'gateway') return 'payment_method_gateway_elsewhere';
	if (parent) {
		const method = methodOf(rows, parent.id) as Node;
		if (method.kind !== write.kind) return 'payment_method_kind_mismatch';
		if (!kindHoldsRows(method.kind)) return 'payment_method_holds_no_rows';
		if (editing && chainOf(rows, parent.id).some((row) => row.id === editing.id))
			return 'payment_method_inside_itself';
		if (chainOf(rows, parent.id).length >= PAYMENT_METHOD_MAX_DEPTH) return 'payment_method_too_deep';
	} else {
		if (!write.name.bn.trim()) return 'payment_method_needs_bengali';
		if (!write.takenAt) return 'payment_method_needs_taken_at';
	}
	if (editing?.used && editing.kind !== write.kind) return 'payment_method_kind_fixed';
	if (editing && !editing.parentId && write.parentId) return 'payment_method_stays_a_method';
	if (write.on && kindNeedsBank(write.kind)) {
		const own = editing?.paysInto.length || (!editing && write.firstBank) ? true : null;
		const above = parent ? bankHolder(rows, parent.id) : null;
		if (!own && !above) return 'payment_method_needs_bank';
	}
	return null;
}

/**
 * F7: the chart group the clearings of payment methods (and of the gateways, from revision 8) sit in, under current
 * assets: CH-COMMON v9. The balance sheet lists it ledger by ledger.
 */
export const MONEY_ON_ITS_WAY_GROUP: ChartTemplateGroup = {
	key: 'money_on_its_way',
	name: 'Money on its way to the bank',
	parentKey: 'current_assets',
	nature: 'asset',
	tradingAccount: false,
	roles: ['money_on_its_way'],
};

/** F7: the role every payment method's clearing also plays, so the balance sheet finds one made before the update. */
export const PAYMENT_METHOD_CLEARING_ROLE = 'payment_method_clearing';

/**
 * The clearing ledger of the level that holds a row's bank (R9-D3), by role, made the first time it is used. A role is
 * lower-case letters, digits and "_" up to 60 long, so a row's id (`pm_` and a UUID) loses its hyphens: 24 + 35 = 59.
 */
export function methodClearing(holder: Pick<Node, 'id' | 'name'>): { role: string; name: string } {
	const key = holder.id.toLowerCase().replace(/[^a-z0-9_]/g, '');
	return { role: `payment_method_clearing_${key}`.slice(0, 60), name: `${holder.name.en} clearing` };
}

/** What a recorded payment keeps of its method's name: the printed name then (R9-D4). */
export function printedName(rows: readonly Node[], methodId: string | null | undefined): Node['name'] | null {
	if (!methodId) return null;
	return methodOf(rows, methodId)?.name ?? null;
}
