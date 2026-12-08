#!/usr/bin/env node
/**
 * Infisical commands for this repository.
 *
 *   pnpm secrets:status                  every project
 *   pnpm secrets:status -- staging       one project: local (this computer, saha-textile-local),
 *                                        development, staging or production
 *   pnpm secrets:pull                    rewrite apps/api/.env from the local project (see pull.mjs)
 *   pnpm stack:env                       write docker/stack/env/ from the local project (see stack.mjs)
 *   pnpm secrets:setup-local             real logins for this Mac's services (see local-setup.mjs)
 *   pnpm secrets:generate -- staging     a server project's own secrets and server settings; reports
 *                                        only until --write (see server-secrets.mjs)
 *
 * `status` prints, per project and folder, how many settings are filled, which names are missing,
 * misspelt or due for deletion, and whether the project is ready for a release. Every command prints
 * names and counts only, never a value, so its output is safe to paste anywhere.
 *
 * They need the Infisical CLI signed in (`infisical login`) with access to the projects.
 */
import { exportFolder, exportProject } from './infisical.mjs';
import { SERVER_TIERS, TIERS, ROOT, SecretsError, describeError, loadInventory } from './inventory.mjs';
import { setupLocal, setupLocalMonitor } from './local-setup.mjs';
import { formatServerPlan, planServerSecrets, SERVER_ONLY } from './server-secrets.mjs';
import { applySecretChanges } from './write.mjs';
import { pullDevEnv, refreshBeforeDev } from './pull.mjs';
import { formatOtherFolder, formatReport, otherFolderReport, projectReport } from './render.mjs';
import { stackAddresses, stackApiSettings, writeStackEnv } from './stack.mjs';
import { checkAllowBlankNames, parseImagesFile, parseReleaseArgs, writeTierRelease } from './tier-release.mjs';
import { formatRotation, parseRotateArgs, planRotation } from './rotate.mjs';
import { readIfPresent } from './files.mjs';
import { AGENT_SETTINGS_FOLDER, agentKeyFolder, agentServerName } from './agent.mjs';

/** Notes from the Infisical CLI, said once at the end (for one, that it answered from its own copy). */
const notes = new Set();
// The API settings the local pipeline's release sets itself (the stack's services, hosts and proxy).
const PIPELINE_SETS = new Set(
	stackApiSettings(stackAddresses('443'), {
		redisPassword: '-',
		searchKey: '-',
		mongo: { appUser: '-', appPassword: '-' },
	}).keys(),
);

/** @param {string[]} args */
function status(args) {
	const wanted = args.filter((arg) => arg !== '--');
	const tiers = wanted.length === 0 || wanted.includes('all') ? TIERS : wanted;
	for (const tier of tiers) {
		if (tier === 'dev')
			throw new SecretsError(
				'"dev" was renamed on 2026-11-21: use "local" for this computer or "development" for a development server.',
			);
		if (!TIERS.includes(tier))
			throw new SecretsError(`Unknown project "${tier}". Use one of: ${TIERS.join(', ')}.`);
	}
	const inventory = loadInventory();
	const blocks = [];
	for (const tier of /** @type {Array<'local' | 'development' | 'staging' | 'production'>} */ (tiers)) {
		const project = inventory.projects[tier];
		const folders = exportProject(project, { notes });
		const lines = [
			formatReport(
				projectReport(folders, { tier, inventory, setByPipeline: PIPELINE_SETS }),
				`${project.name} (${project.environment})`,
			),
		];
		// Folders the shop never reads, such as the Release Console's keys: reported, never rendered.
		for (const group of inventory.otherFolders.filter((candidate) => candidate.tiers.has(tier))) {
			let values = null;
			try {
				values = exportFolder({
					projectId: project.projectId,
					environment: project.environment,
					folder: group.folder,
					notes,
				});
			} catch (error) {
				if (!(error instanceof SecretsError)) throw error;
			}
			lines.push(formatOtherFolder(otherFolderReport(group, values, folders)));
		}
		blocks.push(lines.join('\n'));
	}
	console.log(blocks.join('\n\n'));
}

/** @param {import('./inventory.mjs').Inventory} inventory */
function devApiReader(inventory) {
	const { projectId, environment } = inventory.projects.local;
	return () => exportFolder({ projectId, environment, folder: 'api', notes });
}

const PULL_FLAGS = new Set(['--auto', '--replace', '--dry-run']);

/** @param {string[]} args */
function pull(args) {
	const flags = args.filter((arg) => arg !== '--');
	const unknown = flags.filter((flag) => !PULL_FLAGS.has(flag));
	if (unknown.length > 0) throw new SecretsError(`Unknown option ${unknown[0]}. Use --dry-run or --replace.`);
	const inventory = loadInventory();
	const options = { root: ROOT, inventory, readApi: devApiReader(inventory) };
	if (flags.includes('--auto')) {
		console.log(refreshBeforeDev(options).lines.join('\n'));
		return;
	}
	const result = pullDevEnv({
		...options,
		replace: flags.includes('--replace'),
		dryRun: flags.includes('--dry-run'),
	});
	console.log(result.lines.join('\n'));
	if (result.outcome === 'kept') process.exitCode = 1;
}

function stackEnv() {
	const inventory = loadInventory();
	const { projectId, environment } = inventory.projects.local;
	const readInfrastructure = () => exportFolder({ projectId, environment, folder: 'infrastructure', notes });
	console.log(
		writeStackEnv({ root: ROOT, inventory, readApi: devApiReader(inventory), readInfrastructure }).join('\n'),
	);
}

/** @param {string[]} args */
function setupLocalCommand(args = []) {
	const flags = args.filter((arg) => arg !== '--');
	if (flags.some((flag) => flag !== '--monitor-only')) throw new SecretsError('The one option is --monitor-only.');
	const lines = flags.includes('--monitor-only') ? setupLocalMonitor({ root: ROOT }) : setupLocal({ root: ROOT });
	console.log(lines.join('\n'));
}

/**
 * One folder that may not exist, or null when it cannot be read: a missing folder is the usual case
 * for the server agent's (no agent enrolled yet), and the agent never stops a release.
 * @param {import('./inventory.mjs').Project} project
 * @param {string} folder
 */
function readOptionalFolder(project, folder) {
	try {
		return exportFolder({ projectId: project.projectId, environment: project.environment, folder, notes });
	} catch (error) {
		if (error instanceof SecretsError) return null;
		throw error;
	}
}

/**
 * The server agent's two folders for one server project: its key, and (only when there is a key) the
 * settings every agent of the project shares.
 * @param {import('./inventory.mjs').Project} project
 * @param {string} tier
 */
function agentFolders(project, tier) {
	const server = agentServerName(tier);
	const keys = readOptionalFolder(project, agentKeyFolder(server));
	const hasKey = (keys?.get('AGENT_KEY') ?? '').trim() !== '';
	return { server, keys, settings: hasKey ? readOptionalFolder(project, AGENT_SETTINGS_FOLDER) : null };
}

/**
 * `pnpm secrets:release -- <staging|production> --images <file> --out <empty folder>` (plan step 8):
 * the deploy job's release folder, read with the job's deploy identity (INFISICAL_TOKEN).
 * `--allow-blank NAME` (repeatable) lets the deploy go ahead with that required name blank.
 * The server agent rides along when the project holds /servers/<server>/AGENT_KEY (agent.mjs).
 * @param {string[]} args
 */
function release(args) {
	const { tier, imagesFile, out, allowBlank: allowBlankNames, rotate, restartDatabase } = parseReleaseArgs(args);
	const imagesText = readIfPresent(/** @type {string} */ (imagesFile));
	if (imagesText === null) throw new SecretsError('The images file is missing.');
	// Read before Infisical is asked for anything, so a bad file or name costs no sign-in.
	const images = parseImagesFile(imagesText);
	const inventory = loadInventory();
	const allowBlank = checkAllowBlankNames(allowBlankNames, inventory);
	const project = inventory.projects[/** @type {'development' | 'staging' | 'production'} */ (tier)];
	const folders = exportProject(project, { notes });
	const result = writeTierRelease({
		out: /** @type {string} */ (out),
		folders,
		inventory,
		tier: /** @type {'development' | 'staging' | 'production'} */ (tier),
		images,
		source: `${project.name} (${project.environment})`,
		allowBlank,
		rotation: { rotate, restartDatabase },
		agent: agentFolders(project, /** @type {string} */ (tier)),
	});
	// The deploy job keeps standard output to itself; a key whose agent was left out is said on standard error.
	if (result.agent?.warning) console.error(`WARNING: ${result.agent.warning}`);
	console.log(
		[
			`Release folder written for ${tier}. Next: bin/deploy.sh --check-only <folder>.`,
			...(result.agent ? [`  ${result.agent.line}`] : []),
			...(rotate
				? [
						`  Rotation allowed${restartDatabase ? ', with a database restart' : ''} (recorded in rotation.txt).`,
					]
				: []),
			...(result.deployedBlank.length > 0
				? [`  Deployed blank, as asked: ${result.deployedBlank.join(', ')} (recorded in allowed-blank.txt).`]
				: []),
			...result.notes.map((note) => `  ${note}`),
		].join('\n'),
	);
}

const GENERATE_FLAGS = new Set(['--write', '--replace-shared']);

/**
 * `pnpm secrets:generate -- <development|staging|production> [--write] [--replace-shared]`.
 * @param {string[]} args
 */
function generate(args) {
	const words = args.filter((arg) => arg !== '--');
	const flags = words.filter((word) => word.startsWith('--'));
	const unknown = flags.filter((flag) => !GENERATE_FLAGS.has(flag));
	if (unknown.length > 0) throw new SecretsError(`Unknown option ${unknown[0]}. Use --write or --replace-shared.`);
	const tiers = words.filter((word) => !word.startsWith('--'));
	if (tiers.length !== 1) throw new SecretsError('Name one project: development, staging or production.');
	const [tier] = tiers;
	// Checked before Infisical is asked for anything.
	if (!SERVER_TIERS.includes(tier)) throw new SecretsError(SERVER_ONLY);
	const inventory = loadInventory();
	const project = inventory.projects[tier];
	const folders = exportProject(project, { notes });
	const local = exportProject(inventory.projects.local, { notes });
	const write = flags.includes('--write');
	const { changes, report } = planServerSecrets({
		tier,
		folders,
		local,
		inventory,
		replaceShared: flags.includes('--replace-shared'),
	});
	const name = `${project.name} (${project.environment})`;
	if (!write || changes.length === 0) {
		console.log(formatServerPlan(report, { project: name, written: false }));
		return;
	}
	const results = applySecretChanges(changes, { inventory });
	const failed = results.filter((result) => !result.saved);
	// Read back: every name written is filled now, and none still equals this computer's value.
	const after = exportProject(project, { notes });
	const missing = changes
		.filter((change) => after[change.folder]?.get(change.name) !== change.value)
		.map((c) => c.name);
	console.log(formatServerPlan(report, { project: name, written: true }));
	for (const result of failed)
		console.log(`  Not saved: /${result.folder} (${result.names.join(', ')}): ${result.error}`);
	if (missing.length > 0) console.log(`  Read back different or missing: ${missing.join(', ')}`);
	else console.log(`  Read back: all ${changes.length} written names hold the new values.`);
	if (failed.length > 0 || missing.length > 0) process.exitCode = 1;
}

/**
 * `pnpm secrets:rotate -- <development|staging|production> --names <ids> [--no-grace] [--clear-previous] [--json]`.
 * @param {string[]} args
 */
function rotate(args) {
	const { tier, ids, grace, clearPrevious, json } = parseRotateArgs(args);
	const inventory = loadInventory();
	const project = inventory.projects[tier];
	const folders = exportProject(project, { notes });
	const at = new Date().toISOString();
	const { changes, report } = planRotation({ tier, ids, grace, clearPrevious, folders, at });
	const name = `${project.name} (${project.environment})`;
	if (changes.length === 0) {
		console.log(
			json ? JSON.stringify({ tier, project: project.name, at, ...report }) : `${name}\n  Nothing to change.`,
		);
		return;
	}
	const results = applySecretChanges(changes, { inventory });
	const failed = results.filter((result) => !result.saved);
	const after = exportProject(project, { notes });
	const different = changes
		.filter((change) => (after[change.folder]?.get(change.name) ?? '') !== change.value)
		.map((change) => change.name);
	if (json) {
		console.log(
			JSON.stringify({
				tier,
				project: project.name,
				at,
				...report,
				notSaved: failed.flatMap((result) => result.names),
				readBackDifferent: different,
			}),
		);
	} else {
		console.log(formatRotation(report, name));
		for (const result of failed)
			console.log(`  Not saved: /${result.folder} (${result.names.join(', ')}): ${result.error}`);
		if (different.length > 0) console.log(`  Read back different or missing: ${different.join(', ')}`);
		else console.log(`  Read back: all ${changes.length} written names hold what was written.`);
	}
	if (failed.length > 0 || different.length > 0) process.exitCode = 1;
}

const commands = { status, pull, 'stack-env': stackEnv, 'setup-local': setupLocalCommand, release, generate, rotate };

function main() {
	const [command, ...args] = process.argv.slice(2);
	const run = commands[/** @type {keyof typeof commands} */ (command)];
	if (!run) {
		console.error(
			'Usage: node scripts/secrets/cli.mjs status [local|development|staging|production] | pull [--dry-run|--replace] | stack-env | setup-local | release <tier> … | generate <development|staging|production> [--write] [--replace-shared] | rotate <development|staging|production> --names <ids> [--no-grace] [--clear-previous] [--json]',
		);
		process.exit(2);
	}
	try {
		run(args);
	} catch (error) {
		console.error(describeError(error));
		process.exitCode = 1;
	} finally {
		for (const note of notes) console.log(note);
	}
}

main();
