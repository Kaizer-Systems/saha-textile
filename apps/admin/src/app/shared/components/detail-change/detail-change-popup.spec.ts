import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { dayLimits, pickDay, refusedDay } from '@core/date-rules/day-limits.testing';
import { DetailChangesGateway } from '@core/details/detail-changes.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { DetailChangePopup } from './detail-change-popup';

import type { DetailQuestion } from './detail-question';
import type { DetailChange, DetailChangeView, DetailOpenWork, DetailPaper } from '@saha-textile/contracts';

/**
 * The one window of a changed name, GSTIN or address ("When a detail changes", approved 31 Dec 2026): the two kinds of
 * change, what happens to which papers, the open work with its ticks, "See the papers", and who may save what.
 */
const TODAY = '2027-01-02';
const WORDS = shippedWords(
	'en',
	/^(chg_|docf_doc_|inbox_draft_label$|date_refused_|date_instead_|date_field_company_details|date_what_|date_today_on$|date_administrator$|ord_col_order$)/,
);
const view = (over: Partial<DetailChangeView> = {}): DetailChangeView => ({
	issued: 1284,
	since: 0,
	open: 7,
	work: [],
	sent: [],
	heldSince: null,
	principalPlace: false,
	administrator: true,
	today: TODAY,
	...over,
});
const work = (id: string, over: Partial<DetailOpenWork> = {}): DetailOpenWork => ({
	id,
	kind: 'order',
	number: `ST-${id}`,
	day: '2026-12-30',
	amountINR: 12_500,
	igst: false,
	...over,
});
const paper = (number: string, over: Partial<DetailPaper> = {}): DetailPaper => ({
	key: `taxInvoice:${number}`,
	paper: 'taxInvoice',
	number,
	day: '2026-12-30',
	can: 'stays',
	till: null,
	opens: null,
	...over,
});
const COMPANY: DetailQuestion = {
	subject: { kind: 'company', id: 'company' },
	was: { name: 'K.R. Marketing', tradeName: 'Saha Textile' },
	is: { name: 'K.R. Marketing Private Limited', tradeName: 'Saha Textile' },
};
const about = (kind: DetailQuestion['subject']['kind'], was: DetailQuestion['was'], is: DetailQuestion['is']) => ({
	subject: { kind, id: 'x1' },
	was,
	is,
});
const refused = (code: string, params: Record<string, string> = {}) =>
	new HttpErrorResponse({ status: 400, error: { issues: [{ path: 'change', code, message: code, params }] } });

function mount(
	question: DetailQuestion | null,
	answers: Partial<Record<'view' | 'papers', ReturnType<typeof vi.fn>>> = {},
) {
	TestBed.resetTestingModule();
	const notifier = { showError: vi.fn() };
	const active = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = {
		view: vi.fn(() => of(view())),
		papers: vi.fn(() => of({ items: [] as DetailPaper[], more: false })),
		...answers,
	};
	const days = dayLimits(TODAY, { last: { on: '2028-01-02', why: 'beyond_horizon' } });
	TestBed.configureTestingModule({
		imports: [
			DetailChangePopup,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			days.provider,
			{ provide: DetailChangesGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbActiveModal, useValue: active },
		],
	});
	const fixture = TestBed.createComponent(DetailChangePopup);
	const popup = fixture.componentInstance;
	const save = vi.fn((change: DetailChange): Promise<unknown> => Promise.resolve({ with: change.kind }));
	if (question) popup.start(question, save);
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	const settle = async () => {
		for (let i = 0; i < 6; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			await fixture.whenStable();
			fixture.detectChanges();
		}
	};
	const find = <T extends HTMLElement = HTMLInputElement>(selector: string) => root.querySelector(selector) as T;
	const all = (selector: string) => [...root.querySelectorAll<HTMLInputElement>(selector)];
	const press = async (selector: string) => {
		find(selector).click();
		await settle();
	};
	const choose = async (day: string) => {
		pickDay(find('#chg_on'), day);
		await settle();
	};
	const why = async (reason: string) => {
		const box = find('#chg_reason');
		box.value = reason;
		box.dispatchEvent(new Event('input'));
		await settle();
	};
	const says = () => text(root);
	/** The three rows of "What happens": how many, and what they say. */
	const rows = () =>
		[...(root.querySelector('table')?.querySelectorAll('tbody tr') ?? [])].map((row) =>
			[...row.querySelectorAll('td')].map(text),
		);
	return { fixture, popup, save, gateway, notifier, active, settle, find, all, press, choose, why, says, rows, days };
}
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const answered = (save: ReturnType<typeof vi.fn>) => save.mock.lastCall?.[0] as DetailChange;

async function opened(question: DetailQuestion, answers?: Parameters<typeof mount>[1]) {
	const made = mount(question, answers);
	await made.settle();
	return made;
}

describe('before the papers were read', () => {
	it('says to wait, saves nothing, and speaks of nothing it was not asked about', async () => {
		const empty = mount(null);
		await empty.settle();
		await empty.popup.save();
		expect(empty.gateway.view).not.toHaveBeenCalled();
		expect([empty.says().includes('please_wait'), empty.find('#chg_save').disabled]).toEqual([true, true]);

		const waiting = await opened(COMPANY, { view: vi.fn(() => NEVER) });
		expect([waiting.says().includes('please_wait'), waiting.find('#chg_save').disabled]).toEqual([true, true]);
		// Nobody knows today yet, so a day isn't called past nor later.
		expect([waiting.popup.pastDay(), waiting.popup.laterDay()]).toEqual([false, false]);
	});

	it('offers Try again where they could not be read, and saves nothing until they were', async () => {
		let works = false;
		const made = await opened(COMPANY, {
			view: vi.fn(() => (works ? of(view()) : throwError(() => new Error('offline')))),
		});
		expect([made.find('app-read-failed') !== null, made.find('#chg_save').disabled]).toEqual([true, true]);
		works = true;
		await made.press('app-read-failed button');
		expect([made.find('app-read-failed'), made.find('#chg_save').disabled]).toEqual([null, false]);
	});
});

describe('the company’s name', () => {
	it('changed on a day: today at first, old and new above, and the three rows of what happens', async () => {
		const made = await opened(COMPANY);
		expect(text(made.find('#chg_title'))).toBe("You changed the company's legal name");
		expect(made.says()).toContain('K.R. MarketingK.R. Marketing Private Limited');
		expect([made.find('#chg_day').checked, made.find('#chg_slip').checked]).toEqual([true, false]);
		expect(made.days.asked[0]?.field).toBe('company.detailsFrom');
		expect(made.rows()).toEqual([
			['Already issued', '1,284', 'They stay as they are. See the papers'],
			['Not issued yet', '7', 'They take the new name when they are issued.'],
			['New papers, website, emails', '', 'Always the new name.'],
		]);
		expect(made.says()).toContain('Legal pages name the company');
		expect(made.find<HTMLAnchorElement>('a[rel=noopener]').href).toBe('https://www.gst.gov.in/');
		// Nothing issued is touched from today on: nobody is asked for a reason.
		expect(made.find('#chg_reason')).toBeNull();
		await made.press('#chg_save');
		expect(answered(made.save)).toEqual({
			kind: 'day',
			on: TODAY,
			reason: '',
			take: [],
			leave: [],
			putRight: [],
			sendAgain: [],
		});
		expect(made.active.close).toHaveBeenCalledWith({ saved: { with: 'day' }, change: answered(made.save) });
	});

	it('from a day after today: until then nothing changes, and the papers’ own day decides', async () => {
		const made = await opened(COMPANY);
		await made.choose('2027-04-01');
		expect(made.says()).toContain('Until then nothing changes. The new name takes over by itself on that day.');
		expect(made.rows().slice(1)).toEqual([
			['Not issued yet', '7', 'Issued before 1 Apr 2027: the old name. From then on: the new one.'],
			['New papers, website, emails', '', 'The new name from 1 Apr 2027.'],
		]);
		expect(made.find('#chg_save').disabled).toBe(false);
		// Without a day there is nothing to save.
		await made.choose('');
		expect(made.find('#chg_save').disabled).toBe(true);
	});

	it('from a day some papers already carry the old one on: the amber box, and a reason', async () => {
		const made = await opened(COMPANY, {
			view: vi.fn((_: unknown, { on }: { on?: string }) => of(view({ since: on === TODAY ? 0 : 23 }))),
		});
		await made.choose('2026-12-01');
		expect(text(made.find('.alert-warning'))).toBe(
			'23 papers from 1 Dec 2026 on already carry the old name. They stay as they are.',
		);
		expect(made.gateway.view).toHaveBeenLastCalledWith(COMPANY.subject, {
			on: '2026-12-01',
			stateCode: undefined,
			registered: undefined,
		});
		expect(made.find('#chg_save').disabled).toBe(true);
		await made.why('   ');
		expect(made.find('#chg_save').disabled).toBe(true);
		await made.why(' The certificate came late ');
		await made.press('#chg_save');
		expect(answered(made.save)).toMatchObject({ on: '2026-12-01', reason: 'The certificate came late' });
		// Back to today: nothing is touched any more, and no reason is sent.
		await made.choose(TODAY);
		expect([made.find('.alert-warning'), made.find('#chg_reason')]).toEqual([null, null]);
		await made.press('#chg_save');
		expect(answered(made.save)).toMatchObject({ on: TODAY, reason: '' });
	});

	it('speaks of one paper as one', async () => {
		const made = await opened(COMPANY, { view: vi.fn(() => of(view({ since: 1 }))) });
		await made.choose('2026-12-31');
		expect(text(made.find('.alert-warning'))).toBe(
			'1 paper from 31 Dec 2026 on already carries the old text. It stays as it is.',
		);
	});

	it('leaves what issued papers carry to an Administrator', async () => {
		const made = await opened(COMPANY, { view: vi.fn(() => of(view({ administrator: false }))) });
		expect(made.find('#chg_save').disabled).toBe(false);
		await made.press('#chg_slip');
		expect([made.find('#chg_save'), made.find('#chg_reason')]).toEqual([null, null]);
		expect(text(made.find('#chg_only_admin'))).toBe('Only an Administrator can save this change.');
		await made.popup.save();
		expect(made.save).not.toHaveBeenCalled();
	});

	it('typed wrong: the right one everywhere but on issued papers, and nothing for the GST portal', async () => {
		const made = await opened(COMPANY, { view: vi.fn(() => of(view())) });
		await made.press('#chg_slip');
		expect(made.find('#chg_on')).toBeNull();
		expect(made.rows().slice(1)).toEqual([
			['Not issued yet', '7', 'They take the right name.'],
			['New papers, website, emails', '', 'The right name.'],
		]);
		expect([made.find('a[rel=noopener]'), made.says().includes('Legal pages')]).toEqual([null, true]);
		await made.why('Two letters were swapped');
		await made.press('#chg_save');
		expect(answered(made.save)).toMatchObject({ kind: 'slip', on: null, reason: 'Two letters were swapped' });
		// And back again: the day is still there, its box once more.
		await made.press('#chg_day');
		expect([made.find('#chg_on') !== null, made.find('#chg_save').disabled]).toEqual([true, false]);
	});

	it('asks no reason for a typing mistake no paper carries yet', async () => {
		const made = await opened(COMPANY, { view: vi.fn(() => of(view({ issued: 0, administrator: false }))) });
		await made.press('#chg_slip');
		expect([made.find('#chg_see'), made.find('#chg_reason'), made.find('#chg_save').disabled]).toEqual([
			null,
			null,
			false,
		]);
	});

	it('is not saved without a day', async () => {
		const made = await opened(COMPANY);
		made.popup.on.set('');
		made.fixture.detectChanges();
		expect(made.popup.ready()).toBe(false);
	});

	it('sends nobody to the legal pages for a new PAN', async () => {
		const made = await opened(about('company', { pan: 'AAAPK1234C' }, { pan: 'AAACK1234C' }));
		expect(text(made.find('#chg_title'))).toBe("You changed the company's PAN");
		expect(made.says()).not.toContain('Legal pages');
	});
});

describe('"See the papers"', () => {
	const PAPERS = [
		paper('412', { can: 'cancel', till: '2027-01-01T08:50:00.000Z', opens: { page: 'taxInvoice', id: 'i1' } }),
		paper('31', {
			key: 'deliveryChallan:31',
			paper: 'deliveryChallan',
			can: 'put_right',
			opens: { page: 'order', id: 'o1' },
		}),
		paper('32', { key: 'deliveryChallan:32', paper: 'deliveryChallan', can: 'put_right' }),
		paper('1', { key: null }),
	];

	it('with a typing mistake: what can still be done, and the ones nobody has yet ticked', async () => {
		const made = await opened(COMPANY, {
			papers: vi.fn((_: unknown, page: number) =>
				of({ items: page === 1 ? PAPERS : [paper('0')], more: page === 1 }),
			),
		});
		await made.press('#chg_slip');
		expect([made.find('#chg_papers'), made.gateway.papers.mock.calls.length]).toEqual([null, 0]);
		await made.press('#chg_see');
		expect(text(made.find('#chg_see'))).toBe('Hide the papers');
		expect(made.says()).toContain('1,284 papers carry the mistake.');
		const cells = () =>
			made.all('#chg_papers tbody tr').map((row) => [...row.querySelectorAll('td')].slice(1).map(text));
		expect(cells()).toEqual([
			['412', '30 Dec 2026', 'Tax invoice, e-invoice', 'Can still be cancelled', '1 Jan, 2:20 pm'],
			['31', '30 Dec 2026', 'Delivery challan', 'Not handed out yet: takes the right name', ''],
			['32', '30 Dec 2026', 'Delivery challan', 'Not handed out yet: takes the right name', ''],
			['1', '30 Dec 2026', 'Tax invoice', 'Stays as issued', ''],
		]);
		// Each number opens its page in a new tab; one from before records were kept has none.
		expect(made.all('#chg_papers a').map((a) => ['href', 'target'].map((name) => a.getAttribute(name)))).toEqual([
			['/accounts/invoices/i1', '_blank'],
			['/order/details/o1', '_blank'],
		]);
		const ticks = made.all('#chg_papers input');
		expect(ticks.map(({ checked }) => checked)).toEqual([true, true]);
		ticks[0]!.click();
		ticks[1]!.click();
		ticks[1]!.click();
		await made.press('#chg_more');
		expect([cells().length, made.find('#chg_more')]).toEqual([5, null]);
		await made.why('A letter was missing');
		await made.press('#chg_save');
		expect(answered(made.save).putRight).toEqual(['deliveryChallan:32']);

		// A change on a day puts nothing right: the list only shows them.
		await made.press('#chg_day');
		expect([made.all('#chg_papers input').length, cells()[0]]).toEqual([
			0,
			['30 Dec 2026', 'Tax invoice, e-invoice'],
		]);
		await made.press('#chg_save');
		expect(answered(made.save).putRight).toEqual([]);
		await made.press('#chg_see');
		expect([made.find('#chg_papers'), text(made.find('#chg_see'))]).toEqual([null, 'See the papers']);
	});

	it('speaks of one paper as one, and offers Try again when they could not be read', async () => {
		let works = false;
		const made = await opened(COMPANY, {
			view: vi.fn(() => of(view({ issued: 1 }))),
			papers: vi.fn(() => (works ? of({ items: PAPERS, more: false }) : throwError(() => new Error('offline')))),
		});
		await made.press('#chg_slip');
		await made.press('#chg_see');
		expect(made.find('app-read-failed')).not.toBeNull();
		works = true;
		await made.press('app-read-failed button');
		expect(made.says()).toContain('1 paper carries the mistake.');
	});

	it('is read again when one of the ticked ones was handed out meanwhile, with everything typed still there', async () => {
		const made = await opened(COMPANY, { papers: vi.fn(() => of({ items: PAPERS, more: false })) });
		await made.press('#chg_slip');
		await made.press('#chg_see');
		await made.why('A letter was missing');
		made.save.mockRejectedValueOnce(refused('detail_paper_handed_out'));
		const before = made.gateway.papers.mock.calls.length;
		await made.press('#chg_save');
		expect(made.notifier.showError).toHaveBeenCalledWith(
			'One of the ticked papers has been given to somebody meanwhile. Look at the list again and save.',
		);
		expect(made.gateway.papers.mock.calls.length).toBe(before + 1);
		expect([made.active.close.mock.calls.length, made.find('#chg_reason').value]).toEqual([
			0,
			'A letter was missing',
		]);
	});
});

describe('a business', () => {
	const MOVED = {
		...about('business', { address: 'Old Road, Kolkata 700001' }, { address: 'New Road, Guwahati 781001' }),
		stateCode: '18',
		registered: true,
	};
	const WORK = [
		work('1', { igst: true }),
		work('2'),
		work('3', { kind: 'purchaseOrder', number: 'PO/1' }),
		work('4', { kind: 'purchaseReturn', number: null }),
	];

	it('moved on a day: its open orders, none ticked, each with what changes on it', async () => {
		const made = await opened(MOVED, { view: vi.fn(() => of(view({ issued: 0, open: 4, work: WORK }))) });
		expect(made.gateway.view).toHaveBeenLastCalledWith(MOVED.subject, {
			on: TODAY,
			stateCode: '18',
			registered: true,
		});
		expect(text(made.find('label[for=chg_day] b'))).toBe('It moved on a day');
		expect(text(made.find('label[for=chg_on]'))).toBe('Moved on');
		expect(made.rows()[1]).toEqual(['Not issued yet', '4', 'Choose which orders take the new one.']);
		expect(made.all('#chg_work tbody tr').map((row) => [...row.querySelectorAll('td')].slice(1).map(text))).toEqual(
			[
				[
					'ST-1',
					'30 Dec 2026',
					'₹12,500',
					'Address on the invoice Tax becomes IGST; what the customer pays stays the same',
				],
				['ST-2', '30 Dec 2026', '₹12,500', 'Address on the invoice'],
				['PO/1', '30 Dec 2026', '₹12,500', 'Purchase order, not sent'],
				['Draft', '30 Dec 2026', '₹12,500', 'Purchase return note'],
			],
		);
		expect(made.says()).toContain('Messages about these orders go to the new email and phone in any case.');
		const [every, ...one] = made.all('#chg_work input');
		expect(one.map(({ checked }) => checked)).toEqual([false, false, false, false]);
		one[0]!.click();
		await made.settle();
		expect([every!.checked, every!.indeterminate]).toEqual([false, true]);
		one[2]!.click();
		one[2]!.click();
		await made.press('#chg_save');
		// What was shown and left without a tick goes out as it was: a draft of ours says so, an order keeps its own.
		expect(answered(made.save)).toMatchObject({ take: ['1'], leave: ['3', '4'] });
		every!.click();
		await made.settle();
		expect([every!.checked, every!.indeterminate]).toEqual([true, false]);
		await made.press('#chg_save');
		expect(answered(made.save)).toMatchObject({ take: ['1', '2', '3', '4'], leave: [] });
		every!.click();
		await made.press('#chg_save');
		expect(answered(made.save)).toMatchObject({ take: [], leave: ['3', '4'] });
	});

	it('typed wrong: all of it is ticked at first', async () => {
		const made = await opened(about('business', { name: 'A', gstin: '1' }, { name: 'B', gstin: '2' }), {
			view: vi.fn(() => of(view({ issued: 0, work: WORK }))),
		});
		expect(made.rows()[1]?.[2]).toBe('Choose which orders take the new ones.');
		await made.press('#chg_slip');
		expect(made.all('#chg_work input').every(({ checked }) => checked)).toBe(true);
		await made.press('#chg_save');
		expect(answered(made.save).take).toEqual(['1', '2', '3', '4']);
	});

	it('says nothing of work it has none of', async () => {
		const made = await opened(about('business', { name: 'A' }, { name: 'B' }), {
			view: vi.fn(() => of(view({ open: 0 }))),
		});
		expect([made.rows()[1], made.find('#chg_work')]).toEqual([['Not issued yet', '0', ''], null]);
		expect(made.rows()[2]?.[0]).toBe('New papers');
	});
});

describe('a supplier', () => {
	const GSTIN = about('supplier', { gstin: '1' }, { gstin: '2' });

	it('has its orders not sent yet, and those it already has, which may go out again', async () => {
		const made = await opened(GSTIN, {
			view: vi.fn(() =>
				of(
					view({
						issued: 0,
						work: [work('3', { kind: 'purchaseOrder', number: 'PO/3' }), work('4', { number: 'ST-4' })],
						sent: [work('5', { number: 'PO/5' }), work('6', { number: 'PO/6' })],
					}),
				),
			),
		});
		expect(made.rows()[1]?.[2]).toBe('Choose which papers take the new one.');
		expect(made.all('#chg_work tbody tr').map((row) => text(row.querySelector('td:last-child')))).toEqual([
			'Purchase order, not sent',
			'Order',
		]);
		expect(text(made.find('label[for=chg_again_5]'))).toBe(
			'PO/5 · 30 Dec 2026 The supplier has the older paper: send it again?',
		);
		await made.press('#chg_again_5');
		await made.press('#chg_again_6');
		await made.press('#chg_again_5');
		await made.press('#chg_slip');
		expect(made.rows()[1]?.[2]).toBe('Choose which ones take the right GSTIN.');
		await made.press('#chg_save');
		expect(answered(made.save)).toMatchObject({ take: ['3', '4'], leave: [], sendAgain: ['6'] });
	});
});

describe('the other records', () => {
	it('a location that is the principal place asks for the day on its GST certificate, and its GST portal', async () => {
		const made = await opened(
			about('location', { address: 'A', registration: '19ABC' }, { address: 'B', registration: '19ABC' }),
			{ view: vi.fn(() => of(view({ principalPlace: true }))) },
		);
		expect(made.says()).toContain('Use the day on the amended GST certificate.');
		expect(made.find('a[rel=noopener]')).not.toBeNull();
		expect(made.days.asked[0]?.field).toBe('location.detailsFrom');
		// That line stands alone under the day, also for a day to come.
		made.popup.on.set('2027-04-01');
		made.fixture.detectChanges();
		expect(made.says()).toContain('Use the day on the amended GST certificate.');
		expect(made.says()).not.toContain('Until then nothing changes');

		// Its name alone is no matter of its certificate; a place without a registration has none to report.
		const named = await opened(
			about('location', { name: 'A', registration: '19ABC' }, { name: 'B', registration: '19ABC' }),
			{
				view: vi.fn(() => of(view({ principalPlace: true }))),
			},
		);
		expect([named.says().includes('amended GST'), named.find('a[rel=noopener]')]).toEqual([false, null]);
		const plain = await opened(about('location', { address: 'A' }, { address: 'B' }));
		expect([plain.says().includes('amended GST'), plain.find('a[rel=noopener]')]).toEqual([false, null]);
	});

	it('a registration reports to the GST portal and names no legal page', async () => {
		const made = await opened(about('registration', { tradeName: 'A' }, { tradeName: 'B' }));
		expect([made.find('a[rel=noopener]') !== null, made.says().includes('Legal pages')]).toEqual([true, false]);
		expect(text(made.find('#chg_title'))).toBe("You changed the GST registration's trade name");
	});

	it('an employee’s name: the payslips, and who else has to be told', async () => {
		const made = await opened(about('employee', { name: 'A' }, { name: 'B' }));
		expect(made.rows()[2]).toEqual(['New payslips and letters', '', 'Always the new name.']);
		for (const reminder of ['PF: the name', 'ESI: the name', 'PAN: the name', 'Bank: the name'])
			expect(made.says()).toContain(reminder);
	});
});

describe('an answer the API refuses', () => {
	it('is said in the window, which stays open and reads the papers again', async () => {
		const made = await opened(COMPANY);
		const reads = () => made.gateway.view.mock.calls.length;
		const before = reads();
		made.save.mockRejectedValueOnce(refused('detail_day_before_last', { since: '2026-12-15' }));
		await made.press('#chg_save');
		expect(made.notifier.showError).toHaveBeenLastCalledWith(
			'The present one holds from 15 Dec 2026. Choose a later day.',
		);
		expect([reads(), made.active.close.mock.calls.length]).toEqual([before + 1, 0]);
		made.save.mockRejectedValueOnce(refusedDay('company.detailsFrom', '2026-03-31', 'before_books'));
		await made.press('#chg_save');
		expect(made.notifier.showError.mock.lastCall?.[0]).toContain('31 Mar 2026');
		expect(made.active.close).not.toHaveBeenCalled();
	});

	it('goes back to the form when it is about anything else', async () => {
		const made = await opened(COMPANY);
		const error = refused('company_profile_changed');
		made.save.mockRejectedValueOnce(error);
		await made.press('#chg_save');
		expect(made.active.close).toHaveBeenCalledWith({ error });
		expect(made.notifier.showError).not.toHaveBeenCalled();
	});

	it('can’t be sent twice, nor changed or left, while it is being saved', async () => {
		const made = await opened(COMPANY);
		let done: (saved: unknown) => void = () => undefined;
		made.save.mockReturnValueOnce(new Promise((resolve) => (done = resolve)));
		await made.press('#chg_save');
		await made.popup.save();
		expect(made.save).toHaveBeenCalledTimes(1);
		expect(
			['#chg_save', '#chg_cancel', '.btn-close', '#chg_day', '#chg_slip'].map(
				(selector) => made.find(selector).disabled,
			),
		).toEqual([true, true, true, true, true]);
		done('saved');
		await made.settle();
		expect([made.active.close.mock.calls.length, made.popup.busy()]).toEqual([1, false]);
	});
});

it('is left by Cancel and by its cross', async () => {
	const made = await opened(COMPANY);
	await made.press('#chg_cancel');
	await made.press('.btn-close');
	expect(made.active.dismiss).toHaveBeenCalledTimes(2);
});
