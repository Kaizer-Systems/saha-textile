import { SWITCHED_SCHEMES, type CompanyRepository, type SwitchedScheme } from '@saha-textile/core-domain';

/**
 * The payroll schemes switched off in Settings › Features (owner, 2 Dec 2026: payroll follows the switches; nothing
 * of a switched-off scheme is deducted, provided or posted, and a salary's breakup counts none of it). Without the
 * company's switches to read, none is off.
 */
export async function switchedOffSchemes(
	company: Pick<CompanyRepository, 'getFeatures'> | null,
): Promise<Set<SwitchedScheme>> {
	if (!company) return new Set();
	const on = (await company.getFeatures())?.on ?? {};
	return new Set(SWITCHED_SCHEMES.filter((key) => on[key] !== true));
}
