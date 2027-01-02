import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { WorklistKind } from '@saha-textile/contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { shortDate, shortDateTime } from '@core/purchasing/purchasing-format';
import { WorklistGateway } from '@core/worklist/worklist.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { rangeWords } from '@features/payroll/attendance-words';
import { ExportMenu } from '@shared/ui/export-menu/export-menu';

import { WORKLIST_AREAS, WORKLIST_NEEDS, WorklistPage } from './worklist-page';

import type { WorklistRow } from '@saha-textile/contracts';

/**
 * The worklist (brief 26 WL1): everything waiting on the signed-in person, filtered by what it needs and where it
 * comes from; ✓ approves at once, ✕ asks for a reason, and Open lands on the item's own page.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const ROWS: WorklistRow[] = [
	{
		id: 'leave_asked:la1',
		kind: 'leave_asked',
		needs: 'approve',
		area: 'payroll',
		params: {
			name: 'Asha Das',
			day: '2026-12-18',
			last: '2026-12-19',
			days: 2,
			from: 'absent',
			to: 'leave',
			leave: 'CL',
		},
		askedBy: 'adm_asha',
		askedByName: 'Asha Das',
		since: '2026-11-25T05:30:00.000Z',
		open: { path: ['/payroll', 'attendance'], query: { month: '2026-11' } },
		answerable: true,
	},
	{
		id: 'payslip_blocking:2026-11/e2',
		kind: 'payslip_blocking',
		needs: 'fix',
		area: 'payroll',
		params: { name: 'Rafiq Ali' },
		askedBy: null,
		since: '2026-11-26T00:30:00.000Z',
		open: { path: ['/payroll', 'runs', '2026-11', 'payslips', 'e2', 'edit'], query: {} },
		answerable: false,
	},
	{
		id: 'stock_approval:sa9',
		kind: 'stock_approval',
		needs: 'check',
		area: 'stock',
		params: { sku: 'ST-BAN-0412' },
		askedBy: 'Mitali Sen',
		since: '2026-11-24T09:00:00.000Z',
		open: { path: ['/stock', 'approvals'], query: {} },
		answerable: true,
	},
];

interface Options {
	rows?: WorklistRow[];
	gateway?: Record<string, unknown>;
	/** The reason typed into ✕'s pop-up, or 'cancel' to close it. */
	reason?: string;
}

async function worklist(options: Options = {}) {
	TestBed.resetTestingModule();
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const asked: unknown[] = [];
	const gateway = {
		rows: vi.fn(() => of(options.rows ?? ROWS)),
		approve: vi.fn(() => of({ done: true })),
		reject: vi.fn(() => of({ done: true })),
		mine: vi.fn(() => of([])),
		...options.gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			WorklistPage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						payroll_problem_leave_not_enough: 'Not enough leave is left.',
						payroll_problem_failed: 'That didn’t go through. Try again.',
						accounts_problem_period_locked: 'That month is locked.',
						cash_problem_cash_move_self_approval: 'Someone else has to approve it.',
						wl_note: 'Done rows leave the list.',
						wl_note_customer_not_warned: 'It stays for {{ days }} days.',
						wl_what_leave_asked: '{{ name }}, {{ leave }} on {{ day }}',
						wl_what_leave_asked_days: '{{ name }} asks for {{ days }} days: {{ day }}',
						wl_what_leave_asked_half: '{{ name }}, half a day of {{ leave }} on {{ day }}',
						wl_what_attendance_change: '{{ name }}, {{ day }}: {{ from }} → {{ to }}',
						wl_what_penalty_correction: '{{ name }}: {{ change }}',
						pnc_change_cancel: 'cancel it',
						wl_what_transfer_request: '{{ from }} to {{ to }}',
						wl_what_expense_claim: '{{ name }} claims {{ amount }}',
						wl_what_pay_by_law: '{{name}}, bill {{number}}: {{amount}} by {{day}}',
						wl_what_pay_by_law_late: '{{name}}, bill {{number}}: {{amount}} was due by {{day}}',
						wl_what_cash_over_limit:
							'{{name}} holds ₹{{held}}, above its ₹{{limit}} cash limit: deposit to bank',
						wl_what_cash_deposit: 'Bank deposit of ₹{{amount}} from {{from}} to {{to}}',
						wl_what_cash_move: 'Cash move of ₹{{amount}} from {{from}} to {{to}}',
						wl_what_cash_receive: '₹{{amount}} on its way from {{from}} to {{to}}: count it and confirm',
						wl_what_money_held:
							'₹{{amount}} held for {{name}} · order {{orderNumber}} · {{pieces}} couldn’t go',
						wl_what_money_held_used:
							'₹{{amount}} still held for {{name}} · order {{orderNumber}} · ₹{{used}} already used on {{usedOn}}',
						wl_what_order_waiting_no_one_place:
							'Order {{orderNumber}} waits for a manager: no one shop has every piece',
						wl_what_order_waiting_every_order:
							'Order {{orderNumber}} waits for a manager: a manager decides every order',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: WorklistGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn(() => {
						let ask: { act: (reason: string) => Promise<unknown> } | undefined;
						// The pop-up hands back what its action returned, or nothing when it is closed.
						const result = (async () => {
							await Promise.resolve();
							if (options.reason === 'cancel') throw new Error('closed');
							return ask?.act(options.reason ?? 'Stock-taking that week');
						})();
						return {
							componentInstance: {
								start: (given: typeof ask) => {
									ask = given;
									asked.push(given);
								},
							},
							result,
						};
					}),
				},
			},
		],
	});
	TestBed.overrideComponent(WorklistPage, {
		remove: { imports: [ExportMenu] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(WorklistPage);
	fixture.detectChanges();
	await settle(fixture);
	const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	return { fixture, page: fixture.componentInstance, gateway, notifier, asked, find, settle: () => settle(fixture) };
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
const id = (rowId: string) => rowId.replace(/[:/]/g, (c) => `\\${c}`);

describe('a small supplier’s bill to pay by its last legal day', () => {
	it('says the day to pay it by, and that the day has gone by', async () => {
		const bill = (late: number): WorklistRow => ({
			id: 'pay_by_law:purchaseEntry:pe_1',
			kind: 'pay_by_law',
			needs: 'fix',
			area: 'purchases',
			params: { name: 'Nadia Weavers', number: 'NW-12', amount: 47_200, day: '2026-11-16', late },
			askedBy: null,
			since: '2026-11-01',
			open: { path: ['/purchase-entries', 'pe_1'], query: {} },
			answerable: false,
		});
		const { page } = await worklist({ rows: [bill(0)] });
		expect(page.what(bill(0))).toBe('Nadia Weavers, bill NW-12: ₹47,200 by 16 Nov 2026');
		expect(page.what(bill(4))).toBe('Nadia Weavers, bill NW-12: ₹47,200 was due by 16 Nov 2026');
	});
});

describe('the note under the list', () => {
	it('says when the row of a customer nobody told goes, while there is one', async () => {
		const note = (rows: WorklistRow[]) => worklist({ rows }).then(({ find }) => text(find('small.mt-2')));
		const untold: WorklistRow = {
			id: 'customer_not_warned:contact_change:1',
			kind: 'customer_not_warned',
			needs: 'check',
			area: 'access',
			params: { name: 'Maya Sen', what: 'phone', days: 14 },
			askedBy: null,
			since: '2026-11-25T05:30:00.000Z',
			open: { path: ['/customer/edit', 'cus_1'], query: {} },
			answerable: false,
		};
		expect(await note(ROWS)).toBe('Done rows leave the list.');
		expect(await note([untold])).toBe('Done rows leave the list. It stays for 14 days.');
	});
});

describe('the worklist (WL1)', () => {
	it('lists everything waiting, each with what it needs, where it is from, what it says, who asked and since when', async () => {
		const { find } = await worklist();
		expect([[...WORKLIST_NEEDS], [...WORKLIST_AREAS]]).toEqual([
			['approve', 'fix', 'check'],
			['attendance', 'payroll', 'stock', 'orders', 'purchases', 'accounts', 'content', 'access', 'setup'],
		]);
		expect(text(find('small.text-muted'))).toBe('wl_sub');
		const rows = [...(find('tbody')?.querySelectorAll('tr') ?? [])] as HTMLElement[];
		expect(rows.map((tr) => [...tr.querySelectorAll('td')].slice(0, 5).map((td) => text(td)))).toEqual([
			[
				'wl_needs_approve',
				'wl_area_payroll',
				'Asha Das asks for 2 days: 18–19 Dec 2026',
				'Asha Das',
				shortDateTime(ROWS[0]?.since),
			],
			['wl_needs_fix', 'wl_area_payroll', 'wl_what_payslip_blocking', 'wl_system', shortDateTime(ROWS[1]?.since)],
			['wl_needs_check', 'wl_area_stock', 'wl_what_stock_approval', 'Mitali Sen', shortDateTime(ROWS[2]?.since)],
		]);
		// "Needs" as a readable pill.
		expect(rows.map((tr) => [...(tr.querySelector('.badge')?.classList ?? [])].sort().join(' '))).toEqual([
			'badge badge-theme px-2 py-1 rounded-pill',
			'badge bg-danger px-2 py-1 rounded-pill',
			'badge bg-warning px-2 py-1 rounded-pill text-dark',
		]);
		// Payfix (REQUEST-24): ✓, ✕ and Open as three icons in one row, each named on hover.
		const open = find<HTMLAnchorElement>(`#wl_open_${id('leave_asked:la1')}`) as HTMLAnchorElement;
		expect([open.getAttribute('href'), text(open), open.title]).toEqual([
			'/payroll/attendance?month=2026-11',
			'',
			'wl_open',
		]);
		expect(open.closest('ul')?.querySelectorAll('li i')).toHaveLength(3);
		// ✓ and ✕ only on a yes-or-no item.
		expect(find(`#wl_yes_${id('payslip_blocking:2026-11/e2')}`)).toBeNull();
		expect(find<HTMLButtonElement>(`#wl_no_${id('stock_approval:sa9')}`)?.title).toBe('wl_reject');
		expect(find<HTMLButtonElement>(`#wl_yes_${id('stock_approval:sa9')}`)?.title).toBe('wl_approve');
	});

	it('reads a row that began on a day alone (a setup step to finish) as the day, with no made-up time', async () => {
		const { page } = await worklist();
		expect(page.when('2026-11-29')).toBe(shortDate('2026-11-29'));
		expect(page.when('2026-11-29T05:00:00.000Z')).toBe(shortDateTime('2026-11-29T05:00:00.000Z'));
	});

	it('shows a tab per area with its count, All clearing the tab, and still narrows by what an item needs', async () => {
		const { page, find, settle } = await worklist();
		const tab = (a: string) => find<HTMLButtonElement>(`#wl_area_${a}`) as HTMLButtonElement;
		expect(['all', ...WORKLIST_AREAS].map((a) => text(tab(a)?.querySelector('b')))).toEqual([
			'3',
			'0',
			'2',
			'1',
			'0',
			'0',
			'0',
			'0',
			'0',
			'0',
		]);
		// Brief 26 B7: a setup row names its own missing step.
		expect(
			page.what({
				id: 'setup:location_no_bank:loc_lake',
				kind: 'setup',
				needs: 'fix',
				area: 'setup',
				params: { check: 'location_no_bank', name: 'Lake Mall' },
				askedBy: null,
				since: '2026-11-28',
				open: { path: ['/setting/locations', 'loc_lake'], query: {} },
				answerable: false,
			}),
		).toBe('wl_setup_location_no_bank');
		expect([page.countIn(''), page.countIn('payroll'), tab('all').classList.contains('btn-theme')]).toEqual([
			3,
			2,
			true,
		]);
		tab('stock').click();
		await settle();
		expect([page.rows().map((r) => r.id), tab('stock').classList.contains('btn-theme')]).toEqual([
			['stock_approval:sa9'],
			true,
		]);
		// A second click keeps the tab; All clears it.
		tab('stock').click();
		await settle();
		expect(page.area()).toBe('stock');
		tab('all').click();
		await settle();
		expect([page.area(), page.rows()]).toEqual(['', ROWS]);
		tab('access').click();
		await settle();
		expect(text(find('td[colspan="6"]'))).toBe('wl_none');
		page.area.set('');
		page.need.set('fix');
		expect(page.rows().map((r) => r.id)).toEqual(['payslip_blocking:2026-11/e2']);
		expect([page.countOf(''), page.countOf('approve'), page.countOf('fix'), page.countOf('check')]).toEqual([
			3, 1, 1, 1,
		]);
	});

	it('shows what the person asked for that waits on someone else, read only when asked for', async () => {
		const asked: WorklistRow = {
			id: 'transfer_request:tr1',
			kind: 'transfer_request',
			needs: 'waiting',
			area: 'stock',
			params: { from: 'Barasat', to: 'Sodepur' },
			askedBy: null,
			since: '2026-11-26T06:00:00.000Z',
			open: { path: ['/stock', 'transfers'], query: {} },
			answerable: false,
		};
		const { page, gateway, find, settle } = await worklist({ gateway: { mine: vi.fn(() => of([asked])) } });
		const waiting = find<HTMLButtonElement>('#wl_scope_waiting') as HTMLButtonElement;
		const mine = find<HTMLButtonElement>('#wl_scope_asked') as HTMLButtonElement;
		expect([page.scope(), waiting.classList.contains('btn-theme')]).toEqual(['waiting', true]);
		// Nothing is read for Asked by me until it is picked.
		expect(gateway['mine']).not.toHaveBeenCalled();
		mine.click();
		await settle();
		expect([page.scope(), mine.classList.contains('btn-theme'), page.source()]).toEqual(['asked', true, [asked]]);
		expect([page.countIn(''), page.countIn('stock'), page.countIn('payroll')]).toEqual([1, 1, 0]);
		expect(find('tbody .badge')?.classList.contains('border')).toBe(true);
		expect(find(`#wl_yes_${id(asked.id)}`)).toBeNull();
		waiting.click();
		await settle();
		expect(page.source()).toEqual(ROWS);
		const unread = await worklist({ gateway: { mine: vi.fn(() => throwError(() => new Error('offline'))) } });
		unread.page.scope.set('asked');
		await unread.settle();
		expect(unread.page.source()).toEqual([]);
	});

	it('words a stock transfer and an expense claim from their figures', async () => {
		const { page } = await worklist();
		const row = (kind: WorklistRow['kind'], params: WorklistRow['params']) =>
			({ ...(ROWS[0] as WorklistRow), kind, params }) as WorklistRow;
		expect(page.what(row('transfer_request', { from: 'Barasat', to: 'Sodepur' }))).toBe('Barasat to Sodepur');
		expect(page.what(row('expense_claim', { name: 'Asha Das', amount: '₹450' }))).toBe('Asha Das claims ₹450');
	});

	it('words held money, a partly used one and an order waiting for a manager, order numbers never broken (round 4)', async () => {
		const { page } = await worklist();
		const row = (kind: WorklistRow['kind'], params: WorklistRow['params']) =>
			({ ...(ROWS[0] as WorklistRow), kind, params }) as WorklistRow;
		const held = { amount: '2,100', name: 'Ananya Sen', orderNumber: 'ST-2612-257560', pieces: 'Cream Saree' };
		expect(page.what(row('money_held', { ...held, used: '', usedOn: '' }))).toBe(
			'₹2,100 held for Ananya Sen · order ST-2612-257560 · Cream Saree couldn’t go',
		);
		expect(page.what(row('money_held', { ...held, amount: '300', used: '1,800', usedOn: 'ST-2612-204417' }))).toBe(
			'₹300 still held for Ananya Sen · order ST-2612-257560 · ₹1,800 already used on ST-2612-204417',
		);
		expect(page.what(row('order_waiting', { orderNumber: 'ST-2612-189027', why: 'no_one_place' }))).toBe(
			'Order ST-2612-189027 waits for a manager: no one shop has every piece',
		);
		expect(page.what(row('order_waiting', { orderNumber: 'ST-2612-189027', why: 'every_order' }))).toBe(
			'Order ST-2612-189027 waits for a manager: a manager decides every order',
		);
		expect(page.unbroken('₹300 still held · order ST-2612-198433 · used on ST-2612-204417')).toEqual([
			{ text: '₹300 still held · order ', whole: false },
			{ text: 'ST-2612-198433', whole: true },
			{ text: ' · used on ', whole: false },
			{ text: 'ST-2612-204417', whole: true },
		]);
		expect(page.unbroken('Asha Das claims ₹450')).toEqual([{ text: 'Asha Das claims ₹450', whole: false }]);
	});

	it('has words for every kind of row the API sends', () => {
		const en = JSON.parse(
			readFileSync(resolve(__dirname, '../../../../public/assets/i18n/en.json'), 'utf8'),
		) as Record<string, string>;
		// These name their words by what is missing or why, never by the kind alone.
		const byReason = ['setup', 'order_waiting', 'reversal_waiting', 'photo_work_stuck', 'customer_not_warned'];
		const wordless = WorklistKind.options.filter((kind) => !byReason.includes(kind) && !(`wl_what_${kind}` in en));
		expect(wordless).toEqual([]);
	});

	it('approves an item at once, holding its buttons meanwhile, and names a refusal', async () => {
		const { page, gateway, notifier, find, settle } = await worklist();
		find<HTMLButtonElement>(`#wl_yes_${id('leave_asked:la1')}`)?.click();
		expect(page.busy()).toBe('leave_asked:la1');
		await settle();
		expect(gateway.approve).toHaveBeenCalledWith('leave_asked:la1');
		expect([notifier.showSuccess.mock.calls, page.busy()]).toEqual([[['wl_approved']], '']);
		gateway.approve.mockReturnValueOnce(throwError(() => ({ error: { message: 'leave_not_enough' } })));
		await page.approve(ROWS[0] as WorklistRow);
		expect(notifier.showError).toHaveBeenCalledWith('Not enough leave is left.');
		expect(page.busy()).toBe('');
	});

	it('holds a row’s ✓ and ✕ while it is answered', async () => {
		const { page, fixture, find } = await worklist();
		page.busy.set('stock_approval:sa9');
		fixture.detectChanges();
		expect([
			find<HTMLButtonElement>(`#wl_yes_${id('stock_approval:sa9')}`)?.disabled,
			find<HTMLButtonElement>(`#wl_no_${id('stock_approval:sa9')}`)?.disabled,
			find<HTMLButtonElement>(`#wl_yes_${id('leave_asked:la1')}`)?.disabled,
		]).toEqual([true, true, false]);
	});

	it('rejects an item with the reason typed, which reaches the asker, and does nothing when closed', async () => {
		const { gateway, notifier, asked, find, settle } = await worklist();
		find<HTMLButtonElement>(`#wl_no_${id('leave_asked:la1')}`)?.click();
		await settle();
		expect(asked[0]).toMatchObject({
			title: 'wl_reject_title',
			label: 'wl_reject_reason',
			confirm: 'wl_reject',
			confirmClass: 'btn-danger',
		});
		expect(gateway.reject).toHaveBeenCalledWith('leave_asked:la1', 'Stock-taking that week');
		expect(notifier.showSuccess).toHaveBeenCalledWith('wl_rejected');
		const closed = await worklist({ reason: 'cancel' });
		await closed.page.reject(ROWS[0] as WorklistRow);
		expect([closed.gateway.reject.mock.calls.length, closed.notifier.showSuccess.mock.calls.length]).toEqual([
			0, 0,
		]);
	});

	it('says why a ✓ or a ✕ was refused in words, never as a code', async () => {
		const refused = (code: string) => throwError(() => ({ error: { issues: [{ code, message: code }] } }));
		const move = { ...(ROWS[0] as WorklistRow), id: 'cash_deposit:cm1', kind: 'cash_deposit' as const };
		const { page, gateway, notifier, asked } = await worklist({ rows: [move] });
		gateway.approve.mockReturnValueOnce(refused('cash_move_self_approval'));
		await page.approve(move);
		gateway.approve.mockReturnValueOnce(refused('voucher_problem:period_locked'));
		await page.approve(ROWS[0] as WorklistRow);
		gateway.approve.mockReturnValueOnce(refused('a_code_with_no_words'));
		await page.approve(ROWS[0] as WorklistRow);
		expect(notifier.showError.mock.calls.flat()).toEqual([
			'Someone else has to approve it.',
			'That month is locked.',
			'That didn’t go through. Try again.',
		]);
		// The ✕ pop-up stays open with the same sentence.
		await page.reject(move);
		const { act } = asked[0] as { act: (reason: string) => Promise<unknown> };
		gateway.reject.mockReturnValueOnce(refused('cash_move_self_approval'));
		await expect(act('Wrong box')).rejects.toEqual({ error: { message: 'Someone else has to approve it.' } });
	});

	it('writes the rows shown for the Export menu', async () => {
		const { page } = await worklist();
		page.need.set('approve');
		expect(page.exportSource()).toEqual({
			fileName: 'worklist',
			title: 'wl_title',
			narrowedBy: 'filters',
			header: ['wl_col_needs', 'wl_col_from', 'wl_col_what', 'wl_col_asked_by', 'wl_col_since'],
			rows: [
				[
					'wl_needs_approve',
					'wl_area_payroll',
					'Asha Das asks for 2 days: 18–19 Dec 2026',
					'Asha Das',
					ROWS[0]?.since,
				],
			],
		});
		page.need.set('fix');
		expect(page.exportSource().rows[0]?.[3]).toBe('wl_system');
		page.need.set('check');
		// An asker kept by name only (no name looked up) reads as kept.
		expect(page.exportSource().rows[0]?.[3]).toBe('Mitali Sen');
	});

	it('says so when nothing waits, and counts nothing before the list is read', async () => {
		const { page, find } = await worklist({ rows: [] });
		expect([page.countOf(''), text(find('td[colspan="6"]'))]).toEqual([0, 'wl_none']);
		const reading = await worklist({ gateway: { rows: vi.fn(() => throwError(() => new Error('offline'))) } });
		expect([reading.page.rows(), reading.page.countOf('fix')]).toEqual([[], 0]);
	});

	it('sends ✕ on opening leave above a cap to the employee’s form to put right, asking no reason', async () => {
		const overCap: WorklistRow = {
			id: 'opening_leave_over_cap:e1/EL',
			kind: 'opening_leave_over_cap',
			needs: 'check',
			area: 'payroll',
			params: { name: 'Asha Das', key: 'EL' },
			askedBy: null,
			since: '2026-11-26T06:00:00.000Z',
			open: { path: ['/payroll', 'employees'], query: { employeeId: 'e1' } },
			answerable: true,
		};
		const { gateway, notifier, asked, find, settle } = await worklist({ rows: [overCap] });
		const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
		find<HTMLButtonElement>(`#wl_no_${id(overCap.id)}`)?.click();
		await settle();
		expect(navigate).toHaveBeenCalledWith(['/payroll', 'employees'], { queryParams: { employeeId: 'e1' } });
		expect([asked, gateway.reject.mock.calls.length, notifier.showSuccess.mock.calls.length]).toEqual([[], 0, 0]);
	});

	it('names a penalty correction’s change in the reader’s words', async () => {
		const correction: WorklistRow = {
			id: 'penalty_correction:e1/2026-11/c1',
			kind: 'penalty_correction',
			needs: 'approve',
			area: 'payroll',
			params: { name: 'Asha Das', change: 'cancel', days: 1 },
			askedBy: 'Mitali Sen',
			since: '2026-11-26T06:00:00.000Z',
			open: { path: ['/payroll', 'attendance'], query: { tab: 'penalties' } },
			answerable: true,
		};
		const { page } = await worklist({ rows: [correction] });
		expect(page.what(correction)).toBe('Asha Das: cancel it');
	});

	it('words the cash rows: over the limit, a deposit or a move to approve, and cash on its way to count (B4, B5)', async () => {
		const { page } = await worklist();
		const cash = (kind: WorklistRow['kind'], params: WorklistRow['params']) =>
			({ ...(ROWS[0] as WorklistRow), kind, needs: 'approve', area: 'stock', params }) as WorklistRow;
		const move = { amount: '15,000', from: 'Barasat till', to: 'Counter till' };
		expect([
			page.what(cash('cash_over_limit', { name: 'Gariahat store', held: '62,000', limit: '50,000' })),
			page.what(cash('cash_deposit', { ...move, to: 'HDFC Gariahat' })),
			page.what(cash('cash_move', move)),
			page.what(cash('cash_receive', move)),
		]).toEqual([
			'Gariahat store holds ₹62,000, above its ₹50,000 cash limit: deposit to bank',
			'Bank deposit of ₹15,000 from Barasat till to HDFC Gariahat',
			'Cash move of ₹15,000 from Barasat till to Counter till',
			'₹15,000 on its way from Barasat till to Counter till: count it and confirm',
		]);
	});

	it('names a day’s change and a one-day or half-day leave with its day in words and the statuses’ names (payfix)', async () => {
		const { page } = await worklist();
		const row = (kind: WorklistRow['kind'], params: WorklistRow['params']): WorklistRow => ({
			...(ROWS[0] as WorklistRow),
			kind,
			params,
		});
		expect(
			page.what(
				row('attendance_change', {
					name: 'Moumita Ghosh',
					day: '2026-11-19',
					from: 'incomplete',
					to: 'present',
				}),
			),
		).toBe('Moumita Ghosh, Thu, 19 Nov 2026: att_status_incomplete → att_status_present');
		expect(page.what(row('leave_asked', { name: 'Rina Das', day: '2026-12-07', to: 'leave', leave: 'CL' }))).toBe(
			'Rina Das, CL on 7 Dec 2026',
		);
		expect(
			page.what(
				row('leave_asked', {
					name: 'Rina Das',
					day: '2026-12-09',
					last: '2026-12-09',
					days: 0.5,
					to: 'half',
					leave: 'CL',
				}),
			),
		).toBe('Rina Das, half a day of CL on 9 Dec 2026');
		// L A: one request of two halves on two days is one day on both, never "half a day".
		expect(
			page.what(
				row('leave_asked', {
					name: 'Rina Das',
					day: '2026-12-09',
					last: '2026-12-10',
					days: 1,
					to: 'half',
					leave: 'CL',
				}),
			),
		).toBe(`Rina Das, CL on ${rangeWords('2026-12-09', '2026-12-10')}`);
	});
});
