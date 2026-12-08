import { PAYROLL_EXPENSE_ROLES } from '@saha-textile/core-domain';

import { AccountGroupModel, LedgerModel } from '../models/index';

/** The expense ledgers payroll made before 30 Nov 2026, by the names it gave them, and the role each now plays. */
const MADE_BY_PAYROLL: [name: string, role: string][] = [
	['Salaries and wages', PAYROLL_EXPENSE_ROLES.salaries],
	['Employer PF contribution', PAYROLL_EXPENSE_ROLES.employerPf],
	['Employer ESI contribution', PAYROLL_EXPENSE_ROLES.employerEsi],
	['Employer labour welfare fund', PAYROLL_EXPENSE_ROLES.employerLwf],
	['Gratuity', PAYROLL_EXPENSE_ROLES.gratuity],
	['Bonus', PAYROLL_EXPENSE_ROLES.bonus],
	['Staff reimbursements', PAYROLL_EXPENSE_ROLES.reimbursements],
];

/**
 * Migration 0018 (owner, 29 Nov 2026): payroll's expense ledgers made before now play no role, so version 2 of the
 * company statement of profit and loss can't list them under employee benefits and other expenses. Each one, found as
 * payroll made it (its name, straight under Indirect expenses, no system key and no role), gains its role. A role some
 * ledger already plays is left alone, so running it again changes nothing.
 */
export async function givePayrollExpenseRoles(): Promise<string> {
	const group = await AccountGroupModel.findOne({ systemKey: 'indirect_expenses' }).lean().exec();
	if (!group) return 'no chart yet, so no payroll ledgers to give roles to';
	let given = 0;
	for (const [name, role] of MADE_BY_PAYROLL) {
		if (await LedgerModel.exists({ roles: role }).exec()) continue;
		const result = await LedgerModel.updateOne(
			{
				groupId: group._id,
				name,
				systemKey: null,
				$or: [{ roles: { $exists: false } }, { roles: { $size: 0 } }],
			},
			{ $set: { roles: [role] } },
		).exec();
		given += result.modifiedCount;
	}
	return `gave ${given} payroll expense ledger${given === 1 ? '' : 's'} a role`;
}
