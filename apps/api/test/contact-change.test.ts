import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import type { Customer } from '@saha-textile/contracts';
import { DuplicateIdentifierError, type PendingContactChange } from '@saha-textile/core-domain';

import { phoneToSave } from '../src/auth/account-phone';
import { ContactChangeService } from '../src/storefront/contact-change.service';
import { contactNoticesInMemory, wholeRound } from './waiting-messages-copy';

/**
 * Moving the email or phone on an account.
 *
 * This is the request an attacker with a live session makes FIRST: take the recovery channel and
 * a five-minute theft becomes permanent ownership. So the cases below are about what the flow
 * refuses to do, and in particular about the window between asking and proving — during which
 * the account must be completely unchanged.
 *
 * The fakes are deliberately shallow. Argon2, the OTP challenge store and Mongo all have their
 * own coverage; what has never been pinned down is the ORDER of this flow's decisions, which is
 * where its security lives.
 */

const CUSTOMER_ID = 'cus_1';
const OTHER_ID = 'cus_2';
const RIGHT_CODE = '424242';
const IP = '203.0.113.9';
/** Nobody is signed in on another device. */
const noOtherDevices = async () => 0;

function customer(over: Partial<Customer> = {}): Customer {
	return {
		id: CUSTOMER_ID,
		email: 'old@example.test',
		emailVerified: true,
		phone: '+919900000001',
		phoneVerified: true,
		displayName: 'Ada',
		status: 'active',
		identities: [],
		addresses: [],
		contacts: [],
		savedSizes: [],
		measurementProfiles: [],
		guestCartId: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...over,
	};
}

type Harness = {
	service: ContactChangeService;
	/** Every OTP actually dispatched, in order. */
	sent: Array<{ identifier: string; purpose: string; channel: string }>;
	/** Every non-OTP notification — the warning to the value being replaced. */
	notified: Array<{ channel: string; destination: string; templateKey: string; variables: Record<string, unknown> }>;
	/** What was sent, in order. */
	order: Array<'warned' | 'code'>;
	audits: Array<{ action: string; before: unknown; after: unknown; retentionTier: string }>;
	/** What the customer row now holds — the thing that must not move early. */
	row: Customer;
	pending: PendingContactChange | null;
	stepUpCalls: number;
	/** What each send was counted against, and how many were given back. */
	reserved: Array<{ destination: string; accountId?: string; ip: string }>;
	givenBack: number;
	/** The accounts whose older links and codes were ended. */
	ended: string[];
	/** The warnings still to send. */
	waiting: ReturnType<typeof contactNoticesInMemory>['waiting'];
	notices: ReturnType<typeof contactNoticesInMemory>['notices'];
	/** What the sender answers for a warning. */
	answer: string;
};

/**
 * @param options.hasPassword drives which step-up proof the account requires.
 * @param options.takenBy an account already holding the value the caller will ask for.
 */
function harness(
	options: {
		hasPassword?: boolean;
		takenBy?: string;
		password?: string;
		writeFails?: unknown;
		auditFails?: boolean;
		/** The shared limits are spent. */
		limited?: boolean;
		/** The channel a code cannot go to anybody by: switched off, or no template yet. */
		codesOff?: 'email' | 'sms';
		/** Staff changed the address between the read and the write. */
		movedMeanwhile?: boolean;
		/** The consent store, when the change must also end that channel's offers (consent brief, 23 Dec 2026). */
		consents?: { contactChanged: (...args: unknown[]) => Promise<void> };
	} = {},
): Harness {
	const password = options.password ?? 'the-current-passphrase';
	const result = {
		sent: [],
		notified: [],
		audits: [],
		row: customer(),
		pending: null,
		stepUpCalls: 0,
		reserved: [],
		givenBack: 0,
		ended: [],
		order: [],
		answer: 'sent',
	} as unknown as Harness;

	const auth = {
		normalizeEmail: (value: string) => value.trim().toLowerCase(),
		phoneToSave: (typed: string, path: string) => phoneToSave(new LibphonenumberPhoneCodes(), typed, path),
		publicCustomer: async () => result.row,
		assertStepUp: async (_id: string, proof: { password?: string; otpCode?: string }) => {
			result.stepUpCalls += 1;
			// Mirrors the real rule closely enough to test ORDER: the password path when one
			// exists, an OTP otherwise, and the wrong kind of proof is never accepted.
			const ok = options.hasPassword === false ? proof.otpCode === RIGHT_CODE : proof.password === password;
			if (!ok) throw new Error('step_up_required');
		},
		reserveCodeSend: async (input: { destination: string; accountId?: string; ip: string }) => {
			result.reserved.push(input);
			return {
				decision: { allowed: options.limited !== true },
				giveBack: async () => {
					result.givenBack += 1;
				},
			};
		},
		endLinksAndCodes: async (customerId: string) => {
			result.ended.push(customerId);
		},
		issueOtp: async (input: { identifier: string; purpose: string; channel: string }) => {
			result.sent.push(input);
			result.order.push('code');
			return 'sent';
		},
		canSend: async (_purpose: string, channel: string) => channel !== options.codesOff,
		tryOtp: async ({ identifier, purpose, code }: { identifier: string; purpose: string; code: string }) => {
			// Keyed on the destination AND the purpose, as the real store is: a code is only
			// good for the value it was sent to.
			const issued = result.sent.some((s) => s.identifier === identifier && s.purpose === purpose);
			return issued && code === RIGHT_CODE ? { userId: CUSTOMER_ID } : null;
		},
	};

	const pending = {
		start: async (record: PendingContactChange) => {
			result.pending = record;
			return record;
		},
		findByCustomerId: async () => result.pending,
		claimSend: async (
			_id: string,
			claim: { newValue: string; sendsBefore: number; sentAt: string; expiresAt: string },
		) => {
			const held = result.pending;
			if (held?.newValue !== claim.newValue || held.sends !== claim.sendsBefore) return null;
			result.pending = {
				...held,
				sends: claim.sendsBefore + 1,
				lastSentAt: claim.sentAt,
				expiresAt: claim.expiresAt,
			};
			return result.pending;
		},
		consume: async (_id: string, proven: { field: string; newValue: string }) => {
			const held = result.pending;
			if (held?.field !== proven.field || held.newValue !== proven.newValue) return null;
			result.pending = null;
			return held;
		},
		deleteByCustomerId: async () => {
			const had = result.pending !== null;
			result.pending = null;
			return had;
		},
	};

	const owner = options.takenBy ? { id: options.takenBy } : null;
	const customers = {
		findById: async () => result.row,
		findByEmail: async () => owner,
		findByPhone: async () => owner,
	};

	const customerAuth = {
		moveToProvenEmail: async (_id: string, move: { from: string | null; to: string }) => {
			if (options.writeFails) throw options.writeFails;
			if (options.movedMeanwhile || result.row.email !== move.from) return false;
			result.row = { ...result.row, email: move.to, emailVerified: true };
			return true;
		},
		moveToProvenPhone: async (_id: string, move: { from: string | null; to: string }) => {
			if (options.writeFails) throw options.writeFails;
			if (options.movedMeanwhile || result.row.phone !== move.from) return false;
			result.row = { ...result.row, phone: move.to, phoneVerified: true };
			return true;
		},
	};

	const notifications = {
		send: async (message: {
			channel: string;
			destination: string;
			templateKey: string;
			variables?: Record<string, unknown>;
		}) => {
			result.notified.push({
				channel: message.channel,
				destination: message.destination,
				templateKey: message.templateKey,
				variables: message.variables ?? {},
			});
			result.order.push('warned');
			return { status: result.answer, providerMessageId: 'x', outboxEntryId: 'y' };
		},
	};

	const lines: Array<{ id: string }> = [];
	const audit = {
		findById: async (id: string) => lines.find((line) => line.id === id) ?? null,
		append: async (entry: {
			id: string;
			action: string;
			retentionTier: string;
			diffs: Array<{ before?: unknown; after?: unknown }>;
		}) => {
			if (options.auditFails) throw new Error('audit store unavailable');
			lines.push(entry);
			result.audits.push({
				action: entry.action,
				before: entry.diffs[0]?.before,
				after: entry.diffs[0]?.after,
				retentionTier: entry.retentionTier,
			});
			return entry as never;
		},
	};

	/**
	 * Models the port's own contract: the work runs, and a thrown error ABORTS it and propagates
	 * unchanged. Snapshotting the three pieces of state the callback can touch is what lets these
	 * cases assert the guarantee the service is relying on rather than merely that it called
	 * something named `withTransaction`.
	 */
	const transactions = {
		withTransaction: async <T>(work: (context: object) => Promise<T>): Promise<T> => {
			const before = { row: result.row, pending: result.pending, audits: [...result.audits] };
			try {
				return await work({});
			} catch (error) {
				result.row = before.row;
				result.pending = before.pending;
				result.audits = before.audits;
				throw error;
			}
		},
	};

	const { waiting, notices } = contactNoticesInMemory({ notifications, customers, pending, audit });
	Object.assign(result, { waiting, notices });
	result.service = new ContactChangeService(
		pending as never,
		customers as never,
		customerAuth as never,
		notices,
		audit as never,
		transactions as never,
		auth as never,
		(options.consents ?? null) as never,
	);
	return result;
}

/** The stable code, read where `domainRefusal` puts it rather than off the message. */
async function refusalCodeOf(work: Promise<unknown>): Promise<string> {
	try {
		await work;
		return 'did-not-throw';
	} catch (error) {
		const body = (error as { getResponse?: () => unknown }).getResponse?.() as
			{ issues?: Array<{ code?: string }> } | undefined;
		return body?.issues?.[0]?.code ?? String((error as Error).message);
	}
}

const startEmail = (h: Harness, over: Record<string, unknown> = {}) =>
	h.service.start({
		customerId: CUSTOMER_ID,
		field: 'email',
		rawValue: 'new@example.test',
		proof: { password: 'the-current-passphrase' },
		ip: IP,
		...over,
	} as never);

describe('proof is required before anything happens', () => {
	it('refuses without step-up, and sends nothing', async () => {
		const h = harness();

		await expect(startEmail(h, { proof: {} })).rejects.toThrow();
		expect(h.sent).toHaveLength(0);
		expect(h.notified).toHaveLength(0);
		expect(h.pending).toBeNull();
	});

	it('refuses proof of the wrong kind — a code where a password exists', async () => {
		const h = harness({ hasPassword: true });

		await expect(startEmail(h, { proof: { otpCode: RIGHT_CODE } })).rejects.toThrow();
		expect(h.sent).toHaveLength(0);
	});

	it('takes a code when the account has no password', async () => {
		const h = harness({ hasPassword: false });

		await expect(startEmail(h, { proof: { otpCode: RIGHT_CODE } })).resolves.toBeTruthy();
		expect(h.sent).toHaveLength(1);
	});

	/**
	 * Ordering, stated on its own: the proof is checked BEFORE a message is dispatched, so this
	 * route cannot be used to mail an arbitrary address without a credential.
	 */
	it('refuses a change whose code cannot go to anybody, before a limit is spent or anything is parked', async () => {
		const h = harness({ codesOff: 'email' });
		expect(await refusalCodeOf(startEmail(h))).toBe('otp_not_sent');
		expect([h.reserved, h.sent, h.pending]).toEqual([[], [], null]);
		// The other channel still works.
		expect(await refusalCodeOf(startEmail(harness({ codesOff: 'sms' })))).toBe('did-not-throw');
	});

	it('proves the caller before it will send anywhere', async () => {
		const h = harness();
		await expect(startEmail(h, { proof: { password: 'wrong' } })).rejects.toThrow();

		expect(h.stepUpCalls).toBe(1);
		expect(h.sent).toHaveLength(0);
	});
});

describe('the old value keeps working until the new one is proven', () => {
	it('leaves the account untouched when a change is started', async () => {
		const h = harness();
		await startEmail(h);

		expect(h.row.email).toBe('old@example.test');
		expect(h.row.emailVerified).toBe(true);
		expect(h.sent[0]).toMatchObject({ identifier: 'new@example.test', channel: 'email' });
	});

	it('leaves it untouched when the code is wrong', async () => {
		const h = harness();
		await startEmail(h);

		await expect(h.service.confirm(CUSTOMER_ID, '000000', IP, noOtherDevices)).rejects.toThrow();
		expect(h.row.email).toBe('old@example.test');
	});

	/** A mistyped digit must not end the attempt — the change is still there to try again. */
	it('keeps the change in flight after a wrong code', async () => {
		const h = harness();
		await startEmail(h);
		await h.service.confirm(CUSTOMER_ID, '000000', IP, noOtherDevices).catch(() => undefined);

		expect(h.pending).not.toBeNull();
		await expect(h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices)).resolves.toBeTruthy();
	});

	it('moves the value only on confirmation', async () => {
		const h = harness();
		await startEmail(h);
		await h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);

		expect(h.row.email).toBe('new@example.test');
		expect(h.row.emailVerified).toBe(true);
	});

	it('does the same for a phone, by SMS', async () => {
		const h = harness();
		await h.service.start({
			customerId: CUSTOMER_ID,
			field: 'phone',
			rawValue: '+919900000002',
			proof: { password: 'the-current-passphrase' },
			ip: IP,
		});
		expect(h.sent[0]).toMatchObject({ identifier: '+919900000002', channel: 'sms' });
		expect(h.row.phone).toBe('+919900000001');

		await h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);
		expect(h.row.phone).toBe('+919900000002');
	});

	it('takes a phone as the number read from it, and refuses one that can’t be read at its box', async () => {
		const h = harness();
		await startEmail(h, { field: 'phone', rawValue: '+44 07700 900123' });
		expect(h.sent[0]).toMatchObject({ identifier: '+447700900123', channel: 'sms' });
		await h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);
		expect(h.row.phone).toBe('+447700900123');
		await expect(startEmail(harness(), { field: 'phone', rawValue: '+12' })).rejects.toMatchObject({
			response: { issues: [{ code: 'phone_number_is_invalid', path: 'newPhone' }] },
		});
	});

	it('ends the links and codes already sent for the account', async () => {
		const h = harness();
		await startEmail(h);
		expect(h.ended).toEqual([]);
		await h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);
		expect(h.ended).toEqual([CUSTOMER_ID]);
	});

	it('changes nothing when staff moved the account’s address meanwhile', async () => {
		for (const field of ['email', 'phone'] as const) {
			const h = harness({ movedMeanwhile: true });
			await startEmail(h, field === 'phone' ? { field, rawValue: '+919900000002' } : {});
			expect(await refusalCodeOf(h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices))).toBe(
				'contact_change_expired',
			);
			expect(h.row).toMatchObject({ email: 'old@example.test', phone: '+919900000001' });
			expect(h.audits).toEqual([]);
			expect(h.ended).toEqual([]);
		}
	});

	it('ends that channel’s offers in the same transaction: the yes named the old address', async () => {
		const contactChanged = vi.fn(async () => {});
		const email = harness({ consents: { contactChanged } });
		await startEmail(email);
		await email.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);
		expect(contactChanged).toHaveBeenCalledWith(CUSTOMER_ID, 'email', 'new@example.test');
		const phone = harness({ consents: { contactChanged } });
		await phone.service.start({
			customerId: CUSTOMER_ID,
			field: 'phone',
			rawValue: '+919900000002',
			proof: { password: 'the-current-passphrase' },
			ip: IP,
		});
		await phone.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);
		expect(contactChanged).toHaveBeenLastCalledWith(CUSTOMER_ID, 'sms', '+919900000002');
	});
});

describe('a value another account already holds', () => {
	/**
	 * The anti-enumeration posture, and the case that makes it real: start must look and cost
	 * exactly the same whether or not the value is taken. Only the dispatch is skipped.
	 */
	it('is accepted at start, and reported no differently', async () => {
		const free = harness();
		const taken = harness({ takenBy: OTHER_ID });

		const freeState = await startEmail(free);
		const takenState = await startEmail(taken);

		// Timestamps are dropped, not because they may differ but because they differ by the
		// millisecond the two calls are apart. What must match is every field a caller could
		// read an answer out of: the value, the remaining budget, and whether a wait applies.
		const comparable = (state: typeof freeState) => ({
			...state,
			expiresAt: null,
			resendAvailableAt: state.resendAvailableAt === null ? null : 'set',
		});

		expect(comparable(takenState)).toEqual(comparable(freeState));
		expect(taken.sent).toHaveLength(0);
		expect(free.sent).toHaveLength(1);
	});

	it('spends the send budget anyway, so the countdown cannot be read as an answer', async () => {
		const taken = harness({ takenBy: OTHER_ID });
		const state = await startEmail(taken);

		expect(state.sendsRemaining).toBe(4);
		expect(state.resendAvailableAt).not.toBeNull();
	});

	/**
	 * Refused at CONFIRMATION, where the caller has proven control of the value. That is the
	 * same disclosure rule the signup flow follows: silence before proof, plain speech after.
	 */
	it('is refused once the caller has proven control of it', async () => {
		const h = harness();
		await startEmail(h);
		// The value is claimed between starting and confirming.
		const claimed = harness({ takenBy: OTHER_ID });
		claimed.pending = h.pending;
		claimed.sent.push(...h.sent);

		await expect(claimed.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices)).rejects.toThrow();
		expect(claimed.row.email).toBe('old@example.test');
	});
});

describe('the three writes commit together', () => {
	/**
	 * The sharpest of the failures this replaced: the value moved, the caller was told it had
	 * not, and no audit row recorded that an account's recovery channel had changed.
	 */
	it('does not move the value when the audit write fails', async () => {
		const h = harness({ auditFails: true });
		await startEmail(h);

		await expect(h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices)).rejects.toThrow();
		expect(h.row.email).toBe('old@example.test');
		expect(h.audits).toEqual([]);
	});

	/** And the proof is not spent either, so the person needs a new code — not a new step-up. */
	it('leaves the pending change in flight when the audit write fails', async () => {
		const h = harness({ auditFails: true });
		await startEmail(h);

		await h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices).catch(() => undefined);
		expect(h.pending).not.toBeNull();
	});

	it('writes no audit row when the value write fails', async () => {
		const h = harness({ writeFails: new Error('replica set unavailable') });
		await startEmail(h);

		await expect(h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices)).rejects.toThrow(
			/replica set unavailable/,
		);
		expect(h.audits).toEqual([]);
		expect(h.pending).not.toBeNull();
	});

	it('applies all three on success', async () => {
		const h = harness();
		await startEmail(h);
		await h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);

		expect(h.row.email).toBe('new@example.test');
		expect(h.audits).toHaveLength(1);
		expect(h.pending).toBeNull();
	});
});

describe('a race lost to the unique index', () => {
	/**
	 * Ownership was free when checked and taken by the time of the write. Reported as the refusal
	 * the check itself would have given, rather than as the driver error the caller cannot read.
	 */
	it('is reported as contact_in_use rather than a storage failure', async () => {
		const h = harness({ writeFails: new DuplicateIdentifierError('email') });
		await startEmail(h);

		expect(await refusalCodeOf(h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices))).toBe(
			'contact_in_use',
		);
		expect(h.row.email).toBe('old@example.test');
	});

	it('leaves an unrelated storage failure alone', async () => {
		const h = harness({ writeFails: new Error('disk on fire') });
		await startEmail(h);

		expect(await refusalCodeOf(h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices))).toBe(
			'disk on fire',
		);
	});
});

describe('the rest of the promise', () => {
	it('warns the value being replaced, without handing over the new one', async () => {
		const h = harness();
		await startEmail(h);

		expect(h.notified).toHaveLength(1);
		expect(h.notified[0]?.destination).toBe('old@example.test');
		expect(h.notified[0]?.templateKey).toBe('contact_change_requested');
		expect(JSON.stringify(h.notified[0]?.variables)).not.toContain('new@example.test');
	});

	it('names the change and only the start of the new address in the email to the old one', async () => {
		const h = harness();
		await startEmail(h);

		expect(h.notified).toEqual([
			{
				channel: 'email',
				destination: 'old@example.test',
				templateKey: 'contact_change_requested',
				variables: { field: 'email address', masked_value: 'ne•••@example.test' },
			},
		]);
	});

	/**
	 * A mobile change warns the old number by SMS and the account's email too (owner, 22 Dec 2026, templates brief
	 * question d): a customer whose old number is lost or abroad still hears of it. Both show only the new number's last
	 * 4 digits, as the DLT template reads: "…to one ending 0002."
	 */
	it('warns the old number by SMS and the account email, each with only the last 4 digits', async () => {
		const h = harness();
		await h.service.start({
			customerId: CUSTOMER_ID,
			field: 'phone',
			rawValue: '+91 99000 00002',
			proof: { password: 'the-current-passphrase' },
			ip: IP,
		});

		expect(h.notified).toEqual([
			{
				channel: 'sms',
				destination: '+919900000001',
				templateKey: 'contact_change_requested',
				variables: { var: '0002' },
			},
			{
				channel: 'email',
				destination: 'old@example.test',
				templateKey: 'contact_change_requested',
				variables: { field: 'mobile number', masked_value: 'one ending 0002' },
			},
		]);
		expect(JSON.stringify(h.notified.map((sent) => sent.variables))).not.toMatch(/99000|00002/);
	});

	it('warns before the code goes out, not after the swap', async () => {
		const h = harness();
		await startEmail(h);
		// The warning is the one message that reaches the person being displaced; by the swap it
		// would be a receipt rather than a warning.
		expect(h.order).toEqual(['warned', 'code']);
		expect(h.row.email).toBe('old@example.test');
	});

	it('audits the change with both values and the long retention tier', async () => {
		const h = harness();
		await startEmail(h);
		await h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);

		expect(h.audits).toEqual([
			{
				action: 'customer.contact.email.change',
				before: 'old@example.test',
				after: 'new@example.test',
				retentionTier: 'financial_security',
			},
		]);
	});

	it('refuses a change to the value the account already has', async () => {
		const h = harness();

		await expect(startEmail(h, { rawValue: 'OLD@example.test' })).rejects.toThrow();
		expect(h.sent).toHaveLength(0);
	});

	it('cannot be confirmed twice from one proof', async () => {
		const h = harness();
		await startEmail(h);
		await h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);

		await expect(h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices)).rejects.toThrow();
	});

	it('refuses to confirm when nothing is in flight', async () => {
		await expect(harness().service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices)).rejects.toThrow();
	});

	it('reports nothing pending once the record has expired', async () => {
		const h = harness();
		await startEmail(h);
		h.pending = { ...(h.pending as PendingContactChange), expiresAt: new Date(Date.now() - 1000).toISOString() };

		expect(await h.service.pendingFor(CUSTOMER_ID)).toBeNull();
		await expect(h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices)).rejects.toThrow();
	});

	it('refuses a resend before the backoff has elapsed', async () => {
		const h = harness();
		await startEmail(h);

		await expect(h.service.resend(CUSTOMER_ID, IP)).rejects.toThrow();
		expect(h.sent).toHaveLength(1);
	});

	it('resends without asking for the password again', async () => {
		const h = harness();
		await startEmail(h);
		h.pending = { ...(h.pending as PendingContactChange), lastSentAt: new Date(0).toISOString() };
		const before = h.stepUpCalls;

		await h.service.resend(CUSTOMER_ID, IP);
		expect(h.sent).toHaveLength(2);
		expect(h.stepUpCalls).toBe(before);
	});

	it('counts a send against the new address, the account and the caller, before anything is written', async () => {
		const h = harness();
		await startEmail(h, { rawValue: ' New@Example.test ' });
		expect(h.reserved).toEqual([{ destination: 'new@example.test', accountId: CUSTOMER_ID, ip: IP }]);
		h.pending = { ...(h.pending as PendingContactChange), lastSentAt: new Date(0).toISOString() };
		await h.service.resend(CUSTOMER_ID, IP);
		// Sent again, it counts against the address it goes to, not only against the account.
		expect(h.reserved.at(-1)).toEqual({ destination: 'new@example.test', accountId: CUSTOMER_ID, ip: IP });

		const limited = harness({ limited: true });
		expect(await refusalCodeOf(startEmail(limited))).toBe('otp_send_limit_reached');
		expect(limited.pending).toBeNull();
		expect(limited.notified).toHaveLength(0);
		expect(limited.sent).toHaveLength(0);
	});

	it('says a change that ended while its code was asked for has ended', async () => {
		const h = harness();
		await startEmail(h);
		h.pending = { ...(h.pending as PendingContactChange), lastSentAt: new Date(0).toISOString() };
		const resent = h.service.resend(CUSTOMER_ID, IP);
		await h.service.cancel(CUSTOMER_ID);
		expect(await refusalCodeOf(resent)).toBe('contact_change_expired');
		expect(h.sent).toHaveLength(1);
		expect(h.givenBack).toBe(1);
	});

	it('stops sending once the budget is spent', async () => {
		const h = harness();
		await startEmail(h);
		h.pending = { ...(h.pending as PendingContactChange), sends: 5, lastSentAt: new Date(0).toISOString() };

		await expect(h.service.resend(CUSTOMER_ID, IP)).rejects.toThrow();
		expect(h.sent).toHaveLength(1);
	});
});

describe('a warning the server stopped before sending', () => {
	/** A change asked for on a server that stopped right after writing it down. */
	const left = async (over: Parameters<typeof startEmail>[1] = {}) => {
		const h = harness();
		vi.spyOn(h.notices, 'send').mockRejectedValueOnce(new Error('the server stopped'));
		await expect(startEmail(h, over)).rejects.toThrow('the server stopped');
		expect([h.notified, h.sent, h.waiting.rows.size]).toEqual([[], [], 1]);
		return h;
	};
	/** The time that server held it passes, and another copy looks. */
	const round = (h: Harness) => {
		h.waiting.rows.forEach((row) => (row.heldUntil = 0));
		return h.waiting.service.round(wholeRound);
	};

	it('is sent by another copy, and names no address while it waits', async () => {
		const h = await left();
		expect(JSON.stringify([...h.waiting.rows.values()])).not.toContain('example.test');
		expect(await round(h)).toBe('finished 1');
		expect(h.notified.map(({ destination, variables }) => [destination, variables['masked_value']])).toEqual([
			['old@example.test', 'ne•••@example.test'],
		]);
		expect(h.waiting.rows.size).toBe(0);
	});

	it('goes before the code when they press "send again" first', async () => {
		const h = await left();
		await h.service.resend(CUSTOMER_ID, IP);
		expect(h.order).toEqual(['warned', 'code']);
		expect(h.waiting.rows.size).toBe(0);
	});

	it('stays while another copy is sending it', async () => {
		const h = await left();
		h.answer = 'queued';
		expect(await round(h)).toBeUndefined();
		expect(h.waiting.rows.size).toBe(1);
	});

	it.each<[string, (h: Harness) => unknown]>([
		['cancelled', (h) => h.service.cancel(CUSTOMER_ID)],
		[
			'run out',
			(h) => (h.pending = { ...(h.pending as PendingContactChange), expiresAt: new Date(0).toISOString() }),
		],
		[
			'started again',
			(h) =>
				(h.pending = { ...(h.pending as PendingContactChange), absoluteExpiresAt: '2100-01-01T00:00:00.000Z' }),
		],
		['on an account that is closed', (h) => (h.row = customer({ status: 'deleted' }))],
		['on an account that is gone', (h) => (h.row = null as never)],
	])('is left out when the change is %s', async (_, meanwhile) => {
		const h = await left();
		await meanwhile(h);
		expect(await round(h)).toBe('finished 1');
		expect(h.notified).toEqual([]);
	});

	it('warns nobody on an account that held no such detail', async () => {
		const h = harness();
		h.row = customer({ email: null });
		await startEmail(h);
		expect([h.notified, h.waiting.rows.size, h.sent.length]).toEqual([[], 0, 1]);
	});

	/** The code went, the warning did not, and the customer confirmed the change. */
	const confirmed = async () => {
		const h = harness();
		vi.spyOn(h.notices, 'send').mockResolvedValueOnce(undefined);
		await startEmail(h);
		await h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);
		expect([h.row.email, h.notified]).toEqual(['new@example.test', []]);
		return h;
	};

	it('still goes when the change was confirmed meanwhile, to what the account held before, and once', async () => {
		const h = await confirmed();
		expect(await round(h)).toBe('finished 1');
		expect(h.notified.map(({ destination }) => destination)).toEqual(['old@example.test']);
		expect(h.waiting.rows.size).toBe(0);
	});

	it('is left out once the change was taken back', async () => {
		const h = await confirmed();
		h.row = customer();
		expect([await round(h), h.notified]).toEqual(['finished 1', []]);
	});

	describe('that MSG91 refuses', () => {
		const DAY = 24 * 60 * 60_000;
		const refused = async () => {
			const h = harness();
			h.answer = 'failed';
			await startEmail(h);
			// It never stops the change.
			expect([h.sent.length, h.waiting.rows.size]).toEqual([1, 1]);
			await h.service.confirm(CUSTOMER_ID, RIGHT_CODE, IP, noOtherDevices);
			for (let tries = 1; tries < 5; tries += 1) await round(h);
			return h;
		};
		beforeEach(() => void vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));

		it('is tried once a day after five tries, until somebody takes it', async () => {
			const h = await refused();
			const [row] = h.waiting.rows.values();
			expect(row).toMatchObject({ stops: 5, stuck: 'Nobody took the warning of a changed contact' });
			expect((row?.heldUntil ?? 0) - Date.now()).toBeGreaterThan(DAY - 60_000);
			expect(await h.waiting.service.round(wholeRound)).toBeUndefined();
			await round(h);
			expect([h.notified.length, h.waiting.rows.size]).toEqual([6, 1]);
			h.answer = 'sent';
			expect(await round(h)).toBe('finished 1');
			expect([h.notified.length, h.waiting.rows.size]).toEqual([7, 0]);
		});

		it('is on the Worklist for a change that was made, until it went or the change was taken back', async () => {
			const h = await refused();
			expect(await h.notices.worklistRows()).toEqual([
				{
					id: expect.stringMatching(/^customer_not_warned:contact_change:pcc_/) as string,
					kind: 'customer_not_warned',
					needs: 'check',
					area: 'access',
					params: { name: h.row.displayName ?? 'new@example.test', what: 'email', days: 14 },
					askedBy: null,
					since: '2027-01-02T06:00:00.000Z',
					open: { path: ['/customer/edit', CUSTOMER_ID], query: {} },
					answerable: false,
				},
			]);
			const now = h.row;
			for (const row of [customer(), customer({ status: 'deleted' }), null as never]) {
				h.row = row;
				expect(await h.notices.worklistRows()).toEqual([]);
			}
			h.row = now;
			h.answer = 'sent';
			await round(h);
			expect(await h.notices.worklistRows()).toEqual([]);
		});

		it('is not on it while the change is only asked for', async () => {
			const h = harness();
			h.answer = 'failed';
			await startEmail(h);
			for (let tries = 1; tries < 5; tries += 1) await round(h);
			expect([[...h.waiting.rows.values()][0]?.stops, await h.notices.worklistRows()]).toEqual([5, []]);
		});

		it('is tried for two weeks', async () => {
			const h = await refused();
			const [row] = h.waiting.rows.values();
			expect(Math.round(((row?.sendBy ?? 0) - Date.now()) / DAY)).toBe(14);
		});
	});

	it.each(['suppressed_use_disabled', 'sent'])('is done when it was %s', async (answer) => {
		const h = harness();
		h.answer = answer;
		await startEmail(h);
		expect(h.waiting.rows.size).toBe(0);
	});
});
