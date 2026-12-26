import type {
	CreatePaymentRequestInput,
	CreatedPaymentRequest,
	FoundPaymentRequest,
	PaymentRequestPort,
	PaymentRequestReach,
	PaymentRequestStatusReport,
} from '@saha-textile/core-domain';

/**
 * PayPal's test mode for the sandbox's demo orders (brief 16.5: "PayPal test mode abroad"). A foreign demo order
 * is paid the way a real one is: the admin sends a PayPal payment request from the order and Check payment status
 * records what PayPal captured. For hundreds of replayed orders there is no buyer to approve each one at PayPal,
 * so the demo-orders tool binds this port in PayPal's place: every request it makes is paid in full, in its own
 * currency, at the moment it is checked, with references that say they are test captures. Nothing goes to PayPal.
 */
export class PayPalTestRequests implements PaymentRequestPort {
	readonly gateway = 'paypal' as const;
	readonly stopsRequests = true;
	private readonly made = new Map<string, CreatePaymentRequestInput>();

	/** As PayPal: its invoice goes by email only. */
	requestReach(customer: Pick<CreatePaymentRequestInput['customer'], 'email' | 'mobile'>): PaymentRequestReach {
		return { email: !!customer.email, sms: false, needs: 'email' };
	}

	async createPaymentRequest(input: CreatePaymentRequestInput): Promise<CreatedPaymentRequest> {
		const gatewayRequestId = `TEST-INV2-${input.reference.replace(/[^A-Za-z0-9]/g, '')}`;
		this.made.set(gatewayRequestId, input);
		return {
			gatewayRequestId,
			url: `https://www.sandbox.paypal.com/invoice/p/#${gatewayRequestId}`,
			auditRecord: { mode: 'test', invoice_id: gatewayRequestId },
		};
	}

	async fetchPaymentRequestStatus(gatewayRequestId: string): Promise<PaymentRequestStatusReport> {
		const request = this.made.get(gatewayRequestId);
		if (!request) return { gatewayRequestId, state: 'unknown', payments: [], auditRecord: { mode: 'test' } };
		return {
			gatewayRequestId,
			state: 'paid',
			payments: [
				{
					gatewayReference: `TEST-CAPTURE-${gatewayRequestId.slice('TEST-INV2-'.length)}`,
					amountMinor: request.amountMinor,
					currency: request.currency,
					at: new Date().toISOString(),
					method: 'paypal',
				},
			],
			auditRecord: { mode: 'test', status: 'PAID' },
		};
	}

	/** Every request is answered as it is made, so none is ever looked up later. */
	async findPaymentRequest(): Promise<FoundPaymentRequest | null> {
		return null;
	}

	async cancelPaymentRequest(gatewayRequestId: string): Promise<void> {
		this.made.delete(gatewayRequestId);
	}
}
