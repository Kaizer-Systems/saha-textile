import { signal } from '@angular/core';

/** The company's books year as `/auth/admin/me` sends it: the month it starts and the year it is in today. */
export interface CompanyYear {
	startMonth: number;
	current: { from: string; to: string; label: string };
}

const year = signal<CompanyYear | null>(null);

/**
 * Owner lock (12 Dec 2026, no year written in code): the company's books year, Settings › Company's "Financial year
 * starts", held for every screen's financial-year presets and groups. The session store sets it from `/me` on every
 * sign-in and page load, before the first page is drawn, and clears it on sign-out; the admin keeps no month of its own.
 */
export const companyYear = year.asReadonly();

export function setCompanyYear(next: CompanyYear | null): void {
	year.set(next);
}

/**
 * The month the books year starts. Every page that reads it is drawn only after `/me` has answered, so reading it
 * before then is a mistake, refused loudly rather than answered with a guessed month.
 */
export function yearStartMonth(): number {
	const known = year();
	if (!known) throw new Error('company_year_not_loaded');
	return known.startMonth;
}
