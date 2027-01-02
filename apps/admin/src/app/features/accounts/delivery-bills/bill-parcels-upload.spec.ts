import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, Subject, throwError, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DeliveryBillsGateway } from '@core/accounts/delivery-bills.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { FileImportsGateway } from '@core/file-imports/file-imports.gateway';
import { ImportRuns, type ImportRun } from '@core/file-imports/import-runs';
import { madeHead, madeImport, shippedBarWords } from '@core/file-imports/made-import.testing';
import { ImportProgress } from '@shared/ui/file-import/import-progress';
import { ImportRows } from '@shared/ui/file-import/import-rows';
import { ConfirmationModal } from '@shared/ui/modal/confirmation-modal/confirmation-modal';
import { choose, chosenIn, nameOf, optionsOf } from '@shared/ui/select/select.testing';

import { BillParcelsUploadPopup } from './bill-parcels-upload';

import type { BillParcelsView, FileImportStart, FileImportView } from '@saha-textile/contracts';

/** Split-charge brief DB1: the partner's list, a file of any length, from choosing it until its rows count. */

/** ₹1,000 before GST, ₹180 of GST, ₹1,180 in all. */
const bill = { id: 'eb_1', taxableINR: 1_000, gstINR: 180, igstINR: 0, totalINR: 1_180 };
const view = (over: Partial<BillParcelsView> = {}, of = bill) =>
	({ bill: of, match: null, columns: null, importing: null, ...over }) as BillParcelsView;
const refusal = (code: string) =>
	throwError(() => ({ error: { error: { message: `${code} x`, issues: [{ code, message: `${code} x` }] } } }));
const list = new File(['AWB No,Freight\nT1,168'], 'nov.csv');
const placing = (over: Partial<FileImportView> = {}) =>
	madeImport({ state: 'placing', run: 5, rows: 1_200, choices: 2, head: madeHead, ...over });

/** What the admin follows, with the part of it that the pop-up asks for. */
function followed(standing: readonly ImportRun[]) {
	const runs = signal<ReadonlyMap<string, ImportRun>>(new Map(standing.map((run) => [run.file.id, run])));
	const take = vi.fn((file: FileImportView) =>
		runs.update((all) => {
			const before = all.get(file.id) ?? { sent: null, paused: false, problem: null };
			return new Map(all).set(file.id, { ...before, file });
		}),
	);
	return {
		runs,
		take,
		lookAt: vi.fn(async () => undefined),
		bring: vi.fn(async (_file: File, _begin: (start: FileImportStart) => Observable<FileImportView>) => {
			const begun = madeImport();
			runs.update((all) => new Map(all).set(begun.id, { file: begun, sent: 0, paused: false, problem: null }));
			return begun;
		}),
		giveUp: vi.fn(async () => undefined),
		why: (error: unknown) => `why: ${JSON.stringify(error).slice(0, 60)}`,
		words: shippedBarWords(),
	};
}

function setup(standing: readonly (Partial<ImportRun> & { file: FileImportView })[] = [], started = view()) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const runs = followed(standing.map((run) => ({ sent: null, paused: false, problem: null, ...run })));
	const answer = (state: FileImportView['state']) => vi.fn(() => of(placing({ state, run: 6 })));
	const imports = {
		pickColumns: answer('reading'),
		bringIn: answer('bringing'),
		chooseAgain: answer('removing'),
	};
	const gateway = { import: vi.fn((_billId: string, _start: FileImportStart) => of(madeImport())) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			BillParcelsUploadPopup,
			TranslocoTestingModule.forRoot({
				langs: {
					en: shippedWords('en', /^(import_|bp_|bank_|file_import_|(cancel|close|try_again)$)/),
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: DeliveryBillsGateway, useValue: gateway },
			{ provide: FileImportsGateway, useValue: imports },
			{ provide: ImportRuns, useValue: runs },
		],
	}).overrideComponent(BillParcelsUploadPopup, {
		remove: { imports: [ConfirmationModal, ImportProgress, ImportRows] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(BillParcelsUploadPopup);
	const popup = fixture.componentInstance;
	popup.start(started);
	fixture.detectChanges();
	const page = fixture.nativeElement as HTMLElement;
	const press = async (id: string) => {
		(page.querySelector(`#${id}`) as HTMLButtonElement).click();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	return {
		fixture,
		popup,
		page,
		modal,
		runs,
		imports,
		gateway,
		press,
		buttons: () =>
			[...page.querySelectorAll<HTMLButtonElement>('.modal-footer button')].map(
				(one) => `${one.textContent?.trim()}${one.disabled ? ' (off)' : ''}`,
			),
		said: () => page.querySelector('.modal-body')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
	};
}

describe('uploading the partner’s list (DB1)', () => {
	it('takes a file and begins with it at the bill’s own route', async () => {
		const made = setup();
		expect([made.popup.step(), made.buttons()]).toEqual(['file', ['Cancel', 'Read the file (off)']]);
		// Nothing is known of its columns before it is read.
		expect([made.popup.heading(), made.popup.columnsFit()]).toEqual([[], false]);
		await made.popup.send();
		expect(made.runs.bring).not.toHaveBeenCalled();
		made.popup.chosen.set(list);
		made.fixture.detectChanges();
		await made.press('bp_read');
		const [[file, begin]] = made.runs.bring.mock.calls as [(typeof made.runs.bring.mock.calls)[0]];
		expect(file).toBe(list);
		const start = { name: 'nov.csv', bytes: 9, sameness: 'mark' };
		begin(start);
		expect(made.gateway.import).toHaveBeenCalledWith('eb_1', start);
		expect([made.popup.step(), made.popup.chosen(), made.buttons()]).toEqual(['bars', null, ['Give up', 'Close']]);
		expect(made.said()).toContain('Keep this tab open until the file is sent.');
		expect(made.page.querySelector('app-import-progress')).not.toBeNull();
		// Nothing is sent for a bill that isn't known yet.
		const early = setup();
		early.popup.view.set(null);
		early.popup.chosen.set(list);
		await early.popup.send();
		expect(early.runs.bring).not.toHaveBeenCalled();
	});

	it('opens where the list of this bill stands, whoever began it, and never with another bill’s', () => {
		const other = madeImport({ id: 'imp_9', placeId: 'eb_9', state: 'placing' });
		const before = madeImport({ id: 'imp_8', state: 'brought_in' });
		const made = setup([{ file: other }, { file: before }]);
		expect([made.popup.file(), made.runs.lookAt.mock.calls.length]).toEqual([null, 0]);
		const begun = setup([{ file: other }], view({ importing: placing() }));
		expect([begun.popup.step(), begun.popup.file()?.id]).toEqual(['ready', 'imp_1']);
		// The card may be older than the list: how it stands now is asked at once.
		expect(begun.runs.lookAt).toHaveBeenCalledExactlyOnceWith('imp_1');
	});

	it('asks for the same file again when its upload stopped, and says why it did', () => {
		const made = setup([{ file: madeImport() }]);
		expect([made.popup.step(), made.buttons()]).toEqual(['file', ['Give up', 'Cancel', 'Read the file (off)']]);
		expect(made.said()).toContain('If it closes, choose the same file again and it carries on from there.');
		const refused = setup([{ file: madeImport(), problem: 'The storage did not take the file.' }]);
		expect(refused.said()).toContain('The storage did not take the file.');
		expect(refused.said()).not.toContain('If it closes');
	});

	it('picks its columns as remembered for the partner, else by a guess, and needs two different ones', async () => {
		const head = { ...madeHead, heading: ['AWB No', 'Freight', ' '] };
		const file = madeImport({ state: 'columns', run: 2, head });
		const remembered = { supplierId: 'sup', tracking: 'freight', amount: 'AWB No', updatedAt: '' };
		expect(setup([{ file }], view({ columns: remembered })).popup.columns()).toEqual({ tracking: 1, amount: 0 });
		const made = setup([{ file }]);
		expect([made.popup.step(), made.popup.columns()]).toEqual(['columns', { tracking: 0, amount: 1 }]);
		const list = (field: string) => made.page.querySelector(`#bp_col_${field}`);
		expect(['tracking', 'amount'].map((field) => chosenIn(list(field)))).toEqual(['0', '1']);
		expect(['tracking', 'amount'].map((field) => nameOf(list(field)))).toEqual([
			'Tracking number column',
			'Amount column (before GST)',
		]);
		const offered = optionsOf(list('amount')).map(({ textContent }) => textContent);
		expect(offered).toEqual(['—', 'AWB No', 'Freight', 'Column 3']);
		choose(list('amount'), '0');
		made.fixture.detectChanges();
		expect(made.buttons()).toEqual(['Give up', 'Next (off)']);
		for (const field of ['amount', 'tracking'] as const) {
			made.popup.setColumn(field, '');
			expect(made.popup.columnsFit()).toBe(false);
			await made.popup.pickColumns();
			made.popup.setColumn(field, field === 'amount' ? '2' : '0');
		}
		expect(made.imports.pickColumns).not.toHaveBeenCalled();
		made.fixture.detectChanges();
		await made.press('bp_next');
		expect(made.imports.pickColumns).toHaveBeenCalledExactlyOnceWith('imp_1', { tracking: 0, amount: 2 });
		expect([made.popup.step(), made.said()]).toEqual([
			'bars',
			expect.stringContaining('It goes on by itself, and the bell tells you when it needs you.'),
		]);
		// The heading is still being read on the server.
		expect(setup([{ file: madeImport({ state: 'columns' }) }]).popup.step()).toBe('bars');
	});

	it('shows how many rows it read, and matches them once those that need an answer have one', async () => {
		const made = setup([{ file: placing({ listed: 7, open: 2 }) }]);
		expect(made.said()).toContain('1,200 rows read. 7 rows are marked. See them');
		expect(made.said()).toContain('2 rows have to be answered before the import can go on.');
		expect(made.buttons()).toEqual(['Give up', 'Match 1,200 rows (off)']);
		await made.press('bp_see_rows');
		expect(made.page.querySelector('app-import-rows')).not.toBeNull();
		await made.press('bp_rows_back');
		expect(made.page.querySelector('app-import-rows')).toBeNull();
		made.runs.take(placing({ listed: 7, open: 1 }));
		made.fixture.detectChanges();
		expect(made.said()).toContain('One row still has to be answered');
		made.runs.take(placing({ listed: 7, choices: 4 }));
		await made.press('bp_see_rows');
		await made.press('bp_match');
		expect(made.imports.bringIn).toHaveBeenCalledExactlyOnceWith('imp_1', 4);
		expect([made.popup.step(), made.popup.looking()]).toEqual(['bars', false]);
		// Nothing marked, and one row only.
		const one = setup([{ file: placing({ rows: 1, sums: { amount: '100000' } }) }]);
		expect(one.said()).toMatch(
			/^nov\.csv 1 row read\. The amounts read from the file add up to ₹1,000\. Comes in as/,
		);
		expect(one.buttons()).toEqual(['Give up', 'Match 1 row']);
		expect(setup([{ file: placing({ rows: null }) }]).said()).toContain('nov.csv 0 rows read.');
	});

	it('shows before "Match" what the file says and what comes in with the answers, and neither while a row waits', async () => {
		// 594.76 in the file; the answers put in 405.24 more, so 1,000 comes in: the bill's value before GST.
		const sums = { sums: { amount: '59476' }, listed: 5 };
		const made = setup([{ file: placing({ ...sums, open: 1, answered: { amount: '35624' } }) }]);
		const comesIn = () => made.page.querySelector('#bp_comes_in');
		expect([made.popup.sums(), comesIn()]).toEqual([null, null]);
		expect(made.said()).toBe(
			'nov.csv 1,200 rows read. 5 rows are marked. See them One row still has to be answered before the import can go on.',
		);
		// The list of the marked rows is as it was, until the last one is answered.
		await made.press('bp_see_rows');
		expect(made.said()).toBe('nov.csv');
		made.runs.take(placing({ ...sums, answered: { amount: '40524' } }));
		made.fixture.detectChanges();
		const both =
			'1,200 rows read. The amounts read from the file add up to ₹594.76. ' +
			'Comes in as ₹1,000 + GST ₹180 = ₹1,180, the bill’s total ✓';
		expect([made.said(), comesIn()?.querySelector('.text-danger')]).toEqual([`nov.csv ${both}`, null]);
		await made.press('bp_rows_back');
		expect(made.said()).toBe(`nov.csv ${both.replace(' Comes', ' 5 rows are marked. See them Comes')}`);

		// It may be matched all the same when it doesn't add up; the line only says so.
		made.runs.take(placing(sums));
		made.fixture.detectChanges();
		expect(comesIn()?.textContent).toContain('₹594.76: ₹405.24 less than the bill’s ₹1,000 before GST');
		expect(comesIn()?.querySelector('.text-danger')).not.toBeNull();
		expect(made.buttons()).toEqual(['Give up', 'Match 1,200 rows']);
		made.runs.take(placing({ sums: { amount: '-500' }, answered: { amount: '110500' } }));
		made.fixture.detectChanges();
		expect(made.said()).toContain('The amounts read from the file add up to −₹5.');
		expect(comesIn()?.textContent).toContain('₹1,100: ₹100 more than the bill’s ₹1,000 before GST');
		// A bill's value with paise is compared in whole paise: 1.15 rupees are 115 of them, however a computer multiplies.
		const small = { ...bill, taxableINR: 1.15, gstINR: 0.21, igstINR: 0.21, totalINR: 1.36 };
		const paise = setup([{ file: placing({ sums: { amount: '115' } }) }], view({}, small));
		expect(paise.popup.sums()).toEqual({
			inFile: '₹1.15',
			sum: '₹1.15 + IGST ₹0.21 = ₹1.36, the bill’s total ✓',
			added: true,
		});
	});

	it('closes as saved once every row counts', async () => {
		const made = setup([{ file: placing({ state: 'last_step', run: 8 }) }]);
		expect(made.modal.close).not.toHaveBeenCalled();
		made.runs.take(placing({ state: 'brought_in', run: 9 }));
		made.fixture.detectChanges();
		expect(made.modal.close).toHaveBeenCalledExactlyOnceWith(true);
	});

	it('says why the last step was refused, and lets it be tried or chosen again', async () => {
		const trouble = { code: 'bill_parcels_changed', number: null, details: {} };
		const refused = placing({ state: 'needs_you', run: 8, trouble });
		const made = setup([{ file: refused }]);
		expect([made.popup.step(), made.buttons()]).toEqual(['refused', ['Give up', 'Choose again', 'Try again']]);
		expect(made.said()).toContain(
			'but the last step was refused: The parcels on this bill were changed meanwhile.',
		);
		await made.press('bp_try_again');
		expect(made.imports.bringIn).toHaveBeenCalledWith('imp_1', 2);
		made.runs.take(refused);
		made.fixture.detectChanges();
		await made.press('bp_choose_again');
		expect(made.imports.chooseAgain).toHaveBeenCalledWith('imp_1');
	});

	it('takes a corrected file for one that stopped, and sends the developer’s cases to the developer', async () => {
		const stopped = (code: string) =>
			madeImport({ state: 'stopped', run: 4, trouble: { code, number: 77, details: {} } });
		const made = setup([{ file: stopped('file_breaks_off') }]);
		expect([made.popup.step(), made.buttons()]).toEqual(['stopped', ['Give up', 'Choose the corrected file']]);
		expect(made.said()).toContain('The file ends in the middle of row 77.');
		await made.press('bp_corrected');
		expect([made.popup.step(), made.buttons()]).toEqual(['file', ['Cancel', 'Read the file (off)']]);
		made.popup.chosen.set(list);
		await made.popup.send();
		expect([made.popup.anew(), made.popup.step()]).toEqual([false, 'bars']);
		const lost = setup([{ file: stopped('check_differs') }]);
		expect(lost.buttons()).toEqual(['Give up']);
		expect(lost.said()).toContain('Checking found a difference at row 77.');
		expect(lost.said()).toContain('Tell the developer');
		expect([setup().popup.trouble(), setup().popup.forDeveloper()]).toEqual(['', false]);
	});

	it('says in words why a press was refused, and takes one press at a time', async () => {
		const made = setup([{ file: placing() }]);
		made.imports.bringIn.mockReturnValueOnce(refusal('bill_parcels_bill_not_posted'));
		await made.press('bp_match');
		expect(made.popup.error()).toBe('Only a posted bill can be matched to parcels.');
		// Somebody else may have answered a row meanwhile: the next press is for the import as it stands now.
		expect(made.runs.lookAt).toHaveBeenLastCalledWith('imp_1');
		made.runs.take(placing({ choices: 7 }));
		const answer = new Subject<FileImportView>();
		made.imports.bringIn.mockReturnValueOnce(answer);
		const [first, second] = [made.popup.match(), made.popup.match()];
		made.fixture.detectChanges();
		expect([made.popup.error(), made.buttons()]).toEqual([null, ['Give up (off)', 'Match 1,200 rows (off)']]);
		await made.popup.giveUp();
		expect(made.runs.giveUp).not.toHaveBeenCalled();
		answer.next(placing({ state: 'bringing', run: 6 }));
		answer.complete();
		await Promise.all([first, second]);
		expect(made.imports.bringIn).toHaveBeenCalledTimes(2);
		expect(made.imports.bringIn).toHaveBeenLastCalledWith('imp_1', 7);
		made.imports.chooseAgain.mockReturnValueOnce(refusal('import_not_now'));
		await made.popup.chooseAgain();
		expect(made.popup.error()).toContain('why: ');
		// With nothing under way there is nothing to press on.
		const none = setup();
		await none.popup.match();
		await none.popup.giveUp();
		expect([none.imports.bringIn.mock.calls.length, none.runs.giveUp.mock.calls.length]).toEqual([0, 0]);
		// A file that is refused before it stands leaves nothing to look at again.
		none.runs.bring.mockRejectedValueOnce({ status: 503 });
		none.popup.chosen.set(list);
		await none.popup.send();
		expect([none.popup.error(), none.popup.chosen()]).toEqual(['why: {"status":503}', list]);
		expect(none.runs.lookAt).not.toHaveBeenCalled();
	});

	it('gives it up only after asking, and stays open when that is refused', async () => {
		const made = setup([{ file: placing() }]);
		const ask = made.page.querySelector('app-confirmation-modal') as HTMLElement & { openModal: () => void };
		ask.openModal = vi.fn();
		expect(ask.getAttribute('message')).toBe('import_give_up_ask');
		await made.press('bp_give_up');
		expect(ask.openModal).toHaveBeenCalledWith('give_up');
		expect(made.runs.giveUp).not.toHaveBeenCalled();
		made.runs.giveUp.mockRejectedValueOnce({ status: 503 });
		await made.popup.giveUp();
		expect([made.popup.error(), made.popup.busy()]).toEqual(['why: {"status":503}', false]);
		expect(made.modal.close).not.toHaveBeenCalled();
		ask.dispatchEvent(new CustomEvent('confirmed'));
		await vi.waitFor(() => expect(made.modal.close).toHaveBeenCalledExactlyOnceWith(false));
		expect(made.runs.giveUp).toHaveBeenLastCalledWith('imp_1');
	});
});
