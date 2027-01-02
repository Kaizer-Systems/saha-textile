/**
 * The commands a change goes through on GitHub, in the order `pnpm pipeline:local` runs them on this
 * Mac (plan step 6). `.github/workflows/ci.yml` (with its action `test-area`) and `publish-images.yml` run each of these as a
 * `run:` line, or its `ci` form when the runners split the work, and `stages.test.mjs` (part of `pnpm test:scripts`, so CI too) fails when the two
 * drift apart: a listed command CI no longer runs, or a `pnpm`/`bash` command CI runs that is not
 * listed here or in CI_ONLY.
 */

/** Stage 1, the checks: the CI jobs' commands, in their order. */
export const CHECKS = [
	{ name: 'Lint and repository guards', run: 'pnpm lint:shop' },
	{ name: 'Script tests', run: 'pnpm test:scripts' },
	{ name: 'Types', run: 'pnpm typecheck:shop' },
	{ name: 'Workspace packages', run: 'pnpm turbo run build --filter="./packages/*"' },
	{ name: 'MongoDB', run: 'pnpm mongo:up' },
	{ name: 'Redis', run: 'pnpm redis:up' },
	// On GitHub a job for each area (scripts/test-report/areas.mjs), in parallel; here all of them, one after the other.
	{ name: 'Tests at 100% coverage', run: 'pnpm coverage', ci: 'pnpm coverage -- --area="$AREA" --tests' },
	{ name: 'Production builds', run: 'pnpm build:product-apps' },
	{ name: 'Browser tests on production builds', run: 'pnpm e2e:stack' },
	{ name: 'The admin and the shop on their development servers', run: 'node e2e/stack/dev-servers.mjs' },
	{
		name: 'The words of every PDF',
		run: 'RUN_PDF_IT=1 PDF_CHROMIUM_CHANNEL=chrome pnpm --filter @saha-textile/adapters-pdf-chromium --filter @saha-textile/api exec vitest run chromium-document-renderer.test prints-say-their-words',
	},
	{ name: 'Business flows with two of every part', run: 'pnpm e2e:stack -- --two-copies' },
	{
		name: 'Two search copies kept in step',
		run: 'pnpm --filter @saha-textile/api exec vitest run search-copies-two-servers',
	},
	{ name: 'Speed gate', run: 'pnpm e2e:stack -- --speed' },
];

/**
 * The nightly runs (`.github/workflows/two-copies-nightly.yml`, owner pick R3-F a): the pull-the-plug drill on the e2e
 * stack, and the split-server run on the production images, which also follows every layout change. `after` lists a
 * run's own follow-up commands (its logs on a failure, its clean-up). stages.test.mjs keeps the workflow in step.
 */
export const NIGHTLY = [
	{ name: 'Two of every part with plugs pulled', run: 'pnpm e2e:stack -- --two-copies --pull-the-plug', after: [] },
	{
		name: 'Three servers with plugs pulled',
		run: 'pnpm split-server:proof',
		after: ['pnpm split-server:proof logs', 'pnpm split-server:proof clean'],
	},
];

/** Stage 2: the production stack proof on throwaway values (publish-images.yml). */
export const PROOF = { name: 'Production stack proof', run: 'bash scripts/production-proof.sh' };

/**
 * Commands only a fresh GitHub runner needs: this Mac already has its packages, certificates and a
 * real apps/api/.env. The Release Console has its own job and is not part of the shop's pipeline.
 * The developer portal and the layouts have theirs too, which run `node` commands (the portal's needs the git history,
 * which a clean copy of a commit does not carry).
 */
export const CI_ONLY = ['pnpm install --frozen-lockfile', 'pnpm setup:local-https', 'pnpm check:console'];

/** The six stages, in order. */
export const STAGES = ['checks', 'proof', 'images', 'release', 'deploy', 'record'];
