import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { AccountGroup, ChartOfAccounts, JournalVoucher, Ledger, PeriodLock } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';

import { templatesFor } from './accounts-templates-memory';

/**
 * Editing posted entries and their history (brief "Refunds, fees and draft entries" §4 and round 2: E1, E1b, E2,
 * E3, E8, D5; owner-approved 19 Dec 2026).
 */

class MemoryBooks {
	groups: AccountGroup[] = [];
	ledgers: Ledger[] = [];
	vouchers: JournalVoucher[] = [];
	async chart(): Promise<ChartOfAccounts> {
		return { groups: this.groups, ledgers: this.ledgers };
	}
	async seedChart(chart: ChartOfAccounts) {
		if (this.groups.length) return false;
		this.groups = chart.groups;
		this.ledgers = chart.ledgers;
		return true;
	}
	async findVoucherByKey(key: string) {
		return this.vouchers.find((v) => v.idempotencyKey === key) ?? null;
	}
	async insertVoucher(voucher: JournalVoucher) {
		this.vouchers.push(voucher);
	}
	async markReversed(id: string, by: string) {
		const v = this.vouchers.find((x) => x.id === id);
		if (!v || v.reversedById) throw new Error('already_reversed');
		v.reversedById = by;
	}
	async getVoucher(id: string) {
		return this.vouchers.find((v) => v.id === id) ?? null;
	}
}

const setup = (options: { locks?: PeriodLock[] } = {}) => {
	const books = new MemoryBooks();
	const locks: PeriodLock[] = options.locks ?? [];
	let counter = 0;
	const audit: { action: string; entityId: string | null; metadata: Record<string, unknown> }[] = [];
	const company = { getProfile: async () => ({ kind: 'proprietorship' }), getRegistration: async () => null };
	const templates = templatesFor(company);
	const service = new LedgerService(
		books as never,
		{ list: async () => locks, save: async () => undefined } as never,
		{} as never,
		company as never,
		{
			list: async () => [
				{ id: 'loc_bar', active: true, gstRegistrationId: 'reg_wb' },
				{ id: 'loc_aga', active: true, gstRegistrationId: 'reg_tr' },
			],
		} as never,
		{ withTransaction: (work: (c: object) => Promise<unknown>) => work({}) } as never,
		{ append: async (entry: (typeof audit)[number]) => void audit.push(entry) } as never,
		{ findByKey: async () => ({ id: 'role_admin' }) } as never,
		{ findActive: async (userId: string) => (userId === 'adm_owner' ? { userId } : null) } as never,
		{ findById: async (id: string) => ({ id, displayName: id === 'adm_owner' ? 'Owner' : 'Accountant' }) } as never,
		{ findManyByIds: async () => [] } as never,
		{ getUrl: (key: string) => key } as never,
		{ list: async () => ({ items: [], total: 0, counts: {} }) } as never,
		{ pendingCount: async () => 0 } as never,
		{ list: async () => [] } as never,
		{ issue: async () => `JV/26-27/${String(++counter).padStart(6, '0')}` } as never,
		{
			scope: async (principal?: { userId: string }) =>
				principal?.userId === 'adm_owner'
					? { all: true, ids: ['loc_bar', 'loc_aga'], current: null }
					: { all: false, ids: ['loc_bar'], current: 'loc_bar' },
		} as never,
		templates.service,
	);
	return { service, books, audit };
};

const owner = {
	userId: 'adm_owner',
	sessionId: 's',
	audience: 'admin',
	role: 'admin',
	permissions: ['accounts.post', 'accounts.lock'],
} as never;

const rentPaid = (patch: Record<string, unknown> = {}) => ({
	kind: 'payment' as const,
	date: '2026-11-05',
	narration: 'November rent',
	lines: [
		{ ledgerId: 'led_rent', locationId: 'loc_bar', debitPaise: 1_500_000, creditPaise: 0, narration: '' },
		{ ledgerId: 'led_cash', locationId: 'loc_bar', debitPaise: 0, creditPaise: 1_500_000, narration: '' },
	],
	reverseOn: null,
	attachments: [],
	draftId: null,
	idempotencyKey: 'rent-nov-0001',
	...patch,
});
const undo = (key: string) => ({ date: '2026-11-06', reason: 'Paid twice', idempotencyKey: key });

describe('an entry a document posted changes only through its document (E3)', () => {
	it('refuses Reverse on its own page and says so on the voucher; a bank line’s entry and a hand entry reverse', async () => {
		const { service, books } = setup();
		const byHand = await service.postByHand(rentPaid(), owner);
		const fromBank = await service.postByHand(rentPaid({ idempotencyKey: 'rent-nov-0002' }), owner);
		const fromRefund = await service.postByHand(rentPaid({ idempotencyKey: 'rent-nov-0003' }), owner);
		Object.assign(books.vouchers[1] as JournalVoucher, { source: { type: 'bankLine', id: 'bl_1', number: null } });
		Object.assign(books.vouchers[2] as JournalVoucher, {
			source: { type: 'refundVoucher', id: 'rf_1', number: 'RF/26-27/000014' },
		});
		expect((await service.voucher(fromRefund.id)).postedByDocument).toBe(true);
		expect((await service.voucher(fromBank.id)).postedByDocument).toBe(false);
		expect((await service.voucher(byHand.id)).postedByDocument).toBe(false);
		await expect(service.reverseEntry(fromRefund.id, undo('undo-rf-0001'), owner)).rejects.toThrow(
			'voucher_posted_by_document',
		);
		await expect(service.reverseEntry(fromRefund.id, undo('undo-rf-0001'), owner)).rejects.toBeInstanceOf(
			BadRequestException,
		);
		expect((await service.reverseEntry(fromBank.id, undo('undo-bl-0001'), owner)).reversalOfId).toBe(fromBank.id);
		expect((await service.reverseEntry(byHand.id, undo('undo-hand-001'), owner)).reversalOfId).toBe(byHand.id);
		await expect(service.reverseEntry('jv_missing', undo('undo-none-01'), owner)).rejects.toBeInstanceOf(
			NotFoundException,
		);
		// A document undoing its own entry (year close, an import undone) still reverses it.
		expect((await service.reverse(fromRefund.id, undo('undo-doc-0001'), owner)).reversalOfId).toBe(fromRefund.id);
	});
});
