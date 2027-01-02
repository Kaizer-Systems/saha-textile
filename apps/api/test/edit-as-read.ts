import type { PayrollRun, PayslipEditsInput } from '@saha-textile/contracts';

import type { PayslipEditsService } from '../src/payroll/payslip-edits';

/** The payslip edits of a page that has just read the run: each names the version the run has now. */
export const editsAsRead = (
	editor: PayslipEditsService,
	runs: { get: (month: string) => Promise<PayrollRun | null> },
) => ({
	edit: async (
		month: string,
		employeeId: string,
		edits: PayslipEditsInput,
		...by: [Parameters<PayslipEditsService['edit']>[3], Date?]
	) => editor.edit(month, employeeId, { ...edits, version: (await runs.get(month))?.version ?? 0 }, ...by),
	keep: editor.keep.bind(editor),
});
