import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';

import { AccountCodes } from './accounts/account-codes.js';
import { AccountsController } from './accounts/accounts.controller.js';
import { AccountsService } from './accounts/accounts.service.js';
import { AccountsStore } from './accounts/accounts-store.js';
import { AgentRegistry } from './agents/agent-registry.js';
import { AgentSockets } from './agents/agent-sockets.js';
import { AgentPinController } from './agents/agent-pin.controller.js';
import { AgentsController } from './agents/agents.controller.js';
import { PinOffers } from './agents/pin-offers.js';
import { AppFilesController } from './app-files/app-files.controller.js';
import { BalancingDescriber } from './balancing/balancing-describe.js';
import { BalancingController } from './balancing/balancing.controller.js';
import { BalancingService } from './balancing/balancing.service.js';
import { CoverageController } from './code-coverage/coverage.controller.js';
import { CoverageService } from './code-coverage/coverage.service.js';
import { FamiliesController } from './families/families.controller.js';
import { FamiliesService } from './families/families.service.js';
import { FamiliesG2Controller } from './families/families-g2.controller.js';
import { FamiliesG2Service } from './families/families-g2.service.js';
import { FamilyChecks } from './families/family-checks.js';
import { FamilyReads } from './families/family-reads.js';
import { FamilyReadsController } from './families/family-reads.controller.js';
import { ConsoleMoveController } from './console-move/console-move.controller.js';
import { ConsoleMove } from './console-move/console-move.service.js';
import { LayoutsController } from './layouts/layouts.controller.js';
import { LayoutsService } from './layouts/layouts.service.js';
import { LayoutPlanner } from './layouts/layout-planner.js';
import { LayoutSettle } from './layouts/layout-settle.js';
import { MoveWatch } from './layouts/move-watch.js';
import { DevicesStore } from './devices/devices-store.js';
import { DeviceJoins } from './devices/device-joins.js';
import { DeviceJoinsController } from './devices/device-joins.controller.js';
import { DevicesController } from './devices/devices.controller.js';
import { DevicesService } from './devices/devices.service.js';
import { HealthController } from './health/health.controller.js';
import { KeySourceService, keyFileValues } from './keys/key-source.js';
import { LocalStackController } from './local-stack/local-stack.controller.js';
import { LocalAlerts } from './local/local-alerts.js';
import { RequestLog } from './local/request-log.js';
import { LocalController } from './local/local.controller.js';
import { StatsCollector } from './local/stats-collector.js';
import { LocalStackService } from './local-stack/local-stack.service.js';
import { CloudChangeController } from './lock/cloud-change.controller.js';
import { CloudChangeInterceptor, CloudConfirm } from './lock/cloud-confirm.js';
import { CloudDescriber } from './lock/cloud-describe.js';
import { LockController } from './lock/lock.controller.js';
import { LockService } from './lock/lock.service.js';
import { SessionGuard } from './lock/session.guard.js';
import { AttentionService } from './projects/attention.service.js';
import { ProjectsController } from './projects/projects.controller.js';
import { ProjectsService } from './projects/projects.service.js';
import { ServerDeployController } from './projects/server-deploy.controller.js';
import { ServerRestartController } from './projects/server-restart.controller.js';
import { VendorReadsService } from './projects/vendor-reads.service.js';
import { HelperErrorFilter } from './runner/helper-error.filter.js';
import { RunnerClient } from './runner/runner-client.js';
import { DropletJobs } from './servers/droplet-jobs.js';
import { EnvTagsController, ServersController, SshListController } from './servers/servers.controller.js';
import { RotationController } from './projects/rotation.controller.js';
import { ScalingActivity } from './scaling/scaling-activity.js';
import { ScalingController } from './scaling/scaling.controller.js';
import { ScalingService } from './scaling/scaling.service.js';
import { LocalDbReportController, ServerStateController } from './servers/server-state.controller.js';
import { TracesController, TracingController } from './local/traces.controller.js';
import { WhoInterceptor } from './lock/who.interceptor.js';
import { ConsoleStore } from './store/console-store.js';
import { ProductsController } from './products/products.controller.js';
import { ProductsService } from './products/products.service.js';
import { PushController } from './push/push.controller.js';
import { PushEvents } from './push/push-events.js';
import { PushInboxController } from './push/push-inbox.controller.js';
import { PushService } from './push/push.service.js';
import { CodeController } from './code/code.controller.js';
import { CodeService } from './code/code.service.js';
import { PullsController } from './pulls/pulls.controller.js';
import { PullsService } from './pulls/pulls.service.js';
import { RepoCopy } from './pulls/repo-copy.js';
import { AccessCheck } from './server-mode/access-check.js';
import { ConsoleSnapshots } from './server-mode/console-snapshots.js';
import { ConsoleModeController } from './server-mode/console-mode.controller.js';
import { FleetRemote } from './server-mode/fleet-remote.js';
import { InfisicalIdentity } from './server-mode/infisical-identity.js';
import { PublicAddress } from './server-mode/public-address.js';
import { ServerSettings, readServerEnv, withFleetKeys } from './server-mode/server-env.js';

@Module({
	controllers: [
		CoverageController,
		ProductsController,
		HealthController,
		LockController,
		// Accounts, each person's Profile, and the page a joining code opens (brief "Console Sign-in and Access").
		AccountsController,
		LocalStackController,
		ProjectsController,
		PullsController,
		CodeController,
		ServerDeployController,
		ServerRestartController,
		ServersController,
		SshListController,
		EnvTagsController,
		RotationController,
		ServerStateController,
		LocalDbReportController,
		TracesController,
		TracingController,
		LocalController,
		AgentsController,
		AppFilesController,
		ConsoleModeController,
		ConsoleMoveController,
		// Run › Layout and Move… (layouts brief, approved 7 Dec 2026).
		LayoutsController,
		DevicesController,
		// Add another device by QR code (devices brief 2 · A).
		DeviceJoinsController,
		PushController,
		PushInboxController,
		// The screen families' live pictures (Servers Anywhere brief R2).
		FamiliesController,
		// The remaining screen families' reads (round 7 Dec, part G, G1).
		FamilyReadsController,
		// Spaces sizes, alert policies' checks, security events and the bill (round 7 Dec, part G, G2).
		FamiliesG2Controller,
		// What a cloud change does before it is confirmed on the console's server (round 7 Dec, part A).
		CloudChangeController,
		// An agent's key made on the Mac, its public half pinned on the console's server (round 7 Dec, Q10 A).
		AgentPinController,
		// Run › Load balancing and Server rotation, and Scaling (droplet brief Part 1, Part 6 and Part 7).
		BalancingController,
		ScalingController,
	],
	providers: [
		CoverageService,
		ConsoleStore,
		ProductsService,
		AccountsStore,
		AccountCodes,
		AccountsService,
		LockService,
		LocalStackService,
		ProjectsService,
		VendorReadsService,
		PullsService,
		CodeService,
		// The console API's own copies of repositories, in its data folder (pull request page, Q2).
		{ provide: RepoCopy, useFactory: () => new RepoCopy() },
		// The server-only settings (Servers Anywhere brief, C1), checked once at start; none is set on the Mac but the
		// Fleet reader, which may come from the key file (CONSOLE_FLEET_*, owner 7 Dec 2026).
		{ provide: ServerSettings, useFactory: () => readServerEnv(withFleetKeys(process.env, keyFileValues())) },
		AccessCheck,
		// The console's own volume, snapshotted daily on its server, seven kept (README "On its own server").
		ConsoleSnapshots,
		InfisicalIdentity,
		FleetRemote,
		AttentionService,
		KeySourceService,
		RunnerClient,
		StatsCollector,
		LocalAlerts,
		AgentRegistry,
		AgentSockets,
		BalancingService,
		BalancingDescriber,
		ScalingService,
		ScalingActivity,
		// Move the console between its server and the Mac (Servers Anywhere brief C1, owner msg 39).
		ConsoleMove,
		// The console's public address (console.sahatextile.com), on its server and on the Mac.
		PublicAddress,
		LayoutsService,
		LayoutPlanner,
		LayoutSettle,
		// The 30-minute watch after a data move's switch, which puts a worse move back (round-7 brief part C).
		MoveWatch,
		RequestLog,
		DropletJobs,
		// Devices, passkeys and push alerts (Servers Anywhere brief D4, D5, D2.8).
		DevicesStore,
		DevicesService,
		DeviceJoins,
		PushService,
		// Pushes that are not alerts: deploy runs, certificates, the weekly list of accepted layout warnings (D2.8).
		PushEvents,
		FamiliesService,
		FamiliesG2Service,
		FamilyChecks,
		FamilyReads,
		{ provide: APP_FILTER, useClass: HelperErrorFilter },
		{ provide: APP_GUARD, useClass: SessionGuard },
		// Every audit line a request writes names its person; before CloudChange, whose wait writes some.
		{ provide: APP_INTERCEPTOR, useClass: WhoInterceptor },
		// On the console's server a cloud change waits 5 s, for its own request only, and is pushed (round 7 Dec, A).
		CloudDescriber,
		CloudConfirm,
		PinOffers,
		{ provide: APP_INTERCEPTOR, useClass: CloudChangeInterceptor },
	],
})
export class AppModule {}
