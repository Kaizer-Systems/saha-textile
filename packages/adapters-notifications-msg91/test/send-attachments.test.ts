import type { NotificationTemplate } from '@saha-textile/contracts';
import type {
	ConsentRepository,
	MessageOutboxRepository,
	NotificationAttachment,
	NotificationMessage,
	NotificationSettingsRepository,
	NotificationTemplateRepository,
} from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { Msg91NotificationAdapter } from '../src/msg91-notification.adapter.js';
import { claimsFrom, planFrom } from './plan-and-claims.js';

/** The tax invoice email as a caller sends it once it has the invoice PDF in hand. */
const invoicePdf: NotificationAttachment = {
	fileName: 'INV-25-26-000123.pdf',
	contentType: 'application/pdf',
	bytes: new TextEncoder().encode('%PDF-1.7 tax invoice'),
};

const build = (template: Partial<NotificationTemplate>) => {
	const updates: Record<string, unknown>[] = [];
	const outbox = {
		append: vi.fn(async (entry: Record<string, unknown>) => entry),
		claimSend: claimsFrom(() => null, []),
		updateStatus: vi.fn(async (input: Record<string, unknown>) => {
			updates.push(input);
		}),
	} as unknown as MessageOutboxRepository;
	const settings = {
		findSettings: vi.fn(async () => null),
		...planFrom(() => null),
	} as unknown as NotificationSettingsRepository;
	const templates = {
		findByKey: vi.fn(async () => ({ status: 'approved', ...template }) as NotificationTemplate),
	} as unknown as NotificationTemplateRepository;
	const consent = { findLatestForUser: vi.fn(async () => null) } as unknown as ConsentRepository;
	const fetchImpl = vi.fn(
		async (_url: string | URL, _init?: RequestInit) =>
			new Response('{"data":{"unique_id":"u-1"},"status":"success","hasError":false,"errors":{}}', {
				status: 200,
			}),
	);
	const adapter = new Msg91NotificationAdapter({
		config: { authKey: 'test-key', emailFromFor: () => 'orders@sahatextile.com', whatsappNumber: '919830000000' },
		settings,
		templates,
		outbox,
		consent,
		fetchImpl,
	});
	const sentBody = () => JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
	return { adapter, updates, fetchImpl, settings, sentBody };
};

const message = (overrides: Partial<NotificationMessage>): NotificationMessage => ({
	channel: 'email',
	category: 'transactional',
	templateKey: 'tax_invoice',
	destination: 'buyer@example.test',
	variables: { invoice_number: 'INV/25-26/000123' },
	...overrides,
});

describe('sending files with a message', () => {
	it('attaches the invoice PDF to the email and records MSG91’s message id', async () => {
		const { adapter, sentBody, updates } = build({
			key: 'tax_invoice',
			channel: 'email',
			emailTemplateId: 'email_tax_invoice',
		});
		const result = await adapter.send(message({ attachments: [invoicePdf] }));
		expect(result).toMatchObject({ status: 'sent', providerMessageId: 'u-1' });
		expect(sentBody()).toMatchObject({
			template_id: 'email_tax_invoice',
			attachments: [
				{
					fileName: 'INV-25-26-000123.pdf',
					file: `data:application/pdf;base64,${Buffer.from(invoicePdf.bytes).toString('base64')}`,
				},
			],
		});
		expect(updates.at(-1)).toMatchObject({ status: 'sent', providerMessageId: 'u-1', errorMessage: null });
	});

	it.each([
		['sms', 'msg91SmsTemplateId', '+919830012345'],
		['whatsapp', 'whatsappTemplateId', '+919830012345'],
	] as const)('refuses files on %s before any switch, plan or MSG91 call', async (channel, idField, to) => {
		const { adapter, fetchImpl, settings, updates } = build({ key: 'tax_invoice', channel, [idField]: 'id_1' });
		const result = await adapter.send(message({ channel, destination: to, attachments: [invoicePdf] }));
		expect(result.status).toBe('failed');
		expect(updates).toEqual([
			expect.objectContaining({
				status: 'failed',
				errorMessage: `Attachments go by email only, not by ${channel}`,
			}),
		]);
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(settings.reserveUsage).not.toHaveBeenCalled();
		expect(settings.findSettings).not.toHaveBeenCalled();
	});

	it('refuses files an email cannot carry, never writing their names or contents', async () => {
		const { adapter, fetchImpl, updates } = build({
			key: 'tax_invoice',
			channel: 'email',
			emailTemplateId: 'email_tax_invoice',
		});
		const big = { ...invoicePdf, bytes: new Uint8Array(11 * 1024 * 1024) };
		expect((await adapter.send(message({ attachments: [big] }))).status).toBe('failed');
		expect(updates[0]?.['errorMessage']).toBe('Attachments come to 11.0 MB; an email carries at most 10 MB');
		expect(JSON.stringify(updates)).not.toContain('INV-25-26-000123');
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('sends no attachments field when a message has none', async () => {
		const { adapter, sentBody } = build({
			key: 'tax_invoice',
			channel: 'email',
			emailTemplateId: 'email_tax_invoice',
		});
		await adapter.send(message({}));
		expect(sentBody()).not.toHaveProperty('attachments');
	});
});
