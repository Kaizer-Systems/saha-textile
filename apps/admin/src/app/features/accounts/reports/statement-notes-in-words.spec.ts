import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';

import { StatementPage } from './statement-page';

import type { FinancialStatement, StatementNote, StatementNoteText } from '@saha-textile/contracts';

/** A-27, C-19: what a year's close settled by a person's word is printed under the statement, with the reason given. */

const WORDS = {
	stmt_say_stockNotCounted: 'Stock at {{place}} was not physically counted at the year end. Reason: {{reason}}',
	stmt_say_stockCountedAfter:
		'Stock at {{place}} was counted on {{day}} ({{number}}), {{days}} days after the year end. Reason: {{reason}}',
	stmt_say_payrollOutside: 'Payroll for {{months}} was paid outside the app. Reason: {{reason}}',
};

function page(): StatementPage {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			StatementPage,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient()),
			provideRouter([]),
			provideHttpClient(),
			provideHttpClientTesting(),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ kind: 'balanceSheet' })) } },
			{ provide: LocationsGateway, useValue: { list: () => of([]) } },
			{ provide: ReportsGateway, useValue: { statement: () => of(null) } },
		],
	});
	TestBed.overrideComponent(StatementPage, { set: { template: '' } });
	const fixture = TestBed.createComponent(StatementPage);
	fixture.detectChanges();
	return fixture.componentInstance;
}

const note = (number: number, texts: StatementNoteText[] | undefined): StatementNote =>
	({ number, key: `n${number}`, title: 't', kind: 'ledgers', rows: [], paise: 0, openingOn: null, texts }) as never;

describe('a statement’s notes in words', () => {
	it('are the notes that carry sentences', () => {
		const said: StatementNoteText = { words: 'payrollOutside', place: null, count: null, months: [], reason: 'r' };
		const statement = {
			notes: [note(1, undefined), note(2, []), note(3, [said])],
		} as unknown as FinancialStatement;
		expect(
			page()
				.notesInWords(statement)
				.map((n) => n.number),
		).toEqual([3]);
	});

	it('name the warehouse never counted, the count accepted days away, and the months paid outside', () => {
		const statement = page();
		expect(
			statement.noteSentence({
				words: 'stockNotCounted',
				place: 'Barasat warehouse',
				count: null,
				months: [],
				reason: 'Flooded roads',
			}),
		).toBe('Stock at Barasat warehouse was not physically counted at the year end. Reason: Flooded roads');
		expect(
			statement.noteSentence({
				words: 'stockCountedAfter',
				place: 'Barasat warehouse',
				count: { number: 'SC-7', on: '2026-04-12', days: 12 },
				months: [],
				reason: 'Staff were away',
			}),
		).toBe(
			'Stock at Barasat warehouse was counted on 12 Apr 2026 (SC-7), 12 days after the year end. Reason: Staff were away',
		);
		expect(
			statement.noteSentence({
				words: 'payrollOutside',
				place: null,
				count: null,
				months: ['2025-04', '2025-05'],
				reason: 'Before the app',
			}),
		).toBe('Payroll for April 2025, May 2025 was paid outside the app. Reason: Before the app');
	});
});
