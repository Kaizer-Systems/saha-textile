import { createHash, randomBytes } from 'node:crypto';

import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PinOffer, PinOfferMade, PinOfferNew, PinOfferStateName } from '@saha-textile/release-console-contracts';

import { AgentRegistry } from './agent-registry.js';
import { ProjectsService } from '../projects/projects.service.js';
import { ConsoleStore } from '../store/console-store.js';

/** An offer waits 15 minutes for the owner's device check, then is gone. */
export const OFFER_MINUTES = 15;
/** At most this many offers wait at once: a new one ends the oldest, so a flood never blocks linking (R5 F4). */
export const OFFERS_WAITING = 20;

interface Offer {
	id: string;
	request: PinOfferNew;
	fingerprint: string;
	madeAt: number;
	state: Exclude<PinOfferStateName, 'gone'>;
}

const u32 = (n: number) => {
	const b = Buffer.alloc(4);
	b.writeUInt32BE(n);
	return b;
};

/**
 * An Ed25519 public key's fingerprint as OpenSSH prints it (`SHA256:` and the unpadded base64 of the SHA-256 of its
 * `ssh-ed25519` blob), so the Mac and the console's server show the same words for the same key.
 */
export function keyFingerprint(spkiBase64: string): string {
	const raw = Buffer.from(spkiBase64, 'base64').subarray(-32);
	const blob = Buffer.concat([u32(11), Buffer.from('ssh-ed25519'), u32(32), raw]);
	return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
}

/**
 * Agent keys offered for pinning (round 7 December brief, Q10 A). The Mac makes a server's key pair, saves its private
 * half in Infisical and offers only the public half here; the owner pins it on this console with the device check (or
 * refuses it). An offer is used once and kept in memory only: a restart forgets it and the Mac links again.
 */
@Injectable()
export class PinOffers {
	private readonly offers = new Map<string, Offer>();

	constructor(
		@Inject(AgentRegistry) private readonly agents: AgentRegistry,
		@Inject(ConsoleStore) private readonly store: ConsoleStore,
		@Inject(ProjectsService) private readonly projects: Pick<ProjectsService, 'repository'>,
	) {}

	make(request: PinOfferNew, now = Date.now()): PinOfferMade {
		this.prune(now);
		// Bound to a repository this console has, and to one of its environments (or the console's own tools).
		const { repo } = this.projects.repository(request.projectId, request.repositoryId);
		if (request.environment !== 'tools' && !repo.environments.some((e) => e.name === request.environment))
			throw new BadRequestException(`${repo.name} has no environment ${request.environment}.`);
		const waiting = [...this.offers.values()].filter((o) => o.state === 'waiting');
		// Map order is the order they were made: the oldest waiting offer ends first.
		const ended = waiting.slice(0, Math.max(0, waiting.length - OFFERS_WAITING + 1));
		const id = randomBytes(24).toString('hex');
		const offer: Offer = {
			id,
			request,
			fingerprint: keyFingerprint(request.publicKey),
			madeAt: now,
			state: 'waiting',
		};
		this.store.step(() => {
			for (const old of ended)
				this.store.audit(
					null,
					'agent-key-offer-ended',
					`${old.request.environment}/${old.request.server} · ${old.fingerprint} · ended by a newer offer`,
				);
			this.store.audit(
				null,
				'agent-key-offered',
				`${request.environment}/${request.server} · ${offer.fingerprint} · made on ${request.madeOn}`,
			);
		});
		for (const old of ended) this.offers.delete(old.id);
		this.offers.set(id, offer);
		return { id, fingerprint: offer.fingerprint, expiresAt: this.expiry(offer) };
	}

	/** What Pin this agent's key shows: the fingerprint, never the key. */
	view(id: string, now = Date.now()): PinOffer {
		return this.shown(this.waiting(id, now));
	}

	private shown(o: Offer): PinOffer {
		return {
			id: o.id,
			projectId: o.request.projectId,
			repositoryId: o.request.repositoryId,
			environment: o.request.environment,
			server: o.request.server,
			fingerprint: o.fingerprint,
			madeOn: o.request.madeOn,
			madeAt: new Date(o.madeAt).toISOString(),
			savedIn: o.request.savedIn,
			state: o.state,
			expiresAt: this.expiry(o),
			replaces: o.state === 'waiting' ? this.agents.enrolled(o.request.environment, o.request.server) : null,
		};
	}

	/** Where an offer stands, for the Mac's dialog. */
	state(id: string, now = Date.now()): PinOfferStateName {
		this.prune(now);
		return this.offers.get(id)?.state ?? 'gone';
	}

	/** Pins the offered public half (the caller checked the device first); the agent's old key stops working. */
	pin(id: string, now = Date.now()): PinOffer {
		const o = this.waiting(id, now);
		this.store.step(() => {
			this.agents.pin(o.request.environment, o.request.server, o.request.publicKey, now);
			this.store.audit(
				null,
				'agent-enrolled',
				`${o.request.environment}/${o.request.server} · ${o.fingerprint} · key made on ${o.request.madeOn}, saved in Infisical ${o.request.savedIn}`,
			);
		});
		o.state = 'pinned';
		return this.shown(o);
	}

	refuse(id: string, now = Date.now()): void {
		const o = this.waiting(id, now);
		this.store.audit(null, 'agent-key-refused', `${o.request.environment}/${o.request.server} · ${o.fingerprint}`);
		o.state = 'refused';
	}

	/** An offer still waiting for its device check; a pinned, refused or expired one is never used again. */
	private waiting(id: string, now: number): Offer {
		this.prune(now);
		const o = this.offers.get(id);
		if (!o)
			throw new NotFoundException('This link has expired or was never made. Link the server again on the Mac.');
		if (o.state !== 'waiting') throw new ConflictException(`This key was ${o.state} already.`);
		return o;
	}

	private expiry(o: Offer): string {
		return new Date(o.madeAt + OFFER_MINUTES * 60_000).toISOString();
	}

	/** A waiting offer ends after 15 minutes; a pinned or refused one is kept as long, for the Mac to read. */
	private prune(now: number): void {
		for (const [id, o] of this.offers)
			if (now > o.madeAt + OFFER_MINUTES * 60_000 * (o.state === 'waiting' ? 1 : 2)) this.offers.delete(id);
	}
}
