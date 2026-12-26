import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';

import { warningText } from './entry-lines';
import { PostConfirm } from './post-confirm';

/** Posting a purchase whose month is shut (audit A-21): asked for the first open day, and sent again with it. */

const h = vi.hoisted(() => ({ yes: true }));
vi.mock('@features/purchasing/shared/popups', async (original) => ({
	...(await original<typeof import('@features/purchasing/shared/popups')>()),
	askConfirm: async () => h.yes,
}));

const refusal = (message: string, params: object = {}) => ({
	error: { error: { message, issues: [{ code: message, message, params }] } },
});
const shut = refusal('voucher_problem:period_locked', { bookOn: '2026-11-01' });
const entry = { id: 'pe_1', version: 4, lines: [{ lineId: 'l1', sku: 'ST-1', accepted: null, soldBy: 'piece' }] };

function open(...refusals: unknown[]) {
	const post = vi.fn((_id: string, _write: { bookOn: string | null; requestKey: string }) => {
		const refused = refusals.shift();
		return refused ? throwError(() => refused) : of({ id: 'pe_1', status: 'posted' });
	});
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: NgbModal, useValue: {} },
			{ provide: PurchasingGateway, useValue: { post } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params ? `${key}(${Object.values(params).join('|')})` : key,
					getActiveLang: () => 'en',
					getTranslation: () => ({}),
				},
			},
		],
	});
	TestBed.overrideComponent(PostConfirm, { set: { imports: [], template: '' } });
	const c = TestBed.createComponent(PostConfirm).componentInstance;
	c.start(entry as never, { warnings: [] } as never);
	return { c, post, modal };
}

beforeEach(() => {
	h.yes = true;
});

describe('posting a purchase whose month is shut', () => {
	it('is sent again with the first open day after a yes, with the same request key', async () => {
		const { c, post, modal } = open(shut);
		await c.post();
		expect(post.mock.calls.map(([, write]) => write.bookOn)).toEqual([null, '2026-11-01']);
		expect(new Set(post.mock.calls.map(([, write]) => write.requestKey)).size).toBe(1);
		expect(modal.close).toHaveBeenCalledExactlyOnceWith({ id: 'pe_1', status: 'posted' });
		expect([c.error(), c.busy()]).toEqual([null, false]);
	});

	it('says why the second try was refused', async () => {
		const { c, modal } = open(shut, refusal('Stock is being counted'));
		await c.post();
		expect([c.error(), c.busy()]).toEqual(['Stock is being counted', false]);
		expect(modal.close).not.toHaveBeenCalled();
	});

	it('is not sent when the day is declined, and says which month is shut', async () => {
		h.yes = false;
		const { c, post } = open(shut);
		await c.post();
		expect(post).toHaveBeenCalledTimes(1);
		expect(c.error()).toBe('book_on_declined_period_locked');
	});

	it('names the paper that already holds the bill', async () => {
		const { c } = open(refusal('bill_seen_before:paper:expenseBill:EXP/26-27/000004'));
		await c.post();
		expect(c.error()).toBe('bill_seen_paper_expenseBill(EXP/26-27/000004)');
	});

	it('counts a line whose pieces nobody checked as none', () => {
		expect(open().c.intoStock()).not.toMatch(/[1-9]/);
	});
});

describe('a warning with a figure missing', () => {
	const words = (code: string, values: object) =>
		warningText(
			{ code, values } as never,
			(key, params) => `${key}(${Object.values(params ?? {}).join('|')})`,
			String,
		);
	it('writes nought for a price it was not given', () => {
		expect(words('price_jump', { risePct: 20 })).toBe('warn_price_jump(20|0|)');
		expect(words('margin_floor', { marginPct: 5, floorPct: 10 })).toBe('warn_margin_floor(5|10|0)');
	});

	it('names the bill of another year with its document where there is one', () => {
		const seen = { billNumber: 'B/1', financialYear: '2025-26' };
		expect(words('bill_seen_other_year', { ...seen, number: 'PE/9' })).toContain('B/1|2025-26|PE/9');
		expect(words('bill_seen_other_year', seen)).toContain('B/1|2025-26');
	});
});
