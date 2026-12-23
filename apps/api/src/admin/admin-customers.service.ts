import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import type {
	CreateCustomerAddressRequest,
	CreateCustomerRequest,
	Customer,
	CustomerListQuery,
	CustomerListResponse,
	CustomerOrdersQuery,
	CustomerOrdersResponse,
	NotificationChannel,
	ResendCustomerActivationRequest,
	UpdateCustomerAddressRequest,
	UpdateCustomerRequest,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type CustomerRepository,
	DuplicateIdentifierError,
	greetingName,
	isIndianMobile,
	type NotificationPort,
	type OrderRepository,
	type PasswordResetTokenRepository,
} from '@saha-textile/core-domain';

import { accountLink } from '../auth/account-links';
import { LINK_ROW_KEPT_MS } from '../auth/auth.service';
import { MarketingConsentService } from '../consent/marketing-consent.service';
import { domainRefusal } from '../auth/domain-refusal';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { TokenHasher } from '../auth/token-hasher';
import {
	ADMIN_ORDER_REPOSITORY,
	CUSTOMER_REPOSITORY,
	NOTIFICATION_PORT,
	ORDER_REPOSITORY,
	PASSWORD_RESET_TOKEN_REPOSITORY,
} from '../infra/tokens';

const ACTIVATION_TEMPLATE = 'customer_activation';
const ACTIVATION_TTL_MS = 48 * 60 * 60 * 1000;

@Injectable()
export class AdminCustomersService {
	private readonly logger = new Logger('AdminCustomersService');

	constructor(
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(PASSWORD_RESET_TOKEN_REPOSITORY) private readonly resets: PasswordResetTokenRepository,
		@Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort,
		@Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
		/** Copy check 9: a renamed customer's orders are found by the new name too. */
		@Optional()
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orderSearch: Pick<AdminOrderRepository, 'addBuyerSearchName'> | null = null,
		/** A new email or mobile, or a closed or blocked account, turns offers off (consent brief, 23 Dec 2026). */
		@Optional() @Inject(MarketingConsentService) private readonly consents: MarketingConsentService | null = null,
	) {}

	list(query: CustomerListQuery): Promise<CustomerListResponse> {
		return this.customers.list(query);
	}

	async get(customerId: string): Promise<Customer> {
		const customer = await this.customers.findById(customerId);
		if (!customer || customer.status === 'deleted') throw new NotFoundException('Customer not found');
		return customer;
	}

	async listOrders(customerId: string, query: CustomerOrdersQuery): Promise<CustomerOrdersResponse> {
		await this.get(customerId);

		const orderList = await this.orders.listByUser(customerId, {
			page: query.page,
			pageSize: query.pageSize,
		});

		let items = orderList.items;

		// Apply search filter if provided
		if (query.q) {
			const search = query.q.toLowerCase();
			items = items.filter(
				(order) =>
					order.orderNumber.toLowerCase().includes(search) ||
					order.status.toLowerCase().includes(search) ||
					String(order.id).toLowerCase().includes(search),
			);
		}

		// Apply date range filter if provided
		if (query.startDate || query.endDate) {
			items = items.filter((order) => {
				if (!order.createdAt) return false;
				const orderDate = new Date(order.createdAt);
				if (query.startDate && orderDate < query.startDate) return false;
				if (query.endDate && orderDate > query.endDate) return false;
				return true;
			});
		}

		// Map to the response shape
		const mappedItems = items.map((order) => ({
			id: order.id,
			orderNumber: order.orderNumber,
			status: order.status,
			totalAmount: order.totalINR,
			createdAt: order.createdAt ?? new Date().toISOString(),
		}));

		return {
			items: mappedItems,
			meta: {
				page: query.page,
				pageSize: query.pageSize,
				total: mappedItems.length,
				totalPages: Math.ceil(mappedItems.length / query.pageSize),
				hasNext: query.page * query.pageSize < mappedItems.length,
				hasPrev: query.page > 1,
			},
		};
	}

	/**
	 * Creates a storefront customer without a password and mints an activation token
	 * delivered once per selected channel (`NotificationPort`, console adapter OK).
	 */
	async create(body: CreateCustomerRequest): Promise<Customer> {
		const email = this.normalizeEmail(body.email);
		const phone = body.phone.trim();
		this.assertActivationDestinations(body.activationChannels, email, phone);

		const existing = await this.customers.findByEmail(email);
		if (existing) throw new ConflictException('A customer with that email already exists');

		const customer = await this.withIdentifierGuard(() =>
			this.customers.create({
				id: `cus_${randomUUID()}`,
				email,
				emailVerified: false,
				phone: phone || null,
				phoneVerified: false,
				displayName: body.displayName.trim(),
				// Always waiting for activation (consent brief, 23 Dec 2026): the customer gives the terms and offers answers
				// when they activate, so an account staff create can never skip the terms box.
				status: 'pending',
				identities: [{ provider: 'password', email }],
				addresses: [],
				contacts: [],
				savedSizes: [],
				measurementProfiles: [],
				guestCartId: null,
			}),
		);

		await this.mintAndSendActivation(customer, body.activationChannels);
		return customer;
	}

	/**
	 * The email is checked up front, but the phone (and any race on either) is only refused by
	 * the unique index. That surfaced as a raw duplicate-key error and a 500 "Something went
	 * wrong" (found by the session-rotation e2e, 2026-11-02). Reported as the same domain
	 * refusal contact changes use, so the operator is told what is wrong.
	 */
	private async withIdentifierGuard<T>(write: () => Promise<T>): Promise<T> {
		try {
			return await write();
		} catch (error) {
			if (error instanceof DuplicateIdentifierError) {
				throw domainRefusal('customer_identifier_taken', 'Another customer already holds that email or phone');
			}
			throw error;
		}
	}

	async update(customerId: string, body: UpdateCustomerRequest): Promise<Customer> {
		const current = await this.get(customerId);

		const patch: {
			displayName?: string;
			email?: string;
			phone?: string | null;
			status?: UpdateCustomerRequest['status'];
		} = {};
		if (body.displayName !== undefined) patch.displayName = body.displayName.trim();
		if (body.email !== undefined) {
			const email = this.normalizeEmail(body.email);
			const clash = await this.customers.findByEmail(email);
			if (clash && clash.id !== customerId) {
				throw new ConflictException('A customer with that email already exists');
			}
			patch.email = email;
		}
		if (body.phone !== undefined) patch.phone = body.phone.trim();
		if (body.status !== undefined) {
			// Only the customer's own activation link turns a waiting account on, so nobody skips the terms box.
			if (body.status === 'active' && current.status === 'pending') {
				throw domainRefusal(
					'customer_activation_needed',
					'The customer turns their account on with their link',
				);
			}
			patch.status = body.status;
		}

		const updated = await this.withIdentifierGuard(() => this.customers.update(customerId, patch));
		if (!updated) throw new NotFoundException('Customer not found');
		// Offers follow the account: a changed address ends that channel's yes (it named the old one), and a closed or
		// blocked account stops both. Each writes its own history row.
		if (this.consents) {
			if (patch.email && patch.email !== current.email)
				await this.consents.contactChanged(customerId, 'email', patch.email);
			if (patch.phone && patch.phone !== current.phone)
				await this.consents.contactChanged(customerId, 'sms', patch.phone);
			if (patch.status === 'disabled' || patch.status === 'locked') await this.consents.accountClosed(customerId);
		}
		// Copy check 9: the customer's orders keep the name they were placed under (as issued) and copy it into their
		// search words; a name sent here joins those words right after the save. Adding is idempotent, so saving the same
		// name again repairs a step that failed.
		if (patch.displayName !== undefined && this.orderSearch)
			await this.orderSearch.addBuyerSearchName({ customerId }, patch.displayName);
		return updated;
	}

	async resendActivation(customerId: string, body: ResendCustomerActivationRequest): Promise<Customer> {
		const customer = await this.get(customerId);
		if (customer.status === 'active') {
			throw new BadRequestException('Customer is already active');
		}
		this.assertActivationDestinations(body.activationChannels, customer.email, customer.phone);
		await this.mintAndSendActivation(customer, body.activationChannels);
		return customer;
	}

	async addAddress(customerId: string, body: CreateCustomerAddressRequest): Promise<Customer> {
		await this.get(customerId);
		const address = { ...body, id: `addr_${randomUUID()}` };
		const updated = await this.customers.addAddress(customerId, address);
		if (!updated) throw new NotFoundException('Customer not found');
		return updated;
	}

	async updateAddress(customerId: string, addressId: string, body: UpdateCustomerAddressRequest): Promise<Customer> {
		await this.get(customerId);
		const updated = await this.customers.updateAddress(customerId, addressId, body);
		if (!updated) throw new NotFoundException('Address not found');
		const stillThere = updated.addresses.some((row) => row.id === addressId);
		if (!stillThere) throw new NotFoundException('Address not found');
		return updated;
	}

	async deleteAddress(customerId: string, addressId: string): Promise<Customer> {
		const before = await this.get(customerId);
		if (!before.addresses.some((row) => row.id === addressId)) {
			throw new NotFoundException('Address not found');
		}
		const updated = await this.customers.deleteAddress(customerId, addressId);
		if (!updated) throw new NotFoundException('Customer not found');
		return updated;
	}

	private normalizeEmail(email: string): string {
		return email.trim().toLowerCase();
	}

	/** New tokens are stored under the current token key only (see `TokenHasher`). */
	private hash(value: string): string {
		return new TokenHasher(this.config).hash(value);
	}

	private assertActivationDestinations(
		channels: NotificationChannel[],
		email: string | null,
		phone: string | null,
	): void {
		for (const channel of channels) {
			if (channel === 'email' && !email) {
				throw new BadRequestException('Email is required when activating via email');
			}
			if ((channel === 'sms' || channel === 'whatsapp') && !phone) {
				throw new BadRequestException('Phone is required when activating via SMS or WhatsApp');
			}
		}
	}

	/**
	 * One activation link per channel (consent brief, 23 Dec 2026), in the `passwordResetTokens` store as `activation`
	 * rows (hash only, single use), so the link used proves only its own address. A new send ends the older links (they
	 * read "expired"). The SMS goes to Indian mobiles only for now; another country's mobile gets the email link only.
	 */
	private async mintAndSendActivation(customer: Customer, channels: NotificationChannel[]): Promise<void> {
		const nowMs = Date.now();
		const usableUntil = nowMs + ACTIVATION_TTL_MS;
		const sendable = channels.filter((channel) => channel !== 'sms' || isIndianMobile(customer.phone));
		if (!sendable.length) {
			throw new BadRequestException('An activation SMS goes to Indian mobile numbers only for now');
		}
		await this.resets.endActivations(customer.id, new Date(nowMs).toISOString(), 'expired');

		for (const channel of sendable) {
			const token = `${randomUUID()}${randomUUID()}`.replace(/-/g, '');
			await this.resets.create({
				id: `prt_${randomUUID()}`,
				userId: customer.id,
				tokenHash: this.hash(token),
				audience: 'storefront',
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date(nowMs).toISOString(),
				expiresAt: new Date(usableUntil + LINK_ROW_KEPT_MS).toISOString(),
				consumedAt: null,
				purpose: 'activation',
				channel: channel === 'email' ? 'email' : 'sms',
				usableUntil: new Date(usableUntil).toISOString(),
			});
			// The shop's activation page on this deployment, with this channel's own token. `token` alone is for the MSG91
			// version that built the link itself, until the one with `activate_url` is approved. `name` is what the email's
			// "Welcome, {{name}}" reads: the first name. Copied value, kept as issued on purpose: a sent message keeps the
			// name of its day.
			const destination = channel === 'email' ? (customer.email as string) : (customer.phone as string);
			await this.notifications.send({
				channel,
				category: 'transactional',
				templateKey: ACTIVATION_TEMPLATE,
				destination,
				userId: customer.id,
				variables: {
					activate_url: accountLink(this.config, 'storefront', '/auth/activate', token),
					token,
					name: greetingName(customer.displayName),
				},
			});
		}

		this.logger.log(`Activation links minted for ${customer.id} on ${sendable.join(',')}`);
	}
}
