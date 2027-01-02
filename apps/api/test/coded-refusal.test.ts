import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { readOrderSettings } from '@saha-textile/contracts';
import { DocumentRenderError, orderSettingsInUse } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { codedRefusal, namesInWords, refuseOlderCopy, staleSaveRefusal } from '../src/common/coded-refusal';
import { HttpExceptionFilter } from '../src/common/http-exception.filter';

/** What the filter actually puts on the wire. */
function render(exception: unknown): { status: number; error: Record<string, unknown> } {
	const sent: { status: number; body: Record<string, unknown> } = { status: 0, body: {} };
	const reply = {
		status(code: number) {
			sent.status = code;
			return this;
		},
		header() {
			return this;
		},
		send(body: Record<string, unknown>) {
			sent.body = body;
			return this;
		},
	};
	const host = {
		switchToHttp: () => ({
			getRequest: () => ({ id: 'req_test', method: 'POST', url: '/admin/fx/settings' }),
			getResponse: () => reply,
		}),
	} as unknown as ArgumentsHost;
	new HttpExceptionFilter().catch(exception, host);
	return { status: sent.status, error: sent.body.error as Record<string, unknown> };
}

describe('a fault the answer names: an order setting that cannot be read (owner, 25 Dec 2026), a PDF not drawn', () => {
	it('answers 503 with the setting’s name, and never what was saved in it', () => {
		const settings = orderSettingsInUse(readOrderSettings({ paymentLinkDays: 'ten days' }));
		let thrown: unknown;
		try {
			void settings.paymentLinkDays;
		} catch (error) {
			thrown = error;
		}
		const answer = render(thrown);
		expect(answer.status).toBe(503);
		expect(answer.error.issues).toEqual([
			{
				path: ['settings'],
				message: 'An order setting cannot be read',
				code: 'order_settings_unreadable',
				params: { setting: 'paymentLinkDays' },
			},
		]);
		expect(JSON.stringify(answer.error)).not.toContain('ten days');
	});

	it('names a PDF the server could not draw, which is no fault of the request', () => {
		for (const fault of ['document_too_large', 'document_too_slow'] as const) {
			const answer = render(new DocumentRenderError(fault));
			expect(answer.status).toBe(503);
			expect(answer.error.issues).toEqual([
				{ path: ['document'], message: 'The PDF could not be drawn', code: fault },
			]);
		}
	});

	it('leaves any other failure a plain 500', () => {
		expect(render(new Error('disk full'))).toMatchObject({ status: 500, error: { code: 'internal', issues: [] } });
		expect(render('a thrown word')).toMatchObject({ status: 500, error: { code: 'internal', issues: [] } });
	});
});

describe('coded refusals reach the admin (shipping rules brief: stale saves, super admin only)', () => {
	it('keeps the status and carries the stable code in issues', () => {
		const forbidden = render(
			new ForbiddenException(codedRefusal('super_admin_only', 'Only a super admin can change the markup')),
		);
		expect(forbidden.status).toBe(403);
		expect(forbidden.error.issues).toEqual([
			{ path: ['request'], message: 'Only a super admin can change the markup', code: 'super_admin_only' },
		]);

		const conflict = render(
			new ConflictException(codedRefusal('stale_revision', 'Someone else saved this first', 'revision')),
		);
		expect(conflict.status).toBe(409);
		expect(conflict.error.issues).toMatchObject([{ path: ['revision'], code: 'stale_revision' }]);

		const missing = render(
			new NotFoundException(codedRefusal('unknown_category', 'Category not found', 'categoryId')),
		);
		expect(missing.status).toBe(404);
		expect(missing.error.issues).toMatchObject([{ code: 'unknown_category' }]);
	});

	it('names who saved first and when on a stale save, and keeps only plain values', () => {
		const clash = render(
			staleSaveRefusal(
				'Someone else saved this first',
				{ by: 'adm_2', byName: 'Manager', at: '2026-11-19T19:28:00.000Z' },
				'adm_1',
			),
		);
		expect(clash.status).toBe(409);
		expect(clash.error.issues).toEqual([
			{
				path: ['revision'],
				message: 'Someone else saved this first',
				code: 'stale_revision',
				params: { changedAt: '2026-11-19T19:28:00.000Z', changedBy: 'Manager' },
			},
		]);

		const self = render(
			staleSaveRefusal('Someone else saved this first', { by: 'adm_1', byName: 'Moulik', at: null }, 'adm_1'),
		);
		expect(self.error.issues).toMatchObject([{ params: { changedBy: 'Moulik', changedByYou: 1 } }]);

		const unknown = render(
			staleSaveRefusal('Someone else saved this first', { by: null, byName: null, at: null }, 'adm_1'),
		);
		expect((unknown.error.issues as Array<Record<string, unknown>>)[0]).not.toHaveProperty('params');

		// Only short strings and finite numbers pass; anything else a body carries is dropped.
		const odd = render(
			new ConflictException({
				issues: [
					{
						path: 'revision',
						message: 'x',
						code: 'stale_revision',
						params: { nested: { a: 1 }, list: [1], long: 'x'.repeat(121), ok: 'yes', n: Number.NaN },
					},
				],
			}),
		);
		expect(odd.error.issues).toMatchObject([{ params: { ok: 'yes' } }]);
		expect((odd.error.issues as Array<{ params: Record<string, unknown> }>)[0]?.params).toEqual({ ok: 'yes' });
	});

	it('is why a bare top-level code was not enough: the filter drops it', () => {
		const lost = render(new ForbiddenException({ code: 'super_admin_only', message: 'Only a super admin' }));
		expect(lost.error.code).toBe('forbidden');
		expect(JSON.stringify(lost.error)).not.toContain('super_admin_only');
	});
});

describe('names in a refusal’s sentence', () => {
	it('stand one after another, and a list too long for the filter ends at a whole name', () => {
		expect(namesInWords(['ST-KAT-01', 'ST-KAT-02'])).toBe('ST-KAT-01, ST-KAT-02');
		const skus = Array.from({ length: 30 }, (_, row) => `ST-KAT-${row + 10}`);
		const said = namesInWords(skus);
		expect(said).toBe(`${skus.slice(0, 10).join(', ')}, …`);
		const sent = render(new ConflictException(codedRefusal('cart_problems', 'x', 'lines', { skus: said })));
		expect(sent.error.issues).toMatchObject([{ params: { skus: said } }]);
	});
});

describe('a form made from an older copy of its record', () => {
	const COPY = '2026-12-31T10:00:00.000Z';

	it('goes through with the copy that is stored, also when nobody has saved one yet', () => {
		expect(() => refuseOlderCopy(COPY, COPY)).not.toThrow();
		expect(() => refuseOlderCopy(null, null)).not.toThrow();
	});

	it.each([
		['somebody saved it since', COPY, '2026-12-31T10:05:00.000Z'],
		['somebody saved the first one', null, COPY],
		['it is no longer there', COPY, null],
	])('is refused when %s, and says nothing of what is stored', (_when, expected, stored) => {
		let thrown: unknown;
		try {
			refuseOlderCopy(expected, stored);
		} catch (error) {
			thrown = error;
		}
		const answer = render(thrown);
		expect(answer.status).toBe(409);
		expect(answer.error.issues).toEqual([
			{ path: ['expectedUpdatedAt'], message: 'Someone else saved this first', code: 'stale_revision' },
		]);
	});
});
