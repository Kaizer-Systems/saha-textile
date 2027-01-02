import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';

import {
	type AccountCode,
	type AccountCodeView,
	type AccountDetails,
	type AccountInvite,
	type AccountRow,
	type AddAccount,
	type JoinCodeAnswer,
	type Me,
	type SaveProfile,
	type SignInView,
	IDLE_HEADER,
	accountCodeSchema,
	accountCodeViewSchema,
	accountInviteSchema,
	accountRowsSchema,
	joinCodeAnswerSchema,
	meSchema,
	signInViewSchema,
	type AddDevice,
	type CreationTicket,
	type JoinMade,
	type JoinPublic,
	type JoinStarted,
	type JoinView,
	type PhonePasskey,
	type QuietHoursChange,
	joinPublicSchema,
	joinStartedSchema,
	joinViewSchema,
	phonePasskeySchema,
	type Device,
	type DevicesView,
	type PasskeyAssertion,
	type PasskeyRegistration,
	type PasskeySignInAnswer,
	type PushMode,
	type PushSubscriptionJson,
	type RequestTicket,
	type SignInHint,
	creationTicketSchema,
	deviceSchema,
	devicesViewSchema,
	passkeyCheckAnswerSchema,
	passkeySignInAnswerSchema,
	type PushInbox,
	pushTestAnswerSchema,
	pushInboxSchema,
	requestTicketSchema,
	signInHintSchema,
	type AlertsView,
	alertsViewSchema,
	type Alert,
	alertSchema,
	type RequestsView,
	requestsViewSchema,
	type SaveSecrets,
	type SaveSecretsResult,
	saveSecretsResultSchema,
	type SecretsPlaces,
	type ReviewServerDeploy,
	type RunningFreeze,
	runningFreezesSchema,
	type ServerDeployView,
	serverDeployAnswerSchema,
	type ServerRestartView,
	serverRestartViewSchema,
	type ServerRestartStarted,
	serverRestartStartedSchema,
	type ReviewServerRestart,
	type LayoutDone,
	type LayoutFile,
	type LayoutMove,
	type LayoutPlanAnswer,
	type LayoutView,
	layoutDoneSchema,
	layoutPlanAnswerSchema,
	layoutViewSchema,
	type SecretsView,
	secretsPlacesSchema,
	secretsViewSchema,
	type AttentionCount,
	type DockerSnapshot,
	type HelperStatus,
	type Job,
	type GithubStatus,
	githubStatusSchema,
	type GithubCheck,
	githubCheckSchema,
	type GithubTokenLoginResult,
	githubTokenLoginResultSchema,
	type LocalAction,
	type Logs,
	type MacSnapshot,
	type PipelineStage,
	type Series,
	type AgentsView,
	type ConsoleMode,
	type EnrolAgent,
	type EnrolledAgent,
	type ShopHealth,
	type AttentionItem,
	type AuditEntry,
	type CloudAccount,
	type DoCatalog,
	type DropletJob,
	type StartDropletCreate,
	type StartDropletDestroy,
	type StartServerFix,
	type Reachable,
	reachableSchema,
	type ServerState,
	serverStateSchema,
	type ServerLogs,
	serverLogsSchema,
	type DbReport,
	dbReportSchema,
	type TracesList,
	tracesListSchema,
	traceOfRequestSchema,
	type TraceOfRequest,
	type TraceView,
	type TracingView,
	traceViewSchema,
	tracingViewSchema,
	type DeployToken,
	deployTokensSchema,
	type ConsoleView,
	type DnsRecord,
	type Droplet,
	type DropletFigure,
	dropletFiguresAnswerSchema,
	type EdgeHours,
	edgeHoursAnswerSchema,
	type NetworkMap,
	networkMapAnswerSchema,
	type PipelinesView,
	pipelinesViewAnswerSchema,
	type BillingView,
	billingAnswerSchema,
	type PoliciesView,
	policiesAnswerSchema,
	type SecurityEvents,
	securityEventsAnswerSchema,
	type SpacesUsage,
	spacesUsageAnswerSchema,
	type EdgeZone,
	type KeyRef,
	type LockStatus,
	type NewProject,
	type Project,
	type PullCommitPage,
	type PullCommits,
	type PullDiff,
	type PullFiles,
	type PullBasePreview,
	type ConsoleApiHealth,
	type RepoInfo,
	type CodeTree,
	type CodeDoc,
	type CodeRefs,
	type CodePaths,
	type CodeFile,
	type CodeBlame,
	type CodeHistory,
	type CodeBranches,
	type BranchRules,
	type CodeTags,
	type CodeReleases,
	type ReleaseNotes,
	type CodeSearch,
	type CodeActivity,
	type CodeCompare,
	type CodeDone,
	type CodeHtml,
	type CodePackages,
	type PullLog,
	type PullPage,
	type PullRow,
	type Readiness,
	type Repository,
	type RepositoryFileFound,
	type RepositoryFileQuery,
	type ServicesSnapshot,
	type SetSshEmails,
	type SlotKeys,
	type KeySource,
	type LinkKey,
	type SignInMethod,
	type Unlock,
	type UnlockAnswer,
	type VendorAnswer,
	type WorkflowRun,
	attentionCountsSchema,
	dockerSnapshotSchema,
	type ContainerLinks,
	containerLinksSchema,
	type ContainerView,
	containerViewSchema,
	type Cores,
	coresSchema,
	type DockerDisk,
	dockerDiskSchema,
	helperStatusSchema,
	jobSchema,
	jobsSchema,
	logsSchema,
	macSnapshotSchema,
	seriesListSchema,
	agentsViewSchema,
	consoleModeSchema,
	CLOUD_CONFIRM_HEADER,
	type PinOffer,
	type PinOfferStateName,
	type ServerLink,
	pinOfferSchema,
	pinOfferStateSchema,
	serverLinkSchema,
	type CloudChangePreview,
	type CloudRequest,
	cloudChangePreviewSchema,
	type ConsoleMoveAddress,
	type ConsoleMoveStatus,
	type MoveCopy,
	type MoveCopyFacts,
	type MoveInDone,
	type MoveInStarted,
	consoleMoveAddressSchema,
	consoleMoveBriefSchema,
	consoleMoveStatusSchema,
	moveCopyFactsSchema,
	moveCopySchema,
	moveInDoneSchema,
	moveInStartedSchema,
	enrolledAgentSchema,
	shopHealthSchema,
	attentionItemsSchema,
	auditEntriesSchema,
	cloudAccountAnswerSchema,
	doCatalogAnswerSchema,
	dropletJobSchema,
	dropletJobsSchema,
	productJobSchema,
	productJobsSchema,
	productTabAnswerSchema,
	type ProductJob,
	type ProductTab,
	type ProductWrite,
	sshListAnswerSchema,
	envTagsSchema,
	type EnvTags,
	type SetEnvTag,
	consoleViewSchema,
	dnsRecordsAnswerSchema,
	dropletsAnswerSchema,
	edgeZonesAnswerSchema,
	keyRefSchema,
	keySourceSchema,
	lockStatusSchema,
	okAnswerSchema,
	projectSchema,
	pullCommitPageAnswerSchema,
	pullCommitsAnswerSchema,
	pullDiffAnswerSchema,
	pullFilesAnswerSchema,
	pullLogAnswerSchema,
	pullBasePreviewAnswerSchema,
	consoleApiHealthSchema,
	repoInfoAnswerSchema,
	codeTreeAnswerSchema,
	codeDocAnswerSchema,
	codeRefsAnswerSchema,
	codePathsAnswerSchema,
	codeFileAnswerSchema,
	codeBlameAnswerSchema,
	codeHistoryAnswerSchema,
	codeBranchesAnswerSchema,
	branchRulesAnswerSchema,
	codeTagsAnswerSchema,
	codeReleasesAnswerSchema,
	releaseNotesAnswerSchema,
	codeSearchAnswerSchema,
	codeActivityAnswerSchema,
	codeCompareAnswerSchema,
	codeDoneSchema,
	codeHtmlAnswerSchema,
	codePackagesAnswerSchema,
	pullPageAnswerSchema,
	pullRowsAnswerSchema,
	readinessSchema,
	repositoryFileAnswerSchema,
	branchesSchema,
	domainsAnswerSchema,
	securityAnswerSchema,
	releasesAnswerSchema,
	type ReleasesView,
	type SecurityView,
	type DomainsView,
	type Branches,
	servicesSnapshotSchema,
	unlockAnswerSchema,
	workflowRunsAnswerSchema,
	type NotFoundView,
	notFoundViewSchema,
	type SitemapCheck,
	type ClientBuildsView,
	clientBuildsViewSchema,
	type OpsJobsView,
	opsJobsAnswerSchema,
	type OpsMessagesView,
	opsMessagesAnswerSchema,
	type RotateRequest,
	type RotationView,
	rotationViewSchema,
	type CoverageFileAnswer,
	type CoverageRuns,
	type CoverageSource,
	type CoverageTreeAnswer,
	coverageFileAnswerSchema,
	coverageRunsSchema,
	coverageTreeAnswerSchema,
	vendorAnswer,
	type BalancingView,
	type ScalingActivityView,
	type ScalingView,
	balancingViewSchema,
	scalingActivityViewSchema,
	scalingViewSchema,
} from '@saha-textile/release-console-contracts';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { z } from 'zod';

import { CloudTokens } from './cloud-tokens';
import { Presence } from './presence';
import { SecretDrafts } from './secret-drafts';
import { ConsoleSession } from './session';

const productScreensSchema = z.record(
	z.string(),
	z.object({
		tabs: z.array(z.string()),
		forms: z.array(z.string()),
		vendor: z.enum(['digitalocean', 'cloudflare', 'github', 'local', 'shop']),
		/** The screen reads the environment the console's switch is on. */
		byEnvironment: z.boolean().default(false),
		/** Its open tab reads again this often. */
		refreshMs: z.number().nullable().default(null),
	}),
);

/**
 * Where the console's API answers. In its Docker image one process serves the page and the API, so
 * it is the page's own address. While developing (`pnpm console`), the API runs beside Vite on the
 * page's port plus 10 (4400 → 4410), on 127.0.0.1. Every answer is checked against the shared contracts.
 */
export function consoleApiBase(dev: boolean, location: { port: string; origin: string } | undefined): string {
	return dev ? `http://127.0.0.1:${Number(location?.port || 4400) + 10}` : (location?.origin ?? '');
}
export const CONSOLE_API = consoleApiBase(import.meta.env.DEV, globalThis.location);

/** An answer the API refused, with its reason. */
/** Which run to read: a CI run's id or this Mac's, and the change whose lines to mark ('commit' or a branch). */
export interface CoverageQuery {
	source: CoverageSource;
	run: string;
	base?: string | null;
}
const coverageTreeAnswer = vendorAnswer(coverageTreeAnswerSchema);
const layoutViewAnswerSchema = vendorAnswer(layoutViewSchema);
const balancingAnswerSchema = vendorAnswer(balancingViewSchema);
const scalingAnswerSchema = vendorAnswer(scalingViewSchema);
/** The changes Run › Load balancing and the Copies panel start as GitHub workflows, by their API path's last part. */
export type ServerChange = 'balancing/traffic' | 'balancing/rotation' | 'scaling/scale';
const coverageFileAnswer = vendorAnswer(coverageFileAnswerSchema);
const codeDoneAnswer = vendorAnswer(codeDoneSchema);
export function coverageQuery(q: CoverageQuery & { path?: string }): string {
	const p = new URLSearchParams({ source: q.source, run: q.run });
	if (q.base) p.set('base', q.base);
	if (q.path) p.set('path', q.path);
	return p.toString();
}

export class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** The reason in a refusal's JSON body; null when the body is something else. */
function messageIn(text: string): string | null {
	try {
		const detail: unknown = JSON.parse(text);
		const message = detail && typeof detail === 'object' ? (detail as Record<string, unknown>)['message'] : null;
		return typeof message === 'string' ? message : null;
	} catch {
		return null;
	}
}

/**
 * Whether an answer means the console itself did not answer: the request never reached it (the network, a timeout), or
 * the gateway in front of it (Cloudflare's tunnel) said so with a 502, 503, 504 or 52x/530 of its own.
 */
export function consoleSilent(answer: { status: number } | null): boolean {
	if (answer === null) return true;
	const s = answer.status;
	return s === 502 || s === 503 || s === 504 || (s >= 520 && s <= 530);
}

/**
 * What a call says that got no answer, instead of the browser's own words ("Failed to fetch"). A change may have gone
 * through all the same, so its page is looked at first; a read and a sign-in are simply tried again.
 */
export function unanswered(method: Method, path: string): string {
	return method === 'GET' || path.startsWith('/api/lock/')
		? 'The console API did not answer. Try again.'
		: 'The console API did not answer. See whether it went through before you try again.';
}

/** A project setting's device check on the console's server (owner msg 66); on the Mac there is none. */
export interface SettingCheck {
	pin?: string;
}
/** A removal's body: its device check when it has one, else no body at all (as on the Mac). */
const bodyOf = (check: SettingCheck): SettingCheck | undefined => (check.pin ? check : undefined);

@Injectable({ providedIn: 'root' })
export class ConsoleApi {
	private readonly session = inject(ConsoleSession);
	private readonly drafts = inject(SecretDrafts);
	private readonly router = inject(Router);
	private readonly queries = inject(QueryClient);
	/** Cloud changes' confirm tokens on the console's server (round 7 Dec, part A). */
	private readonly cloudTokens = inject(CloudTokens);
	private readonly presence = inject(Presence);

	/** Who asks, and how long nobody has touched the page: a page's own requests keep no session open. */
	private asker(token: string | null): Record<string, string> {
		return token ? { 'x-console-session': token, [IDLE_HEADER]: String(this.presence.idle()) } : {};
	}

	private async call<T>(
		method: Method,
		path: string,
		schema: z.ZodType<T>,
		body?: unknown,
		timeout = 20_000,
		token = this.session.token(),
	): Promise<T> {
		const headers = this.asker(token);
		if (body !== undefined) headers['content-type'] = 'application/json';
		const confirm = method === 'GET' ? undefined : this.cloudTokens.get(method, path);
		if (confirm) headers[CLOUD_CONFIRM_HEADER] = confirm;
		const silence = () => new ApiError(unanswered(method, path), 0);
		const res = await fetch(`${CONSOLE_API}${path}`, {
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(timeout),
		}).catch(() => {
			throw silence();
		});
		if (res.status === 401 && !path.startsWith('/api/lock/')) this.ended(token);
		if (!res.ok) throw await this.refusal(method, path, res);
		// A cloud change went through: its token is spent.
		if (confirm) this.cloudTokens.drop(method, path);
		// An answer cut off on its way, or a page that isn't the console's.
		const answer: unknown = await res.json().catch(() => {
			throw silence();
		});
		return schema.parse(answer);
	}

	/**
	 * Why a call was refused: the console's own words, or that it did not answer when the gateway in front says so. A
	 * file's route (`plain`) writes its reason as plain text.
	 */
	private async refusal(method: Method, path: string, res: Response, plain = false): Promise<ApiError> {
		const text = await res.text().catch(() => '');
		const own = messageIn(text);
		if (own !== null) return new ApiError(own, res.status);
		if (consoleSilent(res)) return new ApiError(unanswered(method, path), res.status);
		return new ApiError(plain && text ? text : `${path} answered ${res.status}`, res.status);
	}

	/* lock */
	lockStatus(): Promise<LockStatus> {
		return this.call('GET', '/api/lock/status', lockStatusSchema);
	}
	setupPin(pin: string): Promise<UnlockAnswer> {
		return this.call('POST', '/api/lock/setup', unlockAnswerSchema, { pin });
	}
	/** The sign-in's first step: whose email or login ID this is (404 when nobody's). */
	findAccount(id: string): Promise<SignInView> {
		return this.call('POST', '/api/lock/find', signInViewSchema, { id });
	}
	/** The same person again: their tries and their lock now. */
	signInView(account: string): Promise<SignInView> {
		return this.call('GET', `/api/lock/account/${account}`, signInViewSchema);
	}
	/** The console's first account gets its name, email and login ID, with a session that is not this tab's yet. */
	nameFirst(session: string, details: AccountDetails): Promise<unknown> {
		return this.call('POST', '/api/lock/name', okAnswerSchema, details, undefined, session);
	}
	/** Unlocks an account with its PIN or password. */
	unlock(given: Unlock): Promise<UnlockAnswer> {
		return this.call('POST', '/api/lock/unlock', unlockAnswerSchema, given);
	}
	setPassword(pin: string, password: string): Promise<unknown> {
		return this.call('POST', '/api/lock/password', okAnswerSchema, { pin, password });
	}
	removePassword(pin: string): Promise<unknown> {
		return this.call('POST', '/api/lock/password/remove', okAnswerSchema, { pin });
	}
	setPreferred(pin: string, method: SignInMethod): Promise<unknown> {
		return this.call('POST', '/api/lock/preferred', okAnswerSchema, { pin, method });
	}
	/** Locks the console: ends the session on the API, forgets it, whose it was and every cached answer here. */
	async lockNow(): Promise<void> {
		await this.call('POST', '/api/lock/lock', okAnswerSchema, {}).catch(() => undefined);
		this.session.leave();
		this.forget();
	}
	/**
	 * The session is over (15 idle minutes, a restart): whose it was stays, so their picture and PIN come next. Every
	 * open page asks at once, so only the first refusal counts: a later one must not end the session opened since.
	 */
	private ended(token: string | null): void {
		if (token === this.session.token()) this.forget();
	}
	private forget(): void {
		this.session.keep(this.router.url);
		this.session.clear();
		this.drafts.clear();
		this.queries.clear();
		void this.router.navigate(['/lock']);
	}
	changePin(current: string, next: string): Promise<unknown> {
		return this.call('POST', '/api/lock/pin', okAnswerSchema, { current, next });
	}

	/* accounts: Console settings › Accounts, each person's Profile, and the page a joining code opens */
	accounts(): Promise<AccountRow[]> {
		return this.call('GET', '/api/accounts', accountRowsSchema);
	}
	addAccount(given: AddAccount): Promise<AccountCode> {
		return this.call('POST', '/api/accounts', accountCodeSchema, given);
	}
	resetAccount(id: string, pin: string): Promise<AccountCode> {
		return this.call('POST', `/api/accounts/${id}/reset`, accountCodeSchema, { pin });
	}
	removeAccount(id: string, pin: string): Promise<unknown> {
		return this.call('POST', `/api/accounts/${id}/remove`, okAnswerSchema, { pin });
	}
	accountCode(id: string): Promise<AccountCodeView> {
		return this.call('GET', `/api/accounts/codes/${id}`, accountCodeViewSchema);
	}
	endAccountCode(id: string): Promise<unknown> {
		return this.call('POST', `/api/accounts/codes/${id}/end`, okAnswerSchema, {});
	}
	saveProfile(given: SaveProfile): Promise<Me> {
		return this.call('POST', '/api/accounts/me', meSchema, given);
	}
	/** The photo's middle square, a JPEG of 256 × 256 in base64. */
	savePhoto(image: string): Promise<Me> {
		return this.call('POST', '/api/accounts/me/photo', meSchema, { image });
	}
	defaultPhoto(): Promise<Me> {
		return this.call('POST', '/api/accounts/me/photo/default', meSchema, {});
	}
	accountInvite(token: string): Promise<AccountInvite> {
		return this.call('GET', `/api/accounts/join/${encodeURIComponent(token)}`, accountInviteSchema);
	}
	/** The person a joining code is for chooses their PIN, and is signed in. */
	joinAccount(token: string, pin: string): Promise<UnlockAnswer> {
		return this.call('POST', `/api/accounts/join/${encodeURIComponent(token)}`, unlockAnswerSchema, { pin });
	}

	/* projects and keys */
	projects(): Promise<ConsoleView> {
		return this.call('GET', '/api/projects', consoleViewSchema);
	}
	/* A project setting carries `check`: the device check on the console's server (owner msg 66), else nothing. */
	addProject(project: NewProject, check: SettingCheck): Promise<Project> {
		return this.call('POST', '/api/projects', projectSchema, { ...project, ...check });
	}
	removeProject(id: string, check: SettingCheck): Promise<unknown> {
		return this.call('DELETE', `/api/projects/${id}`, okAnswerSchema, bodyOf(check));
	}
	/** Links a key to its Infisical names; no value is sent. */
	linkKey(projectId: string, key: LinkKey, check: SettingCheck): Promise<KeyRef> {
		return this.call('POST', `/api/projects/${projectId}/keys`, keyRefSchema, { ...key, ...check }, 40_000);
	}
	checkKey(projectId: string, keyId: string): Promise<KeyRef> {
		return this.call('POST', `/api/projects/${projectId}/keys/${keyId}/check`, keyRefSchema, {}, 40_000);
	}
	removeKey(projectId: string, keyId: string, check: SettingCheck): Promise<unknown> {
		return this.call('DELETE', `/api/projects/${projectId}/keys/${keyId}`, okAnswerSchema, bodyOf(check));
	}
	setSlotKeys(projectId: string, slot: SlotKeys, check: SettingCheck): Promise<Project> {
		return this.call('PUT', `/api/projects/${projectId}/slots`, projectSchema, { ...slot, ...check });
	}
	addRepository(projectId: string, repo: Repository, check: SettingCheck): Promise<Project> {
		return this.call('POST', `/api/projects/${projectId}/repositories`, projectSchema, { ...repo, ...check });
	}
	/** `was` is the repository as it was read: one that somebody else has changed since is refused. */
	updateRepository(projectId: string, repo: Repository, was: Repository, check: SettingCheck): Promise<Project> {
		return this.call('PUT', `/api/projects/${projectId}/repositories/${repo.id}`, projectSchema, {
			...repo,
			was,
			...check,
		});
	}
	removeRepository(projectId: string, repoId: string, check: SettingCheck): Promise<Project> {
		return this.call('DELETE', `/api/projects/${projectId}/repositories/${repoId}`, projectSchema, bodyOf(check));
	}
	/** A repository's own menus from its `.release-console.json`, read through the GitHub CLI sign-in. */
	repositoryFile(q: RepositoryFileQuery): Promise<VendorAnswer<RepositoryFileFound>> {
		return this.call('POST', '/api/repository-file', repositoryFileAnswerSchema, q);
	}
	/** A repository's branches for the pickers; `refresh` runs git fetch on this computer first. */
	repositoryBranches(repository: string, refresh = false): Promise<Branches> {
		const q = `repository=${encodeURIComponent(repository)}${refresh ? '&refresh=1' : ''}`;
		return this.call('GET', `/api/repository-branches?${q}`, branchesSchema, undefined, 90_000);
	}

	/* attention and audit */
	/** The console's key file: names present and missing, never values. */
	keySource(): Promise<KeySource> {
		return this.call('GET', '/api/key-source', keySourceSchema);
	}

	attentionCounts(): Promise<AttentionCount[]> {
		return this.call('GET', '/api/attention', attentionCountsSchema, undefined, 40_000);
	}
	attention(projectId: string): Promise<AttentionItem[]> {
		return this.call('GET', `/api/projects/${projectId}/attention`, attentionItemsSchema, undefined, 40_000);
	}
	audit(projectId: string | null): Promise<AuditEntry[]> {
		return this.call(
			'GET',
			`/api/audit${projectId ? `?project=${encodeURIComponent(projectId)}` : ''}`,
			auditEntriesSchema,
		);
	}

	/* vendor reads */
	/* Ship › Code › Pull requests: the list and each pull request's page (brief E5WE6RSF2AJvpxDyDA1EJt) */
	pulls(p: string, r: string, state: 'open' | 'closed' = 'open'): Promise<VendorAnswer<PullRow[]>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/github/pulls?state=${state}`, pullRowsAnswerSchema);
	}
	pull(p: string, r: string, n: number): Promise<VendorAnswer<PullPage>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/github/pulls/${n}`,
			pullPageAnswerSchema,
			undefined,
			60_000,
		);
	}
	pullCommits(p: string, r: string, n: number, page: number): Promise<VendorAnswer<PullCommits>> {
		const path = `/api/projects/${p}/repos/${r}/github/pulls/${n}/commits?page=${page}`;
		return this.call('GET', path, pullCommitsAnswerSchema, undefined, 60_000);
	}
	pullCommit(p: string, r: string, n: number, sha: string): Promise<VendorAnswer<PullCommitPage>> {
		const path = `/api/projects/${p}/repos/${r}/github/pulls/${n}/commits/${sha}`;
		return this.call('GET', path, pullCommitPageAnswerSchema, undefined, 60_000);
	}
	/** A pull request past GitHub's 3,000 files is read from the console's own copy: the first read can take minutes. */
	pullFiles(p: string, r: string, n: number): Promise<VendorAnswer<PullFiles>> {
		const path = `/api/projects/${p}/repos/${r}/github/pulls/${n}/files`;
		return this.call('GET', path, pullFilesAnswerSchema, undefined, 600_000);
	}
	pullDiff(
		p: string,
		r: string,
		n: number,
		path: string,
		whole: boolean,
		commit: string | null,
	): Promise<VendorAnswer<PullDiff>> {
		const q = new URLSearchParams({ path, whole: whole ? '1' : '0', ...(commit ? { commit } : {}) });
		const at = `/api/projects/${p}/repos/${r}/github/pulls/${n}/diff?${q.toString()}`;
		return this.call('GET', at, pullDiffAnswerSchema, undefined, 300_000);
	}
	pullLog(p: string, r: string, n: number, job: number): Promise<VendorAnswer<PullLog>> {
		const path = `/api/projects/${p}/repos/${r}/github/pulls/${n}/checks/${job}/log`;
		return this.call('GET', path, pullLogAnswerSchema, undefined, 60_000);
	}
	/* Ship › Code › Code (brief 7Hu1SuB3A8qiJzeDwvFZLR, Part C) */
	private code(p: string, r: string, at: string, q: Record<string, string> = {}): string {
		const query = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '')).toString();
		return `/api/projects/${p}/repos/${r}/github/code/${at}${query ? `?${query}` : ''}`;
	}
	codeRepo(p: string, r: string): Promise<VendorAnswer<RepoInfo>> {
		return this.call('GET', this.code(p, r, 'repo'), repoInfoAnswerSchema, undefined, 120_000);
	}
	codeTree(p: string, r: string, ref: string, path: string): Promise<VendorAnswer<CodeTree>> {
		return this.call('GET', this.code(p, r, 'tree', { ref, path }), codeTreeAnswerSchema, undefined, 300_000);
	}
	codeDoc(p: string, r: string, ref: string, path: string): Promise<VendorAnswer<CodeDoc>> {
		return this.call('GET', this.code(p, r, 'doc', { ref, path }), codeDocAnswerSchema, undefined, 60_000);
	}
	codeRefs(p: string, r: string): Promise<VendorAnswer<CodeRefs>> {
		return this.call('GET', this.code(p, r, 'refs'), codeRefsAnswerSchema, undefined, 60_000);
	}
	codePaths(p: string, r: string, ref: string): Promise<VendorAnswer<CodePaths>> {
		return this.call('GET', this.code(p, r, 'paths', { ref }), codePathsAnswerSchema, undefined, 300_000);
	}
	codeFile(p: string, r: string, ref: string, path: string): Promise<VendorAnswer<CodeFile>> {
		return this.call('GET', this.code(p, r, 'file', { ref, path }), codeFileAnswerSchema, undefined, 300_000);
	}
	codeBlame(p: string, r: string, ref: string, path: string): Promise<VendorAnswer<CodeBlame>> {
		return this.call('GET', this.code(p, r, 'blame', { ref, path }), codeBlameAnswerSchema, undefined, 300_000);
	}
	codeHistory(p: string, r: string, q: Record<string, string>): Promise<VendorAnswer<CodeHistory>> {
		return this.call('GET', this.code(p, r, 'history', q), codeHistoryAnswerSchema, undefined, 60_000);
	}
	codeBranches(p: string, r: string): Promise<VendorAnswer<CodeBranches>> {
		return this.call('GET', this.code(p, r, 'branches'), codeBranchesAnswerSchema, undefined, 120_000);
	}
	codeRules(p: string, r: string, branch: string): Promise<VendorAnswer<BranchRules>> {
		return this.call('GET', this.code(p, r, 'rules', { branch }), branchRulesAnswerSchema);
	}
	codeTags(p: string, r: string, after: string): Promise<VendorAnswer<CodeTags>> {
		return this.call('GET', this.code(p, r, 'tags', { after }), codeTagsAnswerSchema);
	}
	codeReleases(p: string, r: string, page: number): Promise<VendorAnswer<CodeReleases>> {
		return this.call('GET', this.code(p, r, 'releases', { page: String(page) }), codeReleasesAnswerSchema);
	}
	codeNotes(p: string, r: string, q: Record<string, string>): Promise<VendorAnswer<ReleaseNotes>> {
		return this.call('GET', this.code(p, r, 'notes', q), releaseNotesAnswerSchema, undefined, 60_000);
	}
	codeSearch(p: string, r: string, ref: string, q: string): Promise<VendorAnswer<CodeSearch>> {
		return this.call('GET', this.code(p, r, 'search', { ref, q }), codeSearchAnswerSchema, undefined, 300_000);
	}
	codeActivity(p: string, r: string, q: Record<string, string>): Promise<VendorAnswer<CodeActivity>> {
		return this.call('GET', this.code(p, r, 'activity', q), codeActivityAnswerSchema);
	}
	codeCompare(p: string, r: string, base: string, head: string): Promise<VendorAnswer<CodeCompare>> {
		return this.call(
			'GET',
			this.code(p, r, 'compare', { base, head }),
			codeCompareAnswerSchema,
			undefined,
			300_000,
		);
	}
	codeCompareDiff(
		p: string,
		r: string,
		q: { base: string; head: string; path: string; whole: boolean },
	): Promise<VendorAnswer<PullDiff>> {
		const at = this.code(p, r, 'compare/diff', { ...q, whole: q.whole ? '1' : '0' });
		return this.call('GET', at, pullDiffAnswerSchema, undefined, 300_000);
	}
	/** A change on the Code pages, with the PIN in its body; the answer says what changed or why not. */
	codeChange(p: string, r: string, action: string, body: object): Promise<VendorAnswer<CodeDone>> {
		return this.call('POST', this.code(p, r, action), codeDoneAnswer, body, 300_000);
	}
	/** Markdown drawn by GitHub while editing (Preview). */
	codeMarkdown(p: string, r: string, text: string): Promise<VendorAnswer<CodeHtml>> {
		return this.call('POST', this.code(p, r, 'markdown'), codeHtmlAnswerSchema, { text }, 60_000);
	}
	codePackages(p: string, r: string): Promise<VendorAnswer<CodePackages>> {
		return this.call('GET', this.code(p, r, 'packages'), codePackagesAnswerSchema);
	}
	/** A file's bytes (a picture, Raw, Download), read with the session like every other call. */
	codeRaw(p: string, r: string, ref: string, path: string): Promise<Blob> {
		return this.bytes(this.code(p, r, 'raw', { ref, path }));
	}
	/** A ref's files as GitHub's .zip (Code ▾ › Download ZIP). */
	codeZip(p: string, r: string, ref: string): Promise<Blob> {
		return this.bytes(this.code(p, r, 'zip', { ref }));
	}
	private async bytes(path: string): Promise<Blob> {
		const token = this.session.token();
		const silence = () => {
			throw new ApiError(unanswered('GET', path), 0);
		};
		const res = await fetch(`${CONSOLE_API}${path}`, {
			headers: this.asker(token),
			signal: AbortSignal.timeout(300_000),
		}).catch(silence);
		if (res.status === 401) this.ended(token);
		if (!res.ok) throw await this.refusal('GET', path, res, true);
		return res.blob().catch(silence);
	}
	/** The console API's liveness, with the fingerprint of the app it serves (newer-version notice). */
	health(): Promise<ConsoleApiHealth> {
		return this.call('GET', '/api/health', consoleApiHealthSchema, undefined, 10_000);
	}
	/** What the pull request would hold with another base (Change the base branch); counting past 300 files takes the copy. */
	pullBasePreview(p: string, r: string, n: number, base: string): Promise<VendorAnswer<PullBasePreview>> {
		const at = `/api/projects/${p}/repos/${r}/github/pulls/${n}/base-preview?${new URLSearchParams({ base }).toString()}`;
		return this.call('GET', at, pullBasePreviewAnswerSchema, undefined, 300_000);
	}
	runs(p: string, r: string): Promise<VendorAnswer<WorkflowRun[]>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/github/runs`, workflowRunsAnswerSchema);
	}
	droplets(p: string, r: string, slot: string): Promise<VendorAnswer<Droplet[]>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/cloud/${slot}/droplets`, dropletsAnswerSchema);
	}
	cloudAccount(p: string, r: string, slot: string): Promise<VendorAnswer<CloudAccount>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/cloud/${slot}/account`, cloudAccountAnswerSchema);
	}
	/* The screen families' live pictures (Servers Anywhere brief R2): reads only. */
	dropletFigures(p: string, r: string): Promise<VendorAnswer<DropletFigure[]>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/families/droplets`,
			dropletFiguresAnswerSchema,
			undefined,
			60_000,
		);
	}
	networkMap(p: string, r: string): Promise<VendorAnswer<NetworkMap>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/families/network`,
			networkMapAnswerSchema,
			undefined,
			60_000,
		);
	}
	edgeHours(p: string, r: string): Promise<VendorAnswer<EdgeHours>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/families/analytics`, edgeHoursAnswerSchema);
	}
	pipelinesView(p: string, r: string): Promise<VendorAnswer<PipelinesView>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/families/pipelines`, pipelinesViewAnswerSchema);
	}
	/** The remaining families' reads (round of 7 Dec, part G, G1): `what` is the read, `query` its `?…` part. */
	familyRead<T>(p: string, r: string, what: string, schema: z.ZodType<T>, query = ''): Promise<T> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/families/${what}${query}`, schema, undefined, 60_000);
	}
	/* the R2 pictures of the round of 7 December (G-14, G-16, G-17, G-24) */
	spacesUsage(p: string, r: string): Promise<VendorAnswer<SpacesUsage>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/families/spaces`,
			spacesUsageAnswerSchema,
			undefined,
			120_000,
		);
	}
	alertPolicies(p: string, r: string): Promise<VendorAnswer<PoliciesView>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/families/policies`,
			policiesAnswerSchema,
			undefined,
			60_000,
		);
	}
	securityEvents(p: string, r: string): Promise<VendorAnswer<SecurityEvents>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/families/security`, securityEventsAnswerSchema);
	}
	billing(p: string, r: string): Promise<VendorAnswer<BillingView>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/families/costs`, billingAnswerSchema);
	}
	/** DigitalOcean's own certificates, in the Domains screen's shape (G-15's rings on DigitalOcean › Certificates). */
	doCertificates(p: string, r: string): Promise<VendorAnswer<DomainsView>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/families/certificates`, domainsAnswerSchema);
	}
	/* product screens (DigitalOcean and Cloudflare lifecycle, brief v7) */
	productScreens(): Promise<z.infer<typeof productScreensSchema>> {
		return this.call('GET', '/api/product-screens', productScreensSchema);
	}
	productTab(
		p: string,
		r: string,
		screen: string,
		tab: string,
		id: string | null,
		range: string,
		environment: string | null = null,
	): Promise<VendorAnswer<ProductTab>> {
		const q = new URLSearchParams({ range, ...(id ? { id } : {}), ...(environment ? { env: environment } : {}) });
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/products/${screen}/tab/${tab}?${q.toString()}`,
			productTabAnswerSchema,
			undefined,
			60_000,
		);
	}
	productForm(
		p: string,
		r: string,
		screen: string,
		form: string,
		id: string | null,
	): Promise<VendorAnswer<ProductTab>> {
		const q = id ? `?id=${encodeURIComponent(id)}` : '';
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/products/${screen}/form/${form}${q}`,
			productTabAnswerSchema,
			undefined,
			60_000,
		);
	}
	sendProductForm(p: string, r: string, screen: string, form: string, body: ProductWrite): Promise<ProductJob> {
		return this.call(
			'POST',
			`/api/projects/${p}/repos/${r}/products/${screen}/form/${form}`,
			productJobSchema,
			body,
			120_000,
		);
	}
	productJobs(p: string, r: string, screen: string): Promise<ProductJob[]> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/products/${screen}/jobs`, productJobsSchema);
	}
	/** Who may sign in over SSH to the project's servers; every server's Access rule follows. */
	setSshEmails(p: string, body: SetSshEmails): Promise<{ emails: string[]; hosts: string[] }> {
		return this.call('PUT', `/api/projects/${p}/ssh-emails`, sshListAnswerSchema, body, 120_000);
	}
	/** Which environment each cloud resource is for (resource key → environment name). */
	envTags(p: string, r: string): Promise<EnvTags> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/env-tags`, envTagsSchema);
	}
	/** Tags a resource with one of the repository's environments, or clears it, after the PIN. */
	setEnvTag(p: string, r: string, body: SetEnvTag): Promise<EnvTags> {
		return this.call('PUT', `/api/projects/${p}/repos/${r}/env-tags`, envTagsSchema, body);
	}
	/** DigitalOcean › Droplets: create a server after the PIN; the screen follows the job. */
	createDroplet(p: string, r: string, slot: string, body: StartDropletCreate): Promise<DropletJob> {
		return this.call(
			'POST',
			`/api/projects/${p}/repos/${r}/cloud/${slot}/droplet-jobs/create`,
			dropletJobSchema,
			body,
			120_000,
		);
	}
	destroyDroplet(p: string, r: string, slot: string, body: StartDropletDestroy): Promise<DropletJob> {
		return this.call(
			'POST',
			`/api/projects/${p}/repos/${r}/cloud/${slot}/droplet-jobs/destroy`,
			dropletJobSchema,
			body,
			60_000,
		);
	}
	dropletJob(p: string, r: string, slot: string, id: string): Promise<DropletJob> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/cloud/${slot}/droplet-jobs/${id}`, dropletJobSchema);
	}
	dropletJobs(p: string, r: string, slot: string): Promise<DropletJob[]> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/cloud/${slot}/droplet-jobs`, dropletJobsSchema);
	}
	/** A server environment's live state: DigitalOcean monitoring, the shop's /ops, the observer (C12). */
	serverState(p: string, r: string, env: string): Promise<ServerState> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/server-state/${env}`,
			serverStateSchema,
			undefined,
			45_000,
		);
	}
	/** One service's last log lines on a server, through the observer login (C12). */
	serverLogs(p: string, r: string, env: string, service: string, errors = false): Promise<ServerLogs> {
		const q = new URLSearchParams({ service, since: '15', errors: errors ? '1' : '0' });
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/server-state/${env}/logs?${q.toString()}`,
			serverLogsSchema,
			undefined,
			60_000,
		);
	}
	/** Database monitor on this Mac: the same report with the local read-only monitor login (Q9). */
	localDbReport(): Promise<DbReport | { error: string }> {
		return this.call(
			'GET',
			'/api/local/db-report',
			z.union([dbReportSchema, z.object({ error: z.string() })]),
			undefined,
			75_000,
		);
	}
	/** Database monitor on a server: observe.sh db-report with the read-only monitor login (Q9). */
	dbReport(p: string, r: string, env: string): Promise<DbReport | { error: string }> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/server-state/${env}/db-report`,
			z.union([dbReportSchema, z.object({ error: z.string() })]),
			undefined,
			75_000,
		);
	}
	/* Ship › Code › Coverage (brief CRmpBdP3ce62g1JoCAhh23): CI runs and this Mac, a run's tree, one file. */
	coverageRuns(p: string, r: string): Promise<CoverageRuns> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/coverage/runs`, coverageRunsSchema, undefined, 60_000);
	}
	/** The first read of a CI run downloads and adds up its reports (about 4 MB zipped), so it may take a while. */
	coverageTree(p: string, r: string, q: CoverageQuery): Promise<VendorAnswer<CoverageTreeAnswer>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/coverage/tree?${coverageQuery(q)}`,
			coverageTreeAnswer,
			undefined,
			180_000,
		);
	}
	coverageFile(p: string, r: string, q: CoverageQuery & { path: string }): Promise<VendorAnswer<CoverageFileAnswer>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/coverage/file?${coverageQuery(q)}`,
			coverageFileAnswer,
			undefined,
			180_000,
		);
	}
	/** This computer's traces: the slowest or the failed of the last hour (Release Path brief Part 6). */
	traces(view: 'slowest' | 'errors'): Promise<TracesList> {
		return this.call('GET', `/api/local/traces?view=${view}`, tracesListSchema, undefined, 60_000);
	}
	/** A log line's request id → its trace's id, or none in the last day (D2.5). */
	traceOfRequest(requestId: string): Promise<TraceOfRequest> {
		return this.call('GET', `/api/local/traces/request/${encodeURIComponent(requestId)}`, traceOfRequestSchema);
	}
	/** One trace's waterfall with its rule-based Diagnose. */
	trace(id: string): Promise<TraceView> {
		return this.call('GET', `/api/local/traces/${id}`, traceViewSchema, undefined, 60_000);
	}
	/** Reachable through Cloudflare, check by check (Release Path brief C8). */
	reachable(p: string, r: string, slot: string, env: string): Promise<Reachable> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/cloud/${slot}/droplet-jobs/reachable/${env}`,
			reachableSchema,
			undefined,
			60_000,
		);
	}
	/** The reachable card's one-click repair, after the PIN. */
	fixReachable(p: string, r: string, slot: string, env: string, pin: string): Promise<Reachable> {
		return this.call(
			'POST',
			`/api/projects/${p}/repos/${r}/cloud/${slot}/droplet-jobs/reachable/${env}/fix`,
			reachableSchema,
			{ pin, fix: 'origin-pulls' },
			60_000,
		);
	}
	/** Each server's deploy token and its end date (Release Path brief C6). */
	deployTokens(p: string, r: string, slot: string): Promise<DeployToken[]> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/cloud/${slot}/droplet-jobs/tokens`, deployTokensSchema);
	}
	/** Finish setup or Renew token for a server that exists, after the PIN (Release Path brief C5, C6). */
	serverFix(p: string, r: string, slot: string, body: StartServerFix): Promise<DropletJob> {
		return this.call(
			'POST',
			`/api/projects/${p}/repos/${r}/cloud/${slot}/droplet-jobs/fix`,
			dropletJobSchema,
			body,
			60_000,
		);
	}
	/** Everything DigitalOcean's create steps choose from (the Marketplace is long, so a longer wait). */
	doCatalog(p: string, r: string, slot: string): Promise<VendorAnswer<DoCatalog>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/cloud/${slot}/catalog`,
			doCatalogAnswerSchema,
			undefined,
			60_000,
		);
	}
	/** Releases: what each environment's branch has that the next one's lacks. */
	releases(p: string, r: string): Promise<VendorAnswer<ReleasesView>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/releases`, releasesAnswerSchema, undefined, 60_000);
	}
	/** Dependencies and security: GitHub's open Dependabot and code-scanning alerts. */
	security(p: string, r: string): Promise<VendorAnswer<SecurityView>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/security`, securityAnswerSchema, undefined, 60_000);
	}
	/** Certificates and domains: the edge slot's certificates and a handshake with each server domain. */
	certificates(p: string, r: string, slot: string): Promise<VendorAnswer<DomainsView>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/edge/${slot}/certificates`,
			domainsAnswerSchema,
			undefined,
			60_000,
		);
	}
	zones(p: string, r: string, slot: string): Promise<VendorAnswer<EdgeZone[]>> {
		return this.call('GET', `/api/projects/${p}/repos/${r}/edge/${slot}/zones`, edgeZonesAnswerSchema);
	}
	dns(p: string, r: string, slot: string, zone: string): Promise<VendorAnswer<DnsRecord[]>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/edge/${slot}/zones/${encodeURIComponent(zone)}/dns`,
			dnsRecordsAnswerSchema,
		);
	}

	/* this Mac, through the Mac helper */
	helper(): Promise<HelperStatus> {
		return this.call('GET', '/api/local/helper', helperStatusSchema);
	}
	mac(): Promise<MacSnapshot> {
		return this.call('GET', '/api/local/mac', macSnapshotSchema);
	}
	docker(): Promise<DockerSnapshot> {
		return this.call('GET', '/api/local/docker', dockerSnapshotSchema, undefined, 40_000);
	}
	shopHealth(): Promise<ShopHealth> {
		return this.call('GET', '/api/local/shop-health', shopHealthSchema);
	}
	logs(container: string, tail: number, since: string): Promise<Logs> {
		return this.call(
			'GET',
			`/api/local/logs?container=${encodeURIComponent(container)}&tail=${tail}&since=${since}`,
			logsSchema,
		);
	}
	history(source: string, names: string[], minutes: number): Promise<Series[]> {
		return this.call(
			'GET',
			`/api/local/history?source=${encodeURIComponent(source)}&names=${names.join(',')}&minutes=${minutes}`,
			seriesListSchema,
		);
	}
	/* Fleet (Servers Anywhere brief D2.2–D2.4), this Mac through the Mac helper */
	/** One container's facts (setting names only) and the processes inside it. */
	container(name: string): Promise<ContainerView> {
		return this.call('GET', `/api/local/container?name=${encodeURIComponent(name)}`, containerViewSchema);
	}
	/** Each core's busy share now, of the machine the containers run on. */
	cores(): Promise<Cores> {
		return this.call('GET', '/api/local/cores', coresSchema);
	}
	/** What Docker keeps on the disk, by kind. */
	disk(): Promise<DockerDisk> {
		return this.call('GET', '/api/local/disk', dockerDiskSchema, undefined, 40_000);
	}
	/** Who calls whom among the running containers now. */
	links(): Promise<ContainerLinks> {
		return this.call('GET', '/api/local/links', containerLinksSchema);
	}
	/** Every container's lines at once, thinned to `points` points. */
	containersHistory(names: string[], minutes: number, points: number): Promise<Series[]> {
		return this.call(
			'GET',
			`/api/local/history/containers?names=${names.join(',')}&minutes=${minutes}&points=${points}`,
			seriesListSchema,
		);
	}
	/* Fleet on a server: its agent's frames (brief D1) */
	/**
	 * The enrolled agents of an environment (of every environment without one) with their latest frames;
	 * asking keeps them sending every 2 s.
	 */
	agents(environment?: string): Promise<AgentsView> {
		const q = environment === undefined ? '' : `?environment=${encodeURIComponent(environment)}`;
		return this.call('GET', `/api/agents${q}`, agentsViewSchema);
	}
	/**
	 * Links a server's agent after the console PIN (agent linking brief): its key saved straight into the
	 * environment's Infisical through the Mac helper (`infisical`), or handed back once (`show`).
	 */
	linkAgent(body: EnrolAgent): Promise<EnrolledAgent> {
		return this.call('POST', '/api/agents', enrolledAgentSchema, body, 200_000);
	}
	/** Revokes a server's agent after the console PIN: its key stops working at once. */
	revokeAgent(environment: string, server: string, pin: string): Promise<{ revoked: true }> {
		return this.call('POST', '/api/agents/revoke', z.object({ revoked: z.literal(true) }), {
			environment,
			server,
			pin,
		});
	}
	/** Where the console runs and which server-only parts are on (yes or no only). */
	/**
	 * Links a server's agent while this Mac reads Fleet from the console on its server (round 7 Dec, Q10 A): the key is
	 * made and saved here, its public half offered there; the answer is the server console's link to pin it.
	 */
	linkForServer(body: EnrolAgent): Promise<ServerLink> {
		return this.call('POST', '/api/agents/link-for-server', serverLinkSchema, body, 200_000);
	}
	/** Whether an offered key was pinned on the console's server yet. */
	pinOfferState(id: string): Promise<{ state: PinOfferStateName }> {
		return this.call('GET', `/api/agents/pin-offers/${id}/state`, pinOfferStateSchema);
	}
	/** Pin this agent's key: the offer's fingerprint and where its private half is (never the key). */
	pinOffer(id: string): Promise<PinOffer> {
		return this.call('GET', `/api/agents/pin-offers/${id}`, pinOfferSchema);
	}
	/** Pins the offered key after the device check. */
	/** Pins from this repository's page only: the offer names the one it was made for (review R5 F4). */
	pinAgentKey(id: string, pin: string, projectId: string, repositoryId: string): Promise<PinOffer> {
		return this.call('POST', `/api/agents/pin-offers/${id}/pin`, pinOfferSchema, { pin, projectId, repositoryId });
	}
	refusePinOffer(id: string): Promise<unknown> {
		return this.call('POST', `/api/agents/pin-offers/${id}/refuse`, z.object({ refused: z.literal(true) }), {});
	}
	/** What a cloud change does, and on the console's server its confirm token, taken 5 s later (round 7 Dec, A). */
	cloudChange(request: CloudRequest): Promise<CloudChangePreview> {
		return this.call('POST', '/api/cloud-change', cloudChangePreviewSchema, request, 60_000);
	}
	consoleMode(): Promise<ConsoleMode> {
		return this.call('GET', '/api/console/mode', consoleModeSchema);
	}
	/** One server's (or one of its containers') lines over the last `minutes`. */
	agentHistory(
		environment: string,
		server: string,
		container: string | null,
		names: string[],
		minutes: number,
	): Promise<Series[]> {
		const q = new URLSearchParams({ environment, server, names: names.join(','), minutes: String(minutes) });
		if (container) q.set('container', container);
		return this.call('GET', `/api/agents/history?${q}`, seriesListSchema);
	}
	/** Every container of one server at once, thinned to `points` points. */
	agentContainersHistory(
		environment: string,
		server: string,
		names: string[],
		minutes: number,
		points: number,
	): Promise<Series[]> {
		const q = new URLSearchParams({
			environment,
			server,
			names: names.join(','),
			minutes: String(minutes),
			points: String(points),
		});
		return this.call('GET', `/api/agents/history/containers?${q}`, seriesListSchema);
	}
	/**
	 * An environment's requests from its servers' edges (or one server's), read by their agents (owner msg 53,
	 * decision 7), in the shape this Mac's request log answers.
	 */
	agentRequests(environment: string, minutes: number, server: string | null = null): Promise<RequestsView> {
		const q = new URLSearchParams({ environment, minutes: String(minutes) });
		if (server) q.set('server', server);
		return this.call('GET', `/api/agents/requests?${q}`, requestsViewSchema);
	}
	/** Restarts one stack container after the console PIN (the device check until passkeys, brief D4). */
	restartContainer(container: string, pin: string): Promise<{ restarted: string }> {
		return this.call('POST', '/api/local/container/restart', z.object({ restarted: z.string() }), {
			container,
			pin,
		});
	}

	/** One environment's background queues, from the shop API's read-only `/ops` (Job queues). */
	opsJobs(p: string, r: string, env: string): Promise<VendorAnswer<OpsJobsView>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/ops/${env}/jobs`,
			opsJobsAnswerSchema,
			undefined,
			30_000,
		);
	}
	/** One environment's sent messages of the last 24 hours, from `/ops` (Messages). */
	/** The shop's messages per channel over the last `hours` (24 by default; R2's delivery rings read 168). */
	opsMessages(p: string, r: string, env: string, hours = 24): Promise<VendorAnswer<OpsMessagesView>> {
		return this.call(
			'GET',
			`/api/projects/${p}/repos/${r}/ops/${env}/messages${hours === 24 ? '' : `?hours=${hours}`}`,
			opsMessagesAnswerSchema,
			undefined,
			30_000,
		);
	}
	/** Which client builds of the shop and admin called in the last hours (Client versions). */
	clientBuilds(hours: number): Promise<ClientBuildsView> {
		return this.call('GET', `/api/local/client-builds?hours=${hours}`, clientBuildsViewSchema);
	}
	/** The shop's "page not found" answers of the last hours, by path (Search engines). */
	notFound(hours: number): Promise<NotFoundView> {
		return this.call('GET', `/api/local/not-found?hours=${hours}`, notFoundViewSchema);
	}
	/** Starts the Mac helper's sitemap check for one environment's site; read only, no PIN. */
	sitemapCheck(where: SitemapCheck): Promise<Job> {
		return this.call('POST', '/api/local/seo/sitemap-check', jobSchema, where);
	}
	requests(minutes: number): Promise<RequestsView> {
		return this.call('GET', `/api/local/requests?minutes=${minutes}`, requestsViewSchema);
	}
	/** The release freezes that are on for an environment right now, by the console API's clock. */
	freezes(projectId: string, repoId: string, environment: string): Promise<RunningFreeze[]> {
		return this.call(
			'GET',
			`/api/projects/${projectId}/repos/${repoId}/freezes/${encodeURIComponent(environment)}`,
			runningFreezesSchema,
		);
	}
	/** A server environment's deploy runs on GitHub, and whether its GitHub environment is set up. */
	serverDeploy(projectId: string, repoId: string, environment: string): Promise<VendorAnswer<ServerDeployView>> {
		return this.call(
			'GET',
			`/api/projects/${projectId}/repos/${repoId}/server-deploy/${environment}`,
			serverDeployAnswerSchema,
			undefined,
			60_000,
		) as Promise<VendorAnswer<ServerDeployView>>;
	}
	/** Starts deploy.yml for a server environment after the PIN. */
	startServerDeploy(
		projectId: string,
		repoId: string,
		environment: string,
		pin: string,
		allowBlank: string[] = [],
		confirm?: string,
		branch?: string,
		/** Rotation, a rollback or an older version (Release Path brief 3.2, F16). */
		extra: { rotate?: boolean; restartDatabase?: boolean; action?: 'deploy' | 'rollback'; tag?: string } = {},
	): Promise<unknown> {
		return this.call(
			'POST',
			`/api/projects/${projectId}/repos/${repoId}/server-deploy/${environment}`,
			okAnswerSchema,
			{ pin, allowBlank, ...(confirm ? { confirm } : {}), ...(branch ? { branch } : {}), ...extra },
			60_000,
		);
	}
	/** Run › Secrets › Rotate for one environment: its tier and what rotations left behind (names only). */
	rotation(projectId: string, repoId: string, environment: string): Promise<RotationView> {
		return this.call(
			'GET',
			`/api/projects/${projectId}/repos/${repoId}/rotation/${environment}`,
			rotationViewSchema,
		);
	}
	/** Make new values in Infisical on this Mac (PIN and the environment's name typed). */
	rotate(projectId: string, repoId: string, environment: string, body: RotateRequest): Promise<RotationView> {
		return this.call(
			'POST',
			`/api/projects/${projectId}/repos/${repoId}/rotation/${environment}`,
			rotationViewSchema,
			body,
			330_000,
		);
	}
	/** Remove the old keys kept 30 days; a normal deploy then carries the change. */
	clearPreviousKeys(projectId: string, repoId: string, environment: string, pin: string): Promise<RotationView> {
		return this.call(
			'POST',
			`/api/projects/${projectId}/repos/${repoId}/rotation/${environment}/clear-previous`,
			rotationViewSchema,
			{ pin },
			330_000,
		);
	}
	/** Approves or rejects the deploy job waiting on its GitHub environment, after the PIN. */
	reviewServerDeploy(
		projectId: string,
		repoId: string,
		environment: string,
		body: ReviewServerDeploy,
	): Promise<unknown> {
		return this.call(
			'POST',
			`/api/projects/${projectId}/repos/${repoId}/server-deploy/${environment}/review`,
			okAnswerSchema,
			body,
			60_000,
		);
	}
	/**
	 * Restarts one container on a server after the device check (owner, 7 Dec 2026): the Deploy workflow's restart
	 * action. The answer's request id finds its run.
	 */
	restartOnServer(
		projectId: string,
		repoId: string,
		environment: string,
		body: { pin: string; server: string; part: string },
	): Promise<ServerRestartStarted> {
		return this.call(
			'POST',
			`/api/projects/${projectId}/repos/${repoId}/server-restart/${environment}`,
			serverRestartStartedSchema,
			body,
			60_000,
		);
	}
	/** The restart with this request id, once GitHub lists it. */
	serverRestart(
		projectId: string,
		repoId: string,
		environment: string,
		q: { server: string; part: string; request: string },
	): Promise<ServerRestartView> {
		return this.call(
			'GET',
			`/api/projects/${projectId}/repos/${repoId}/server-restart/${environment}?${new URLSearchParams(q)}`,
			serverRestartViewSchema,
			undefined,
			60_000,
		);
	}
	/** Approves or rejects a restart waiting on its GitHub environment, after the device check. */
	reviewServerRestart(
		projectId: string,
		repoId: string,
		environment: string,
		body: ReviewServerRestart,
	): Promise<unknown> {
		return this.call(
			'POST',
			`/api/projects/${projectId}/repos/${repoId}/server-restart/${environment}/review`,
			okAnswerSchema,
			body,
			60_000,
		);
	}
	/** Run › Load balancing's reading of an environment: its servers, names, records and changes (droplet brief Part 6). */
	balancing(projectId: string, repoId: string, environment: string): Promise<VendorAnswer<BalancingView>> {
		return this.call(
			'GET',
			`/api/projects/${projectId}/repos/${repoId}/balancing/${environment}`,
			balancingAnswerSchema,
			undefined,
			60_000,
		);
	}
	/** Run › Servers › Scaling › Settings: the environment's layout file (or its one server). */
	scaling(projectId: string, repoId: string, environment: string): Promise<VendorAnswer<ScalingView>> {
		return this.call(
			'GET',
			`/api/projects/${projectId}/repos/${repoId}/scaling/${environment}`,
			scalingAnswerSchema,
			undefined,
			60_000,
		);
	}
	/** Scaling › Activity: every change and decision, newest first. */
	scalingActivity(projectId: string, repoId: string, environment: string): Promise<ScalingActivityView> {
		return this.call(
			'GET',
			`/api/projects/${projectId}/repos/${repoId}/scaling/${environment}/activity`,
			scalingActivityViewSchema,
			undefined,
			60_000,
		);
	}
	/**
	 * Starts a copy out of traffic or back, a server out of the rotation or back, or a scale, after the device check:
	 * its GitHub workflow, whose answer's request id finds its run (like restartOnServer).
	 */
	startServerChange(
		projectId: string,
		repoId: string,
		environment: string,
		change: ServerChange,
		body: Record<string, unknown>,
	): Promise<ServerRestartStarted> {
		return this.call(
			'POST',
			`/api/projects/${projectId}/repos/${repoId}/${change.replace('/', `/${environment}/`)}`,
			serverRestartStartedSchema,
			body,
			60_000,
		);
	}
	/** The change with this request id, once GitHub lists it. */
	serverChange(
		projectId: string,
		repoId: string,
		environment: string,
		change: ServerChange,
		q: Record<string, string>,
	): Promise<ServerRestartView> {
		return this.call(
			'GET',
			`/api/projects/${projectId}/repos/${repoId}/${change.replace('/', `/${environment}/`)}?${new URLSearchParams(q)}`,
			serverRestartViewSchema,
			undefined,
			60_000,
		);
	}
	/** Approves or rejects a change waiting on its GitHub environment, after the device check. */
	reviewServerChange(
		projectId: string,
		repoId: string,
		environment: string,
		change: ServerChange,
		body: Record<string, unknown>,
	): Promise<unknown> {
		return this.call(
			'POST',
			`/api/projects/${projectId}/repos/${repoId}/${change.replace('/', `/${environment}/`)}/review`,
			okAnswerSchema,
			body,
			60_000,
		);
	}
	/** One environment's Secrets: the API reads the place that environment names in its repository. */
	secrets(
		where: { projectId: string; repositoryId: string; environment: string },
		fresh = false,
	): Promise<SecretsView> {
		const q = new URLSearchParams(where);
		if (fresh) q.set('fresh', '1');
		return this.call('GET', `/api/local/secrets?${q.toString()}`, secretsViewSchema, undefined, 200_000);
	}
	/** The name list's places and the repository it belongs to. */
	secretsPlaces(): Promise<SecretsPlaces> {
		return this.call('GET', '/api/local/secrets/places', secretsPlacesSchema);
	}
	/** Saves a batch of Secrets drafts after one PIN; values travel in this request body only. */
	saveSecrets(body: SaveSecrets): Promise<SaveSecretsResult> {
		return this.call('POST', '/api/local/secrets/save', saveSecretsResultSchema, body, 200_000);
	}
	alerts(): Promise<AlertsView> {
		return this.call('GET', '/api/local/alerts', alertsViewSchema);
	}
	/** D2.6 Acknowledge: someone has seen this alert. */
	acknowledgeAlert(id: number): Promise<Alert> {
		return this.call('POST', `/api/local/alerts/${id}/acknowledge`, alertSchema, {});
	}
	/** D2.6 Snooze: the alert stays out of Attention and the badges for these minutes. */
	snoozeAlert(id: number, minutes = 60): Promise<Alert> {
		return this.call('POST', `/api/local/alerts/${id}/snooze`, alertSchema, { minutes });
	}
	/** The tracing switch on this Mac: its state and which apps are sending. */
	localTracing(): Promise<TracingView> {
		return this.call('GET', '/api/local/tracing', tracingViewSchema, undefined, 60_000);
	}
	jobs(): Promise<Job[]> {
		return this.call('GET', '/api/local/jobs', jobsSchema);
	}
	job(id: string, after = 0): Promise<Job> {
		return this.call('GET', `/api/local/jobs/${id}?after=${after}`, jobSchema);
	}
	runLocal(
		action: LocalAction,
		pin: string,
		stages: { from?: PipelineStage; only?: PipelineStage; branch?: string; path?: string } = {},
	): Promise<Job> {
		return this.call('POST', `/api/local/run/${action}`, jobSchema, { pin, ...stages }, 30_000);
	}
	stopJob(id: string, pin: string): Promise<Job> {
		return this.call('POST', `/api/local/jobs/${id}/stop`, jobSchema, { pin });
	}
	/** Whether the GitHub CLI on this Mac is installed and signed in, and as whom. */
	githubStatus(): Promise<GithubStatus> {
		return this.call('GET', '/api/local/github/status', githubStatusSchema);
	}
	/** Connect's check: signed in, still answering, and able to open this repository. */
	githubCheck(repository: string): Promise<GithubCheck> {
		return this.call(
			'GET',
			`/api/local/github/check?repository=${encodeURIComponent(repository)}`,
			githubCheckSchema,
			undefined,
			40_000,
		);
	}
	/** Starts the GitHub CLI's browser sign-in where the console runs; its lines are read like any job's. */
	githubLogin(repository: string, mode: 'login' | 'another' | 'packages' = 'login'): Promise<Job> {
		return this.call('POST', '/api/local/github/login', jobSchema, { repository, mode });
	}
	/** Connect's second way in: the token goes to gh on the console's machine and is kept nowhere. */
	githubLoginToken(token: string): Promise<GithubTokenLoginResult> {
		return this.call('POST', '/api/local/github/login-token', githubTokenLoginResultSchema, { token }, 50_000);
	}
	/** Answers the Connect terminal's yes/no question (an update). */
	answerGithubLogin(id: string, answer: 'yes' | 'no'): Promise<Job> {
		return this.call('POST', `/api/local/github/login/${id}/answer`, jobSchema, { answer });
	}
	stopGithubLogin(id: string): Promise<Job> {
		return this.call('POST', `/api/local/github/login/${id}/stop`, jobSchema, {});
	}

	/* local stack (this computer) */
	localServices(repo: string): Promise<ServicesSnapshot> {
		return this.call('GET', `/api/local/services?repo=${encodeURIComponent(repo)}`, servicesSnapshotSchema);
	}
	localReadiness(repo: string): Promise<Readiness> {
		return this.call('GET', `/api/local/readiness?repo=${encodeURIComponent(repo)}`, readinessSchema);
	}

	/* devices, passkeys and push alerts (Servers Anywhere brief D4, D5, D2.8) */
	devices(): Promise<DevicesView> {
		return this.call('GET', '/api/devices', devicesViewSchema);
	}
	/** Open: what the lock screen offers this device. */
	deviceHint(id: string): Promise<SignInHint> {
		return this.call('GET', `/api/devices/hint/${encodeURIComponent(id)}`, signInHintSchema);
	}
	addDeviceOptions(name: string): Promise<CreationTicket> {
		return this.call('POST', '/api/devices/add-options', creationTicketSchema, { name });
	}
	addDevice(
		input: Omit<AddDevice, 'passkey'> & { passkey: { ticket: string; credential: PasskeyRegistration } | null },
	): Promise<Device> {
		return this.call('POST', '/api/devices/add', deviceSchema, input);
	}
	removeDevice(id: string, pin: string): Promise<{ ok: true }> {
		return this.call('POST', `/api/devices/${encodeURIComponent(id)}/remove`, okAnswerSchema, { pin });
	}
	/** A device that signed in with the PIN says which it is, with the device check (review R5 F12). */
	deviceSeen(id: string, pin: string): Promise<{ ok: true }> {
		return this.call('POST', `/api/devices/${encodeURIComponent(id)}/seen`, okAnswerSchema, { pin });
	}
	signInOptions(device: string | null): Promise<RequestTicket> {
		return this.call('POST', '/api/devices/passkey/sign-in-options', requestTicketSchema, { device });
	}
	passkeySignIn(ticket: string, credential: PasskeyAssertion): Promise<PasskeySignInAnswer> {
		return this.call('POST', '/api/devices/passkey/sign-in', passkeySignInAnswerSchema, { ticket, credential });
	}
	checkOptions(device: string): Promise<RequestTicket> {
		return this.call('POST', '/api/devices/passkey/check-options', requestTicketSchema, { device });
	}
	/** The device check: the passkey's answer, swapped for the one-time code a change sends as its PIN. */
	async passkeyCheck(ticket: string, credential: PasskeyAssertion): Promise<string> {
		return (await this.call('POST', '/api/devices/passkey/check', passkeyCheckAnswerSchema, { ticket, credential }))
			.code;
	}
	pushSubscribe(id: string, subscription: PushSubscriptionJson, mode: PushMode): Promise<{ ok: true }> {
		return this.call('POST', `/api/push/devices/${encodeURIComponent(id)}/subscribe`, okAnswerSchema, {
			subscription,
			mode,
		});
	}
	/** A device's push choice and turning its push off take the device check (review R5 F12). */
	pushMode(id: string, mode: PushMode, pin: string): Promise<{ ok: true }> {
		return this.call('POST', `/api/push/devices/${encodeURIComponent(id)}/mode`, okAnswerSchema, { mode, pin });
	}
	pushOff(id: string, pin: string): Promise<{ ok: true }> {
		return this.call('POST', `/api/push/devices/${encodeURIComponent(id)}/off`, okAnswerSchema, { pin });
	}
	pushWording(showNames: boolean, pin: string): Promise<{ ok: true }> {
		return this.call('POST', '/api/push/wording', okAnswerSchema, { showNames, pin });
	}
	/** The console's news that is not an alert, newest first (phone P7's INFO rows). */
	pushInbox(): Promise<PushInbox> {
		return this.call('GET', '/api/push/inbox', pushInboxSchema);
	}
	async pushTest(): Promise<number> {
		return (await this.call('POST', '/api/push/test', pushTestAnswerSchema, {})).sent;
	}

	/* Move the console (Console settings › Where the console runs, move brief D1–D6) */
	moveStatus(): Promise<ConsoleMoveStatus> {
		return this.call('GET', '/api/console/move', consoleMoveStatusSchema);
	}
	moveAddress(): Promise<ConsoleMoveAddress> {
		return this.call('GET', '/api/console/move/address', consoleMoveAddressSchema);
	}
	/** Hands the data over: the agents are held and a copy made (a minute or so for a large console). */
	moveOut(pin: string): Promise<MoveCopy> {
		return this.call('POST', '/api/console/move/out', moveCopySchema, { pin }, 600_000);
	}
	/** One part of the copy, as bytes. */
	movePart(id: string, part: number): Promise<Blob> {
		return this.bytes(`/api/console/move/out/${encodeURIComponent(id)}/${part}`);
	}
	moveTakeBack(pin: string): Promise<unknown> {
		return this.call('POST', '/api/console/move/take-back', consoleMoveBriefSchema, { pin });
	}
	moveInStart(bytes: number, sha256: string): Promise<MoveInStarted> {
		return this.call('POST', '/api/console/move/in', moveInStartedSchema, { bytes, sha256 });
	}
	/** One part of a copy being brought in, base64. */
	moveInPart(id: string, part: number, data: string): Promise<unknown> {
		return this.call(
			'PUT',
			`/api/console/move/in/${encodeURIComponent(id)}/${part}`,
			okPartSchema,
			{ data },
			300_000,
		);
	}
	moveInCheck(id: string): Promise<MoveCopyFacts> {
		return this.call(
			'POST',
			`/api/console/move/in/${encodeURIComponent(id)}/check`,
			moveCopyFactsSchema,
			{},
			300_000,
		);
	}
	moveInFinish(id: string, pin: string, force: boolean): Promise<MoveInDone> {
		const path = `/api/console/move/in/${encodeURIComponent(id)}/finish`;
		return this.call('POST', path, moveInDoneSchema, { pin, force }, 300_000);
	}
	moveUndo(pin: string): Promise<MoveInDone> {
		return this.call('POST', '/api/console/move/undo', moveInDoneSchema, { pin }, 300_000);
	}

	/* Add another device by QR code; quiet hours; a phone's passkey (devices brief 2 · A, B, C) */
	joinStart(): Promise<JoinStarted> {
		return this.call('POST', '/api/devices/joins', joinStartedSchema, {});
	}
	joinView(id: string): Promise<JoinView> {
		return this.call('GET', `/api/devices/joins/${encodeURIComponent(id)}`, joinViewSchema);
	}
	joinApprove(id: string, pin: string): Promise<JoinView> {
		return this.call('POST', `/api/devices/joins/${encodeURIComponent(id)}/approve`, joinViewSchema, { pin });
	}
	joinRefuse(id: string): Promise<JoinView> {
		return this.call('POST', `/api/devices/joins/${encodeURIComponent(id)}/refuse`, joinViewSchema, {});
	}
	joinVisit(token: string): Promise<JoinPublic> {
		return this.call('GET', `/api/devices/join/${encodeURIComponent(token)}`, joinPublicSchema);
	}
	/** A typed code's link, and whether it adds a device or lets a person in. */
	joinByCode(code: string): Promise<JoinCodeAnswer> {
		return this.call('POST', '/api/devices/join/code', joinCodeAnswerSchema, { code });
	}
	joinOptions(token: string, name: string): Promise<CreationTicket> {
		return this.call('POST', `/api/devices/join/${encodeURIComponent(token)}/options`, creationTicketSchema, {
			name,
		});
	}
	joinMade(token: string, body: JoinMade): Promise<JoinPublic> {
		return this.call('POST', `/api/devices/join/${encodeURIComponent(token)}/made`, joinPublicSchema, body);
	}
	setQuiet(body: QuietHoursChange): Promise<{ ok: true }> {
		return this.call('POST', '/api/push/quiet', okAnswerSchema, body);
	}
	phonePasskey(): Promise<PhonePasskey> {
		return this.call('GET', '/api/devices/phone-passkey', phonePasskeySchema);
	}
	phoneCheckOptions(): Promise<RequestTicket> {
		return this.call('POST', '/api/devices/passkey/phone-check-options', requestTicketSchema, {});
	}
	/** A phone's passkey answer (over the browser's QR code), swapped for the one-time code a change sends as its PIN. */
	async phoneCheck(ticket: string, credential: PasskeyAssertion): Promise<string> {
		return (
			await this.call('POST', '/api/devices/passkey/phone-check', passkeyCheckAnswerSchema, {
				ticket,
				credential,
			})
		).code;
	}

	/* Run › Layout (layouts brief, approved 7 Dec 2026) */
	/** One environment's layout and plan, its servers, the live release and the move runs. */
	layout(projectId: string, repoId: string, environment: string): Promise<VendorAnswer<LayoutView>> {
		return this.call(
			'GET',
			`/api/projects/${projectId}/repos/${repoId}/layout/${environment}`,
			layoutViewAnswerSchema,
			undefined,
			180_000,
		) as Promise<VendorAnswer<LayoutView>>;
	}
	/** A rearranged layout, planned by the deploy's own code. */
	planLayout(projectId: string, repoId: string, environment: string, layout: LayoutFile): Promise<LayoutPlanAnswer> {
		const path = `/api/projects/${projectId}/repos/${repoId}/layout/${environment}/plan`;
		return this.call('POST', path, layoutPlanAnswerSchema, { layout }, 60_000);
	}
	/** Save layout · device check: new servers' names into Infisical and the layout's pull request. */
	saveLayout(
		projectId: string,
		repoId: string,
		environment: string,
		pin: string,
		layout: LayoutFile,
	): Promise<LayoutDone> {
		const path = `/api/projects/${projectId}/repos/${repoId}/layout/${environment}/save`;
		return this.call('POST', path, layoutDoneSchema, { pin, layout }, 180_000);
	}
	/** Plan only: the Deploy workflow's plan of the branch's layout. */
	planOnlyLayout(projectId: string, repoId: string, environment: string): Promise<LayoutDone> {
		const path = `/api/projects/${projectId}/repos/${repoId}/layout/${environment}/plan-only`;
		return this.call('POST', path, layoutDoneSchema, {}, 60_000);
	}
	/** Move a part…, Stop and put back, Undo move and Remove old copy, each with the device check. */
	layoutAction(
		projectId: string,
		repoId: string,
		environment: string,
		action: 'move' | 'stop' | 'undo' | 'remove-old',
		body: LayoutMove | { pin: string; runId: number } | { pin: string; part: string },
	): Promise<LayoutDone> {
		const path = `/api/projects/${projectId}/repos/${repoId}/layout/${environment}/${action}`;
		return this.call('POST', path, layoutDoneSchema, body, 120_000);
	}
}

/** A part's answer: how many parts came so far, of how many. */
const okPartSchema = z.object({ received: z.number(), parts: z.number() });
