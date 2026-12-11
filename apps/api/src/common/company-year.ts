import { CompanyProfile } from '@saha-textile/contracts';

/**
 * Owner lock (12 Dec 2026, no law value in code): the month the company's books year starts is its own setting,
 * Settings › Company's "Financial year starts"; until the profile is saved, that setting's default, read from the
 * company profile's schema rather than written again here. Statements, Insights and the report builder read it here.
 */
export const yearStartMonthOf = (profile: Pick<CompanyProfile, 'financialYearStartMonth'> | null): number =>
	profile?.financialYearStartMonth ?? CompanyProfile.shape.financialYearStartMonth.parse(undefined);
