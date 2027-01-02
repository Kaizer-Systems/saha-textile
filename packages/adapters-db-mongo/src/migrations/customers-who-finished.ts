import type { AnyBulkWriteOperation } from 'mongoose';

import { AuthIdentityModel, PasswordCredentialModel } from '../models/credential.model';
import { CustomerModel, type CustomerDoc } from '../models/customer.model';
import { TermsAcceptanceModel } from '../models/marketing-consent.model';

const AT_ONCE = 500;

type Waiting = Pick<CustomerDoc, '_id' | 'status' | 'statusBeforeDelete' | 'lastLoginAt' | 'createdAt'>;
type Proof = 'terms' | 'password' | 'provider' | 'signIn' | 'active';

const SAID: Record<Proof, string> = {
	terms: 'accepted the terms',
	password: 'set a password',
	provider: 'came with Google or Facebook',
	signIn: 'signed in',
	active: 'active, with no other proof',
};

/**
 * Migration 0160 (2 Jan 2027). Staff can make an account active only after its customer finished signing up themselves, and
 * the account keeps that moment (`activatedAt`), written in the step of the registration or the activation. This step writes
 * it for the accounts from before, from the first of these that there is: their answer to the terms, the password they set
 * (staff can't set one), the Google or Facebook account they came with, a sign-in. One that is active, or was when it went
 * to the Trash, with none of them counts as finished on the day it was made, so nobody who can sign in today is locked out.
 *
 * Who is left never finished: they get a new link before staff can make the account active.
 *
 * Safe to run twice, by two runners at once, and beside a registration or an activation: an account is written only while
 * it has no moment, and nothing else of it changes, not even the day it was saved. One that the older version registers
 * after this step is active without the moment, which counts as finished (`finishedSigningUp`), and takes it along when
 * staff change it.
 */
export async function markCustomersWhoFinished(): Promise<string> {
	const without = CustomerModel.find({ activatedAt: null }, WHAT_IT_READS)
		.sort({ _id: 1 })
		.lean<Waiting[]>()
		.cursor();
	const found: Record<Proof, number> = { terms: 0, password: 0, provider: 0, signIn: 0, active: 0 };
	let never = 0;
	const write = async (customers: readonly Waiting[]): Promise<void> => {
		const proved = await proofsOf(customers);
		never += customers.length - proved.length;
		const writes: AnyBulkWriteOperation<CustomerDoc>[] = proved.map(({ id, at }) => ({
			updateOne: {
				filter: { _id: id, activatedAt: null },
				update: { $set: { activatedAt: at } },
				timestamps: false,
			},
		}));
		if (writes.length) await CustomerModel.bulkWrite(writes, { ordered: false });
		for (const { proof } of proved) found[proof] += 1;
	};

	let batch: Waiting[] = [];
	for await (const customer of without as AsyncIterable<Waiting>) {
		batch.push(customer);
		if (batch.length < AT_ONCE) continue;
		await write(batch);
		batch = [];
	}
	await write(batch);

	const kinds = (Object.keys(SAID) as Proof[]).filter((kind) => found[kind]);
	const finished = kinds.reduce((sum, kind) => sum + found[kind], 0);
	const how = kinds.length ? ` (${kinds.map((kind) => `${SAID[kind]}: ${found[kind]}`).join(', ')})` : '';
	return `Customers whose sign-up is marked as finished now: ${finished}${how}. Never finished: ${never}`;
}

const WHAT_IT_READS = { status: 1, statusBeforeDelete: 1, lastLoginAt: 1, createdAt: 1 } as const;

/** What proves that each of these finished, and when. Who is not named here never did. */
async function proofsOf(customers: readonly Waiting[]): Promise<{ id: string; at: Date; proof: Proof }[]> {
	const ids = customers.map(({ _id }) => _id);
	const ofCustomers = { subjectType: 'customer', subjectId: { $in: ids } };
	const terms = await TermsAcceptanceModel.find({ customerId: { $in: ids } }, { customerId: 1, at: 1 }).lean();
	const passwords = await PasswordCredentialModel.find(ofCustomers, { subjectId: 1, createdAt: 1 }).lean();
	const providers = await AuthIdentityModel.find(
		{ ...ofCustomers, provider: { $in: ['google', 'facebook'] } },
		{ subjectId: 1, linkedAt: 1 },
	).lean();

	const answered = firstOf(terms.map(({ customerId, at }) => [customerId, new Date(at)]));
	const password = firstOf(passwords.map(({ subjectId, createdAt }) => [subjectId, createdAt]));
	const provider = firstOf(providers.map(({ subjectId, linkedAt }) => [subjectId, linkedAt]));

	return customers.flatMap((customer) => {
		const { _id: id, status, statusBeforeDelete, lastLoginAt, createdAt } = customer;
		const active = (status === 'deleted' ? statusBeforeDelete : status) === 'active';
		const proofs: [Proof, Date | null | undefined][] = [
			['terms', answered.get(id)],
			['password', password.get(id)],
			['provider', provider.get(id)],
			['signIn', lastLoginAt],
			['active', active ? (createdAt ?? new Date()) : null],
		];
		const first = proofs.find(([, at]) => at);
		return first ? [{ id, proof: first[0], at: first[1] as Date }] : [];
	});
}

/** The first day of each customer's. */
function firstOf(rows: readonly (readonly [string, Date | undefined])[]): Map<string, Date> {
	const first = new Map<string, Date>();
	for (const [id, at] of rows) {
		const earlier = first.get(id);
		if (at && (!earlier || at < earlier)) first.set(id, at);
	}
	return first;
}
