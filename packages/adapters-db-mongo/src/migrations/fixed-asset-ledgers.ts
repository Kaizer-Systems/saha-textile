import {
	ACCUMULATED_DEPRECIATION,
	FIXED_ASSET_LEDGERS,
	FIXED_ASSETS_GROUP,
	rolesOf,
	withRole,
} from '@saha-textile/core-domain';

import { AccountGroupModel, FixedAssetModel, LedgerModel } from '../models/index';

const named = (rows: readonly { tag?: unknown; name?: unknown }[]) =>
	rows.map((row) => `${String(row.tag)} ${String(row.name)}`).join('; ');

/**
 * Migration 0088 (audit NA-04, A-18, NB-10).
 *
 * Fixed assets' ledgers were made and found by their names, so renaming one made the next depreciation run open a
 * second. They are found by a role now (core `FIXED_ASSET_LEDGERS`, `ACCUMULATED_DEPRECIATION`): each ledger of that
 * name under Fixed assets gains its role, beside any it plays. Where two active ledgers have the name, neither is
 * guessed at: they are named for the accountant, and the first goes on being read by its name.
 *
 * It then lists, changing nothing, what a person answers on the asset's page: the assets marked disposed while a
 * disposal posted nothing, and the written-down-value assets with no residual value, which hold the month's run.
 *
 * Safe to run twice: a role some ledger plays is left alone, and each role is written only on a ledger still without
 * it. No voucher, amount or asset changes.
 */
export async function giveFixedAssetLedgersTheirRoles(): Promise<string> {
	const said: string[] = [];
	const group = await AccountGroupModel.findOne({ systemKey: FIXED_ASSETS_GROUP }).lean().exec();
	if (!group) said.push('no chart yet, so no fixed asset ledgers to give roles to');
	else {
		let given = 0;
		const twice: string[] = [];
		for (const { role, name } of [...Object.values(FIXED_ASSET_LEDGERS), ACCUMULATED_DEPRECIATION]) {
			if (await LedgerModel.exists({ roles: role }).exec()) continue;
			const rows = await LedgerModel.find({ groupId: group._id, name, active: { $ne: false } })
				.lean<{ _id: string; systemKey?: string | null; roles?: string[] }[]>()
				.exec();
			if (rows.length > 1) twice.push(name);
			const [only] = rows;
			if (!only || rows.length > 1) continue;
			const holder = { systemKey: only.systemKey ?? null, roles: only.roles ?? [] };
			const result = await LedgerModel.updateOne(
				{ _id: only._id, roles: { $ne: role } },
				{ $set: { roles: withRole(holder, role) } },
			).exec();
			given += rolesOf(holder).includes(role) ? 0 : result.modifiedCount;
		}
		said.push(`gave ${given} fixed asset ledger${given === 1 ? '' : 's'} a role`);
		if (twice.length)
			said.push(
				`two ledgers under Fixed assets have the same name, to be merged by a journal: ${twice.join(', ')}`,
			);
	}
	const unposted = await FixedAssetModel.find({ status: 'disposed', disposal: null })
		.sort({ tag: 1 })
		.lean<{ tag?: string; name?: string }[]>()
		.exec();
	if (unposted.length)
		said.push(
			`${unposted.length} disposed asset${unposted.length === 1 ? ' has' : 's have'} no entry in the books, to be posted or named on the asset's page: ${named(unposted)}`,
		);
	const noResidual = await FixedAssetModel.find({ status: 'active', method: 'wdv', residualINR: { $lte: 0 } })
		.sort({ tag: 1 })
		.lean<{ tag?: string; name?: string }[]>()
		.exec();
	if (noResidual.length)
		said.push(
			`${noResidual.length} written-down-value asset${noResidual.length === 1 ? ' has' : 's have'} no residual value, to be given one or moved to straight line: ${named(noResidual)}`,
		);
	return said.join('; ');
}
