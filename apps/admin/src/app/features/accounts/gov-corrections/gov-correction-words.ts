import { istDay } from '@saha-textile/core-domain/purchasing';

import { dateWords } from '@core/i18n/date-language';

import { rupees } from '../ledger-helpers';

import type { GovCorrection, GovCorrectionForm, GovCorrectionStatus, GovCorrectionTax } from '@saha-textile/contracts';

export type Translate = (key: string, params?: Record<string, unknown>) => string;

/** The forms each tax may use: its own filed forms, and the two orders. */
export const FORMS_BY_TAX: Record<GovCorrectionTax, readonly GovCorrectionForm[]> = {
	gst: ['gstr1_amendment', 'drc03', 'assessment_order', 'demand_order'],
	income_tax: ['revised_itr', 'assessment_order', 'demand_order'],
	tds: ['tds_correction', 'assessment_order', 'demand_order'],
};

/** The forms that are orders, with their date and reference. */
export const ORDER_FORMS: readonly GovCorrectionForm[] = ['assessment_order', 'demand_order'];

/** A figure as the tables write it: Indian grouping, two decimals, no ₹; a dash for nothing. */
export function figure(paise: number): string {
	return paise ? rupees(paise).slice(1) : '—';
}

/** "₹1,78,560.00", for sentences. */
export function inr(paise: number): string {
	return rupees(paise);
}

/** A day as the admin writes it ("12 Nov 2026"; Bengali month words in বাংলা). */
export function dayWords(iso: string): string {
	return dateWords(
		new Date(`${istDay(iso)}T00:00:00`).toLocaleDateString('en-GB', {
			day: 'numeric',
			month: 'short',
			year: 'numeric',
		}),
	);
}

/** The period it belongs to ("FY 2023-24", "Q2 2026-27", "Oct 2025"), with the return when there is one. */
export function periodWords(
	correction: Pick<GovCorrection, 'period' | 'returnType'>,
	t: Translate,
	withReturn = true,
): string {
	const { period } = correction;
	const words =
		period.kind === 'year'
			? t('govc_period_year', { year: period.year })
			: period.kind === 'quarter'
				? t('govc_period_quarter', { quarter: period.quarter, year: period.year })
				: dateWords(
						new Date(`${period.month}-01T00:00:00`).toLocaleDateString('en-GB', {
							month: 'short',
							year: 'numeric',
						}),
					);
	return withReturn && correction.returnType ? `${words} · ${correction.returnType}` : words;
}

/** Who found it, as the list's column reads: us, or the department of its tax. */
export function foundByWords(correction: Pick<GovCorrection, 'foundBy' | 'tax'>, t: Translate): string {
	return correction.foundBy === 'us' ? t('govc_found_us') : t(`govc_found_${correction.tax}`);
}

/** The line under its number: an order and its tax ("Assessment order, income tax"), or what was wrong. */
export function subtitleWords(correction: Pick<GovCorrection, 'form' | 'tax' | 'whatWasWrong'>, t: Translate): string {
	return ORDER_FORMS.includes(correction.form)
		? t('govc_subtitle_order', {
				form: t(`govc_form_${correction.form}`),
				tax: t(`govc_tax_word_${correction.tax}`),
			})
		: correction.whatWasWrong;
}

/** Where it stands; a paid correction names its form ("Paid · DRC-03"). */
export function statusWords(correction: Pick<GovCorrection, 'status' | 'form'>, t: Translate): string {
	return correction.status === 'paid'
		? t('govc_status_paid', { form: t(`govc_form_short_${correction.form}`) })
		: t(`govc_status_${correction.status}`);
}

/** The pill's colour: paid and closed are done; the rest wait on someone. */
export function statusTone(status: GovCorrectionStatus): 'success' | 'pending' {
	return status === 'paid' || status === 'closed' ? 'success' : 'pending';
}
