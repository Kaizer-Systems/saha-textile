// The database's members (F-MONGO-SET; owner pick R3-C a), run by mongosh from bin/lib.sh. Its settings come in the
// environment, set by lib.sh from the release's layout/server.env:
//   MODE           prepare (ensure_database: inside this server's mongo container, logged in to it as the
//                  administrator) or roll (roll_database: a one-off container of the database's image, with no
//                  database of its own)
//   MEMBER         this server's member, host:port (mongo:27017 on a single server)
//   MEMBERS        every member in the layout's order, host:port,…; empty for a database of one member
//   NEVER_LEADS    the members that vote but never become the primary (priority 0)
//   APP_DATABASE, APP_USER   the shop's database and its login (prepare)
//   JOIN_SECONDS   how long a new member may take to copy the data and become a secondary (3600)
//   ROLL_SECONDS   how long a member may take to come back after a restart (300)
//
// prepare: starts the set only on the layout's first member, and only when no other member already holds one; every
// other member is added by the primary, one at a time, when its own server's data wave runs (in the layout's order),
// and waits until it has copied the data. Priorities follow NEVER_LEADS (a primary that must stop leading steps down
// first). Members the layout no longer lists are removed one at a time by the last member's wave, after every member
// was added. Then the app's login and the Release Console's monitor login are set on the primary.
//
// roll: restarts every member once for a new keyfile, secondaries first, then the primary steps down and restarts.
// A member stops with the shutdown command and comes back by itself (Compose's restart: unless-stopped); its new
// process is told apart by the process id in its hello answer.
//
// It prints nothing a log may not hold: member names are server names; no password or key.
/* global db, Mongo, print, sleep */
const fs = require('fs');

const env = process.env;
const list = (value) =>
	String(value || '')
		.split(',')
		.map((item) => item.trim())
		.filter(Boolean);
const me = env.MEMBER;
const wanted = list(env.MEMBERS);
const neverLeads = list(env.NEVER_LEADS);
const secret = (name) => fs.readFileSync(`/run/secrets/${name}`, 'utf8').trim();
const STEP_MS = 1000;

/** The administrator's connection to one member by its name, never through the set. */
function connectTo(host) {
	const login = `${encodeURIComponent(secret('mongo-root-username'))}:${encodeURIComponent(secret('mongo-root-password'))}`;
	return new Mongo(
		`mongodb://${login}@${host}/admin?authSource=admin&directConnection=true&serverSelectionTimeoutMS=5000`,
	).getDB('admin');
}

/** The connection commands for `host` go to: this server's own login when it is this member (prepare). */
const on = (host) => (host === me && env.MODE === 'prepare' ? db : connectTo(host));

/**
 * A command's answer from a member (by name) or a connection, or null when it is refused or not reached.
 * The answer is held before it is returned: mongosh runs a script's calls asynchronously and does not wait for a call
 * returned straight from inside a try, so its error would pass the catch (database-members.test.mjs runs this in the
 * database's own image).
 */
function attempt(target, command) {
	try {
		const answer = (typeof target === 'string' ? on(target) : target).adminCommand(command);
		return answer;
	} catch (error) {
		return null;
	}
}

/** A member's hello, or null when it does not answer. */
const helloOf = (host) => attempt(host, { hello: 1 });

/** Waits until test() answers something, at most `seconds`; answers it, or null. */
function waitFor(test, seconds) {
	for (let waited = 0; waited <= seconds * 1000; waited += STEP_MS) {
		const answer = test();
		if (answer) return answer;
		sleep(STEP_MS);
	}
	return null;
}

/** The primary among this member and the others the layout lists, by name, or null. */
function findPrimary() {
	// roll runs with no database of its own, so it asks every member, this server's too.
	const own = env.MODE === 'prepare' ? attempt(db, { hello: 1 }) : null;
	if (own && own.isWritablePrimary) return me;
	if (own && own.primary) return own.primary;
	for (const host of wanted) {
		if (host === me && own) continue;
		const answer = helloOf(host);
		if (answer && answer.isWritablePrimary) return host;
	}
	return null;
}

function configOf(target) {
	return target.adminCommand({ replSetGetConfig: 1 }).config;
}

/** One reconfig, the version moved on; MongoDB waits for most members to hold it. */
function reconfig(target, config, force) {
	config.version += 1;
	target.adminCommand({ replSetReconfig: config, force: force === true });
}

const priorityOf = (host) => (neverLeads.includes(host) ? 0 : 1);

/** The state of `host` (1 primary, 2 secondary) in the primary's view. */
function stateOf(primary, host) {
	const status = attempt(primary, { replSetGetStatus: 1 });
	const member = status ? status.members.find((item) => item.name === host) : null;
	return member ? member.state : 0;
}

/** Asks the primary to step down and waits for another one; answers the new primary. */
function stepDown(primary) {
	attempt(primary, { replSetStepDown: 60, secondaryCatchUpPeriodSecs: 15 });
	const next = waitFor(() => {
		const found = findPrimary();
		return found && found !== primary ? found : null;
	}, 60);
	if (!next) throw new Error(`${primary} stepped down, but no other member became the primary.`);
	return next;
}

/** A database of one member: started once, and renamed when its name changed (a move, or a first layout). */
function prepareOne() {
	const status = attempt(db, { replSetGetStatus: 1 });
	if (!status) db.adminCommand({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: me }] } });
	const config = attempt(db, { replSetGetConfig: 1 });
	if (status && config && config.config.members.length === 1 && config.config.members[0].host !== me) {
		const renamed = config.config;
		renamed.members[0].host = me;
		reconfig(db, renamed, !db.hello().isWritablePrimary);
	}
	if (!waitFor(() => db.hello().isWritablePrimary, 30)) throw new Error('The replica set has no primary.');
	return db;
}

/** A database of several members, from this member's own wave. Answers the primary's connection. */
function prepareSet() {
	const own = attempt(db, { replSetGetConfig: 1 });
	// A one-member set whose member was named for a single server (or before a move) carries this server's name first.
	if (own && own.config.members.length === 1 && own.config.members[0].host !== me) prepareOne();
	let primary = findPrimary();
	if (!primary && own) primary = waitFor(findPrimary, 60);
	if (!primary) {
		if (me !== wanted[0]) {
			throw new Error(`No member of the database answers as its primary, and ${me} is not its first member.`);
		}
		for (const host of wanted) {
			if (host !== me && attempt(host, { replSetGetConfig: 1 })) {
				throw new Error(`${host} already holds a replica set with no primary: the set is not started again.`);
			}
		}
		db.adminCommand({ replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: me }] } });
		primary = waitFor(() => (db.hello().isWritablePrimary ? me : null), 60);
		if (!primary) throw new Error('The replica set has no primary.');
	}
	let config = configOf(on(primary));
	if (!config.members.some((member) => member.host === me)) {
		const id = Math.max(...config.members.map((member) => member._id)) + 1;
		config.members.push({ _id: id, host: me, priority: priorityOf(me), votes: 1 });
		reconfig(on(primary), config);
		print(`Database: ${me} added; copying the data`);
		const seconds = Number(env.JOIN_SECONDS || 3600);
		if (!waitFor(() => stateOf(primary, me) === 2, seconds)) {
			throw new Error(`${me} did not finish copying the data within ${seconds} seconds.`);
		}
		config = configOf(on(primary));
	}
	// A primary that must stop leading (marked neverLeads, or leaving the layout) steps down when another can lead.
	const leaving = !wanted.includes(primary);
	if ((leaving && me === wanted.at(-1)) || priorityOf(primary) === 0) {
		const others = config.members.filter((member) => member.host !== primary && wanted.includes(member.host));
		if (others.some((member) => priorityOf(member.host) > 0 && stateOf(primary, member.host) === 2)) {
			primary = stepDown(primary);
			config = configOf(on(primary));
		} else if (leaving) {
			throw new Error(`${primary} leaves the layout but is the primary, and no other member can take over.`);
		}
	}
	const changed = config.members.filter(
		(member) =>
			wanted.includes(member.host) && member.priority !== priorityOf(member.host) && member.host !== primary,
	);
	if (changed.length > 0) {
		for (const member of changed) member.priority = priorityOf(member.host);
		reconfig(on(primary), config);
	}
	// Removals, one at a time, only once every member the layout lists was added (the last member's wave).
	if (me === wanted.at(-1)) {
		for (const member of configOf(on(primary)).members) {
			// The primary is always one the layout lists by now: a leaving primary stepped down above.
			if (wanted.includes(member.host)) continue;
			const next = configOf(on(primary));
			next.members = next.members.filter((item) => item.host !== member.host);
			reconfig(on(primary), next);
			print(`Database: ${member.host} removed`);
		}
	}
	return on(primary);
}

/** The app's login, and the Release Console's read-only monitor login when its password is set. */
function setLogins(target) {
	const appDb = target.getSiblingDB(env.APP_DATABASE);
	const password = secret('mongo-app-password');
	const roles = [{ role: 'readWrite', db: env.APP_DATABASE }];
	if (appDb.getUser(env.APP_USER)) appDb.updateUser(env.APP_USER, { pwd: password, roles });
	else appDb.createUser({ user: env.APP_USER, pwd: password, roles });
	const monitorFile = '/run/secrets/mongo-monitor-password';
	const monitorPassword = fs.existsSync(monitorFile) ? fs.readFileSync(monitorFile, 'utf8').trim() : '';
	if (!monitorPassword) return;
	const admin = target.getSiblingDB('admin');
	const role = 'saha_textile_monitor_role';
	const privileges = [
		{ resource: { db: env.APP_DATABASE, collection: 'system.profile' }, actions: ['find'] },
		{
			resource: { db: env.APP_DATABASE, collection: '' },
			actions: ['collStats', 'dbStats', 'indexStats', 'listCollections', 'listIndexes'],
		},
	];
	if (admin.getRole(role)) admin.updateRole(role, { privileges, roles: [] });
	else admin.createRole({ role, privileges, roles: [] });
	const monitorRoles = [
		{ role, db: 'admin' },
		{ role: 'clusterMonitor', db: 'admin' },
	];
	if (admin.getUser('saha_textile_monitor')) {
		admin.updateUser('saha_textile_monitor', { pwd: monitorPassword, roles: monitorRoles });
	} else admin.createUser({ user: 'saha_textile_monitor', pwd: monitorPassword, roles: monitorRoles });
}

/** Restarts one member and waits until its new process is back as a secondary or the primary. */
function restartMember(host) {
	const before = helloOf(host);
	if (!before) throw new Error(`${host} does not answer, so the members are not restarted.`);
	attempt(host, { shutdown: 1, timeoutSecs: 15 });
	const seconds = Number(env.ROLL_SECONDS || 300);
	const back = waitFor(() => {
		const answer = helloOf(host);
		const fresh = answer && String(answer.topologyVersion.processId) !== String(before.topologyVersion.processId);
		return fresh && (answer.secondary || answer.isWritablePrimary);
	}, seconds);
	if (!back) throw new Error(`${host} did not come back within ${seconds} seconds of its restart.`);
	print(`Database: ${host} restarted`);
}

/** Every member restarted once, secondaries first, then the primary after it steps down. */
function roll() {
	const primary = findPrimary();
	if (!primary) throw new Error('No member of the database answers as its primary, so none is restarted.');
	const members = on(primary)
		.adminCommand({ replSetGetStatus: 1 })
		.members.map((member) => member.name);
	for (const host of members) if (host !== primary) restartMember(host);
	stepDown(primary);
	restartMember(primary);
}

if (env.MODE === 'roll') roll();
else setLogins(wanted.length > 1 ? prepareSet() : prepareOne());
