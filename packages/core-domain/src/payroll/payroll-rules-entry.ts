/**
 * The `payroll-rules` subpath: what the admin's payroll screens work out the same way as the run (brief 26): a State's
 * professional tax and its starting sets, and income tax's section 126 groups and rent cities; leave, attendance, pay
 * revisions, payslips worked out from their lines as they are edited (PE2), which staff advances can be undone, and the
 * days a person may have joined, left and been born on.
 */
export * from './pt-starting-sets';
export {
	HEALTH_126_2026,
	RENT_CITIES_2026,
	financialYearMonths,
	financialYearOf,
	healthByGroup,
	type Health126Limits,
	type HealthByGroup,
	type HealthCover,
} from './income-tax';
export { CODE_WAGE_HEADS, type WageHead } from './payroll-rules';
export { CODE_ON_WAGES_FROM } from './bonus';
export * from './leave';
export * from './attendance-days';
export * from './attendance-calendars';
export * from './leave-requests';
export * from './penalty-rules';
export * from './salary-revision';
export { wasGiven } from './staff-advance';
export * from './employee-days';
export * from './payslip-edits';
export { pfCeilingParts, pfMonthOf } from './pf-shares';
export { pfCeilingSince } from './pf-members';
export { birthDateNeeded } from './pension-scheme';
export { ptPersonOf, statePt, stateRulesFor, type StateRules } from './state-rules';
export { rupeesInWords } from '../documents/words';
