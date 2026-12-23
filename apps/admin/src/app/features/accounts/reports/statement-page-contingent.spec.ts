import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';

import { StatementPage } from './statement-page';

import type { FinancialStatement } from '@saha-textile/contracts';

/** E10 (19 Dec 2026): a balance sheet's note of contingent liabilities sits under no line, below the statement. */
describe('the contingent liabilities note', () => {
	it('is the note under no line', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [StatementPage, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
			providers: [
				provideTanStackQuery(new QueryClient()),
				provideRouter([]),
				provideHttpClient(),
				provideHttpClientTesting(),
				{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ kind: 'balanceSheet' })) } },
				{ provide: LocationsGateway, useValue: { list: vi.fn(() => of([])) } },
				{ provide: ReportsGateway, useValue: { statement: vi.fn(() => of(null)) } },
			],
		});
		TestBed.overrideComponent(StatementPage, { set: { template: '' } });
		const page = TestBed.createComponent(StatementPage).componentInstance;
		const note = (number: number, kind: string) => ({
			number,
			key: `n${number}`,
			title: 't',
			kind,
			rows: [],
			paise: 0,
			openingOn: null,
		});
		const statement = {
			notes: [note(1, 'ledgers'), note(2, 'capital'), note(3, 'contingent')],
		} as unknown as FinancialStatement;
		expect(page.notesUnderNoLine(statement).map((n) => n.number)).toEqual([3]);
	});
});
