import { NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { BanksModule } from '../src/banks/banks.module';
import { StatementLineRemovalController, StatementLineRemovalService } from '../src/banks/statement-line-removal';

/**
 * A statement line imported by mistake taken out (FY 2025-26 audit V-15): never one accepted against entries, never
 * one of another account, and what was taken out kept in the edit log.
 */

const at = '2026-05-02T06:00:00.000Z';
const now = new Date(at);
const STEP = { session: 'the step' };
const accountant = { userId: 'adm_acc', permissions: ['accounts.edit'] } as never;
const line = (over: Record<string, unknown> = {}) => ({
	id: 'bl_1',
	bankAccountId: 'bank_hdfc',
	date: '2026-03-31',
	description: 'NEFT from the wrong file',
	reference: 'N123',
	outPaise: 0,
	inPaise: 500_000,
	importId: 'imp_7',
	status: 'unmatched',
	...over,
});

function build(found: unknown, options: { takenOut?: boolean; then?: unknown } = {}) {
	// Read once before the line is taken out, and once more when it wasn't.
	const reads = [found, options.then];
	const statements = {
		line: vi.fn(async () => reads.shift()),
		removeLine: vi.fn(async () => options.takenOut ?? true),
	};
	const audit = { append: vi.fn(async () => undefined) };
	const transactions = { withTransaction: async (work: (context: object) => Promise<unknown>) => work(STEP) };
	const service = new StatementLineRemovalService(statements as never, audit as never, transactions as never);
	return { service, statements, audit };
}

describe('taking out a statement line (V-15)', () => {
	it('takes out a line not accepted, and logs what it held', async () => {
		for (const status of ['unmatched', 'suggested', 'rejected']) {
			const { service, statements, audit } = build(line({ status }));
			await service.remove('bank_hdfc', 'bl_1', accountant, now);
			expect(statements.removeLine).toHaveBeenCalledWith('bl_1', STEP);
			expect(audit.append).toHaveBeenCalledWith(
				expect.objectContaining({
					actorUserId: 'adm_acc',
					action: 'accounts.bank_line.remove',
					entityType: 'bankLine',
					entityId: 'bl_1',
					retentionTier: 'books',
					metadata: {
						bankAccountId: 'bank_hdfc',
						importId: 'imp_7',
						date: '2026-03-31',
						description: 'NEFT from the wrong file',
						reference: 'N123',
						outPaise: 0,
						inPaise: 500_000,
					},
					createdAt: at,
				}),
				STEP,
			);
		}
		const nobody = build(line());
		await nobody.service.remove('bank_hdfc', 'bl_1', undefined);
		expect(nobody.audit.append).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: null }), STEP);
	});

	it('refuses a line accepted against entries, one of another account, and one not there', async () => {
		const accepted = build(line({ status: 'accepted' }));
		await expect(accepted.service.remove('bank_hdfc', 'bl_1', accountant, now)).rejects.toMatchObject({
			response: { message: 'bank_line_accepted' },
		});
		expect(accepted.statements.removeLine).not.toHaveBeenCalled();
		for (const found of [line({ bankAccountId: 'bank_sbi' }), null]) {
			const { service, statements, audit } = build(found);
			const removing = service.remove('bank_hdfc', 'bl_1', accountant, now);
			await expect(removing).rejects.toBeInstanceOf(NotFoundException);
			await expect(removing).rejects.toMatchObject({ response: { message: 'bank_line_not_found' } });
			expect([statements.removeLine.mock.calls.length, audit.append.mock.calls.length]).toEqual([0, 0]);
		}
	});

	it('takes nothing out, and logs nothing, when the line was matched or taken out since it was read', async () => {
		const matched = build(line(), { takenOut: false, then: line({ status: 'accepted' }) });
		await expect(matched.service.remove('bank_hdfc', 'bl_1', accountant, now)).rejects.toMatchObject({
			response: { message: 'bank_line_accepted' },
		});
		const gone = build(line(), { takenOut: false, then: null });
		await expect(gone.service.remove('bank_hdfc', 'bl_1', accountant, now)).rejects.toMatchObject({
			response: { message: 'bank_line_not_found' },
		});
		expect([matched.audit.append.mock.calls.length, gone.audit.append.mock.calls.length]).toEqual([0, 0]);
	});

	it('is a route under the bank accounts, with accounts.edit, wired into the banks module', async () => {
		const removal = { remove: vi.fn(async () => undefined) };
		const c = new StatementLineRemovalController(removal as never);
		await c.remove('bank_hdfc', 'bl_1', accountant);
		await c.remove('bank_hdfc', 'bl_1');
		expect(removal.remove.mock.calls).toEqual([
			['bank_hdfc', 'bl_1', accountant],
			['bank_hdfc', 'bl_1', undefined],
		]);
		expect(new Reflector().get(PERMISSIONS_KEY, StatementLineRemovalController.prototype.remove)).toEqual([
			'accounts.edit',
		]);
		expect(Reflect.getMetadata('controllers', BanksModule)).toContain(StatementLineRemovalController);
		expect(Reflect.getMetadata('providers', BanksModule)).toContain(StatementLineRemovalService);
	});
});
