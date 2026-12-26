import type { PaymentGatewayId, PaymentMethodNode, Settlement, SettlementImportWrite } from '@saha-textile/contracts';

import { GATEWAY_CLEARING } from '../ledger/gateway-clearing';
import { chainOf } from '../payments/payment-methods';

/**
 * Whose payout it is, and what makes it the same payout. A payout is known by what doesn't change with how somebody
 * writes a name: the gateway's own id, or the provider's row in Settings › Payment methods, and the bank account it
 * reached, each with the payout's own reference. The name on it is only what the screens show: "CCAvenue", "ccavenue"
 * and "CC Avenue" are one gateway, and a row given another name is still the same row.
 */

/** A name as its letters and digits only, in small letters. */
const plain = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The gateway a name means, however it is written ("CC Avenue", "PayPal (USD)"); null for any other provider. */
export function gatewayNamed(name: string): PaymentGatewayId | null {
	const letters = plain(name);
	return (Object.keys(GATEWAY_CLEARING) as PaymentGatewayId[]).find((id) => letters.includes(id)) ?? null;
}

/** Whose payout it is: the gateway, the provider's row, and the name to keep on the payout. */
export interface PayoutPayer {
	gateway: PaymentGatewayId | null;
	/** The provider's row in Settings › Payment methods; null for a provider that has none. */
	methodRowId: string | null;
	name: string;
}

type Row = Pick<PaymentMethodNode, 'id' | 'parentId' | 'name' | 'gateway'>;

/**
 * Who a payout file is from. The row picked says it; without one, a gateway file's typed name does, by the gateway it
 * means or by the name its row was given. The payout then carries the row's own name of that day, kept as issued; a
 * provider that has no row keeps the name typed.
 */
export function payoutPayer(
	write: Pick<SettlementImportWrite, 'kind' | 'provider' | 'methodRowId'>,
	rows: readonly Row[],
): PayoutPayer {
	const typed = write.provider.trim();
	const picked = rows.find((row) => row.id === write.methodRowId);
	if (write.kind !== 'gateway')
		return { gateway: null, methodRowId: write.methodRowId ?? null, name: picked ? pathOf(rows, picked) : typed };
	const named = picked ?? rows.find((row) => row.gateway && plain(row.name.en) === plain(typed));
	const gateway = named?.gateway ?? (picked ? null : gatewayNamed(typed));
	const row = named ?? (gateway ? rows.find((candidate) => candidate.gateway === gateway) : undefined);
	return { gateway, methodRowId: row?.id ?? null, name: row ? pathOf(rows, row) : typed };
}

/** A row's name below its method ("Pine Labs", "Pine Labs › Plutus 2"). */
function pathOf(rows: readonly Row[], row: Row): string {
	const chain = chainOf(rows, row.id);
	return (chain.length > 1 ? chain.slice(0, -1) : chain)
		.reverse()
		.map((level) => level.name.en)
		.join(' › ');
}

/**
 * What a payout holds while it stands, each kept by one payout only (`once-per.ts`): its reference at the bank account
 * it reached, and its reference from its gateway or its provider's row. The first stops the same transfer booked again
 * under another provider; the second, the same payout booked again into another bank account.
 */
export function payoutHolds(
	payout: Pick<Settlement, 'kind' | 'bankAccountId' | 'payoutReference' | 'gateway' | 'methodRowId'>,
): string[] {
	const reference = payout.payoutReference.replace(/\s+/g, '').toUpperCase();
	const payer = payout.gateway
		? `gateway:${payout.gateway}`
		: payout.methodRowId
			? `row:${payout.methodRowId}`
			: null;
	return [
		`${payout.kind}|bank:${payout.bankAccountId}|${reference}`,
		...(payer ? [`${payout.kind}|${payer}|${reference}`] : []),
	];
}

/** Whether a payout in the books is one of this provider's: its row or a row inside it. An undone one is nobody's. */
export function payoutOfProvider(
	payout: Pick<Settlement, 'gateway' | 'methodRowId' | 'undone'>,
	rows: readonly Pick<PaymentMethodNode, 'id' | 'parentId'>[],
	row: Pick<PaymentMethodNode, 'id' | 'gateway'>,
): boolean {
	if (payout.undone) return false;
	if (row.gateway) return payout.gateway === row.gateway;
	return !!payout.methodRowId && chainOf(rows, payout.methodRowId).some((level) => level.id === row.id);
}
