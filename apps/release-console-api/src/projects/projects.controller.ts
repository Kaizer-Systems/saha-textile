import {
	NotFoundException,
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	Inject,
	Param,
	Post,
	Put,
	Query,
	Req,
} from '@nestjs/common';
import {
	type AttentionCount,
	type AttentionItem,
	type AuditEntry,
	type CloudAccount,
	type DoCatalog,
	type ConsoleView,
	type DnsRecord,
	type Droplet,
	type EdgeZone,
	type KeyRef,
	type KeySource,
	newProjectSchema,
	type Project,
	type RepositoryFileFound,
	repositoryFileQuerySchema,
	type Branches,
	type DomainsView,
	type SecurityView,
	type ReleasesView,
	type RunningFreeze,
	branchesQuerySchema,
	repositorySchema,
	saveRepositorySchema,
	slotKeysSchema,
	linkKeySchema,
	settingCheckSchema,
	type VendorAnswer,
	type WorkflowRun,
} from '@saha-textile/release-console-contracts';
import { z } from 'zod';

import { AttentionService } from './attention.service.js';
import { ProjectsService } from './projects.service.js';
import { VendorReadsService } from './vendor-reads.service.js';
import { parseBody } from '../common/parse.js';
import { KeySourceService } from '../keys/key-source.js';
import { LockService } from '../lock/lock.service.js';
import { sessionOf } from '../lock/session.guard.js';
import { ServerSettings } from '../server-mode/server-env.js';
import { ConsoleStore } from '../store/console-store.js';

type Req = Parameters<typeof sessionOf>[0];

/** How many hours of messages an operations read covers: a whole number from 1 to 168, else 24. */
const opsHoursSchema = z.object({ hours: z.coerce.number().int().min(1).max(168).catch(24) }).catch({ hours: 24 });

@Controller('api')
export class ProjectsController {
	constructor(
		private readonly projects: ProjectsService,
		private readonly reads: VendorReadsService,
		private readonly attention: AttentionService,
		private readonly store: ConsoleStore,
		private readonly keyFile: KeySourceService,
		@Inject(LockService) private readonly lock: LockService,
		@Inject(ServerSettings) private readonly settings: ServerSettings,
	) {}

	/**
	 * Owner msg 66: on the console's server a project setting decides where a later confirmed change lands (which key,
	 * repository, environment or domain), so it takes the device check first and is audited once made. On the Mac
	 * nothing changes. Answers what records the change in the same step.
	 */
	private check(req: Req, body: unknown, what: string): (project: string) => void {
		if (this.settings.mode !== 'server') return () => undefined;
		const { pin } = parseBody(settingCheckSchema, body ?? {});
		this.lock.confirmSetting(sessionOf(req), pin, what);
		return (project) => this.store.audit(project, 'setting-changed', `${what} · on the console’s server`);
	}

	@Get('projects')
	view(): ConsoleView {
		return this.projects.view();
	}

	@Post('projects')
	add(@Req() req: Req, @Body() body: unknown): Project {
		const input = parseBody(newProjectSchema, body);
		const done = this.check(req, body, `add the project ${input.name}`);
		return this.store.step(() => {
			const project = this.projects.add(input);
			done(project.id);
			return project;
		});
	}

	@Delete('projects/:id')
	@HttpCode(200)
	remove(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): { ok: true } {
		const done = this.check(req, body, `remove the project ${id}`);
		this.store.step(() => {
			this.projects.remove(id);
			done(id);
		});
		this.attention.forget(id);
		return { ok: true };
	}

	@Post('projects/:id/keys')
	async storeKey(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): Promise<KeyRef> {
		const input = parseBody(linkKeySchema, body);
		const done = this.check(req, body, `link the key ${input.label} (${input.id})`);
		const ref = await this.projects.linkKey(id, input, () => done(id));
		this.attention.forget(id);
		return ref;
	}

	@Post('projects/:id/keys/:keyId/check')
	@HttpCode(200)
	async checkKey(@Param('id') id: string, @Param('keyId') keyId: string): Promise<KeyRef> {
		const ref = await this.projects.checkKeyNow(id, keyId);
		this.attention.forget(id);
		return ref;
	}

	@Delete('projects/:id/keys/:keyId')
	@HttpCode(200)
	removeKey(
		@Req() req: Req,
		@Param('id') id: string,
		@Param('keyId') keyId: string,
		@Body() body: unknown,
	): { ok: true } {
		const done = this.check(req, body, `unlink the key ${keyId}`);
		this.store.step(() => {
			this.projects.removeKey(id, keyId);
			done(id);
		});
		this.attention.forget(id);
		return { ok: true };
	}

	@Put('projects/:id/slots')
	slots(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): Project {
		const input = parseBody(slotKeysSchema, body);
		const done = this.check(req, body, `give ${input.repositoryId}’s ${input.slot} ${input.keyIds.join(', ')}`);
		const project = this.store.step(() => {
			done(id);
			return this.projects.setSlotKeys(id, input);
		});
		this.attention.forget(id);
		return project;
	}

	@Post('projects/:id/repositories')
	addRepository(@Req() req: Req, @Param('id') id: string, @Body() body: unknown): Project {
		const input = parseBody(repositorySchema, body);
		const done = this.check(req, body, `add the repository ${input.name}`);
		const project = this.store.step(() => {
			done(id);
			return this.projects.addRepository(id, input);
		});
		this.attention.forget(id);
		return project;
	}

	@Put('projects/:id/repositories/:repoId')
	updateRepository(
		@Req() req: Req,
		@Param('id') id: string,
		@Param('repoId') repoId: string,
		@Body() body: unknown,
	): Project {
		const { was, ...input } = parseBody(saveRepositorySchema, body);
		const done = this.check(req, body, `change the repository ${repoId} (its keys, environments and domains)`);
		const project = this.store.step(() => {
			done(id);
			return this.projects.updateRepository(id, repoId, input, was);
		});
		this.attention.forget(id);
		return project;
	}

	@Delete('projects/:id/repositories/:repoId')
	@HttpCode(200)
	removeRepository(
		@Req() req: Req,
		@Param('id') id: string,
		@Param('repoId') repoId: string,
		@Body() body: unknown,
	): Project {
		const done = this.check(req, body, `remove the repository ${repoId}`);
		const project = this.store.step(() => {
			done(id);
			return this.projects.removeRepository(id, repoId);
		});
		this.attention.forget(id);
		return project;
	}

	@Get('repository-branches')
	repositoryBranches(@Query() query: unknown): Promise<Branches> {
		return this.reads.branches(parseBody(branchesQuerySchema, query));
	}

	@Post('repository-file')
	@HttpCode(200)
	repositoryFile(@Body() body: unknown): Promise<VendorAnswer<RepositoryFileFound>> {
		return this.reads.repositoryFile(parseBody(repositoryFileQuerySchema, body));
	}

	@Get('key-source')
	keySource(): KeySource {
		return this.keyFile.describe();
	}

	@Get('attention')
	counts(): Promise<AttentionCount[]> {
		return this.attention.counts();
	}

	@Get('projects/:id/attention')
	projectAttention(@Param('id') id: string): Promise<AttentionItem[]> {
		return this.attention.forProject(id);
	}

	@Get('audit')
	audit(@Query('project') project?: string): AuditEntry[] {
		if (project) this.projects.project(project);
		return this.store.auditEntries(project ?? null).slice(0, 500);
	}

	/** The freezes that are on for one environment: Live deploy says them before it starts anything. */
	@Get('projects/:p/repos/:r/freezes/:env')
	freezes(@Param('p') p: string, @Param('r') r: string, @Param('env') env: string): RunningFreeze[] {
		const environment = this.projects.repository(p, r).repo.environments.find((e) => e.name === env);
		if (!environment) throw new NotFoundException(`No environment ${env}.`);
		return this.projects.freezesNow(p, environment);
	}

	@Get('projects/:p/repos/:r/github/runs')
	runs(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<WorkflowRun[]>> {
		return this.reads.runs(p, r);
	}

	@Get('projects/:p/repos/:r/cloud/:slot/droplets')
	droplets(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('slot') slot: string,
	): Promise<VendorAnswer<Droplet[]>> {
		return this.reads.droplets(p, r, slot);
	}

	@Get('projects/:p/repos/:r/cloud/:slot/account')
	cloudAccount(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('slot') slot: string,
	): Promise<VendorAnswer<CloudAccount>> {
		return this.reads.cloudAccount(p, r, slot);
	}

	@Get('projects/:p/repos/:r/cloud/:slot/catalog')
	doCatalog(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('slot') slot: string,
	): Promise<VendorAnswer<DoCatalog>> {
		return this.reads.doCatalog(p, r, slot);
	}

	@Get('projects/:p/repos/:r/releases')
	releases(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<ReleasesView>> {
		return this.reads.releases(p, r);
	}

	@Get('projects/:p/repos/:r/security')
	security(@Param('p') p: string, @Param('r') r: string): Promise<VendorAnswer<SecurityView>> {
		return this.reads.security(p, r);
	}

	/** One environment's shop operations (Jobs and queues, Messages) from its API's `/ops`. */
	@Get('projects/:p/repos/:r/ops/:env/:kind')
	ops(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('env') env: string,
		@Param('kind') kind: string,
		@Query() q?: unknown,
	): Promise<VendorAnswer<unknown>> {
		if (kind !== 'jobs' && kind !== 'messages') throw new NotFoundException();
		return this.reads.ops(p, r, env, kind, opsHoursSchema.parse(q).hours);
	}

	@Get('projects/:p/repos/:r/edge/:slot/certificates')
	certificates(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('slot') slot: string,
	): Promise<VendorAnswer<DomainsView>> {
		return this.reads.domains(p, r, slot);
	}

	@Get('projects/:p/repos/:r/edge/:slot/zones')
	zones(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('slot') slot: string,
	): Promise<VendorAnswer<EdgeZone[]>> {
		return this.reads.zones(p, r, slot);
	}

	@Get('projects/:p/repos/:r/edge/:slot/zones/:zone/dns')
	dns(
		@Param('p') p: string,
		@Param('r') r: string,
		@Param('slot') slot: string,
		@Param('zone') zone: string,
	): Promise<VendorAnswer<DnsRecord[]>> {
		return this.reads.records(p, r, slot, zone);
	}
}
