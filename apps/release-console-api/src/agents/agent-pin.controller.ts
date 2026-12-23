import {
	BadRequestException,
	Body,
	ConflictException,
	Controller,
	Get,
	HttpCode,
	HttpException,
	Inject,
	Param,
	Post,
	Req,
} from '@nestjs/common';
import {
	type PinOffer,
	type PinOfferMade,
	type ServerLink,
	enrolAgentSchema,
	pinOfferAnswerSchema,
	pinOfferMadeSchema,
	pinOfferNewSchema,
	pinOfferStateSchema,
} from '@saha-textile/release-console-contracts';

import { agentKeyPlace } from './key-place.js';
import { PinOffers, keyFingerprint } from './pin-offers.js';
import { parseBody } from '../common/parse.js';
import { DevicesStore } from '../devices/devices-store.js';
import { LockService } from '../lock/lock.service.js';
import { ReaderMay, sessionOf } from '../lock/session.guard.js';
import { ProjectsService } from '../projects/projects.service.js';
import { RunnerClient } from '../runner/runner-client.js';
import { FleetRemote } from '../server-mode/fleet-remote.js';
import { ServerSettings } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

type Req = Parameters<typeof sessionOf>[0];

/**
 * Linking a server's agent while the Mac reads Fleet from the console on its server (round 7 December brief, Q10 A).
 * On the Mac, Link a server makes the key pair and saves its private half in Infisical /servers/<server> through the
 * Mac helper (the owner's login), then offers only the public half to the server console. There, "Pin this agent's
 * key" shows its fingerprint and pins it after the device check. The private key never leaves the Mac and Infisical,
 * and the link carries the offer's id in its fragment only.
 */
@Controller('api/agents')
export class AgentPinController {
	constructor(
		@Inject(PinOffers) private readonly offers: PinOffers,
		@Inject(LockService) private readonly lock: LockService,
		@Inject(ConsoleStore) private readonly store: ConsoleStore,
		@Inject(RunnerClient) private readonly runner: RunnerClient,
		@Inject(ProjectsService) private readonly projects: ProjectsService,
		@Inject(FleetRemote) private readonly remote: FleetRemote,
		@Inject(DevicesStore) private readonly devices: DevicesStore,
		@Inject(ServerSettings) private readonly settings: ServerSettings,
	) {}

	/** On the console that holds the fleet: the Mac offers a key's public half (with its Fleet service token). */
	@ReaderMay()
	@Post('pin-offers')
	offer(@Body() body: unknown): PinOfferMade {
		if (this.remote.enabled())
			throw new HttpException(
				'This computer reads Fleet from the console on its server: offer the key there.',
				409,
			);
		return this.offers.make(parseBody(pinOfferNewSchema, body));
	}

	@Get('pin-offers/:id')
	view(@Param('id') id: string): PinOffer {
		return this.offers.view(id);
	}

	/** Where an offer stands; on the Mac that reads Fleet from the server, the server console's answer. */
	@ReaderMay()
	@Get('pin-offers/:id/state')
	async state(@Param('id') id: string): Promise<{ state: PinOffer['state'] | 'gone' }> {
		if (this.remote.enabled()) return pinOfferStateSchema.parse(await this.remote.offerState(id));
		return { state: this.offers.state(id) };
	}

	/** Pin the key: its fingerprint was shown; the device check confirms (Face ID, the PIN instead). */
	@Post('pin-offers/:id/pin')
	@HttpCode(200)
	pin(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): PinOffer {
		const { pin, projectId, repositoryId } = parseBody(pinOfferAnswerSchema, body);
		// A gone or used link is refused before the device check, so no try is counted for it.
		const offer = this.offers.view(id);
		// Pinned only from the page of the repository it was offered for (review R5 F4).
		if (offer.projectId !== projectId || offer.repositoryId !== repositoryId)
			throw new ConflictException(
				`This key was offered for ${offer.projectId}/${offer.repositoryId}: open its link from that repository.`,
			);
		this.lock.confirm(sessionOf(req), pin, `pin ${offer.server}'s agent key`);
		return this.offers.pin(id);
	}

	@Post('pin-offers/:id/refuse')
	@HttpCode(200)
	refuse(@Param('id') id: string): { refused: true } {
		this.offers.refuse(id);
		return { refused: true };
	}

	/**
	 * On the Mac that reads Fleet from the server: Link a server (Q10-A1). The key is made and saved here, its public
	 * half is offered there, and the answer is the server console's link to pin it, the offer's id in its fragment.
	 */
	@Post('link-for-server')
	async linkForServer(@Req() req: Req, @Body() body: unknown): Promise<ServerLink> {
		const { environment, server, pin, projectId, repositoryId } = parseBody(enrolAgentSchema, body);
		const fleet = this.settings.fleet;
		if (!this.remote.enabled() || fleet === null)
			throw new HttpException('Fleet is read on this computer: link the server here.', 409);
		if (!projectId || !repositoryId)
			throw new BadRequestException('Name the project and repository whose environment this is.');
		const place = agentKeyPlace(this.projects.repository(projectId, repositoryId).repo, environment);
		const session = sessionOf(req);
		this.lock.confirm(session, pin, 'link a server agent');
		const made = await this.runner.call<{ publicKey: string; folder: string }>(
			'POST',
			'/agent-key',
			{ place, server },
			190_000,
		);
		const savedIn = `${made.folder}/AGENT_KEY`;
		const device = this.lock.deviceOf(session);
		const madeOn = (device && this.devices.get(device)?.name) || 'the Mac';
		const host = new URL(fleet.url).host;
		// The Mac reads the key's fingerprint itself, and checks the server console's answer against it (R5 F4).
		const fingerprint = keyFingerprint(made.publicKey);
		let offer: PinOfferMade;
		try {
			offer = pinOfferMadeSchema.parse(
				await this.remote.offerPin({
					projectId,
					repositoryId,
					environment,
					server,
					publicKey: made.publicKey,
					madeOn,
					savedIn,
				}),
			);
		} catch (err) {
			this.store.audit(
				projectId,
				'agent-key-made',
				`${environment}/${server} · saved in ${savedIn} · not offered`,
			);
			throw new HttpException(
				`The key is saved in Infisical ${savedIn}, but ${host} did not take its public half (${(err as Error).message}). Link the server again.`,
				502,
			);
		}
		if (offer.fingerprint !== fingerprint) {
			this.store.audit(
				projectId,
				'agent-key-made',
				`${environment}/${server} · saved in ${savedIn} · ${host} answered another fingerprint`,
			);
			throw new HttpException(
				`${host} answered the fingerprint ${offer.fingerprint}, but the key made here is ${fingerprint}. Do not pin it: refuse it there and link the server again.`,
				502,
			);
		}
		this.store.audit(
			projectId,
			'agent-key-made',
			`${environment}/${server} · saved in Infisical ${savedIn} · offered to ${host} for pinning`,
		);
		return {
			environment,
			server,
			savedIn,
			fingerprint,
			offer: offer.id,
			url: `${fleet.url}/p/${encodeURIComponent(projectId)}/r/${encodeURIComponent(repositoryId)}/agents#pin=${offer.id}`,
			host,
		};
	}
}
