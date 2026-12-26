import { HttpErrorResponse } from '@angular/common/http';

import { describe, expect, it, vi } from 'vitest';

import { refusedScreen, refusedStep, said } from '@core/accounts/refused-screen.testing';
import { ReportsGateway } from '@core/accounts/reports.gateway';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { InsightsState } from '@core/insights/insights-state';
import { InsightsGateway } from '@core/insights/insights.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { InsightsSettingsPage } from '@features/setting/insights-settings/insights-settings';

import { InsBoards } from './boards/boards';
import { InsBuilderPage } from './builder/builder-page';
import { InsCard } from './ins-card/ins-card';
import { InsightsPage } from './insights-page';

/** A refused step on the Insights pages says why, in the page's language. */

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe.each(['en', 'bn'] as const)('a refused step on the Insights pages, in %s', (lang) => {
	const ins = (code: string) => said(lang, `ins_problem_${code}`);
	const screen = <T>(type: new () => T, refusal: object, inputs: Record<string, unknown> = {}) =>
		refusedScreen(type, lang, refusal, {
			gateways: [[InsightsGateway], [AdminRolesGateway], [ReportsGateway], [StockGateway]],
			providers: [InsightsState],
			inputs,
		});
	const board = { id: 'b1', name: 'Morning', cards: [], dates: 'page', openTo: 'me', roleIds: [], home: false };

	it('a tab put on a board, and a card put on one', async () => {
		const tab = screen(InsightsPage, refusedStep('insights_board_gone'));
		await tab.page.addTabToBoard('new');
		expect(tab.notices).toEqual([ins('insights_board_gone')]);
		const card = screen(InsCard, refusedStep('insights_tab_closed'), { widget: 'E1' });
		card.page.menu.set({ kind: 'boards' } as never);
		await card.page.chose('new');
		expect(card.notices).toEqual([ins('insights_tab_closed')]);
	});

	it('a day note added and deleted, and an order made from the restock list', async () => {
		const notes = screen(InsCard, refusedStep('insights_not_yours'), { widget: 'E1' });
		notes.page.noteDay.set('2026-12-20');
		notes.page.saveNote('Rain all day');
		notes.page.deleteNote.mutate('n1');
		await vi.waitFor(() => expect(notes.notices).toEqual([ins('insights_not_yours'), ins('insights_not_yours')]));

		const row = { variantId: 'v1', suggestQty: 2, soldBy: 'piece', supplier: { id: 'sup_1' } };
		const order = screen(InsCard, refusedStep('supplier_not_found'), { widget: 'E6' });
		await order.page.order(row as never);
		expect(order.notices).toEqual([said(lang, 'pur_problem_supplier_not_found')]);
		const down = screen(InsCard, { status: 0 }, { widget: 'E6' });
		await down.page.order(row as never);
		expect(down.notices).toEqual([said(lang, 'ins_order_failed')]);
	});

	it('a board changed, made and deleted', async () => {
		vi.spyOn(window, 'confirm').mockReturnValue(true);
		const { page, notices } = screen(InsBoards, refusedStep('insights_not_yours'));
		expect(await page.save(board as never, { name: 'Evening' })).toBeNull();
		await page.create();
		await page.remove(board as never);
		expect(notices).toEqual(Array(3).fill(ins('insights_not_yours')));

		// Someone else's save came first: the boards are read again.
		const stale = screen(InsBoards, new HttpErrorResponse({ status: 409 }));
		expect(await stale.page.save(board as never, { name: 'Evening' })).toBeNull();
		expect(stale.notices).toEqual([said(lang, 'ins_board_changed')]);
	});

	it('a chart saved, and put on a board', async () => {
		const saved = screen(InsBuilderPage, refusedStep('insights_cost_permission_needed'));
		saved.page.name.set('Margins');
		expect(await saved.page.save()).toBeNull();
		await saved.page.putOnBoard('new');
		expect(saved.notices).toEqual(Array(2).fill(ins('insights_cost_permission_needed')));
	});

	it('the settings saved, and the figures made again', async () => {
		const { page, notices } = screen(InsightsSettingsPage, refusedStep('insights_closed'));
		await settle();
		page.draft.set({ seasons: [], tabAccess: [] } as never);
		await page.save();
		await page.rebuild();
		expect(notices).toEqual(Array(2).fill(ins('insights_closed')));
		const down = screen(InsightsSettingsPage, { status: 0 });
		await down.page.rebuild();
		expect(down.notices).toEqual([said(lang, 'ins_rebuild_failed')]);
	});
});
