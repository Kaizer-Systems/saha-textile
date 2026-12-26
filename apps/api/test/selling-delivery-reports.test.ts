import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_CONFIG } from '../src/config/app-config';
import { DeliveryReportsModule } from '../src/delivery-reports/delivery-reports.module';
import { MESSAGE_DELIVERY_RECORDER } from '../src/delivery-reports/delivery-reports.service';
import { SharedLimit, type SharedCounterStore } from '../src/infra/cluster/shared-limit';

/**
 * The address the message provider posts delivery reports to, called over HTTP with its own guard, reader and module:
 * who gets through, what is counted, and what is written on the outbox. Only the outbox's database and Redis are the
 * test's own.
 */
const KEY = 'unit-test-receipt-key';
const SMS = '/notifications/delivery-reports/sms';
const EMAIL = '/notifications/delivery-reports/email';
const delivered = { providerMessageId: 'm-1', outcome: 'delivered' };

const warn = vi.spyOn(Logger.prototype, 'warn');
let app: NestFastifyApplication | undefined;
beforeEach(() => {
	warn.mockReset().mockImplementation(() => undefined);
});
afterEach(async () => {
	await app?.close();
	app = undefined;
});

async function start(over: { key?: string | null; tries?: number; reports?: number; known?: string[] } = {}) {
	const counts = new Map<string, number>();
	const store: SharedCounterStore = {
		hit: async (key) => {
			const count = (counts.get(key) ?? 0) + 1;
			counts.set(key, count);
			return { count, resetInMs: 60_000 };
		},
		back: async (key) => void counts.set(key, (counts.get(key) ?? 0) - 1),
	};
	const recorded: unknown[] = [];
	const module = await Test.createTestingModule({
		imports: [
			{
				module: class Shared {},
				global: true,
				providers: [
					{
						provide: APP_CONFIG,
						useValue: {
							ops: { msg91ReceiptToken: over.key === undefined ? KEY : over.key },
							trustProxy: true,
							clientIpHeader: 'cf-connecting-ip',
							rateLimitMax: over.tries ?? 3,
							deliveryReportRateLimitMax: over.reports ?? 100,
						},
					},
					{ provide: SharedLimit, useValue: new SharedLimit(store) },
				],
				exports: [APP_CONFIG, SharedLimit],
			},
			DeliveryReportsModule,
		],
	})
		.overrideProvider(MESSAGE_DELIVERY_RECORDER)
		.useValue({
			recordDelivery: async (report: { providerMessageId: string }) => {
				recorded.push(report);
				return (over.known ?? ['m-1', 'm-2']).includes(report.providerMessageId) ? 'recorded' : 'unknown';
			},
		})
		.compile();
	app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { logger: false });
	await app.init();
	const post = async (url: string, payload: object, headers: Record<string, string> = {}) => {
		const answer = await (app as NestFastifyApplication).inject({
			method: 'POST',
			url,
			payload,
			headers: { 'cf-connecting-ip': '203.0.113.7', ...headers },
		});
		return { status: answer.statusCode, body: answer.json() as Record<string, unknown> };
	};
	const signed = (url: string, payload: object) => post(url, payload, { 'x-delivery-report-token': KEY });
	const count = (key: string) => counts.get(`saha-textile:limit:${key}`) ?? 0;
	return { post, signed, recorded, count };
}

describe('who may send delivery reports', () => {
	it('does not exist while no key is set', async () => {
		const { signed, recorded } = await start({ key: null });
		expect((await signed(SMS, delivered)).status).toBe(404);
		expect(recorded).toEqual([]);
	});

	it('takes the key from the header or, for a provider that can add none, from the address', async () => {
		const { post, signed, recorded } = await start();
		expect(await signed(SMS, delivered)).toEqual({ status: 200, body: { received: 1 } });
		expect((await post(`${SMS}?token=${KEY}`, delivered)).status).toBe(200);
		// Written twice in the address, the first one counts.
		expect((await post(`${SMS}?token=${KEY}&token=other`, delivered)).status).toBe(200);
		expect(recorded).toHaveLength(3);
	});

	it('answers a missing key and a wrong one alike, and writes nothing', async () => {
		const { post, recorded } = await start({ tries: 10 });
		const none = await post(SMS, delivered);
		const empty = await post(`${SMS}?token=`, delivered);
		const wrong = await post(SMS, delivered, { 'x-delivery-report-token': 'a-guess' });
		expect(none).toMatchObject({ status: 401 });
		expect(empty).toEqual(none);
		expect(wrong).toEqual(none);
		expect(recorded).toEqual([]);
	});

	it('refuses an address past its guesses even with the right key, and counts no right call against it', async () => {
		const { post, signed, count } = await start({ tries: 2 });
		for (let i = 0; i < 5; i += 1) expect((await signed(SMS, delivered)).status).toBe(200);
		expect(count('delivery-reports:203.0.113.7')).toBe(0);
		expect(count('delivery-reports')).toBe(5);
		const guess = { 'x-delivery-report-token': 'a-guess' };
		expect((await post(SMS, delivered, guess)).status).toBe(401);
		expect((await post(SMS, delivered, guess)).status).toBe(401);
		expect((await signed(SMS, delivered)).status).toBe(429);
		// A refused call takes no place, and another address is not held up by this one.
		expect(count('delivery-reports:203.0.113.7')).toBe(2);
		const other = { 'x-delivery-report-token': KEY, 'cf-connecting-ip': '203.0.113.8' };
		expect((await post(SMS, delivered, other)).status).toBe(200);
	});

	it('holds all right calls together to the reports’ own budget', async () => {
		const { signed, recorded } = await start({ reports: 2 });
		expect((await signed(SMS, delivered)).status).toBe(200);
		expect((await signed(EMAIL, delivered)).status).toBe(200);
		expect((await signed(SMS, delivered)).status).toBe(429);
		expect(recorded).toHaveLength(2);
	});
});

describe('what a call writes', () => {
	it('reads the shop’s own shape, one report or a list, with the provider’s words masked', async () => {
		const { signed, recorded } = await start();
		const failed = {
			providerMessageId: 'm-2',
			outcome: 'undelivered',
			reason: 'No mailbox for ananya@example.test',
		};
		expect((await signed(EMAIL, [delivered, failed])).body).toEqual({ received: 2 });
		expect(recorded).toEqual([
			{ providerMessageId: 'm-1', outcome: 'delivered', reason: null, channel: 'email' },
			{
				providerMessageId: 'm-2',
				outcome: 'undelivered',
				reason: 'No mailbox for a***@example.test',
				channel: 'email',
			},
		]);
		expect(warn).not.toHaveBeenCalled();
	});

	it('reads MSG91’s own shape by its channel', async () => {
		const { signed, recorded } = await start();
		expect((await signed(SMS, { requestId: 'm-1', status: 9, failureReason: 'NDNC number' })).status).toBe(200);
		expect(recorded).toEqual([
			{ providerMessageId: 'm-1', outcome: 'undelivered', reason: 'NDNC number', channel: 'sms' },
		]);
	});

	it('logs how many named no message, and never says so in the answer', async () => {
		const { signed } = await start({ known: ['m-1'] });
		const answer = await signed(SMS, [delivered, { providerMessageId: 'm-9', outcome: 'delivered' }]);
		expect(answer).toEqual({ status: 200, body: { received: 2 } });
		expect(warn.mock.calls).toEqual([['1 of 2 sms delivery reports named no message']]);
	});

	it('refuses a body in no known shape and a channel with no reports', async () => {
		const { signed, recorded } = await start();
		expect(await signed(SMS, { hello: 'there' })).toMatchObject({
			status: 400,
			body: { message: 'Not a delivery report' },
		});
		expect((await signed('/notifications/delivery-reports/whatsapp', delivered)).status).toBe(400);
		expect(recorded).toEqual([]);
	});
});
