import { ConflictException } from '@nestjs/common';

import type { CodedRefusalIssue } from '../common/coded-refusal';

function refusalOf(error: unknown): CodedRefusalIssue | undefined {
	if (!(error instanceof ConflictException)) return undefined;
	return (error.getResponse() as { issues?: CodedRefusalIssue[] }).issues?.[0];
}

/** The item `OrderStock` had too few free pieces of; null for every other error. Only this means a piece has sold. */
export function shortSku(error: unknown): string | null {
	const issue = refusalOf(error);
	return issue?.code === 'out_of_stock' ? String(issue.params?.['sku']) : null;
}

/** Whether someone saved the order between a step's read of it and its save: the step is undone and may run again. */
export const savedMeanwhile = (error: unknown): boolean => refusalOf(error)?.code === 'stale_revision';

/** Whether the shopper's wallet or gift card balance no longer covers the share this checkout takes from it. */
export function isBalanceShort(error: unknown): boolean {
	const code = refusalOf(error)?.code;
	return code === 'wallet_balance_changed' || code === 'gift_card_balance_changed';
}
