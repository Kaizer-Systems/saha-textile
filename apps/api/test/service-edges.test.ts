import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { DuplicateIdentifierError, OAuthProviderUnavailableError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { CustomerLifecycleService } from '../src/admin/customer-lifecycle.service';
import { OAuthService } from '../src/auth/oauth.service';
import { Principal } from '../src/auth/ownership';
import { SessionService } from '../src/auth/session.service';
import { CartService } from '../src/cart/cart.service';
import { csrfCookieOptions } from '../src/common/cookies';
import { loadConfig } from '../src/config/app-config';
import { deploymentHardeningProblems } from '../src/config/deployment-hardening';
import { MongoListing } from '../src/catalog/mongo-listing';
import { ResilientListing } from '../src/catalog/resilient-listing';
import { PersistenceModule } from '../src/infra/persistence.module';
import { AUTH_PORT, LISTING_PORT, SEARCH_PORT } from '../src/infra/tokens';
import { ContactChangeService } from '../src/storefront/contact-change.service';
import { AddressBookService } from '../src/addresses/address-book.service';
import { StorefrontAddressesController } from '../src/storefront/storefront-addresses.controller';
import { StorefrontProfileController } from '../src/storefront/storefront-profile.controller';
import { invitations, office } from './office-memory';

const secrets = { JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32) };

describe('AdminUsersService edges', () => {
	it('lists the directory', async () => {
		const o = office();
		const page = await o.users.list({ page: 1, pageSize: 20 } as never);
		expect([page.items.map((person) => person.id), page.meta.total]).toEqual([['boss', 'keeper', 'packer'], 3]);
	});

	it('leaves out an assignment whose role is gone', async () => {
		const o = office();
		o.roles.delete('r_packer');
		const authority = await o.users.authority('packer');
		expect([authority.roles, authority.effectivePermissions]).toEqual([[], []]);
	});

	it('refuses to assign for a missing actor, target or role', async () => {
		const o = office();
		await expect(o.users.setRole('nobody', 'packer', 'r_store', null)).rejects.toThrow(
			'Your account is not active',
		);
		await expect(o.users.setRole('boss', 'nobody', 'r_store', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'user_not_found' }] },
		});
		await expect(o.users.setRole('boss', 'packer', 'gone', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'role_not_found' }] },
		});
	});

	it('answers a repeat grant with what is there, and passes on anything else', async () => {
		const o = office();
		const before = await o.users.authority('packer');
		await expect(o.users.setRole('boss', 'packer', 'r_packer', null)).resolves.toEqual(before);
		const failure = new Error('database');
		o.assignmentsRepo.assign.mockRejectedValueOnce(failure);
		await expect(o.users.setRole('boss', 'packer', 'r_store', null)).rejects.toBe(failure);
	});

	it('treats an actor switched off meanwhile as holding nothing', async () => {
		const o = office();
		(o.people.get('keeper') as { status: string }).status = 'disabled';
		await expect(o.users.setRole('keeper', 'packer', 'r_store', null)).rejects.toThrow(
			'Your account is not active',
		);
	});

	it('counts roles from assignments, skipping one that was removed', async () => {
		const o = office();
		o.give('keeper', 'gone');
		await expect(o.users.setRole('keeper', 'packer', 'r_store', null)).resolves.toMatchObject({
			roles: [{ key: 'store-manager' }],
		});
	});

	it('refuses to revoke a missing role or an unassigned one', async () => {
		const o = office();
		await expect(o.users.revokeRole('boss', 'packer', 'gone', null)).rejects.toBeInstanceOf(NotFoundException);
		await expect(o.users.revokeRole('boss', 'packer', 'r_store', null)).rejects.toMatchObject({
			response: { issues: [{ code: 'role_not_held' }] },
		});
	});

	it('refuses a status change for a missing user', async () => {
		await expect(office().users.setStatus('boss', 'nobody', 'active', null, null)).rejects.toMatchObject({
			response: { issues: [{ code: 'user_not_found' }] },
		});
	});

	/** Since 23 Dec 2026 the role and the holder's version change together, so nobody keeps a role taken from them. */
	it('fails the whole change when the holder’s version cannot be written', async () => {
		const o = office();
		const down = new Error('down');
		o.usersRepo.bumpPermissionsVersion.mockRejectedValueOnce(down);
		await expect(o.users.revokeRole('boss', 'packer', 'r_packer', null)).rejects.toBe(down);
		expect(o.rows).toEqual([]);
	});
});

describe('RolesService edges', () => {
	it('lists and reads', async () => {
		const o = office();
		await expect(o.rolesService.list()).resolves.toHaveLength(3);
		await expect(o.rolesService.get('r_packer')).resolves.toMatchObject({ id: 'r_packer' });
		await expect(o.rolesService.get('gone')).rejects.toBeInstanceOf(NotFoundException);
	});

	it('sends a changed description, and notices a role that vanished mid-edit', async () => {
		const o = office();
		await o.rolesService.update('boss', 'r_packer', { description: 'New' } as never, null);
		expect(o.rolesRepo.update).toHaveBeenCalledWith('r_packer', { description: 'New' }, expect.anything());
		o.rolesRepo.update.mockResolvedValueOnce(null);
		await expect(o.rolesService.update('boss', 'r_packer', {} as never, null)).rejects.toBeInstanceOf(
			NotFoundException,
		);
	});

	it('notices a role that vanished mid-delete', async () => {
		const o = office();
		o.held.splice(0, o.held.length, ...o.held.filter((row) => row.roleId !== 'r_packer'));
		o.rolesRepo.deleteById.mockResolvedValueOnce(false);
		await expect(o.rolesService.remove('boss', 'r_packer', null)).rejects.toBeInstanceOf(NotFoundException);
	});

	/** Since 23 Dec 2026 a role's people are reached in the change's own transaction, so none is left behind. */
	it('fails the whole edit when its people cannot be reached', async () => {
		const o = office();
		o.assignmentsRepo.pageActiveForRole.mockRejectedValueOnce(new Error('down'));
		await expect(
			o.rolesService.update('boss', 'r_packer', { permissions: ['product.index'] }, null),
		).rejects.toThrow('down');
		expect(o.rows).toEqual([]);
	});
});

describe('CustomerLifecycleService edges', () => {
	const build = () => {
		const customers = {
			findById: vi.fn(async () => ({ id: 'c1', status: 'deleted', email: null, phone: null }) as unknown),
			findByEmail: vi.fn(async () => null),
			findByPhone: vi.fn(async () => null),
			softDelete: vi.fn(async () => ({ id: 'c1', status: 'deleted' })),
			restore: vi.fn(async () => null as unknown),
		};
		const audit = { append: vi.fn(async (entry: unknown) => entry) };
		const service = new CustomerLifecycleService(
			{ withTransaction: async (work: (context: object) => Promise<unknown>) => work({}) } as never,
			customers as never,
			{ releaseForSubject: vi.fn(async () => []) } as never,
			{ revokeAllForUser: vi.fn(async () => 0) } as never,
			{ revokeAllForUser: vi.fn(async () => 0) } as never,
			{ revokeAllForUser: vi.fn(async () => 0) } as never,
			{ revokeOpenFor: vi.fn(async () => 0) } as never,
			{ findByCustomerId: vi.fn(async () => null), deleteByCustomerId: vi.fn(async () => true) } as never,
			audit as never,
		);
		return { service, customers, audit };
	};
	const actor = { actorUserId: 'a', requestId: null };

	it('records no identity change when none were linked', async () => {
		const { service, customers, audit } = build();
		customers.findById.mockResolvedValue({ id: 'c1', status: 'active', email: null, phone: null });
		await service.softDelete('c1', actor);
		const entry = audit.append.mock.lastCall?.[0] as { diffs: unknown[] };
		expect(entry.diffs).toHaveLength(1);
	});

	it('notices a restore that found nothing', async () => {
		const { service } = build();
		await expect(service.restore('c1', actor)).rejects.toMatchObject({
			response: { issues: [{ code: 'deleted_customer_not_found' }] },
		});
	});

	it('passes on a failure that is not a taken identifier', async () => {
		const { service, customers } = build();
		const failure = new Error('database');
		customers.restore.mockRejectedValueOnce(failure);
		await expect(service.restore('c1', actor)).rejects.toBe(failure);
		customers.restore.mockRejectedValueOnce(new DuplicateIdentifierError('email'));
		await expect(service.restore('c1', actor)).rejects.toThrow();
	});
});

describe('AdminInviteService edges', () => {
	it('lists what is pending', async () => {
		const h = invitations();
		await h.create();
		await expect(h.service.listPending()).resolves.toMatchObject([{ emailNormalized: 'new.person@example.test' }]);
	});

	it('stores a chosen login method', async () => {
		const h = invitations();
		await h.create();
		const user = await h.accept({ preferredLoginMethod: 'pin', pin: '482916' });
		expect(h.usersRepo.setPreferredLoginMethod).toHaveBeenCalledWith(user.id, 'pin', expect.anything());
	});
});

describe('OAuthService edges', () => {
	const build = (state: Record<string, unknown> | null, env: NodeJS.ProcessEnv = {}) => {
		const identities = { listForSubject: vi.fn(async () => ['id']), unlink: vi.fn(async () => true) };
		const service = new OAuthService(
			loadConfig({ ...secrets, ...env }) as never,
			{ consume: vi.fn(async () => state) } as never,
			identities as never,
			{
				hash: (value: string) => `h:${value}`,
				findByHash: (value: string, lookup: (hash: string) => unknown) => lookup(`h:${value}`),
				hashMatches: (value: string, stored: string | null) => `h:${value}` === stored,
			} as never,
		);
		return { service, identities };
	};
	const configured = { GOOGLE_OAUTH_CLIENT_ID: '1234.apps.googleusercontent.com' };
	const future = new Date(Date.now() + 60_000).toISOString();

	it('refuses a provider that is not configured', async () => {
		const { service } = build(null);
		await expect(service.verify({ provider: 'google', stateId: 's', credential: 'c' })).rejects.toBeInstanceOf(
			OAuthProviderUnavailableError,
		);
	});

	it.each([
		[
			'a state with no nonce',
			{ provider: 'google', expiresAt: future, nonceHash: null, guestCartId: 'g' },
			undefined,
			null,
		],
		['a matching nonce', { provider: 'google', expiresAt: future, nonceHash: 'h:n', guestCartId: null }, 'n', 'n'],
	])('verifies with %s', async (_name, state, nonce, expected) => {
		const { service } = build(state, configured);
		const verify = vi.fn(async () => ({ subject: 's' }));
		(service as unknown as { verifiers: { google: { verify: typeof verify } } }).verifiers.google = { verify };
		const result = await service.verify({ provider: 'google', stateId: 's', credential: 'c', nonce });
		expect(verify).toHaveBeenCalledWith({ credential: 'c', expectedNonce: expected });
		expect(result).toEqual({ identity: { subject: 's' }, guestCartId: state.guestCartId });
	});

	it('lists and detaches identities', async () => {
		const { service, identities } = build(null);
		await expect(service.listIdentities('c1')).resolves.toEqual(['id']);
		await expect(service.unlink('c1', 'google')).resolves.toBe(true);
		expect(identities.unlink).toHaveBeenCalledWith('customer', 'c1', 'google');
	});
});

describe('ContactChangeService edges', () => {
	const record = (overrides: Record<string, unknown> = {}) => ({
		id: 'p1',
		customerId: 'c1',
		field: 'email',
		newValue: 'new@example.test',
		sends: 1,
		lastSentAt: new Date().toISOString(),
		expiresAt: new Date(Date.now() + 600_000).toISOString(),
		absoluteExpiresAt: new Date(Date.now() + 1_200_000).toISOString(),
		...overrides,
	});
	const build = (held: unknown = record()) => {
		const pending = {
			findByCustomerId: vi.fn(async () => held),
			claimSend: vi.fn(async () => null as unknown),
			consume: vi.fn(async () => null as unknown),
			deleteByCustomerId: vi.fn(async () => true),
		};
		const notifications = { send: vi.fn(async () => ({})) };
		const issueOtp = vi.fn(async () => 'sent');
		const giveBack = vi.fn(async () => {});
		const service = new ContactChangeService(
			pending as never,
			{ findByEmail: async () => null, findByPhone: async () => null } as never,
			{} as never,
			notifications as never,
			{ append: async () => ({}) } as never,
			{ withTransaction: async (work: () => Promise<unknown>) => work() } as never,
			{
				normalizeEmail: (value: string) => value,
				publicCustomer: async () => ({ id: 'c1', email: 'old@example.test', phone: null }),
				reserveCodeSend: async () => ({ decision: { allowed: true }, giveBack }),
				issueOtp,
				canSend: async () => true,
				tryOtp: async () => ({ userId: 'c1' }),
				assertStepUp: async () => undefined,
			} as never,
		);
		return { service, pending, notifications, issueOtp, giveBack };
	};
	const notify = (service: ContactChangeService) =>
		(service as unknown as { notifyPrevious: (...args: unknown[]) => Promise<void> }).notifyPrevious.bind(service);

	it('reports the change in flight, with its resend time', async () => {
		const { service } = build();
		const state = await service.pendingFor('c1');
		expect(state).toMatchObject({ field: 'email', sendsRemaining: expect.any(Number) });
		expect(state?.resendAvailableAt).toEqual(expect.any(String));
	});

	it('offers a resend at once when nothing was sent yet', async () => {
		const { service } = build(record({ lastSentAt: null, sends: 0 }));
		expect((await service.pendingFor('c1'))?.resendAvailableAt).toBeNull();
	});

	it('hides an expired change or none', async () => {
		expect(await build(record({ expiresAt: '2020-01-01T00:00:00.000Z' })).service.pendingFor('c1')).toBeNull();
		expect(await build(null).service.pendingFor('c1')).toBeNull();
	});

	it('cancels', async () => {
		const { service, pending } = build();
		await service.cancel('c1');
		expect(pending.deleteByCustomerId).toHaveBeenCalledWith('c1');
	});

	it('sends nothing when another press claimed the send, and gives its limits back', async () => {
		const { service, issueOtp, giveBack } = build(record({ lastSentAt: null, sends: 0 }));
		await expect(service.resend('c1', '203.0.113.9')).rejects.toMatchObject({
			response: { issues: [{ code: 'otp_just_sent' }] },
		});
		expect(issueOtp).not.toHaveBeenCalled();
		expect(giveBack).toHaveBeenCalledTimes(1);
	});

	it('refuses when somebody else finished the change first', async () => {
		const { service } = build();
		await expect(service.confirm('c1', '123456', '203.0.113.9', async () => 0)).rejects.toMatchObject({
			response: { issues: [{ code: 'contact_change_expired' }] },
		});
	});

	it('warns the old value, never failing the change', async () => {
		const { service, notifications } = build();
		notifications.send.mockRejectedValueOnce(new Error('bounced'));
		await expect(
			notify(service)({ id: 'c1', email: 'old@example.test', phone: null }, 'email', 'new@example.test'),
		).resolves.toBeUndefined();
		expect(notifications.send).toHaveBeenCalledOnce();
	});

	it('warns nobody when there was no old value', async () => {
		const { service, notifications } = build();
		await notify(service)({ id: 'c1', email: null, phone: null }, 'phone', '+919000000000');
		await notify(service)({ id: 'c1', email: null, phone: '+919000000001' }, 'email', 'new@example.test');
		expect(notifications.send).not.toHaveBeenCalled();
	});

	it('warns by the channels the account has when its mobile changes, never failing the change', async () => {
		const { service, notifications } = build();
		const sentTo = () =>
			(notifications.send.mock.calls as unknown as Array<[{ channel: string; destination: string }]>).map(
				([message]) => `${message.channel}:${message.destination}`,
			);
		await notify(service)({ id: 'c1', email: null, phone: '+919000000001' }, 'phone', '+919000004417');
		expect(sentTo()).toEqual(['sms:+919000000001']);

		notifications.send.mockClear();
		notifications.send.mockRejectedValue(new Error('bounced'));
		await expect(
			notify(service)({ id: 'c1', email: 'old@example.test', phone: null }, 'phone', '+919000004417'),
		).resolves.toBeUndefined();
		expect(sentTo()).toEqual(['email:old@example.test']);
	});
});

describe('storefront controllers', () => {
	const principal = { userId: 'c1' } as never;

	it('refuses addresses for an account that is gone', async () => {
		const customers = {
			findById: vi.fn(async () => null),
			addAddress: vi.fn(async () => null),
			deleteAddress: vi.fn(async () => null),
		};
		const geo = {
			country: async () => ({ code: 'GB', hasSubdivisions: false, postalCodeRequired: true }),
			mobileLengths: async () => [10],
		};
		const controller = new StorefrontAddressesController(
			customers as never,
			new AddressBookService(geo as never, customers as never, { refuseAddress: async () => undefined }),
		);
		const address = {
			label: 'Home',
			isDefault: false,
			fullName: 'Test Person',
			line1: '1 Test Street',
			city: 'London',
			postalCode: 'SW1A 1AA',
			countryCode: 'GB',
			mobile: { countryCallingCode: '44', number: '7000000000' },
		};
		await expect(controller.list(principal)).rejects.toBeInstanceOf(UnauthorizedException);
		await expect(controller.add(address as never, principal)).rejects.toMatchObject({
			response: { issues: [{ code: 'customer_not_found' }] },
		});
		await expect(controller.update('adr_1', { city: 'Leeds' } as never, principal)).rejects.toMatchObject({
			response: { issues: [{ code: 'address_not_found' }] },
		});
		await expect(controller.remove('adr_1', principal)).rejects.toMatchObject({
			response: { issues: [{ code: 'address_not_found' }] },
		});
		await expect(controller.list(undefined)).rejects.toThrow('Authentication required');
	});

	it('refuses a profile change for an account that is gone', async () => {
		const controller = new StorefrontProfileController({ update: vi.fn(async () => null) } as never);
		await expect(controller.update({ displayName: 'A' } as never, principal)).rejects.toBeInstanceOf(
			NotFoundException,
		);
	});
});

describe('small rules', () => {
	it('reads the principal off the request', () => {
		class Holder {
			handler(): void {}
		}
		Principal()(Holder.prototype, 'handler', 0);
		const metadata = Reflect.getMetadata(ROUTE_ARGS_METADATA, Holder, 'handler') as Record<
			string,
			{ factory: (data: unknown, context: unknown) => unknown }
		>;
		const parameter = Object.values(metadata)[0];
		const context = { switchToHttp: () => ({ getRequest: () => ({ principal: 'me' }) }) };
		expect(parameter?.factory(undefined, context)).toBe('me');
	});

	it('peppers tokens with the refresh secret when there is no CSRF secret', () => {
		const config = { cookies: {}, jwt: { refreshSecret: 'refresh' } } as never;
		const sessions = new SessionService(config, {} as never, {} as never, {} as never, {} as never, {} as never);
		expect(sessions.hashOpaqueToken('t')).toHaveLength(64);
		expect(new CartService({} as never, config).hashGuestToken('t')).toHaveLength(64);
	});

	it('scopes the CSRF cookie to a configured domain', () => {
		const config = loadConfig({ ...secrets, COOKIE_DOMAIN: '.example.test' });
		expect(csrfCookieOptions(config)).toMatchObject({ domain: '.example.test' });
	});

	it('needs both Cloudflare settings or neither', () => {
		expect(() => loadConfig({ ...secrets, CLOUDFLARE_ZONE_ID: 'zone' })).toThrow();
	});

	it('refuses a fixed one-time code on a real deployment', () => {
		const config = loadConfig({ ...secrets });
		const problems = deploymentHardeningProblems(
			{ ...config, nodeEnv: 'production', otp: { ...config.otp, localFixedCode: '123456' } } as never,
			{},
		);
		expect(problems).toContain('OTP_LOCAL_FIXED_CODE must not be set: it makes every one-time code guessable.');
	});

	it('wires listings: search first when it is configured, otherwise Mongo alone', () => {
		const providers = Reflect.getMetadata('providers', PersistenceModule) as Array<{
			provide?: unknown;
			useFactory?: (...deps: unknown[]) => unknown;
		}>;
		const factory = providers.find((row) => row.provide === LISTING_PORT)?.useFactory;
		const config = (host?: string) => ({ search: { host, hosts: host ? [host] : [] } });
		expect(factory?.({}, {}, {}, config('http://search'))).toBeInstanceOf(ResilientListing);
		expect(factory?.({}, {}, {}, config())).toBeInstanceOf(MongoListing);
		const search = providers.find((row) => row.provide === SEARCH_PORT)?.useFactory;
		expect(search?.({ findById: async () => null }, loadConfig({ ...secrets }))).toBeDefined();
	});

	it('wires the auth port from the configuration', () => {
		const providers = Reflect.getMetadata('providers', PersistenceModule) as Array<{
			provide?: unknown;
			useFactory?: (config: unknown) => unknown;
		}>;
		const factory = providers.find((row) => row.provide === AUTH_PORT)?.useFactory;
		expect(factory?.(loadConfig({ ...secrets }))).toBeDefined();
	});
});
