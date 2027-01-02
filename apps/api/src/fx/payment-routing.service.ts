import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import {
	type AdminPaymentRouting,
	type AuditLog,
	type GatewayBank,
	type PaymentGatewayId,
	PaymentRoutingSettings,
	type PaymentRoutingWrite,
} from '@saha-textile/contracts';
import {
	bankChanges,
	GATEWAY_CLEARING,
	gatewayReady,
	istDay,
	rolesOf,
	type AdminUserRepository,
	type AuditLogRepository,
	type BankRepository,
	type GatewayRouting,
	type GeneralLedgerRepository,
	type SettlementRepository,
	type SiteSettingsRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { adminNames } from '../common/admin-names';
import { staleSaveRefusal } from '../common/coded-refusal';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { gatewayBankFacts, paidInto } from '../date-rules/bank-switch';
import type { DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { payPalConfigOf } from '../infra/payment-gateway-factory';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import { paymentFeeGstRate } from '../payment-methods/fee-gst-rate';
import {
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	BANK_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	SETTLEMENT_REPOSITORY,
	SITE_SETTINGS_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';

/**
 * The gateways each adapter is built for. CCAvenue's adapter is built (bound, not yet tried on
 * CCAvenue); Razorpay waits for HDFC's kit (owner OD20). PayPal's adapter is built (orders build).
 */
const BUILT = { ccavenue: true, razorpay: false, paypal: true } as const;
const GATEWAYS: readonly PaymentGatewayId[] = ['ccavenue', 'razorpay', 'paypal'];

/** Whether a gateway is switched on to take new payments in these settings. */
const switchedOn =
	(settings: Pick<PaymentRoutingWrite, 'activeInrGateway' | 'paypalTakesNewPayments'>) => (id: PaymentGatewayId) =>
		id === 'paypal' ? settings.paypalTakesNewPayments : settings.activeInrGateway === id;

/** Whether the page shows a gateway as taking new payments: switched on, with a bank to pay into (revision 8, E2). */
const takesPayments =
	(settings: Pick<PaymentRoutingWrite, 'activeInrGateway' | 'paypalTakesNewPayments' | 'paysInto'>) =>
	(id: PaymentGatewayId) =>
		switchedOn(settings)(id) && settings.paysInto[id].length > 0;

/** What checkout needs to route a payment by currency (core `routePaymentGateway`). */
export function gatewayRoutingOf(settings: PaymentRoutingSettings, homeCurrency = 'INR'): GatewayRouting {
	return {
		activeInrGateway: settings.activeInrGateway,
		foreignGateway: settings.paypalTakesNewPayments ? 'paypal' : null,
		homeCurrency,
	};
}

/**
 * Settings › Payment method (shipping rules brief pay01; owner OD20): the currency decides the
 * gateway. One INR gateway takes new payments at a time; PayPal takes every other currency. A
 * switched-off gateway keeps handling refunds and updates for payments it already took. Keys stay
 * in server settings: this page only says whether they are set.
 */
@Injectable()
export class PaymentRoutingService {
	constructor(
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: SiteSettingsRepository,
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly admins: Pick<AdminUserRepository, 'findById'> | null = null,
		@Optional() @Inject(BANK_REPOSITORY) private readonly banks: Pick<BankRepository, 'get'> | null = null,
		@Optional()
		@Inject(GENERAL_LEDGER_REPOSITORY)
		private readonly books: Pick<GeneralLedgerRepository, 'chart'> | null = null,
		/** Owner lock (12 Dec 2026): the GST on a fee with no agreed rate comes from RS-HSN-RATES. */
		@Optional()
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		@Optional()
		@Inject(SETTLEMENT_REPOSITORY)
		private readonly payouts: Pick<SettlementRepository, 'lastPaidInto'> | null = null,
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	async current(context?: TransactionContext): Promise<PaymentRoutingSettings> {
		return PaymentRoutingSettings.parse((await this.settings.get('payments.routing', context)) ?? {});
	}

	/** The GST rate on a gateway's charge with no agreed rate, on a payment's day (`paymentFeeGstRate`). */
	feeGstRate(day: string): Promise<number | null> {
		return paymentFeeGstRate(this.templates, day);
	}

	/** Whether each gateway's keys are set on the server; the values are never read out. */
	private keys(): Record<PaymentGatewayId, boolean> {
		return {
			ccavenue: Boolean(this.config.payments.ccavenue.merchantId),
			razorpay: false,
			// On only when the keys are set and PAYPAL_ENV fits DEPLOY_ENV; otherwise the page says it isn't configured.
			paypal: payPalConfigOf(this.config).configured,
		};
	}

	async view(): Promise<AdminPaymentRouting> {
		const settings = await this.current();
		const takes = takesPayments(settings);
		return {
			settings: {
				...settings,
				activeInrGateway:
					settings.activeInrGateway && takes(settings.activeInrGateway) ? settings.activeInrGateway : null,
				paypalTakesNewPayments: takes('paypal'),
			},
			keysOnServer: this.keys(),
			built: { ...BUILT },
			clearing: await this.clearing(),
		};
	}

	/** Revision 8 (E1): where each gateway's money waits, once made, and its name either way. */
	private async clearing(): Promise<AdminPaymentRouting['clearing']> {
		const ledgers = this.books ? (await this.books.chart()).ledgers : [];
		const of = (id: PaymentGatewayId) => {
			const found = ledgers.find((l) => l.active !== false && rolesOf(l).includes(GATEWAY_CLEARING[id].role));
			return { ledgerId: found?.id ?? null, name: found?.name ?? GATEWAY_CLEARING[id].name };
		};
		return { ccavenue: of('ccavenue'), razorpay: of('razorpay'), paypal: of('paypal') };
	}

	/** Revision 8 (E2): whether checkout may offer a gateway: its keys set and a bank chosen for it. */
	async gatewayReady(id: PaymentGatewayId): Promise<boolean> {
		return gatewayReady(this.keys()[id], (await this.current()).paysInto[id]);
	}

	async save(input: PaymentRoutingWrite, actor: string | null, now = new Date()): Promise<AdminPaymentRouting> {
		await this.transactions.withTransaction((context) => this.saveWithin(input, actor, now, context));
		return this.view();
	}

	/** The settings with their line in the edit log, on the revision they stand at: of two saves at once the later is refused. */
	private async saveWithin(
		input: PaymentRoutingWrite,
		actor: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<void> {
		const current = await this.current(context);
		if (input.revision !== current.revision) {
			const by = current.updatedBy;
			const byName = by ? ((await adminNames(this.admins, [by])).get(by) ?? null) : null;
			throw staleSaveRefusal(
				'Someone else changed these settings first',
				{ by, byName, at: current.updatedAt ?? null },
				actor,
			);
		}
		if (input.activeInrGateway !== null && !BUILT[input.activeInrGateway])
			throw new BadRequestException({
				issues: [
					{ path: 'activeInrGateway', message: 'That gateway is not built yet', code: 'gateway_not_built' },
				],
			});
		// Revision 8 (E1): a gateway can be switched on only once its keys are set and it has a bank, and every bank must be
		// one of ours. One that is on already and loses its keys keeps its saved state.
		const on = switchedOn(input);
		const wasOn = takesPayments(current);
		const keys = this.keys();
		const issues: { path: string; message: string; code: string }[] = [];
		for (const id of GATEWAYS) {
			if (on(id) && !wasOn(id) && !keys[id])
				issues.push({
					path: id === 'paypal' ? 'paypalTakesNewPayments' : 'activeInrGateway',
					message: 'Its keys are not set on the server yet',
					code: 'pay_keys_needed',
				});
			if (on(id) && !input.paysInto[id].length)
				issues.push({
					path: `paysInto.${id}`,
					message: 'Choose the bank account it pays into first',
					code: 'pay_bank_needed',
				});
			for (const bank of input.paysInto[id]) {
				const account = this.banks && (await this.banks.get(bank.bankAccountId));
				if (this.banks && (!account || account.active === false))
					issues.push({ path: `paysInto.${id}`, message: 'No such bank account', code: 'pay_bank_unknown' });
			}
		}
		if (issues.length) throw new BadRequestException({ issues });
		for (const id of GATEWAYS) await this.judgeBanks(id, current.paysInto[id], input.paysInto[id], now);
		const at = now.toISOString();
		await this.settings.set(
			'payments.routing',
			{
				...input,
				revision: current.revision + 1,
				updatedAt: at,
				updatedBy: actor,
			},
			context,
		);
		await this.record(
			actor,
			{
				activeInrGateway: { from: current.activeInrGateway, to: input.activeInrGateway },
				paypalTakesNewPayments: { from: current.paypalTakesNewPayments, to: input.paypalTakesNewPayments },
				testMode: { from: current.testMode, to: input.testMode },
				popups: { from: current.popups, to: input.popups },
				paysInto: { from: current.paysInto, to: input.paysInto },
				expectedCharges: { from: current.expectedCharges, to: input.expectedCharges },
			},
			context,
		);
	}

	/** A bank the gateway already paid into stays in its list, and the next one takes over from a day the rules allow. */
	private async judgeBanks(
		id: PaymentGatewayId,
		saved: readonly GatewayBank[],
		wanted: readonly GatewayBank[],
		now: Date,
	): Promise<void> {
		const { gone, added } = bankChanges(saved, wanted);
		if (!this.payouts || !(gone.length + added.length)) return;
		const path = `paysInto.${id}`;
		const record = await gatewayBankFacts(this.payouts, id, saved, istDay(now));
		for (const { from } of added)
			await this.dates?.check('gatewayBank.from', from, { person: null, record, path, now });
		for (const bank of gone)
			if (await paidInto(this.payouts, id, bank))
				throw new BadRequestException({
					issues: [
						{ path, message: 'Money already went into that bank, so it stays', code: 'pay_bank_paid_into' },
					],
				});
	}

	private async record(actorUserId: string | null, metadata: Record<string, unknown>, context: TransactionContext) {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId,
			targetUserId: null,
			audience: 'admin',
			action: 'payments.routing.update',
			entityType: 'payments',
			entityId: null,
			severity: 'info',
			retentionTier: 'financial_security',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}
}
