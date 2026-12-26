import type { EDocCancelReason, EWayBillPartB, GstinDetails, NotificationChannel } from '@saha-textile/contracts';
import {
	type CommunicationSendGate,
	type EInvoiceGateway,
	type EInvoiceResult,
	type EWayBillGateway,
	type EWayBillResult,
	type MobileCountryCheck,
	type NotificationKind,
	type NotificationMessage,
	type NotificationPort,
	type NotificationReadiness,
	type NotificationResult,
	type NotificationSendCheck,
	type NotificationStop,
	type SandboxStore,
	smsCountryNotOffered,
} from '@saha-textile/core-domain';

/**
 * The sandbox's stand-ins for every outside service (sandbox brief S4, "swapped, not just switched
 * off"). Each records what the real one would have been sent in the outbox the portal shows as
 * "Would have sent", and answers the way the service would, with numbers that say they are made up.
 * Bound at start-up in sandbox mode, so there is no code path from the sandbox to MSG91 or the IRP.
 */

/** `rahul@example.test` → `ra•••@example.test`; `+919876543210` → `+91•••••3210`. Enough to find your own. */
export function maskDestination(destination: string): string {
	const at = destination.indexOf('@');
	if (at > 0) return `${destination.slice(0, Math.min(2, at))}•••${destination.slice(at)}`;
	return destination.length > 7 ? `${destination.slice(0, 3)}•••••${destination.slice(-4)}` : '•••';
}

const now = () => new Date().toISOString();
const madeUp = (prefix: string) => `${prefix}${Date.now().toString(36).toUpperCase()}`;

/** Messages (SMS, email, WhatsApp): recorded, never sent. Settings › Communications switches still apply. */
export class SandboxNotificationOutbox implements NotificationPort, NotificationSendCheck, NotificationReadiness {
	constructor(
		private readonly store: Pick<SandboxStore, 'recordOutbox'>,
		private readonly gate: Pick<CommunicationSendGate, 'allows'> | null = null,
		private readonly countries: MobileCountryCheck | null = null,
	) {}

	async send(message: NotificationMessage): Promise<NotificationResult> {
		const off =
			(await this.stoppedNow(message)) ??
			((await smsCountryNotOffered(message, this.countries)) ? 'suppressed_country_not_offered' : null);
		if (off) return { status: off, providerMessageId: null, outboxEntryId: madeUp('SBX') };
		const entry = await this.store.recordOutbox({
			kind: message.channel,
			to: maskDestination(message.destination),
			subject: message.templateKey,
			details: { category: message.category, ...(message.variables ?? {}) },
		});
		return { status: 'sent', providerMessageId: `sandbox_${entry.id}`, outboxEntryId: entry.id };
	}

	async isChannelEnabled(_channel: NotificationChannel): Promise<boolean> {
		return true;
	}

	/** What `send` goes by: only Settings › Communications can stop a message in the sandbox. */
	async stoppedNow(kind: NotificationKind): Promise<Extract<NotificationStop, 'suppressed_use_disabled'> | null> {
		return this.gate && !(await this.gate.allows(kind.templateKey, kind.channel))
			? 'suppressed_use_disabled'
			: null;
	}

	/** Needs no template: the sandbox sends nothing. */
	async canGo(kind: NotificationKind): Promise<boolean> {
		return !(await this.stoppedNow(kind));
	}
}

/** E-invoices: what the IRP would have received; the IRN and acknowledgement are the sandbox's own. */
export class SandboxEInvoiceOutbox implements EInvoiceGateway {
	constructor(private readonly store: Pick<SandboxStore, 'recordOutbox'>) {}

	private record(subject: string, details: Record<string, unknown>) {
		return this.store.recordOutbox({ kind: 'eInvoice', to: 'IRP (e-invoice portal)', subject, details });
	}

	async test(gstin: string): Promise<void> {
		await this.record('Test sign-in', { gstin });
	}

	async generate(gstin: string, invoiceJson: Record<string, unknown>): Promise<EInvoiceResult> {
		await this.record('Generate IRN', { gstin, invoice: invoiceJson });
		return {
			irn: madeUp('SANDBOX-IRN-'),
			ackNo: madeUp('SBX'),
			ackDate: now(),
			signedQr: 'sandbox',
			signedInvoice: null,
			ewb: null,
		};
	}

	async cancel(gstin: string, irn: string, reason: EDocCancelReason, remark: string) {
		await this.record('Cancel IRN', { gstin, irn, reason, remark });
		return { cancelledAt: now() };
	}

	async byDocument(gstin: string, docType: 'INV' | 'CRN' | 'DBN', docNo: string, docDateGov: string) {
		await this.record('Find IRN by document', { gstin, docType, docNo, docDateGov });
		return null;
	}

	async gstinDetails(gstin: string, of: string): Promise<GstinDetails> {
		await this.record('GSTIN details', { gstin, of });
		return {
			gstin: of,
			legalName: 'Sandbox business',
			tradeName: 'Sandbox business',
			stateCode: of.slice(0, 2) as GstinDetails['stateCode'],
			pin: null,
			status: 'unknown',
			blockedForEWayBill: false,
		};
	}

	async eWayBillByIrn(gstin: string, irn: string, partB: EWayBillPartB): Promise<EWayBillResult> {
		await this.record('E-way bill by IRN', { gstin, irn, partB });
		return { number: madeUp('SBX'), generatedAt: now(), validUntil: null };
	}
}

/** E-way bills: what the e-way bill portal would have received; the numbers are the sandbox's own. */
export class SandboxEWayBillOutbox implements EWayBillGateway {
	constructor(private readonly store: Pick<SandboxStore, 'recordOutbox'>) {}

	private record(subject: string, details: Record<string, unknown>) {
		return this.store.recordOutbox({ kind: 'eWayBill', to: 'E-way bill portal', subject, details });
	}

	async test(gstin: string): Promise<void> {
		await this.record('Test sign-in', { gstin });
	}

	async generate(gstin: string, ewbJson: Record<string, unknown>): Promise<EWayBillResult> {
		await this.record('Generate e-way bill', { gstin, eWayBill: ewbJson });
		return { number: madeUp('SBX'), generatedAt: now(), validUntil: null };
	}

	async updatePartB(gstin: string, ewbNo: string, change: Record<string, unknown>) {
		await this.record('Update Part B', { gstin, ewbNo, change });
		return { updatedAt: now(), validUntil: null };
	}

	async extend(gstin: string, ewbNo: string, extension: Record<string, unknown>) {
		await this.record('Extend validity', { gstin, ewbNo, extension });
		return { validUntil: now() };
	}

	async cancel(gstin: string, ewbNo: string, reason: EDocCancelReason, remark: string) {
		await this.record('Cancel e-way bill', { gstin, ewbNo, reason, remark });
		return { cancelledAt: now() };
	}
}
