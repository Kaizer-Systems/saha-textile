import { ToastrService } from '@damjantonkli/ngx-toastr';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refusedScreen, refusedStep, said } from '@core/accounts/refused-screen.testing';
import { ActiveLanguages } from '@core/i18n/active-languages';
import { PageBuilderGateway } from '@core/page-builder/page-builder.gateway';

import { PbBuilder, SAVE_DELAY_MS } from './builder/pb-builder';
import { PbGoLive } from './builder/pb-go-live';
import { PbHistory } from './builder/pb-history';
import { PageBuilderHome } from './page-builder-home';
import { PbNewLayout } from './pb-new-layout';
import { PbPageSettings } from './pb-page-settings';

/** A refused step of Page Builder says why, once, in the reader's language. */

beforeEach(() => {
	vi.useFakeTimers();
	sessionStorage.clear();
});
afterEach(() => {
	vi.useRealTimers();
	sessionStorage.clear();
});

const draft = { id: 'rev_1', number: 3, sections: [] };
const goLiveView = { canGoLive: true, draftRevisionId: 'rev_1', waitingPictures: 0, problems: [], handBackTo: [] };

describe.each(['en', 'bn'] as const)('a refused step in Page Builder, in %s', (lang) => {
	const words = (code: string, params?: Record<string, unknown>) => said(lang, `pb_refused_${code}`, params);
	const open = <T>(type: new () => T, refusal: unknown, answers: Record<string, unknown> = {}) => {
		const toasts: string[] = [];
		const { page, notices } = refusedScreen(type, lang, refusal, {
			gateways: [[PageBuilderGateway, answers]],
			permissions: [],
			id: 'lay_1',
			providers: [
				{
					provide: ToastrService,
					useValue: {
						error: (text: string) => void toasts.push(text),
						success: () => undefined,
						warning: () => undefined,
					},
				},
				{ provide: ActiveLanguages, useValue: { list: () => ['en', 'bn'] } },
			],
		});
		return { page, toasts, notices };
	};

	it('on the list of layouts: the page itself, its switches, safe mode, a copy, an export and an import', async () => {
		const refusedOn = async (refusal: object, step: (page: PageBuilderHome) => Promise<void> | void) => {
			const { page, toasts } = open(PageBuilderHome, refusal);
			// The list itself was refused when the page opened.
			toasts.length = 0;
			await step(page);
			return toasts;
		};
		const row = { layout: { id: 'lay_1', name: 'Puja' } } as never;
		expect(await refusedOn(refusedStep('page_unknown'), (page) => page.load())).toEqual([words('page_unknown')]);
		for (const [action, code] of [
			['cancel_switch', 'switch_not_found'],
			['cancel_waiting', 'go_live_not_waiting'],
			['put_back', 'nothing_to_put_back'],
			['put_back', 'put_back_changed'],
			['put_back', 'page_go_live_not_allowed'],
			['safe_on', 'safe_mode_super_admin_only'],
		] as const)
			expect(
				await refusedOn(refusedStep(code), (page) =>
					page.confirmed({ actionToPerform: action, data: {} } as never),
				),
			).toEqual([words(code)]);
		expect(await refusedOn(refusedStep('layout_not_found'), (page) => page.duplicate(row))).toEqual([
			words('layout_not_found'),
		]);
		expect(await refusedOn(refusedStep('layout_not_found'), (page) => page.exportLayout(row))).toEqual([
			words('layout_not_found'),
		]);
		const file = { files: [new File(['{}'], 'puja.layout.json')], value: 'x' } as never;
		expect(await refusedOn(refusedStep('import_other_page'), (page) => page.importLayout(file))).toEqual([
			words('import_other_page'),
		]);
		expect(await refusedOn({ status: 400 }, (page) => page.importLayout(file))).toEqual([
			said(lang, 'pb_import_refused'),
		]);
	});

	it('in the pop-up of a new layout, and on the page’s settings', async () => {
		const made = open(PbNewLayout, refusedStep('layout_template_not_found'));
		made.page.name.set('Puja');
		await made.page.create();
		expect(made.page.error()).toBe(words('layout_template_not_found'));
		const settings = open(PbPageSettings, refusedStep('page_unknown'));
		await vi.waitFor(() => expect(settings.notices).toEqual([words('page_unknown')]));
	});

	it('in the builder: opening, bringing back, keeping a block and asking to go live', async () => {
		const opened = open(PbBuilder, refusedStep('layout_not_found'));
		await vi.waitFor(() => expect(opened.toasts).toEqual([words('layout_not_found')]));
		const step = async (code: string, act: (page: PbBuilder) => Promise<void>) => {
			const { page, toasts } = open(PbBuilder, refusedStep(code), {
				layout: () => of({ draft, problems: [] }),
			});
			await act(page);
			return toasts;
		};
		expect(
			await step('page_draft_not_allowed', (page) => page.saveAsBlock({ type: 'newsletter' } as never)),
		).toEqual([words('page_draft_not_allowed')]);
		expect(await step('layout_draft_missing', (page) => page.openGoLive())).toEqual([
			words('layout_draft_missing'),
		]);
	});

	it('while a layout saves itself: a right taken away is said once, however often the save is tried', async () => {
		const { page, toasts } = open(PbBuilder, refusedStep('page_draft_not_allowed'), {
			layout: () => of({ draft, problems: [] }),
		});
		await vi.advanceTimersByTimeAsync(0);
		page.change([{ id: 's1', type: 'newsletter' }] as never);
		await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 60_000);
		expect(page.saveState()).toBe('retrying');
		expect(toasts).toEqual([words('page_draft_not_allowed')]);
	});

	it('in Go Live: a role that may not publish the page is not told that something holds the layout', async () => {
		const go = async (refusal: object) => {
			const { page } = open(PbGoLive, refusal);
			page.start('lay_1', goLiveView as never, ['en'], {});
			await page.go();
			return page.error();
		};
		expect(await go(refusedStep('page_go_live_not_allowed'))).toBe(words('page_go_live_not_allowed'));
		expect(await go(refusedStep('starts_in_past'))).toBe(said(lang, 'pb_go_live_starts_in_past'));
		expect(await go(refusedStep('hand_back_refused'))).toBe(said(lang, 'pb_go_live_hand_back'));
		expect(await go(refusedStep('link_gone'))).toBe(said(lang, 'pb_go_live_held'));
		expect(await go({ status: 0 })).toBe(said(lang, 'pb_action_failed'));
		const { page } = open(PbGoLive, refusedStep('layout_not_found'));
		page.start('lay_1', goLiveView as never, ['en'], {});
		await page.askReview();
		expect(page.error()).toBe(words('layout_not_found'));
	});

	it('in the history: the list, and a version that isn’t there any more', async () => {
		const { page } = open(PbHistory, refusedStep('layout_revision_not_found'));
		page.start({ layoutId: 'lay_1', pageType: 'home', locale: 'en', name: 'x', session: [], readOnly: false });
		// The list can only be read again; its reason is the toast's.
		expect([page.problem(), page.error()]).toEqual(['failed', null]);
		vi.spyOn(window, 'open').mockReturnValue(null);
		await page.look({ id: 'rev_gone' } as never);
		expect(page.error()).toBe(words('layout_revision_not_found'));
	});
});
