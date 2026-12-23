import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { DocumentFormatService } from '@data-access/services/document-format.service';
import { NotificationService } from '@data-access/services/notification.service';

import { DocumentFormatsSettings } from './document-formats';
import { MakeLayoutPopup } from './make-layout-popup';

import type { DocumentFormat } from '@saha-textile/contracts';

/**
 * Settings › Document formats for the statements (locations brief §9): the "Accounts statements" group, a format's PDF
 * or Excel output, a workbook saved by the eye and the download alike, and Make new layout asking PDF or Excel.
 */

vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: () => ({ data: () => ({ groups: [] }), isPending: () => false }),
}));

const format = (id: string, extra: Partial<DocumentFormat> = {}): DocumentFormat =>
	({
		id,
		doc: 'profitAndLoss',
		name: id,
		about: '',
		paper: 'a4',
		blocks: [],
		active: false,
		seeded: false,
		version: 1,
		updatedAt: null,
		updatedBy: null,
		...extra,
	}) as DocumentFormat;

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;

let answer: unknown = null;
function setUp() {
	const service = {
		pdf: vi.fn(() => of(new Blob(['file']))),
		create: vi.fn((_body: unknown) => of(format('made'))),
	};
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: DocumentFormatService, useValue: service },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn(async () => undefined) } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn(() => ({ result: Promise.resolve(answer) })) } },
			{ provide: NgbActiveModal, useValue: { close: vi.fn() } },
			{ provide: Router, useValue: router },
			{ provide: TranslocoService, useValue: { translate: t } },
			{ provide: AuthStore, useValue: { permissions: () => ['setting.edit'] } },
		],
	});
	TestBed.overrideComponent(DocumentFormatsSettings, { set: { imports: [], template: '' } });
	return { service, router, page: TestBed.createComponent(DocumentFormatsSettings).componentInstance };
}

const urls = URL as unknown as Record<string, unknown>;
beforeEach(() => {
	vi.useFakeTimers();
	answer = null;
	urls['createObjectURL'] = vi.fn(() => 'blob:1');
	urls['revokeObjectURL'] = vi.fn();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	delete urls['createObjectURL'];
	delete urls['revokeObjectURL'];
});

describe('the statements on Settings › Document formats (§9)', () => {
	it('groups the three statements and counts the formats of the same output', () => {
		const { page } = setUp();
		expect(['profitAndLoss', 'balanceSheet', 'plByLocation'].map((doc) => page.isStatement(doc as never))).toEqual([
			true,
			true,
			true,
		]);
		expect(page.isStatement('taxInvoice')).toBe(false);
		const formats = [
			format('a'),
			format('b', { output: 'pdf' }),
			format('c', { output: 'xlsx' }),
			format('d', { output: 'xlsx' }),
			format('e', { output: 'xlsx' }),
		];
		expect(page.sameOutput(formats, format('x'))).toBe(2);
		expect(page.sameOutput(formats, format('y', { output: 'xlsx' }))).toBe(3);
	});

	it('saves a workbook from the eye and the download, and a PDF format’s download as a PDF', async () => {
		const { page, service } = setUp();
		const names: string[] = [];
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
			this: HTMLAnchorElement,
		) {
			names.push(this.download);
		});
		const open = vi.spyOn(window, 'open').mockReturnValue(null);
		const workbook = format('P&L workbook', { output: 'xlsx' });
		await page.pdf(workbook, false);
		await page.pdf(workbook, true);
		await page.pdf(format('P&L', { output: 'pdf' }), true);
		expect(service.pdf).toHaveBeenCalledTimes(3);
		expect(click).toHaveBeenCalledTimes(3);
		expect(open).not.toHaveBeenCalled();
		expect(names).toEqual([
			'P&L workbook - docf_doc_profitAndLoss.xlsx',
			'P&L workbook - docf_doc_profitAndLoss.xlsx',
			'P&L - docf_doc_profitAndLoss.pdf',
		]);
	});

	it('makes a new layout as the output chosen, a PDF when none was', async () => {
		const { page, service, router } = setUp();
		answer = { doc: 'balanceSheet', from: 'ours', name: 'BS workbook', output: 'xlsx' };
		await page.makeNew();
		expect(service.create).toHaveBeenLastCalledWith({
			doc: 'balanceSheet',
			from: 'ours',
			name: 'BS workbook',
			output: 'xlsx',
		});
		answer = { doc: 'taxInvoice', from: 'blank', name: 'Mine' };
		await page.makeNew();
		expect(service.create).toHaveBeenLastCalledWith({
			doc: 'taxInvoice',
			from: 'blank',
			name: 'Mine',
			output: 'pdf',
		});
		expect(router.navigate).toHaveBeenCalledWith(['/setting/document-formats', 'made']);
	});
});

describe('Make new layout for a statement (§9)', () => {
	it('asks PDF or Excel only for a statement, and offers the statements’ group', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: TranslocoService, useValue: { translate: t } },
				{ provide: NgbActiveModal, useValue: { close: vi.fn() } },
			],
		});
		TestBed.overrideComponent(MakeLayoutPopup, { set: { imports: [], template: '' } });
		const popup = TestBed.createComponent(MakeLayoutPopup).componentInstance;
		expect(popup.statement()).toBe(false);
		expect(popup.output()).toBe('pdf');
		expect(popup.outputs).toEqual(['pdf', 'xlsx']);
		expect(popup.columns.flat().find((part) => part.group === 'statements')?.docs).toEqual([
			'profitAndLoss',
			'balanceSheet',
			'plByLocation',
		]);
		popup.doc.set('plByLocation');
		expect(popup.statement()).toBe(true);
		popup.output.set('xlsx');
		expect(popup.output()).toBe('xlsx');
	});
});
