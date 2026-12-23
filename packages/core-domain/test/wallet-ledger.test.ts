import { describe, expect, it } from 'vitest';

import { defaultChart } from '../src/ledger/chart';
import { ROLE_REGISTRY } from '../src/ledger/roles';
import { starterTemplates } from '../src/templates/starter';
import {
	LLP_BALANCE_SHEET,
	NCE_BALANCE_SHEET_FIRM,
	NCE_BALANCE_SHEET_PROPRIETORSHIP,
	SCHEDULE_III_BALANCE_SHEET,
	withWalletLine,
} from '../src/templates/starter-packs';
import { CUSTOMER_WALLET_LEDGER_NAME, CUSTOMER_WALLET_LEDGERS, WALLET_LEDGERS } from '../src/wallet/wallet-rules';

/** The customer wallet's ledger (owner, 29 Nov 2026), as new template versions (placement agreed with the accounts side). */

const templates = starterTemplates('2026-11-29T00:00:00.000Z');
const byCode = (code: string) => templates.find((t) => t.code === code);
const walletSource = { kind: 'ledger', key: 'customer_wallet' };

describe('the customer wallet’s ledger', () => {
	it('comes in the shared chart’s version 6 as a current liability, never posted by hand, and not before', () => {
		const versions = byCode('CH-COMMON')?.versions ?? [];
		const ledgersOf = (n: number) =>
			(versions.find((v) => v.version === n)?.content as { ledgers: { key: string }[] }).ledgers.map(
				(l) => l.key,
			);
		expect(ledgersOf(6)).toContain('customer_wallet');
		expect(ledgersOf(5)).not.toContain('customer_wallet');
		expect(WALLET_LEDGERS[0]).toMatchObject({ groupKey: 'current_liabilities', handPosting: false });
		expect(defaultChart('proprietorship').ledgers.some((l) => l.systemKey === 'customer_wallet')).toBe(false);
	});

	it('is named Customer wallet balances from the shared chart’s version 8; versions 6 and 7 keep the first name', () => {
		const versions = byCode('CH-COMMON')?.versions ?? [];
		const walletOf = (n: number) =>
			(
				versions.find((v) => v.version === n)?.content as { ledgers: { key: string; name: string }[] }
			).ledgers.find((l) => l.key === 'customer_wallet');
		expect(walletOf(6)?.name).toBe('Shop wallet balances');
		expect(walletOf(7)?.name).toBe('Shop wallet balances');
		expect(walletOf(8)).toEqual({ ...WALLET_LEDGERS[0], name: CUSTOMER_WALLET_LEDGER_NAME });
		expect(CUSTOMER_WALLET_LEDGERS).toHaveLength(1);
		const keys = (n: number) =>
			(versions.find((v) => v.version === n)?.content as { ledgers: { key: string }[] }).ledgers.map(
				(l) => l.key,
			);
		expect(keys(8)).toEqual(keys(7));
		expect(versions.find((v) => v.version === 8)?.validFrom).toBe('2026-11-30');
	});

	it('is a role of its own documents, so other refunds never wait for it', () => {
		expect(ROLE_REGISTRY.find((r) => r.key === 'customer_wallet')?.neededBy).toEqual([
			'walletRefund',
			'walletSpend',
		]);
		expect(ROLE_REGISTRY.find((r) => r.key === 'other_income')?.neededBy).toEqual(
			expect.arrayContaining(['courierClaim', 'paypalCancelCharge']),
		);
	});

	it('shows on every balance sheet’s version 2 under other current liabilities; version 1 stays as it was', () => {
		for (const [code, sheet] of [
			['RP-NCE-BS-PROP', NCE_BALANCE_SHEET_PROPRIETORSHIP],
			['RP-NCE-BS-FIRM', NCE_BALANCE_SHEET_FIRM],
			['RP-LLP-BS', LLP_BALANCE_SHEET],
			['RP-SCH3-BS', SCHEDULE_III_BALANCE_SHEET],
		] as const) {
			const versions = byCode(code)?.versions ?? [];
			const line = (n: number) =>
				(versions.find((v) => v.version === n)?.content as typeof sheet).lines.find(
					(l) => l.key === 'other_current_liabilities',
				);
			expect(versions.find((v) => v.version === 1)?.content).toEqual(sheet);
			expect(line(1)?.sources).not.toContainEqual(walletSource);
			expect(line(2)?.sources).toContainEqual(walletSource);
			expect(versions.find((v) => v.version === 2)?.validFrom).toBe('2026-11-29');
		}
		const noLiabilities = { ...NCE_PROFIT_SHAPE };
		expect(withWalletLine(noLiabilities)).toEqual(noLiabilities);
	});
});

const NCE_PROFIT_SHAPE = {
	kind: 'report' as const,
	columns: 'thisAndLast' as const,
	notes: true,
	level: null,
	lines: [{ key: 'income', label: 'Income', parentKey: null, sources: [] }],
};
