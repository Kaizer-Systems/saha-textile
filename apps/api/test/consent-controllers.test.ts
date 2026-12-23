import { UnauthorizedException } from '@nestjs/common';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { acceptFormBodies } from '../src/common/form-body';
import { AccountOffersController } from '../src/consent/account-offers.controller';
import { AdminCustomerOffersController } from '../src/consent/admin-customer-offers.controller';
import { NewsletterController, OffersController } from '../src/consent/offers.controller';
import { consentMeta } from '../src/consent/request-meta';

const principal = { userId: 'cus_1', sessionId: 's1' } as never;
const request = (extra: Record<string, unknown> = {}) =>
	({ ip: '1.2.3.4', headers: { 'user-agent': 'Browser' }, query: {}, ...extra }) as never;

describe('who asked, for the proof', () => {
	it('takes the language from the body, else the address, and keeps only text user agents', () => {
		expect(consentMeta(request(), { locale: 'bn', requestKey: 'k' })).toEqual({
			ip: '1.2.3.4',
			userAgent: 'Browser',
			locale: 'bn',
			requestKey: 'k',
		});
		expect(consentMeta(request({ query: { locale: 'bn' } }))).toMatchObject({ locale: 'bn', requestKey: null });
		expect(consentMeta(request({ query: undefined, headers: { 'user-agent': ['a', 'b'] } }))).toMatchObject({
			locale: 'en',
			userAgent: null,
		});
	});
});

describe('form bodies (a mail app’s one-click Unsubscribe)', () => {
	it('reads a form body as plain fields', async () => {
		const app = Fastify();
		acceptFormBodies(app);
		app.post('/echo', async (req) => req.body);
		const answer = await app.inject({
			method: 'POST',
			url: '/echo',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			payload: 'List-Unsubscribe=One-Click',
		});
		expect(answer.json()).toEqual({ 'List-Unsubscribe': 'One-Click' });
		await app.close();
	});
});

describe('Account › Notifications routes', () => {
	it('reads and saves the signed-in customer’s own switches', async () => {
		const consents = { accountView: vi.fn(async () => 'view'), setFromAccount: vi.fn(async () => 'saved') };
		const controller = new AccountOffersController(consents as never);
		expect(await controller.get(principal)).toBe('view');
		const body = { channel: 'email' as const, on: true };
		expect(await controller.set(body, principal, request())).toBe('saved');
		expect(consents.setFromAccount).toHaveBeenCalledWith('cus_1', body, expect.objectContaining({ ip: '1.2.3.4' }));
		expect(() => controller.get(undefined)).toThrow(UnauthorizedException);
		expect(() => controller.set(body, undefined, request())).toThrow(UnauthorizedException);
	});
});

describe('the stop page and newsletter routes', () => {
	const limits = { enforce: vi.fn(async () => {}) };

	it('counts every call in the shared limit and hands each to the consent service', async () => {
		const consents = {
			linkStatus: vi.fn(async () => 'status'),
			stopByLink: vi.fn(async () => 'stopped'),
			undo: vi.fn(async () => 'undone'),
			resume: vi.fn(async () => 'resumed'),
			oneClick: vi.fn(async () => {}),
		};
		const controller = new OffersController(consents as never, limits as never);
		expect(await controller.link({ token: 't'.repeat(20) }, request())).toBe('status');
		expect(await controller.stop({ token: 't'.repeat(20), scope: 'all' }, request())).toBe('stopped');
		expect(await controller.undo({ undoToken: 'u'.repeat(20) }, request())).toBe('undone');
		expect(await controller.resume({ token: 't'.repeat(20) }, request())).toBe('resumed');
		await controller.oneClick({ token: 't'.repeat(20) }, request());
		expect(consents.oneClick).toHaveBeenCalledWith('t'.repeat(20));
		expect(limits.enforce).toHaveBeenCalledTimes(5);
		expect(limits.enforce).toHaveBeenCalledWith('offers_link', { ip: '1.2.3.4' });
	});

	it('counts a guest’s subscription by address and network, a signed-in one by account', async () => {
		const newsletter = { subscribe: vi.fn(async () => 'ok'), confirm: vi.fn(async () => 'confirmed') };
		const controller = new NewsletterController(newsletter as never, limits as never);
		limits.enforce.mockClear();
		expect(await controller.subscribe({ email: ' A@X.in ' }, undefined, request())).toBe('ok');
		expect(limits.enforce).toHaveBeenLastCalledWith('newsletter_subscribe', {
			identifier: 'a@x.in',
			ip: '1.2.3.4',
		});
		await controller.subscribe({}, principal, request());
		expect(limits.enforce).toHaveBeenLastCalledWith('newsletter_subscribe', { identifier: 'cus_1', ip: '1.2.3.4' });
		expect(newsletter.subscribe).toHaveBeenLastCalledWith({}, 'cus_1', expect.anything());
		await controller.subscribe({}, undefined, request());
		expect(limits.enforce).toHaveBeenLastCalledWith('newsletter_subscribe', { identifier: '', ip: '1.2.3.4' });
		expect(await controller.confirm({ token: 'c'.repeat(20) }, request())).toBe('confirmed');
	});
});

describe('the admin Offers tab routes', () => {
	it('reads the tab, and stops in the staff member’s name', async () => {
		const consents = { adminView: vi.fn(async () => 'tab'), adminStop: vi.fn(async () => 'stopped') };
		const staff = { findById: vi.fn(async () => ({ displayName: ' Manager ', email: 'm@x.in' })) };
		const controller = new AdminCustomerOffersController(consents as never, staff as never);
		expect(await controller.get('cus_1', { page: 1, pageSize: 20 })).toBe('tab');
		const body = { channels: ['sms' as const], how: 'phone' as const };
		const admin = { userId: 'adm_1', sessionId: 's' } as never;
		expect(await controller.stop('cus_1', body, admin)).toBe('stopped');
		expect(consents.adminStop).toHaveBeenLastCalledWith(
			'cus_1',
			body,
			{ id: 'adm_1', name: 'Manager' },
			{
				page: 1,
				pageSize: 20,
			},
		);
		staff.findById.mockResolvedValueOnce({ displayName: '', email: 'm@x.in' });
		await controller.stop('cus_1', body, admin);
		expect(consents.adminStop).toHaveBeenLastCalledWith(
			'cus_1',
			body,
			{ id: 'adm_1', name: 'm@x.in' },
			expect.anything(),
		);
		staff.findById.mockResolvedValueOnce(null as never);
		await controller.stop('cus_1', body, admin);
		expect(consents.adminStop).toHaveBeenLastCalledWith(
			'cus_1',
			body,
			{ id: 'adm_1', name: 'adm_1' },
			expect.anything(),
		);
		await expect(controller.stop('cus_1', body, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
	});
});
