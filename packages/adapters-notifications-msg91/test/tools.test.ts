import { describe, expect, it, vi } from 'vitest';

import { Msg91HttpClient } from '../src/client.js';
import { sendEmailViaMsg91 } from '../src/tools/email.tool.js';
import { dispatchMsg91Tool } from '../src/tools/registry.js';
import { flowMessageId, isWebAddress, normalizeE164Digits, sendSmsFlowViaMsg91 } from '../src/tools/sms-flow.tool.js';
import { sendWhatsappViaMsg91 } from '../src/tools/whatsapp.tool.js';
import type { Msg91AdapterConfig, Msg91ToolDispatch } from '../src/types.js';

const sent = { ok: true, providerMessageId: 'p1', errorMessage: null, httpStatus: 200 };

const recorder = () => {
	const postJson = vi.fn(async (_url: string, _body: unknown) => sent);
	return { postJson, client: { postJson } as unknown as Msg91HttpClient };
};

const config: Msg91AdapterConfig = {
	authKey: 'test-key',
	emailFromFor: (templateKey) =>
		templateKey === 'back_in_stock' ? 'notifications@sahatextile.com' : 'no-reply@sahatextile.com',
};

const dispatch = (overrides: Partial<Msg91ToolDispatch>): Msg91ToolDispatch => ({
	tool: 'email.send',
	templateKey: 'otp_login',
	providerTemplateId: 'tpl_1',
	destination: 'buyer@example.test',
	variables: { code: 123456, name: 'Asha' },
	...overrides,
});

const bodyOf = (postJson: ReturnType<typeof recorder>['postJson']) =>
	postJson.mock.calls[0]?.[1] as Record<string, unknown>;

describe('email tool', () => {
	it('sends text variables and leaves optional settings out', async () => {
		const { client, postJson } = recorder();
		await sendEmailViaMsg91(client, config, dispatch({}));
		expect(bodyOf(postJson)).toEqual({
			recipients: [{ to: [{ email: 'buyer@example.test' }], variables: { code: '123456', name: 'Asha' } }],
			from: { email: 'no-reply@sahatextile.com' },
			template_id: 'tpl_1',
		});
	});

	it('keeps an order email’s item list and yes/no flags as JSON (Handlebars #each and #if)', async () => {
		const { client, postJson } = recorder();
		await sendEmailViaMsg91(
			client,
			config,
			dispatch({
				templateKey: 'order_confirmed',
				variables: {
					order_number: 'ST-2611-482190',
					items: [{ name: 'Red Banarasi', quantity: 2, total: '₹20,400' }],
					has_cancel_note: false,
				},
			}),
		);
		expect(bodyOf(postJson)).toMatchObject({
			recipients: [
				{
					variables: {
						order_number: 'ST-2611-482190',
						items: [{ name: 'Red Banarasi', quantity: '2', total: '₹20,400' }],
						has_cancel_note: false,
					},
				},
			],
		});
	});

	it("sends from the address of the template's group", async () => {
		const { client, postJson } = recorder();
		await sendEmailViaMsg91(client, config, dispatch({ templateKey: 'back_in_stock' }));
		expect(bodyOf(postJson)).toMatchObject({ from: { email: 'notifications@sahatextile.com' } });
	});

	it('sends files as base64 data URIs, the files themselves', async () => {
		const { client, postJson } = recorder();
		const bytes = new TextEncoder().encode('%PDF-1.7');
		await sendEmailViaMsg91(
			client,
			config,
			dispatch({
				templateKey: 'tax_invoice',
				attachments: [{ fileName: 'INV-25-26-000123.pdf', contentType: 'application/pdf', bytes }],
			}),
		);
		expect(bodyOf(postJson)['attachments']).toEqual([
			{
				fileName: 'INV-25-26-000123.pdf',
				file: `data:application/pdf;base64,${Buffer.from(bytes).toString('base64')}`,
			},
		]);
	});

	it('leaves attachments out when the list is empty', async () => {
		const { client, postJson } = recorder();
		await sendEmailViaMsg91(client, config, dispatch({ attachments: [] }));
		expect(bodyOf(postJson)).not.toHaveProperty('attachments');
	});

	it('adds the sender name and domain when configured', async () => {
		const { client, postJson } = recorder();
		await sendEmailViaMsg91(
			client,
			{ ...config, emailFromName: 'Saha Textile', emailDomain: 'mail.sahatextile.com' },
			dispatch({}),
		);
		expect(bodyOf(postJson)).toMatchObject({
			from: { name: 'Saha Textile' },
			domain: 'mail.sahatextile.com',
		});
	});
});

describe('SMS flow tool', () => {
	it('strips a mobile to digits', () => {
		expect(normalizeE164Digits('+91 98300-12345')).toBe('919830012345');
	});

	it('sends the id under both names, and no sender unless configured', async () => {
		const { client, postJson } = recorder();
		await sendSmsFlowViaMsg91(client, config, dispatch({ tool: 'sms.flow', destination: '+919830012345' }));
		expect(postJson.mock.calls[0]?.[0]).toBe('https://control.msg91.com/api/v5/flow');
		expect(bodyOf(postJson)).toEqual({
			template_id: 'tpl_1',
			flow_id: 'tpl_1',
			short_url: '0',
			recipients: [{ mobiles: '919830012345', code: '123456', name: 'Asha' }],
		});
	});

	it('asks MSG91 to shorten the link when a variable carries a web address', async () => {
		const { client, postJson } = recorder();
		await sendSmsFlowViaMsg91(
			client,
			config,
			dispatch({
				tool: 'sms.flow',
				destination: '+919830012345',
				variables: {
					order_number: 'ST2611482190',
					order_url: 'https://sahatextile.com/en/account/orders/ST-2611-482190',
				},
			}),
		);
		// The address goes whole; MSG91 sends the customer https://m.9m.io/SAHAT/<code> in its place.
		expect(bodyOf(postJson)).toMatchObject({
			short_url: '1',
			recipients: [
				{
					mobiles: '919830012345',
					order_number: 'ST2611482190',
					order_url: 'https://sahatextile.com/en/account/orders/ST-2611-482190',
				},
			],
		});
	});

	it('shortens nothing in an SMS without a link, such as a code or the last digits of a number', async () => {
		const { client, postJson } = recorder();
		await sendSmsFlowViaMsg91(
			client,
			config,
			dispatch({ tool: 'sms.flow', variables: { var: '4417', note: 'see sahatextile.com', amount: 23_050 } }),
		);
		expect(bodyOf(postJson)['short_url']).toBe('0');
	});

	it('takes a whole http or https address as a link, and nothing else', () => {
		expect(isWebAddress('https://sahatextile.com/pay/abc')).toBe(true);
		expect(isWebAddress('HTTP://localhost:4200/pay/abc')).toBe(true);
		expect(isWebAddress('sahatextile.com/pay/abc')).toBe(false);
		expect(isWebAddress('Pay at https://sahatextile.com/pay/abc')).toBe(false);
		expect(isWebAddress('https://sahatextile.com/a b')).toBe(false);
		expect(isWebAddress('https://')).toBe(false);
	});

	it('sends text only: an email-only list or flag never reaches a DLT template', async () => {
		const { client, postJson } = recorder();
		await sendSmsFlowViaMsg91(
			client,
			config,
			dispatch({
				tool: 'sms.flow',
				destination: '+919830012345',
				variables: { order_number: 'ST2611482190', amount: 23_050, items: [{ name: 'x' }], has_refund: true },
			}),
		);
		expect(bodyOf(postJson)['recipients']).toEqual([
			{ mobiles: '919830012345', order_number: 'ST2611482190', amount: '23050' },
		]);
	});

	it('keeps the id of the Flow answer MSG91 documents, and never the words of a refusal', async () => {
		const answering = (status: number, answer: unknown) =>
			new Msg91HttpClient({
				authKey: 'test-key',
				fetchImpl: async () => new Response(JSON.stringify(answer), { status }),
			});
		const sms = dispatch({ tool: 'sms.flow', destination: '+919830012345' });
		const id = '5e1e93cad6fc054d8e759a5b';
		expect(await sendSmsFlowViaMsg91(answering(200, { message: id, type: 'success' }), config, sms)).toEqual({
			ok: true,
			providerMessageId: id,
			errorMessage: null,
			httpStatus: 200,
		});
		// A refused send's `message` holds words, or even an id-like value: never kept.
		expect(
			await sendSmsFlowViaMsg91(answering(200, { type: 'error', message: 'Invalid template' }), config, sms),
		).toMatchObject({ ok: false, providerMessageId: null });
		expect(await sendSmsFlowViaMsg91(answering(401, { type: 'error', message: id }), config, sms)).toMatchObject({
			ok: false,
			providerMessageId: null,
		});
		// Taken, but `message` is not an id: no id rather than a sentence.
		expect(
			await sendSmsFlowViaMsg91(
				answering(200, { type: 'success', message: 'Message sent successfully' }),
				config,
				sms,
			),
		).toMatchObject({ ok: true, providerMessageId: null });
	});

	it('reads an id only from a successful Flow answer whose message is 24 hexadecimal characters', () => {
		expect(flowMessageId({ type: 'success', message: '5E1E93CAD6FC054D8E759A5B' })).toBe(
			'5E1E93CAD6FC054D8E759A5B',
		);
		for (const answer of [
			null,
			'5e1e93cad6fc054d8e759a5b',
			{ type: 'error', message: '5e1e93cad6fc054d8e759a5b' },
			{ type: 'success' },
			{ type: 'success', message: 12 },
			{ type: 'success', message: '5e1e93cad6fc054d8e759a5' },
			{ type: 'success', message: '5e1e93cad6fc054d8e759a5bc' },
			{ type: 'success', message: '5e1e93cad6fc054d8e759a5g' },
			{ type: 'success', message: ' 5e1e93cad6fc054d8e759a5b' },
		]) {
			expect(flowMessageId(answer)).toBeNull();
		}
	});

	it('passes the DLT sender when configured', async () => {
		const { client, postJson } = recorder();
		await sendSmsFlowViaMsg91(client, { ...config, senderId: 'SAHAT' }, dispatch({ tool: 'sms.flow' }));
		expect(bodyOf(postJson)['sender']).toBe('SAHAT');
	});
});

describe('WhatsApp tool', () => {
	const whatsapp = { ...config, whatsappNumber: '+91 98300 00000' };

	it('fails without a configured number and without calling MSG91', async () => {
		const { client, postJson } = recorder();
		const result = await sendWhatsappViaMsg91(client, config, dispatch({ tool: 'whatsapp.outbound' }));
		expect(result).toMatchObject({ ok: false, errorMessage: 'MSG91_WHATSAPP_NUMBER is not configured' });
		expect(postJson).not.toHaveBeenCalled();
	});

	it('sends the variables as body parameters', async () => {
		const { client, postJson } = recorder();
		await sendWhatsappViaMsg91(
			client,
			whatsapp,
			dispatch({ tool: 'whatsapp.outbound', destination: '+919830012345' }),
		);
		expect(bodyOf(postJson)).toMatchObject({
			integrated_number: '919830000000',
			payload: {
				to: '919830012345',
				template: {
					name: 'tpl_1',
					components: [
						{
							type: 'body',
							parameters: [
								{ type: 'text', text: '123456' },
								{ type: 'text', text: 'Asha' },
							],
						},
					],
				},
			},
		});
	});

	it('leaves components out when there are no variables', async () => {
		const { client, postJson } = recorder();
		await sendWhatsappViaMsg91(client, whatsapp, dispatch({ tool: 'whatsapp.outbound', variables: {} }));
		const payload = bodyOf(postJson)['payload'] as { template: object };
		expect(payload.template).not.toHaveProperty('components');
	});
});

describe('tool registry', () => {
	it.each([
		['email.send', 'https://control.msg91.com/api/v5/email/send'],
		['sms.flow', 'https://control.msg91.com/api/v5/flow'],
		['whatsapp.outbound', 'https://control.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/'],
	] as const)('routes %s', async (tool, url) => {
		const { client, postJson } = recorder();
		await dispatchMsg91Tool(client, { ...config, whatsappNumber: '919830000000' }, dispatch({ tool }));
		expect(postJson.mock.calls[0]?.[0]).toBe(url);
	});

	it('refuses a tool it does not know', async () => {
		const { client, postJson } = recorder();
		const result = await dispatchMsg91Tool(client, config, dispatch({ tool: 'fax.send' as never }));
		expect(result).toEqual({
			ok: false,
			providerMessageId: null,
			errorMessage: 'Unknown MSG91 tool: fax.send',
			httpStatus: 0,
		});
		expect(postJson).not.toHaveBeenCalled();
	});
});
