#!/usr/bin/env node
/**
 * The tools server's own agent (owner, 7 Dec 2026, msg 53 decision 8: "the console's own tools server gets its own
 * agent"), written by the tools deploy (.github/workflows/deploy-tools.yml) beside the console's files, the same way a
 * shop server's release carries its agent (scripts/secrets/agent.mjs, deploy.sh's sync_agent): only when Infisical
 * holds /servers/saha-textile-tools/AGENT_KEY. receive-console.sh then starts or updates the agent; without the key
 * the folder has no agent/ and an agent still running there is stopped (its key may have been revoked).
 *
 *   node scripts/release-console/tools-agent.mjs --image ghcr.io/<owner>/saha-textile-release-console-agent@sha256:… --out <dir>
 *
 *   agent/compose.yaml    docker/release-console-agent/compose.yaml, as it is
 *   agent/compose.env     AGENT_IMAGE, pinned by digest
 *   agent/env/agent.env   the agent's six settings (0600): it sends to the console's own address (CONSOLE_ORIGIN in
 *                         /tools), as server saha-textile-tools of environment `tools`, with that server's own Access
 *                         service token (AGENT_ACCESS_CLIENT_ID / _SECRET beside its key), so wherever the console
 *                         runs (this server or the Mac) the tools server's figures reach it
 *
 * Values come from Infisical saha-textile-tools · prod, folders /servers/saha-textile-tools and /tools, read as the tools
 * environment's deploy identity. Nothing is printed but names; the agent never fails the deploy.
 */
import { readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { AGENT_COMPOSE_FILE, AGENT_ENV_FILE, agentKeyFolder, buildAgentPart } from '../secrets/agent.mjs';
import { exportFolder } from '../secrets/infisical.mjs';
import { ROOT, SecretsError, describeError, loadInventory, toolsProject } from '../secrets/inventory.mjs';

/** The tools server's name (as the console's Create droplet names it) and the environment its agent reports as. */
export const TOOLS_SERVER = 'saha-textile-tools';
export const TOOLS_ENVIRONMENT = 'tools';
/** AGENT_IMAGE's own file, so compose.env stays the console's image and sizes alone. */
export const AGENT_IMAGE_FILE = 'agent/compose.env';
/**
 * The marker for "Infisical could not be read this time": the folder carries agent/keep alone, and the tools server
 * leaves the agent it runs as it is (receive-console.sh). Only a key truly absent stops it; a flaky read never does.
 */
export const AGENT_KEEP_FILE = 'agent/keep';

export class ToolsAgentError extends Error {}

/**
 * The agent's files for the tools folder, or none (with the line that says why, and a warning when a key is there but
 * the agent is left out). `keys` is /servers/saha-textile-tools, null when it could not be read; `tools` is /tools.
 * @param {{ keys: Map<string, string> | null, tools: Map<string, string>, image: string | undefined,
 *   compose: () => string }} options
 */
export function toolsAgentFiles({ keys, tools, image, compose }) {
	const part = buildAgentPart({
		tier: TOOLS_ENVIRONMENT,
		server: TOOLS_SERVER,
		keys,
		settings: new Map([['AGENT_CONSOLE_URL', tools.get('CONSOLE_ORIGIN') ?? '']]),
		image,
		compose,
		source: 'saha-textile-tools',
	});
	if (part.image === null) return { files: new Map(), line: part.line, warning: part.warning };
	const files = new Map(part.files);
	files.set(AGENT_IMAGE_FILE, `AGENT_IMAGE=${part.image}\n`);
	return {
		files,
		line: `Server agent: in the tools folder for ${TOOLS_SERVER} (${AGENT_COMPOSE_FILE}, ${AGENT_ENV_FILE}, ${AGENT_IMAGE_FILE}).`,
		warning: null,
	};
}

/** Writes agent/keep alone into `out` (removing an agent/ left there): the tools server keeps the agent it runs. */
export function keepAgent(out) {
	rmSync(join(out, 'agent'), { recursive: true, force: true });
	mkdirSync(join(out, 'agent'), { recursive: true, mode: 0o700 });
	writeFileSync(join(out, AGENT_KEEP_FILE), '', { mode: 0o644 });
}

/**
 * Writes the agent's files into `out` (removing an agent/ left there), and answers what to say. Both folders come
 * from the console's own project (saha-textile-tools), through `exportImpl`. When Infisical cannot be read, the
 * folder carries agent/keep instead: no key read is not the same as no key.
 * @param {{ image?: string, out: string, root?: string, exportImpl?: typeof exportFolder }} options
 */
export function writeToolsAgent({ image, out, root = ROOT, exportImpl = exportFolder }) {
	const project = toolsProject(loadInventory(root));
	/** @param {string} folder */
	const from = (folder) => exportImpl({ projectId: project.projectId, environment: project.environment, folder });
	let keys;
	let tools;
	try {
		keys = from(agentKeyFolder(TOOLS_SERVER));
		tools = from('tools');
	} catch {
		keepAgent(out);
		return {
			line: `Server agent: Infisical could not be read for ${TOOLS_SERVER} this time, so the tools server keeps the agent it runs (${AGENT_KEEP_FILE}).`,
			warning: null,
		};
	}
	const made = toolsAgentFiles({
		keys,
		tools,
		image,
		compose: () => readFileSync(join(root, 'docker/release-console-agent/compose.yaml'), 'utf8'),
	});
	rmSync(join(out, 'agent'), { recursive: true, force: true });
	for (const [name, text] of made.files) {
		mkdirSync(join(out, name, '..'), { recursive: true, mode: 0o700 });
		writeFileSync(join(out, name), text, { mode: name === AGENT_ENV_FILE ? 0o600 : 0o644 });
	}
	return { line: made.line, warning: made.warning };
}

/** `--out <dir>`, and `--image <ref>` when this commit's agent image was found. */
export function parseArgs(argv) {
	const at = (flag) => {
		const i = argv.indexOf(flag);
		return i >= 0 ? argv[i + 1] : undefined;
	};
	const out = at('--out');
	if (!out) throw new ToolsAgentError('Use: tools-agent.mjs --out <dir> [--image <ref@sha256:…>]');
	const image = at('--image');
	return { image: image || undefined, out: resolve(out) };
}

/**
 * The program: never fails the deploy. A problem is one warning (names only); once the folder is known, an
 * unexpected one leaves agent/keep there, so the agent running on the tools server stays as it is.
 * @param {string[]} argv
 * @param {{ write?: typeof writeToolsAgent, keep?: typeof keepAgent, log?: (line: string) => void }} [deps]
 */
export function main(argv, { write = writeToolsAgent, keep = keepAgent, log = console.error } = {}) {
	let out = null;
	try {
		const args = parseArgs(argv);
		out = args.out;
		const said = write(args);
		log(said.line);
		if (said.warning) log(`WARNING: ${said.warning}`);
	} catch (error) {
		if (out) keep(out);
		log(
			`WARNING: the tools server's agent was not updated: ${
				error instanceof ToolsAgentError || error instanceof SecretsError ? error.message : describeError(error)
			}`,
		);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
