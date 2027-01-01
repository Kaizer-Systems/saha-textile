import type { GatewayBank, PaymentGatewayId, PaymentMethodNode } from '@saha-textile/contracts';
import {
	bankHolder,
	type DateRecordFacts,
	dayAfter,
	type PaymentMethodRepository,
	rowsTaking,
	type SettlementRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

/**
 * Another bank takes over from today, or from an earlier day no older than the last money that went into the one before
 * it (`moneyOn`). `changed`: what the last change of bank asks beside that.
 */
const takesOver = (
	moneyOn: string | null,
	changed: NonNullable<DateRecordFacts['follows']>[number] | null,
	today: string,
): DateRecordFacts => ({
	follows: [{ event: 'bank_money', on: moneyOn }, ...(changed ? [changed] : [])],
	first: moneyOn ? [] : [{ on: today, why: 'before_now' }],
});

/** The last day a gateway paid out into one of its banks since that one was chosen; null when it never did. */
export async function paidInto(
	payouts: Pick<SettlementRepository, 'lastPaidInto'>,
	gateway: PaymentGatewayId,
	bank: GatewayBank,
): Promise<string | null> {
	const on = await payouts.lastPaidInto(gateway, bank.bankAccountId);
	return on && on >= bank.from ? on : null;
}

/**
 * The day a gateway's next bank takes over. The first of all is limited by the books' start alone. A bank nothing was
 * paid into yet can be corrected from its own day on; one that was paid into keeps at least that day.
 */
export async function gatewayBankFacts(
	payouts: Pick<SettlementRepository, 'lastPaidInto'>,
	gateway: PaymentGatewayId,
	saved: readonly GatewayBank[],
	today: string,
): Promise<DateRecordFacts> {
	const last = saved.at(-1);
	if (!last) return {};
	const moneyOn = await paidInto(payouts, gateway, last);
	return takesOver(
		moneyOn,
		moneyOn ? { event: 'after_bank_changed', on: dayAfter(last.from) } : { event: 'bank_changed', on: last.from },
		today,
	);
}

/**
 * The day a payment method's row, or a row inside it, pays into another bank: the bank before is its own or the one it
 * takes from the level above. The first of all is limited by the books' start alone.
 */
export async function methodBankFacts(
	methods: Pick<PaymentMethodRepository, 'lastTaken'>,
	rows: readonly PaymentMethodNode[],
	id: string,
	today: string,
	context?: TransactionContext,
): Promise<DateRecordFacts> {
	const holder = bankHolder(rows, id);
	const last = holder?.paysInto.at(-1);
	if (!holder || !last) return {};
	const on = await methods.lastTaken(
		rowsTaking(rows, id, (row) => row.paysInto.length > 0),
		context,
	);
	return takesOver(
		on && on >= last.from ? on : null,
		holder.id === id ? { event: 'after_bank_changed', on: dayAfter(last.from) } : null,
		today,
	);
}

/** The day a used row moves: after its last payment at the place it leaves, so a day's payments stay in one place. */
export async function methodPlaceFacts(
	methods: Pick<PaymentMethodRepository, 'lastTaken'>,
	rows: readonly PaymentMethodNode[],
	row: Pick<PaymentMethodNode, 'id' | 'placesBefore'>,
	context?: TransactionContext,
): Promise<DateRecordFacts> {
	const on = await methods.lastTaken(
		rowsTaking(rows, row.id, ({ usedAt }) => usedAt !== null),
		context,
	);
	return {
		follows: [
			{ event: 'after_payment', on: on && dayAfter(on) },
			{ event: 'moved', on: row.placesBefore?.at(-1)?.until },
		],
	};
}
