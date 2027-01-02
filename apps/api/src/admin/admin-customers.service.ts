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
	Address,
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
	type NotificationPort,
	type OrderRepository,
	type PasswordResetTokenRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { customerChanges, customerLine } from '../addresses/address-book.service';
import { accountLink } from '../auth/account-links';
import { LINK_ROW_KEPT_MS } from '../auth/auth.service';
import { codedRefusal } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { MarketingConsentService } from '../consent/marketing-consent.service';
import { domainRefusal } from '../auth/domain-refusal';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { TokenHasher } from '../auth/token-hasher';
import { CountryOffer } from '../countries/country-offer';
import { NO_SETTINGS_LOG, SettingsLog, type SettingsSteps } from '../infra/settings-log';
import {
	ADMIN_ORDER_REPOSITORY,
	CUSTOMER_REPOSITORY,
	NOTIFICATION_PORT,
	ORDER_REPOSITORY,
	PASSWORD_RESET_TOKEN_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';

const ACTIVATION_TEMPLATE = 'customer_activation';
const ACTIVATION_TTL_MS = 48 * 60 * 60 * 1000;

/** The addresses typed with a new customer, after the address book's checks, and who typed them. */
export interface TypedAddresses {
	addresses: Address[];
	staff: string;
}

@Injectable()
export class AdminCustomersService {
	private readonly logger = new Logger('AdminCustomersService');

	constructor(
		@Inject(APP_CONFIG) private readonly config: AppConfig,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
		@Inject(PASSWORD_RESET_TOKEN_REPOSITORY) private readonly resets: PasswordResetTokenRepository,
		@Inject(NOTIFICATION_PORT) private readonly notifications: NotificationPort,
		@Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		/** Copy check 9: a renamed customer's orders are found by the new name too. */
		@Optional()
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orderSearch: Pick<AdminOrderRepository, 'addBuyerSearchName'> | null = null,
		/** A new email or mobile, or a closed or blocked account, turns offers off (consent brief, 23 Dec 2026). */
		@Optional() @Inject(MarketingConsentService) private readonly consents: MarketingConsentService | null = null,
		/** Settings › Countries we don't offer: a new customer's mobile is never a number of a listed country. */
		@Optional() @Inject(CountryOffer) private readonly countries: CountryOffer | null = null,
		/** The edit log; a service made by hand writes none, and the app always wires it. */
		@Inject(SettingsLog) private readonly log: SettingsSteps = NO_SETTINGS_LOG,
	) {}

	list(query: CustomerListQuery): Promise<CustomerListResponse> {
		return this.customers.list(query);
	}

	async get(customerId: string): Promise<Customer> {
		const customer = await this.customers.findById(customerId);
		if (!customer || customer.status === 'deleted')
			throw new NotFoundException(codedRefusal('customer_not_found', 'Customer not found', 'customer'));
		return customer;
	}

	async listOrders(customerId: string, query: CustomerOrdersQuery): Promise<CustomerOrdersResponse> {
		await this.get(customerId);

		const found = await this.orders.listByUser(customerId, {
			page: query.page,
			pageSize: query.pageSize,
			...(query.q ? { search: query.q } : {}),
			...(query.startDate ? { from: query.startDate.toISOString() } : {}),
			...(query.endDate ? { to: query.endDate.toISOString() } : {}),
		});

		// Map to the response shape
		const items = found.items.map((order) => ({
			id: order.id,
			orderNumber: order.orderNumber,
			status: order.status,
			totalAmount: order.totalINR,
			createdAt: order.createdAt ?? new Date().toISOString(),
			...(order.orderedOn ? { orderedOn: order.orderedOn } : {}),
		}));

		return {
			items,
			meta: {
				page: query.page,
				pageSize: query.pageSize,
				total: found.total,
				totalPages: Math.ceil(found.total / query.pageSize),
				hasNext: query.page * query.pageSize < found.total,
				hasPrev: query.page > 1,
			},
		};
	}

	/**
	 * Creates a storefront customer without a password and mints an activation token
	 * delivered once per selected channel (`NotificationPort`, console adapter OK). The messages go out after the step
	 * that adds the customer: one that did not leave is sent again from the customer's page.
	 * `typed`: the addresses typed on the form. They are written with the customer, in the one step: all of it is saved, or
	 * nothing.
	 */
	async create(body: CreateCustomerRequest, typed: TypedAddresses | null = null): Promise<Customer> {
		const email = this.normalizeEmail(body.email);
		const phone = body.phone.trim();
		this.assertActivationDestinations(body.activationChannels, email, phone);
		await this.countries?.refuseMobile(phone, 'phone');

		const existing = await this.customers.findByEmail(email);
		if (existing)
			throw new ConflictException(
				codedRefusal('customer_identifier_taken', 'A customer with that email already exists', 'email'),
			);

		const added: Customer = {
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
			addresses: typed?.addresses ?? [],
			contacts: [],
			savedSizes: [],
			measurementProfiles: [],
			guestCartId: null,
		};
		const customer = await this.withIdentifierGuard(() =>
			addingOnce(
				this.transactions,
				'customer',
				() => this.savedNew(added, typed),
				() => ({ id: added.id }),
			),
		);

		await this.mintAndSendActivation(customer, body.activationChannels);
		return customer;
	}

	/** The customer, and for each address typed with them the line in the edit log that one added later leaves. */
	private async savedNew(added: Customer, typed: TypedAddresses | null): Promise<Customer> {
		const customer = await this.customers.create(added);
		if (!typed) return customer;
		const withFirst = (count: number) => ({ ...customer, addresses: customer.addresses.slice(0, count) });
		for (const at of customer.addresses.keys())
			await this.log.step(customerLine('customer.address.add', customer.id, typed.staff), async () => ({
				result: customer,
				entityId: customer.id,
				diffs: customerChanges(withFirst(at), withFirst(at + 1)),
			}));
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
				throw new BadRequestException(
					codedRefusal(
						'customer_identifier_taken',
						'Another customer already holds that email or phone',
						error.field,
					),
				);
			}
			throw error;
		}
	}

	/**
	 * The directory's own fields: the name and the status. The sign-in email and mobile are NOT written here: changing
	 * one hands the account to whoever holds the new address, so it is its own audited step that ends sessions and
	 * warns the old details (`CustomerLifecycleService.changeSignInAddress`), and this method's type refuses them.
	 *
	 * One step: the customer, their offers, their orders' search words and the line that says what changed. The form's save
	 * calls it inside its own, where the copy the form was made from is compared.
	 */
	async update(
		customerId: string,
		body: Omit<UpdateCustomerRequest, 'email' | 'phone' | 'expectedUpdatedAt'>,
		staff: string,
	): Promise<Customer> {
		const current = await this.get(customerId);

		const patch: { displayName?: string; status?: UpdateCustomerRequest['status'] } = {};
		if (body.displayName !== undefined) patch.displayName = body.displayName.trim();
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

		return this.log.step(customerLine('customer.update', customerId, staff), async (context) => {
			const before = await this.customers.findById(customerId);
			const updated = await this.customers.update(customerId, patch);
			if (!updated)
				throw new NotFoundException(codedRefusal('customer_not_found', 'Customer not found', 'customer'));
			// Offers follow the account: a closed or blocked account stops both, with its own history row.
			if (this.consents && (patch.status === 'disabled' || patch.status === 'locked'))
				await this.consents.accountClosed(customerId);
			// Copy check 9: the customer's orders keep the name they were placed under (as issued) and copy it into their
			// search words; a name sent here joins those words in the same step.
			if (patch.displayName !== undefined && this.orderSearch)
				await this.orderSearch.addBuyerSearchName({ customerId }, patch.displayName, context);
			return { result: updated, entityId: customerId, diffs: customerChanges(before, updated) };
		});
	}

	async resendActivation(customerId: string, body: ResendCustomerActivationRequest): Promise<Customer> {
		const customer = await this.get(customerId);
		if (customer.status === 'active') {
			throw new BadRequestException(
				codedRefusal('customer_already_active', 'Customer is already active', 'customer'),
			);
		}
		this.assertActivationDestinations(body.activationChannels, customer.email, customer.phone);
		await this.mintAndSendActivation(customer, body.activationChannels);
		return customer;
	}

	async addAddress(customerId: string, body: CreateCustomerAddressRequest): Promise<Customer> {
		await this.get(customerId);
		const address = { ...body, id: `addr_${randomUUID()}` };
		const updated = await this.customers.addAddress(customerId, address);
		if (!updated) throw new NotFoundException(codedRefusal('customer_not_found', 'Customer not found', 'customer'));
		return updated;
	}

	async updateAddress(customerId: string, addressId: string, body: UpdateCustomerAddressRequest): Promise<Customer> {
		await this.get(customerId);
		const updated = await this.customers.updateAddress(customerId, addressId, body);
		if (!updated) throw new NotFoundException(codedRefusal('address_not_found', 'Address not found', 'address'));
		const stillThere = updated.addresses.some((row) => row.id === addressId);
		if (!stillThere) throw new NotFoundException(codedRefusal('address_not_found', 'Address not found', 'address'));
		return updated;
	}

	deleteAddress(customerId: string, addressId: string, staff: string): Promise<Customer> {
		return this.log.step(customerLine('customer.address.delete', customerId, staff), async () => {
			const before = await this.get(customerId);
			if (!before.addresses.some((row) => row.id === addressId)) {
				throw new NotFoundException(codedRefusal('address_not_found', 'Address not found', 'address'));
			}
			const updated = await this.customers.deleteAddress(customerId, addressId);
			if (!updated)
				throw new NotFoundException(codedRefusal('customer_not_found', 'Customer not found', 'customer'));
			return { result: updated, entityId: customerId, diffs: customerChanges(before, updated) };
		});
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
				throw new BadRequestException(
					codedRefusal('activation_email_needed', 'Email is required when activating via email', 'email'),
				);
			}
			if ((channel === 'sms' || channel === 'whatsapp') && !phone) {
				throw new BadRequestException(
					codedRefusal(
						'activation_phone_needed',
						'Phone is required when activating via SMS or WhatsApp',
						'phone',
					),
				);
			}
		}
	}

	/**
	 * One activation link per channel (consent brief, 23 Dec 2026), in the `passwordResetTokens` store as `activation`
	 * rows (hash only, single use), so the link used proves only its own address. A new send ends the older links (they
	 * read "expired"). The SMS goes to the customer's mobile in any country (owner, 24 Dec 2026: "Activation SMS again to
	 * both to Indian as well as international numbers", ending the 23 Dec "for now indian only").
	 */
	private async mintAndSendActivation(customer: Customer, channels: NotificationChannel[]): Promise<void> {
		const nowMs = Date.now();
		const usableUntil = nowMs + ACTIVATION_TTL_MS;
		await this.resets.endActivations(customer.id, new Date(nowMs).toISOString(), 'expired');

		for (const channel of channels) {
			const token = `${randomUUID()}${randomUUID()}`.replace(/-/g, '');
			const destination = channel === 'email' ? (customer.email as string) : (customer.phone as string);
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
				sentTo: destination,
				usableUntil: new Date(usableUntil).toISOString(),
			});
			// The shop's activation page on this deployment, with this channel's own token. `token` alone is for the MSG91
			// version that built the link itself, until the one with `activate_url` is approved. `name` is what the email's
			// "Welcome, {{name}}" reads: the first name. Copied value, kept as issued on purpose: a sent message keeps the
			// name of its day.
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

		this.logger.log(`Activation links minted for ${customer.id} on ${channels.join(',')}`);
	}
}
