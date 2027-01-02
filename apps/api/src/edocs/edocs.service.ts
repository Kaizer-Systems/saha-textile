import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
	type AuditFieldDiff,
	type AutomaticEDocPath,
	type EDocCall,
	type EDocKeysView,
	type EDocKeysWrite,
	EDocSettings,
	type EDocSettingsWrite,
	EDocument,
	type Order,
	type StockTransfer,
	type TaxInvoice,
} from '@saha-textile/contracts';
import {
	EDocRefusedError,
	EDocUnavailableError,
	type EInvoiceDuty,
	eInvoiceDuty,
	eWayBillLimitOn,
	istDay,
	type CompanyRepository,
	type EDocKeyStore,
	type EDocListFilter,
	type EDocRepository,
	type EDocSecrets,
	type OrderSettingsRepository,
	type ShopDetailsRepository,
	type TransactionContext,
	turnoverTotals,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { refuseOlderCopy } from '../common/coded-refusal';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { gstLaw } from '../gst/gst-law-entries';
import { changedFields, NO_SETTINGS_LOG, SettingsLog, type SettingsSteps } from '../infra/settings-log';
import {
	COMPANY_REPOSITORY,
	EDOC_KEY_STORE,
	EDOC_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal, savedMeanwhile } from '../ledger/accounts-refusal';
import { type AnyEDocGateway, EDocGatewayFactory } from './edoc-gateways';

const PATH_KIND: Record<AutomaticEDocPath, 'eInvoice' | 'eWayBill'> = {
	irpDirect: 'eInvoice',
	irpProvider: 'eInvoice',
	ewbDirect: 'eWayBill',
	ewbProvider: 'eWayBill',
};
const NEEDS_PUBLIC_KEY = new Set<AutomaticEDocPath>(['irpDirect', 'ewbDirect']);

/** With no rule data or company to read, nothing says whether the law asks for e-invoices, nor which years it would need. */
const NO_EINVOICE_LAW: EInvoiceDuty = {
	applies: false,
	reportWithinDays: null,
	turnoverConfirmed: false,
	limitINR: null,
	since: null,
	missingYears: [],
};

/** What the edit log shows of a path's keys: where they lead. The rest of them is only named (`keysNamed`). */
const whereKeysLead = (view: EDocKeysView | null) =>
	view && { provider: view.provider, environment: view.environment, baseUrl: view.baseUrl };

/** A path's sign-in name and secrets in the edit log: each named as set, changed or taken away, never shown. */
function keysNamed(
	before: Partial<Record<string, string | null>>,
	after: Partial<Record<string, string | null>>,
): AuditFieldDiff[] {
	return ['userName', 'password', 'clientId', 'clientSecret', 'publicKeyPem'].flatMap((field) => {
		const [was, is] = [before[field] || null, after[field] || null];
		return was === is ? [] : [{ field, before: was && 'set', after: is && (was ? 'changed' : 'set') }];
	});
}

/**
 * E-way bill actions brief (EW1–EW4): a change to an e-way bill after it was made, for the order or transfer that keeps
 * its own copy (number, valid until, vehicle). A cancelled bill clears that copy, so Shipped waits for a new one (EB-D4).
 */
export interface EWayBillChange {
	orderId: string | null;
	transferId: string | null;
	action: 'partB' | 'extend' | 'cancel';
	ewbNumber: string;
	validUntil: string | null;
	vehicleOrDocumentNo: string | null;
	/** Where the goods were: the new vehicle's starting place (Update vehicle) or where they are now (Extend). */
	place: string | null;
	/** Extend: the distance still to go. */
	remainingKm: number | null;
	reason: string;
	remark: string;
	byHand: boolean;
	by: string;
	at: string;
}
export type EWayBillChangeListener = (change: EWayBillChange) => Promise<void>;

export interface EDocSettingsView {
	gstin: string | null;
	settings: EDocSettings | null;
	/** False without EDOC_KEYS_KEY: only the by-hand path can be used. */
	/** The turnover above which e-invoices are asked for today and the first year that counts (RS-LIMITS, RS-YEARS). */
	eInvoiceLimit: { limitINR: number; since: string } | null;
	keysAvailable: boolean;
}

/**
 * Settings › E-invoice and e-way bill, the paths' keys and Test, the records and the activity log (accounts brief
 * addendum 2, AE1–AE9). The order page's Raise buttons reach the automatic paths through EDocsOrderBridge.
 */
@Injectable()
export class EDocsService {
	constructor(
		@Inject(EDOC_REPOSITORY) private readonly repo: EDocRepository,
		@Inject(EDOC_KEY_STORE) private readonly keys: EDocKeyStore,
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: ShopDetailsRepository,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly orderSettings: OrderSettingsRepository,
		private readonly gateways: EDocGatewayFactory,
		/** Owner lock (12 Dec 2026): e-invoicing applies by law, from the PAN turnover and the dated limits. */
		@Optional()
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile'> | null = null,
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/** The edit log; a service made by hand writes none, and the app always wires it. */
		@Inject(SettingsLog) private readonly edits: SettingsSteps = NO_SETTINGS_LOG,
	) {}

	/**
	 * What the law asks of e-invoices on a day (core `eInvoiceDuty`): the company's confirmed PAN turnovers (Settings ›
	 * Company › Turnover) against RS-LIMITS' dated e-invoice limits, and RS-GST's reporting days. With no rule data or
	 * company to read, the law can't be read as applying.
	 */
	async eInvoiceDuty(day: string): Promise<EInvoiceDuty> {
		if (!this.templates || !this.company) return NO_EINVOICE_LAW;
		const [limits, law, profile] = await Promise.all([
			this.templates.ruleSetEntries('RS-LIMITS'),
			gstLaw(this.templates),
			this.company.getProfile(),
		]);
		return eInvoiceDuty({ day, turnovers: turnoverTotals(profile), limits, law });
	}

	/** One business per deployment: its GSTIN is the shop's (Settings › Shop details). */
	async gstin(): Promise<string | null> {
		return (await this.shop.get())?.gstin ?? null;
	}

	async settingsFor(gstin: string, context?: TransactionContext): Promise<EDocSettings> {
		const stored = await this.repo.getSettings(gstin, context);
		return stored ?? EDocSettings.parse({ gstin });
	}

	/**
	 * Rule 138 (owner lock, 12 Dec 2026): the goods value from which a movement on a day needs an e-way bill, from
	 * RS-GST by the States it moves between (core `eWayBillLimitOn`); null with no limit in force or no rule data.
	 */
	async eWayBillLimit(day: string, fromState: string | null, toState: string | null): Promise<number | null> {
		if (!this.templates) return null;
		return eWayBillLimitOn(await gstLaw(this.templates), day, fromState, toState);
	}

	/**
	 * Whether this business must e-invoice on a day, so an IRN is needed: by law (`eInvoiceDuty`) and, when the date the
	 * portal enabled its GSTIN is recorded, from that date (the later governs). Never a free setting on its own.
	 */
	async eInvoiceEnabled(day: string = istDay(new Date())): Promise<boolean> {
		const gstin = await this.gstin();
		if (!gstin) return false;
		const from = (await this.settingsFor(gstin)).eInvoiceEnabledFrom;
		return (await this.eInvoiceDuty(day)).applies && (from === null || from <= day);
	}

	/** The settings as the page reads them, with two limits of today's law beside them (shown, never a setting): Rule
	 * 138's general limit from RS-GST, and the turnover above which e-invoices are asked for. */
	async view(): Promise<EDocSettingsView> {
		const gstin = await this.gstin();
		const settings = gstin ? await this.settingsFor(gstin) : null;
		const today = istDay(new Date());
		const { limitINR, since } = await this.eInvoiceDuty(today);
		return {
			gstin,
			settings: settings
				? { ...settings, eWayBillThresholdINR: await this.eWayBillLimit(today, null, null) }
				: null,
			eInvoiceLimit: limitINR === null || since === null ? null : { limitINR, since },
			keysAvailable: this.keys.available,
		};
	}

	private async requireGstin(): Promise<string> {
		const gstin = await this.gstin();
		if (!gstin) throw new BadRequestException(accountsRefusal('edoc_shop_gstin_needed'));
		return gstin;
	}

	async saveSettings(
		write: EDocSettingsWrite,
		expectedUpdatedAt: string | null,
		by: string | null,
		principal?: AuthenticatedPrincipal,
	): Promise<EDocSettingsView> {
		const gstin = await this.requireGstin();
		const current = await this.settingsFor(gstin);
		// An automatic path switches on only when its keys passed Test (AE1).
		for (const path of [write.eInvoicePath, write.eWayBillPath])
			if (path !== 'manual' && !current.keys.find((k) => k.path === path)?.testOk)
				throw new BadRequestException(accountsRefusal(`edoc_path_needs_tested_keys:${path}`));
		if (write.eInvoiceEnabledFrom)
			await checkDay(this.dates, 'edocs.eInvoiceEnabledFrom', write.eInvoiceEnabledFrom, principal, {
				saved: current.eInvoiceEnabledFrom,
				path: 'settings.eInvoiceEnabledFrom',
			});
		await this.edits.step(
			{ action: 'settings.edocs.update', entityType: 'edoc_settings', by, retentionTier: 'books' },
			async (context) => {
				const stored = await this.settingsFor(gstin, context);
				const next = EDocSettings.parse({
					...stored,
					...write,
					revision: stored.revision + 1,
					updatedAt: new Date().toISOString(),
					updatedBy: by,
				});
				await this.repo
					.saveSettings(next, expectedUpdatedAt, context)
					.catch(savedMeanwhile('edoc_settings_changed'));
				return { result: undefined, diffs: changedFields(stored, next) };
			},
		);
		// Rule 138's limit is the law's (RS-GST, `eWayBillLimit`): a threshold typed on the page decides nothing.
		return this.view();
	}

	private async replaceKeysView(
		gstin: string,
		path: AutomaticEDocPath,
		view: EDocKeysView | null,
		switchOff = false,
		context?: TransactionContext,
	): Promise<{ before: EDocSettings; after: EDocSettings }> {
		const current = await this.settingsFor(gstin, context);
		const next = EDocSettings.parse({
			...current,
			keys: [...current.keys.filter((k) => k.path !== path), ...(view ? [view] : [])],
			...(switchOff && current.eInvoicePath === path ? { eInvoicePath: 'manual' } : {}),
			...(switchOff && current.eWayBillPath === path ? { eWayBillPath: 'manual' } : {}),
			revision: current.revision + 1,
			updatedAt: new Date().toISOString(),
		});
		await this.repo.saveSettings(next, current.updatedAt, context).catch(savedMeanwhile('edoc_settings_changed'));
		return { before: current, after: next };
	}

	/** Save a path's keys (AE6): a blank secret keeps the stored one; the path must pass Test again. */
	async saveKeys(write: EDocKeysWrite, by: string | null): Promise<EDocSettingsView> {
		if (!this.keys.available) throw new BadRequestException(accountsRefusal('edoc_keys_key_missing'));
		const gstin = await this.requireGstin();
		await this.edits.step(
			{ action: 'settings.edocs.keys_save', entityType: 'edoc_keys', by, retentionTier: 'books' },
			async (context) => {
				const previous =
					(await this.settingsFor(gstin, context)).keys.find((k) => k.path === write.path) ?? null;
				refuseOlderCopy(write.expectedUpdatedAt, previous?.savedAt ?? null);
				const stored = await this.keys.get(gstin, write.path, context);
				const secrets: EDocSecrets = {
					password: write.password || stored?.password || null,
					clientId: write.clientId || stored?.clientId || null,
					clientSecret: write.clientSecret || stored?.clientSecret || null,
					publicKeyPem: write.publicKeyPem || stored?.publicKeyPem || null,
				};
				if (
					!secrets.password ||
					!secrets.clientId ||
					!secrets.clientSecret ||
					(NEEDS_PUBLIC_KEY.has(write.path) && !secrets.publicKeyPem)
				)
					throw new BadRequestException(accountsRefusal('edoc_keys_incomplete'));
				await this.keys.put(gstin, write.path, secrets, context);
				const view: EDocKeysView = {
					path: write.path,
					provider: write.provider,
					environment: write.environment,
					baseUrl: write.baseUrl,
					userName: write.userName,
					clientIdHint: `…${secrets.clientId.slice(-4)}`,
					hasClientSecret: true,
					hasPassword: true,
					hasPublicKey: !!secrets.publicKeyPem,
					passwordSetOn: write.password ? istDay(new Date()) : (previous?.passwordSetOn ?? null),
					testedAt: null,
					testOk: null,
					testMessage: null,
					savedAt: new Date().toISOString(),
				};
				await this.replaceKeysView(gstin, write.path, view, false, context);
				return {
					result: undefined,
					entityId: write.path,
					diffs: [
						...changedFields(whereKeysLead(previous), whereKeysLead(view)),
						...keysNamed(
							{ ...stored, userName: previous?.userName },
							{ ...secrets, userName: view.userName },
						),
					],
				};
			},
		);
		return this.view();
	}

	async removeKeys(path: AutomaticEDocPath, by: string | null): Promise<EDocSettingsView> {
		const gstin = await this.requireGstin();
		await this.edits.step(
			{ action: 'settings.edocs.keys_remove', entityType: 'edoc_keys', by, retentionTier: 'books' },
			async (context) => {
				const stored = await this.keys.get(gstin, path, context);
				await this.keys.remove(gstin, path, context);
				const { before, after } = await this.replaceKeysView(gstin, path, null, true, context);
				const previous = before.keys.find((k) => k.path === path) ?? null;
				const paths = ({ eInvoicePath, eWayBillPath }: EDocSettings) => ({ eInvoicePath, eWayBillPath });
				return {
					result: undefined,
					entityId: path,
					diffs: [
						...changedFields(whereKeysLead(previous), null),
						...keysNamed({ ...stored, userName: previous?.userName }, {}),
						// A path without keys goes back to by hand.
						...changedFields(paths(before), paths(after)),
					],
				};
			},
		);
		return this.view();
	}

	/** A path's adapter and the keys' view it was built from; null without both keys and secrets. */
	private async gatewayFor(
		gstin: string,
		path: AutomaticEDocPath,
	): Promise<{ gateway: AnyEDocGateway; view: EDocKeysView } | null> {
		const view = (await this.settingsFor(gstin)).keys.find((k) => k.path === path);
		const secrets = view ? await this.keys.get(gstin, path) : null;
		const gateway = view && secrets ? this.gateways.build(path, view, secrets) : null;
		return view && gateway ? { gateway, view } : null;
	}

	/** Settings › Test: signs in (and, for e-invoice, reads our own GSTIN back). */
	async test(path: AutomaticEDocPath, by: string | null): Promise<EDocSettingsView> {
		const gstin = await this.requireGstin();
		const found = await this.gatewayFor(gstin, path);
		if (!found) throw new NotFoundException(accountsRefusal('edoc_keys_needed'));
		const built = found.gateway;
		const started = Date.now();
		let ok = true;
		let code: string | null = null;
		let message: string | null = null;
		try {
			await built.gateway.test(gstin);
		} catch (error) {
			ok = false;
			code =
				error instanceof EDocRefusedError
					? error.code
					: error instanceof EDocUnavailableError
						? 'unavailable'
						: 'error';
			message = error instanceof Error ? error.message.slice(0, 300) : 'error';
		}
		await this.replaceKeysView(gstin, path, {
			...found.view,
			testedAt: new Date().toISOString(),
			testOk: ok,
			testMessage: message,
		});
		await this.log({
			gstin,
			path,
			action: 'test',
			documentNumber: null,
			ok,
			code,
			message,
			durationMs: Date.now() - started,
			by: by ?? 'system',
		});
		return this.view();
	}

	/** The adapter of the chosen automatic path, or null for the by-hand path or untested keys. */
	async automatic(
		kind: 'eInvoice' | 'eWayBill',
	): Promise<{ gstin: string; path: AutomaticEDocPath; gateway: AnyEDocGateway } | null> {
		const gstin = await this.gstin();
		if (!gstin) return null;
		const settings = await this.settingsFor(gstin);
		const path = kind === 'eInvoice' ? settings.eInvoicePath : settings.eWayBillPath;
		if (path === 'manual' || PATH_KIND[path] !== kind) return null;
		if (!settings.keys.find((k) => k.path === path)?.testOk) return null;
		const found = await this.gatewayFor(gstin, path);
		return found ? { gstin, path, gateway: found.gateway } : null;
	}

	async log(call: Omit<EDocCall, 'id' | 'at'>): Promise<void> {
		await this.repo.logCall({ ...call, id: randomUUID(), at: new Date().toISOString() });
	}

	/**
	 * OS-11 (audit verdict, 23 Dec 2026): an order can have a tax invoice for each place it goes from, and each needs
	 * its own IRN. The invoices given that have no active IRN on record yet, in the order given.
	 */
	async invoicesWithoutIrn<T extends { id: string }>(invoices: readonly T[]): Promise<T[]> {
		const missing: T[] = [];
		for (const invoice of invoices)
			if (!(await this.repo.findActive('eInvoice', invoice.id))) missing.push(invoice);
		return missing;
	}

	/**
	 * Keeps the record of an IRN or e-way bill made for an order, by hand or automatically, against the order's
	 * tax invoice (accounts brief D1). Without one (the switch off, or an order Generated before it was packed) the
	 * order stands in for its invoice, as before D1.
	 *
	 * The record is a copy of the numbers on the order, made in the step that saves them there (the caller's
	 * transaction): never one without the other, and the record it replaces ends in the same step.
	 */
	async recordForOrder(
		order: Order,
		kind: 'eInvoice' | 'eWayBill',
		path: EDocument['path'],
		by: string,
		invoice: Pick<TaxInvoice, 'id' | 'number' | 'date' | 'totalINR'> | null = null,
	): Promise<void> {
		const gstin = await this.gstin();
		if (!gstin) return;
		for (const documentId of new Set([invoice?.id ?? order.id, order.id])) {
			const active = await this.repo.findActive(kind, documentId);
			if (active)
				await this.repo.change(active.id, {
					status: 'cancelled',
					cancellation: { reason: 'replaced', remark: 'Entered again', at: new Date().toISOString(), by },
				});
		}
		const now = new Date().toISOString();
		const irn = kind === 'eInvoice' ? order.eInvoice : null;
		const ewb = kind === 'eWayBill' ? order.eWayBill : null;
		await this.repo.insert(
			EDocument.parse({
				id: randomUUID(),
				kind,
				gstin,
				documentType: 'taxInvoice',
				documentId: invoice?.id ?? order.id,
				documentNumber: invoice?.number ?? order.orderNumber,
				documentDate: invoice?.date ?? istDay(order.createdAt ?? now),
				orderId: order.id,
				partyName: order.buyer?.name ?? null,
				partyGstin: order.buyer?.gstin ?? null,
				valueINR: invoice?.totalINR ?? order.totalINR ?? null,
				path,
				status: 'active',
				irn: irn?.irn ?? null,
				ackNo: irn?.ackNo ?? null,
				ackDate: irn?.ackDate ?? null,
				signedQr: irn?.signedQr ?? null,
				ewbNumber: ewb?.number ?? null,
				generatedAt: ewb?.generatedOn ?? irn?.ackDate ?? null,
				validUntil: ewb?.validUntil ?? null,
				createdAt: now,
				createdBy: by,
			}),
		);
		await this.log({
			gstin,
			path,
			action: path === 'manual' ? 'manualEntry' : 'generate',
			documentNumber: invoice?.number ?? order.orderNumber,
			ok: true,
			code: null,
			message: null,
			durationMs: null,
			by,
		});
	}

	/**
	 * E-way bill actions brief (EW6): a branch transfer's e-way bill, entered at packing, kept as a record at dispatch so
	 * Update vehicle, Extend and Cancel work on it. Made by hand on the portal, with the portal's two dates and PDF typed
	 * beside the number (EW6B); a transfer packed before that has dispatch as its making time and no validity until
	 * Update vehicle by hand saves the portal's. Like an order's, the record is made in the step that saves the number on
	 * the transfer.
	 */
	async recordForTransfer(
		transfer: Pick<
			StockTransfer,
			| 'id'
			| 'number'
			| 'ewayBillNumber'
			| 'ewayBillMadeAt'
			| 'ewayBillValidUntil'
			| 'ewayBillPdfId'
			| 'branchInvoice'
			| 'challanNumber'
			| 'valueINR'
			| 'vehicle'
		>,
		party: { name: string; gstin: string | null },
		by: string,
		now = new Date(),
	): Promise<void> {
		const gstin = transfer.branchInvoice?.fromGstin ?? (await this.gstin());
		if (!transfer.ewayBillNumber || !gstin) return;
		const at = now.toISOString();
		const active = await this.repo.findActive('eWayBill', transfer.id);
		if (active)
			await this.repo.change(active.id, {
				status: 'cancelled',
				cancellation: { reason: 'replaced', remark: 'Entered again', at, by },
			});
		const vehicleNo = transfer.vehicle.toUpperCase().replace(/[\s-]/g, '');
		const documentNumber = transfer.branchInvoice?.number ?? transfer.challanNumber ?? transfer.number;
		await this.repo.insert(
			EDocument.parse({
				id: randomUUID(),
				kind: 'eWayBill',
				gstin,
				documentType: transfer.branchInvoice ? 'taxInvoice' : 'deliveryChallan',
				documentId: transfer.id,
				documentNumber,
				documentDate: istDay(at),
				orderId: null,
				partyName: party.name,
				partyGstin: party.gstin ?? gstin,
				valueINR: transfer.branchInvoice?.totalINR ?? transfer.valueINR,
				path: 'manual',
				status: 'active',
				ewbNumber: transfer.ewayBillNumber,
				generatedAt: transfer.ewayBillMadeAt ?? at,
				validUntil: transfer.ewayBillValidUntil ?? null,
				portalPdfId: transfer.ewayBillPdfId ?? null,
				partB: {
					mode: 'road',
					// A registration number has letters and digits; words such as "our van" are left out.
					vehicleNo: /^(?=.*\d)(?=.*[A-Z])[A-Z0-9]{4,15}$/.test(vehicleNo) ? vehicleNo : null,
					distanceKm: 0,
				},
				createdAt: at,
				createdBy: by,
			}),
		);
		await this.log({
			gstin,
			path: 'manual',
			action: 'manualEntry',
			documentNumber,
			ok: true,
			code: null,
			message: null,
			durationMs: null,
			by,
		});
	}

	private readonly ewbListeners: EWayBillChangeListener[] = [];

	/** EW1–EW4: orders and transfers keep their copy of an e-way bill in step by listening here. */
	onEWayBillChange(listener: EWayBillChangeListener): void {
		this.ewbListeners.push(listener);
	}

	/** Tells each listener, one after another, about a change of the record, in the step that saves it there. */
	async eWayBillChanged(change: EWayBillChange): Promise<void> {
		for (const listener of this.ewbListeners) await listener(change);
	}

	/** A validity filter is judged against now. */
	list(filter: EDocListFilter, now = new Date()) {
		return this.repo.list(filter.validity ? { ...filter, at: now.toISOString() } : filter);
	}

	activity(page: number) {
		return this.repo.listCalls(null, page, 50);
	}
}
