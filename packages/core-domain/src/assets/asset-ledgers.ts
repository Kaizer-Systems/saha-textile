import type { ChartOfAccounts, Ledger } from '@saha-textile/contracts';

import { appropriationLedgerIds } from '../ledger/profit-share';
import { rolesOf } from '../ledger/roles';

/**
 * The ledgers fixed assets post to, each found by the role it plays, never by its name, so a renamed ledger is still
 * the same one. Each is made the first time something posts there (`LedgerService.ensureRoleLedger`), under one id per
 * role, so two first uses at once make one ledger.
 */

/** Each kind of asset's ledger under Fixed assets, by the kind's key. */
export const FIXED_ASSET_LEDGERS: Readonly<Record<string, { role: string; name: string }>> = {
	furniture: { role: 'fixed_asset_furniture', name: 'Furniture and fittings' },
	computers: { role: 'fixed_asset_computers', name: 'Computers' },
	office_equipment: { role: 'fixed_asset_office_equipment', name: 'Office equipment' },
	electrical: { role: 'fixed_asset_electrical', name: 'Electrical fittings' },
	plant: { role: 'fixed_asset_plant', name: 'Plant and machinery' },
	vehicles: { role: 'fixed_asset_vehicles', name: 'Vehicles' },
	buildings: { role: 'fixed_asset_buildings', name: 'Buildings' },
	software: { role: 'fixed_asset_software', name: 'Software' },
};

/** The group asset ledgers sit in, by its system key. */
export const FIXED_ASSETS_GROUP = 'fixed_assets';

/** The depreciation taken on every asset, under Fixed assets. */
export const ACCUMULATED_DEPRECIATION = { role: 'accumulated_depreciation', name: 'Accumulated depreciation' } as const;

/**
 * The ledgers an asset entered by mistake can move to: the ones an expense bill's line is booked to, an expense open to
 * hand postings (never an owners' appropriation) or Prepaid expenses.
 */
export function mistakenAssetLedgers(chart: Pick<ChartOfAccounts, 'groups' | 'ledgers'>): Ledger[] {
	const shared = appropriationLedgerIds(chart);
	return chart.ledgers.filter(
		(ledger) =>
			ledger.active &&
			!shared.has(ledger.id) &&
			((ledger.nature === 'expense' && ledger.handPosting) || rolesOf(ledger).includes('prepaid_expenses')),
	);
}

/** Where an asset's sale lands: what it fetched above or below its book value. */
export const ASSET_SALE_RESULT = {
	role: 'asset_sale_result',
	name: 'Profit or loss on sale of assets',
	groupKey: 'indirect_incomes',
} as const;
