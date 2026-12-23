---
title: Saha Textile Developer Portal
slug: /
description: Private developer portal for Saha Textile.
status: implemented
audience: [beginner, frontend, backend, operator]
last_verified: '2026-12-23'
source_of_truth:
    - apps/developer-portal/src
    - apps/developer-portal/plugins
    - packages/adapters-db-mongo/src/models
    - docs/_data/portal-manifest.json
    - docs/_data/instruments/first-flight.json
hide_title: true
hide_table_of_contents: true
---

import { ArchitectureReactor } from '@site/src/components/ArchitectureReactor';

<section className="portalHero portalHero--dashboard">
	<div className="portalHero__content">
		<p className="portalEyebrow">Developer portal</p>
		<h1>Build, understand and operate Saha Textile.</h1>
		<div className="portalHero__lede">
			The manual of the Saha Textile platform: guides for the people who use the admin, the design and behaviour of every part for the people who build it, and the procedures and references for the people who run it.
		</div>
		<div className="portalHero__actions">
			<a className="portalButton portalButton--primary" href="/getting-started/first-flight">Start the guided tour</a>
			<a className="portalButton portalButton--secondary" href="/getting-started/choose-your-path">Choose a reading path</a>
			<a className="portalButton portalButton--secondary" href="/guides/overview">Open the guides</a>
		</div>
	</div>
</section>

<ArchitectureReactor />

<section className="portalDashboardSection">
	<div className="portalDashboardSection__heading">
		<p className="portalEyebrow">Use the software</p>
		<h2>Learn a task in the admin, step by step.</h2>
		<p>Guides for the people who run the shop, grouped by the work they do. No knowledge of the code is needed.</p>
	</div>
	<div className="portalPathGrid" aria-label="Guides for people who use the admin">
		<a className="portalPathCard" href="/guides/overview">
			<span>Guides · Start</span>
			<h3>All guides, by role</h3>
			<p>What each guide covers, the roles the admin starts with, and which guides each role needs.</p>
		</a>
		<a className="portalPathCard" href="/guides/sell-at-the-counter">
			<span>Selling · Do</span>
			<h3>Sell at the counter</h3>
			<p>Bill a customer in the shop, take cash, UPI or card, and print the tax invoice.</p>
		</a>
		<a className="portalPathCard" href="/guides/pack-invoice-and-ship-an-order">
			<span>Orders · Do</span>
			<h3>Pack, invoice and ship an order</h3>
			<p>Take a paid order from Placed to Delivered.</p>
		</a>
		<a className="portalPathCard" href="/guides/month-end-for-the-accountant">
			<span>Books · Do</span>
			<h3>Month end for the accountant</h3>
			<p>Bring a month of the books to a close, then lock it.</p>
		</a>
	</div>
</section>

<section className="portalDashboardSection">
	<div className="portalDashboardSection__heading">
		<p className="portalEyebrow">Build and change it</p>
		<h2>Understand a part before changing it.</h2>
		<p>Each section explains one part of the platform: what it does, how it is built and how to extend it.</p>
	</div>
	<div className="portalPathGrid" aria-label="Sections of the portal for developers">
		<a className="portalPathCard" href="/architecture/system-overview">
			<span>Architecture · Orient</span>
			<h3>System overview</h3>
			<p>The applications, the core, ports and adapters, and the dependency rule.</p>
		</a>
		<a className="portalPathCard" href="/business-flows/overview">
			<span>Journeys · Follow</span>
			<h3>Business journeys</h3>
			<p>What a shopper or a member of staff does, end to end, with the rules each step follows.</p>
		</a>
		<a className="portalPathCard" href="/storefront/overview">
			<span>Storefront · Build</span>
			<h3>The public shop</h3>
			<p>What a shopper can do, and how the server-rendered Angular application is built.</p>
		</a>
		<a className="portalPathCard" href="/admin/overview">
			<span>Admin · Build</span>
			<h3>The back office</h3>
			<p>Every screen of the admin menu, and how the admin application is built.</p>
		</a>
		<a className="portalPathCard" href="/accounts/overview">
			<span>Accounts · Understand</span>
			<h3>Accounts and tax</h3>
			<p>The books, money, sales and purchase documents, GST, TDS and e-invoices.</p>
		</a>
		<a className="portalPathCard" href="/payroll/overview">
			<span>Payroll · Understand</span>
			<h3>Payroll and attendance</h3>
			<p>Employees, attendance and leave, payroll runs and statutory returns.</p>
		</a>
		<a className="portalPathCard" href="/backend/overview">
			<span>Backend · Build</span>
			<h3>Backend platform</h3>
			<p>Requests, contracts, the core domain, adapters, security, queues, search, pictures and messages.</p>
		</a>
		<a className="portalPathCard" href="/payments">
			<span>Payments · Integrate</span>
			<h3>Payment gateways</h3>
			<p>Each provider's own documentation and the calls the project makes.</p>
		</a>
	</div>
</section>

<section className="portalDashboardSection">
	<div className="portalDashboardSection__heading">
		<p className="portalEyebrow">Interactive maps</p>
		<h2>Explore the system.</h2>
		<p>Maps drawn from maintained data. Select a part to see what it does and where it is documented.</p>
	</div>
	<div className="portalPathGrid" aria-label="Interactive maps of the platform">
		<a className="portalPathCard" href="/business-flows/overview">
			<span>Journeys · Explore</span>
			<h3>Journey atlas</h3>
			<p>Select a journey and compare existing code, target design and failure recovery.</p>
		</a>
		<a className="portalPathCard" href="/backend/overview">
			<span>Backend · Explore</span>
			<h3>Request atlas</h3>
			<p>Catalogue, commerce, identity, operations and platform request paths.</p>
		</a>
		<a className="portalPathCard" href="/backend/request-lifecycle">
			<span>Backend · Trace</span>
			<h3>Flight simulator</h3>
			<p>One checkout request followed through every stage.</p>
		</a>
		<a className="portalPathCard" href="/storefront/application-atlas">
			<span>Storefront · Explore</span>
			<h3>Storefront atlas</h3>
			<p>Every route of the shop, with its status and where it is documented.</p>
		</a>
		<a className="portalPathCard" href="/admin/application-atlas">
			<span>Admin · Explore</span>
			<h3>Admin atlas</h3>
			<p>The capabilities of the admin, filtered by status.</p>
		</a>
		<a className="portalPathCard" href="/database/schema-nebula">
			<span>Data · Explore</span>
			<h3>Schema Nebula</h3>
			<p>Existing and planned collections and their relationships.</p>
		</a>
	</div>
</section>

<section className="portalDashboardSection">
	<div className="portalDashboardSection__heading">
		<p className="portalEyebrow">Operate it</p>
		<h2>Release, run and recover.</h2>
		<p>How the platform is packaged, deployed, watched and brought back.</p>
	</div>
	<div className="portalPathGrid" aria-label="Operations documentation">
		<a className="portalPathCard" href="/deployment/overview">
			<span>Deployment · Release</span>
			<h3>Deployment</h3>
			<p>Images, the release pipeline, hosting, deploys and rollback.</p>
		</a>
		<a className="portalPathCard" href="/operations/overview">
			<span>Operations · Run</span>
			<h3>Runbooks and configuration</h3>
			<p>Operational tools, background jobs, secrets, settings, backups and restore.</p>
		</a>
		<a className="portalPathCard" href="/tooling/release-console">
			<span>Console · Operate</span>
			<h3>Release Console</h3>
			<p>The dashboard that deploys, rolls back and watches each environment.</p>
		</a>
		<a className="portalPathCard" href="/troubleshooting/overview">
			<span>Problems · Fix</span>
			<h3>Troubleshooting</h3>
			<p>Common problems by symptom, with the likely cause and the fix.</p>
		</a>
	</div>
</section>

<section className="portalDashboardSection">
	<div className="portalDashboardSection__heading">
		<p className="portalEyebrow">Reference</p>
		<h2>Look something up.</h2>
		<p>Tables of names: commands, settings, words and routes, and the references generated from the source code.</p>
	</div>
	<div className="portalPathGrid" aria-label="Reference pages">
		<a className="portalPathCard" href="/reference/commands">
			<span>Commands · Reference</span>
			<h3>Commands</h3>
			<p>Every pnpm command a developer or operator runs, by task.</p>
		</a>
		<a className="portalPathCard" href="/operations/environment-variables">
			<span>Settings · Reference</span>
			<h3>Environment variables</h3>
			<p>Every setting by name: its purpose, its reader and whether a deploy may run without it.</p>
		</a>
		<a className="portalPathCard" href="/reference/glossary">
			<span>Words · Reference</span>
			<h3>Glossary</h3>
			<p>The project's own words, each with the page that explains it.</p>
		</a>
		<a className="portalPathCard" href="/api/route-inventory">
			<span>API · Reference</span>
			<h3>Route inventory</h3>
			<p>Every API route with its access rule.</p>
		</a>
		<a className="portalPathCard" href="/tools/scalar">
			<span>API · Reference</span>
			<h3>Scalar</h3>
			<p>HTTP operations and test requests.</p>
		</a>
		<a className="portalPathCard" href="/tools/database-catalogue">
			<span>Data · Reference</span>
			<h3>Database catalogue</h3>
			<p>Models, fields and indexes.</p>
		</a>
		<a className="portalPathCard" href="/tools/storybook">
			<span>UI · Reference</span>
			<h3>Storybook</h3>
			<p>Storefront, admin and shared components.</p>
		</a>
		<a className="portalPathCard" href="/tools/typedoc">
			<span>Types · Reference</span>
			<h3>TypeDoc</h3>
			<p>Exported contracts and ports.</p>
		</a>
	</div>
</section>

<section className="portalDashboardSection">
	<div className="portalDashboardSection__heading">
		<p className="portalEyebrow">Role-based entry</p>
		<h2>Choose a reading path for your role.</h2>
		<p>Each path gives an ordered reading list and the checks to run.</p>
	</div>
	<div className="portalPathGrid" aria-label="Developer portal entry paths">
		<a className="portalPathCard" href="/getting-started/beginner-path">
			<span>01 · Learn</span>
			<h3>New to the project</h3>
			<p>Vocabulary, applications, architecture and a safe first contribution.</p>
		</a>
		<a className="portalPathCard" href="/getting-started/frontend-path">
			<span>02 · Build</span>
			<h3>Frontend developer</h3>
			<p>Angular routes, UI state, server state and components.</p>
		</a>
		<a className="portalPathCard" href="/getting-started/backend-path">
			<span>03 · Integrate</span>
			<h3>Backend developer</h3>
			<p>Contracts, domain ports, NestJS composition and persistence adapters.</p>
		</a>
		<a className="portalPathCard" href="/getting-started/operator-path">
			<span>04 · Operate</span>
			<h3>Platform operator</h3>
			<p>Deployment, runtime, recovery and troubleshooting.</p>
		</a>
	</div>
</section>

<section className="portalNext">
	<a href="/getting-started/first-flight">Start the guided tour</a>
	<a href="/getting-started/overview">How the portal is organised</a>
	<a href="/governance/status-model">Page statuses</a>
	<a href="/governance/contribution-standard">Writing standard</a>
</section>
