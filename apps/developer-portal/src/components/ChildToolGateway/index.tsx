/**
 * NEXT-GEN-UI · Child tool gateways
 * ----------------------------------------------------------------------------
 * WHAT: four independent symbolic bridge scenes and cinematic handoffs.
 * WHY: each generated child has its own visual identity; only navigation,
 * prefetch, accessibility, and recovery are shared.
 * HOW: tool-specific React scenes own their SVG vocabulary and six-second
 * transition story. Reduced-motion users bypass the cinematic delay.
 */

import React, { type PointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import styles from './styles.module.css';

export type ChildToolSymbol = 'component-forge' | 'type-lattice' | 'request-wormhole' | 'schema-observatory';

type ChildToolGatewayProps = {
	toolName: string;
	target: string;
	eyebrow: string;
	title: string;
	description: string;
	launchLabel: string;
	symbol: ChildToolSymbol;
};

type GatewayPersona = {
	mode: string;
	awakening: string;
	phases: [string, string, string, string];
};

const LAUNCH_DURATION_MS = 6000;
/** The scene settles to the plain canvas for this long before the child app is opened. */
const SETTLE_MS = 260;

function gatewayPersona(symbol: ChildToolSymbol): GatewayPersona {
	switch (symbol) {
		case 'component-forge':
			return {
				mode: 'ZERO-G FABRICATION',
				awakening: 'Component Forge online',
				phases: [
					'Igniting fabrication rails',
					'Capturing interface primitives',
					'Infusing the shared theme core',
					'Deploying the component explorer',
				],
			};
		case 'type-lattice':
			return {
				mode: 'CONTRACT INTELLIGENCE',
				awakening: 'Type Lattice resolving',
				phases: [
					'Activating exported source',
					'Resolving type constraints',
					'Crystallising contract knowledge',
					'Unfolding the reference plane',
				],
			};
		case 'request-wormhole':
			return {
				mode: 'GOVERNED REQUEST CHANNEL',
				awakening: 'Request Wormhole opening',
				phases: [
					'Assembling the operation packet',
					'Clearing security gates',
					'Crossing the contract horizon',
					'Deploying the flight console',
				],
			};
		case 'schema-observatory':
			return {
				mode: 'PERSISTENCE TELEMETRY',
				awakening: 'Schema Observatory awake',
				phases: [
					'Opening the observatory',
					'Acquiring model signals',
					'Resolving schema data',
					'Projecting the source catalogue',
				],
			};
	}
}

function resolveChildEntry(target: string): string {
	return `${target.replace(/\/+$/u, '')}/index.html`;
}

function SceneTelemetry({ left, right }: { left: string; right: string }) {
	return (
		<div
			className={styles.sceneTelemetry}
			aria-hidden="true"
		>
			<span>{left}</span>
			<span>
				<i />
				{right}
			</span>
		</div>
	);
}

function ComponentForgeScene() {
	const primitives = [
		{ className: styles.forgeButton, label: 'BUTTON', path: 'M24 25h64', kind: 'button' },
		{ className: styles.forgeInput, label: 'INPUT', path: 'M18 24h78', kind: 'input' },
		{ className: styles.forgeCard, label: 'CARD', path: 'M18 19h80M18 36h50M18 53h66', kind: 'card' },
		{ className: styles.forgeNav, label: 'NAV', path: 'M17 22h20M48 22h20M79 22h20', kind: 'nav' },
		{ className: styles.forgeModal, label: 'MODAL', path: 'M20 18h76M20 34h54M20 50h32', kind: 'modal' },
	];

	return (
		<div
			className={`${styles.scene} ${styles.forgeScene}`}
			data-gateway-scene="true"
		>
			<div
				className={styles.forgeRail}
				aria-hidden="true"
			>
				<span />
				<span />
				<span />
			</div>
			<div className={styles.forgeCore}>
				<div className={styles.forgeCorePulse} />
				<div className={styles.forgeChassis}>
					<span className={styles.chassisSocket} />
					<span className={styles.chassisSocket} />
					<span className={styles.chassisSocket} />
					<span className={styles.chassisSocket} />
					<strong>
						THEME
						<br />
						CORE
					</strong>
					<small>UNIFIED TOKENS</small>
				</div>
				<div className={styles.forgeContext}>
					<span>STOREFRONT</span>
					<span>ADMIN</span>
					<span>SHARED</span>
				</div>
			</div>
			{primitives.map((primitive) => (
				<div
					className={`${styles.forgePrimitive} ${primitive.className}`}
					data-kind={primitive.kind}
					key={primitive.label}
				>
					<svg
						viewBox="0 0 116 70"
						aria-hidden="true"
					>
						<rect
							x="3"
							y="3"
							width="110"
							height="64"
							rx="10"
						/>
						<path d={primitive.path} />
					</svg>
					<span>{primitive.label}</span>
				</div>
			))}
			<div className={styles.forgeTokenStreams}>
				<span>COLOR</span>
				<span>TYPE</span>
				<span>SPACE</span>
				<span>DEPTH</span>
			</div>
			<SceneTelemetry
				left="INTERFACE ATOMS · 05"
				right="MAGNETIC FIELD LIVE"
			/>
		</div>
	);
}

function TypeLatticeScene() {
	const nodes = [
		{ x: 62, y: 68, label: 'interface' },
		{ x: 184, y: 44, label: 'schema' },
		{ x: 300, y: 96, label: 'port' },
		{ x: 104, y: 190, label: 'params' },
		{ x: 246, y: 220, label: 'return' },
		{ x: 352, y: 172, label: 'type' },
	];

	return (
		<div
			className={`${styles.scene} ${styles.latticeScene}`}
			data-gateway-scene="true"
		>
			<div
				className={styles.sourceColumn}
				aria-hidden="true"
			>
				<span>export interface</span>
				<strong>{'{ ProductContract }'}</strong>
				<span>extends Entity</span>
				<span>price: Money</span>
				<span>status: ProductStatus</span>
				<span>resolve(): Promise&lt;Result&gt;</span>
			</div>
			<svg
				className={styles.latticeMap}
				viewBox="0 0 420 270"
				role="img"
				aria-label="Source contracts resolving through a type graph into a crystalline TypeScript prism"
			>
				<defs>
					<linearGradient
						id="bridge-prism-a"
						x1="0"
						y1="0"
						x2="1"
						y2="1"
					>
						<stop
							offset="0"
							stopColor="var(--portal-accent)"
							stopOpacity=".72"
						/>
						<stop
							offset=".55"
							stopColor="var(--portal-success)"
							stopOpacity=".42"
						/>
						<stop
							offset="1"
							stopColor="var(--portal-warning)"
							stopOpacity=".2"
						/>
					</linearGradient>
				</defs>
				<g className={styles.latticeEdges}>
					<path d="M62 68 184 44 300 96 352 172 246 220 104 190 62 68M184 44l62 176M300 96 104 190" />
					<path d="M62 68 210 135 352 172M104 190l106-55 90-39" />
				</g>
				<g className={styles.latticeNodes}>
					{nodes.map((node) => (
						<g
							key={node.label}
							transform={`translate(${node.x} ${node.y})`}
						>
							<circle r="7" />
							<circle
								className={styles.nodeEcho}
								r="15"
							/>
							<text
								x="0"
								y="-14"
								textAnchor="middle"
							>
								{node.label}
							</text>
						</g>
					))}
				</g>
				<g className={styles.latticePrism}>
					<path
						d="m210 80 76 44v82l-76 44-76-44v-82Z"
						fill="url(#bridge-prism-a)"
					/>
					<path d="m210 80 76 44-76 44-76-44 76-44v170m-76-126v82l76 44 76-44v-82" />
					<text
						x="210"
						y="178"
						textAnchor="middle"
					>
						TS
					</text>
				</g>
			</svg>
			<div
				className={styles.constraintLens}
				aria-hidden="true"
			>
				<span>TYPE RESOLUTION</span>
			</div>
			<div className={styles.latticeCategories}>
				<span>INTERFACES</span>
				<span>SIGNATURES</span>
				<span>PORTS</span>
				<span>SCHEMAS</span>
			</div>
			<SceneTelemetry
				left="EXPORT GRAPH · RESOLVED"
				right="CONTRACT PRISM STABLE"
			/>
		</div>
	);
}

/**
 * The request's round trip through the API, drawn as nested horizons around the OpenAPI contract.
 * The request crosses the left half of each ring in the order the API checks it (rate limit, CSRF,
 * session, permission, body); the answer crosses the right halves on its way out. One fixed-size
 * stage (1100 × 520), so the bullet, the rings and the centre line up exactly at every size.
 */
const HORIZON_CENTRE = { x: 550, y: 260 };
const HORIZON_RADII = [230, 196, 162, 128, 94] as const;
const HORIZON_RINGS = [
	{
		request: 'RATE',
		requestCheck: 'Within the rate limit for this address',
		response: 'COMPRESS',
		responseCheck: 'Brotli or gzip above 1 KB',
	},
	{
		request: 'CSRF',
		requestCheck: 'The x-csrf-token header matches the cookie',
		response: 'HEADERS',
		responseCheck: 'Security headers on every answer',
	},
	{
		request: 'AUTH',
		requestCheck: 'A signed-in session cookie',
		response: 'TRACE',
		responseCheck: 'x-request-id names the request in every log line',
	},
	{
		request: 'RBAC',
		requestCheck: "The role holds the route's permission",
		response: 'SERIALISE',
		responseCheck: 'The result written as JSON',
	},
	{
		request: 'VALIDATE',
		requestCheck: 'The body matches its contract',
		response: 'CORE',
		responseCheck: 'The use-case runs in core',
	},
] as const;

function HorizonCheck() {
	return (
		<i aria-hidden="true">
			<svg viewBox="0 0 12 12">
				<path
					pathLength={1}
					d="M2.6 6.3 5 8.7l4.4-5"
				/>
			</svg>
		</i>
	);
}

function HorizonStage({
	mode,
	request,
	response,
	children,
}: {
	mode: 'live' | 'launch';
	request: React.ReactNode;
	response: React.ReactNode;
	children?: React.ReactNode;
}) {
	const { x: cx, y: cy } = HORIZON_CENTRE;
	const live = mode === 'live';
	return (
		<div
			className={styles.horizonStage}
			data-mode={mode}
		>
			<svg
				className={styles.horizonSvg}
				viewBox="0 0 1100 520"
				aria-hidden="true"
			>
				<line
					className={styles.horizonPath}
					x1="200"
					y1={cy}
					x2="900"
					y2={cy}
				/>
				<g className={styles.horizonRings}>
					{HORIZON_RADII.map((r) => (
						<circle
							key={r}
							cx={cx}
							cy={cy}
							r={r}
						/>
					))}
				</g>
				{HORIZON_RADII.map((r, index) => (
					<g
						key={`arc-${r}`}
						data-ring={index + 1}
					>
						<path
							className={styles.horizonArcIn}
							pathLength={1}
							d={`M${cx - r} ${cy}A${r} ${r} 0 0 1 ${cx} ${cy - r}`}
						/>
						<path
							className={styles.horizonArcOut}
							pathLength={1}
							d={`M${cx + r} ${cy}A${r} ${r} 0 0 0 ${cx} ${cy - r}`}
						/>
					</g>
				))}
				<circle
					className={styles.horizonRipple}
					cx={cx}
					cy={cy}
					r="58"
				/>
				<circle
					className={styles.horizonCoreDisc}
					cx={cx}
					cy={cy}
					r="58"
				/>
			</svg>
			{HORIZON_RINGS.map((ring, index) => (
				<React.Fragment key={ring.request}>
					<span
						className={styles.horizonChip}
						data-side="in"
						data-ring={index + 1}
						data-check={ring.requestCheck}
						tabIndex={live ? 0 : undefined}
						style={{ top: `${cy - HORIZON_RADII[index]}px` }}
					>
						<HorizonCheck />
						{ring.request}
					</span>
					<span
						className={styles.horizonChip}
						data-side="out"
						data-ring={index + 1}
						data-check={ring.responseCheck}
						tabIndex={live ? 0 : undefined}
						style={{ top: `${cy - HORIZON_RADII[index]}px` }}
					>
						<HorizonCheck />
						{ring.response}
					</span>
				</React.Fragment>
			))}
			<div
				className={styles.horizonCaption}
				aria-hidden="true"
			>
				<strong>OPENAPI</strong>
				<span>EVENT HORIZON</span>
			</div>
			<div className={styles.horizonRequest}>{request}</div>
			<div className={styles.horizonResponse}>{response}</div>
			<i
				className={styles.horizonBullet}
				data-leg="in"
				aria-hidden="true"
			/>
			<i
				className={styles.horizonDot}
				aria-hidden="true"
			/>
			<i
				className={styles.horizonBullet}
				data-leg="out"
				aria-hidden="true"
			/>
			{children}
		</div>
	);
}

function RequestWormholeScene() {
	return (
		<div
			className={`${styles.scene} ${styles.wormholeScene}`}
			data-gateway-scene="true"
		>
			<HorizonStage
				mode="live"
				request={
					<div className={styles.requestOrigin}>
						<span>REQUEST</span>
						<strong>POST</strong>
						<code>/admin/orders</code>
						<small>JSON · APPLICATION CONTRACT</small>
					</div>
				}
				response={
					<div className={styles.responseDestination}>
						<span>RESPONSE</span>
						<strong>201</strong>
						<code>Created</code>
						<small>TRACEABLE · x-request-id</small>
					</div>
				}
			/>
			<SceneTelemetry
				left="TEST REQUEST · ARMED"
				right="SECURITY CONTROLS ONLINE"
			/>
		</div>
	);
}

/**
 * The observatory, drawn once and used by the page and the launch. viewBox 300 × 250.
 * Dome centre C (150, 150), radius 104; the slit seam sits at 50°. The telescope pivots at P (150, 122) on a
 * fork mount standing on the floor; its lens is 80 units in front of the pivot. Opening swings the dome's two
 * halves 20° apart while the telescope tilts from 0° to 40°, on the same clock.
 */
function ObservatoryArt({ mode }: { mode: 'live' | 'launch' }) {
	return (
		<svg
			className={styles.observatoryArt}
			data-mode={mode}
			viewBox="0 0 300 250"
			aria-hidden="true"
		>
			<g
				className={styles.domeHalf}
				data-half="right"
			>
				<path
					className={styles.domeInterior}
					d="M150 150L254 150A104 104 0 0 0 216.85 70.33Z"
				/>
				<path
					className={styles.domeShell}
					d="M254 150A104 104 0 0 0 216.85 70.33"
				/>
			</g>
			<g
				className={styles.domeHalf}
				data-half="left"
			>
				<path
					className={styles.domeInterior}
					d="M150 150L216.85 70.33A104 104 0 0 0 46 150Z"
				/>
				<path
					className={styles.domeShell}
					d="M216.85 70.33A104 104 0 0 0 46 150"
				/>
				<path
					className={styles.domeRibs}
					d="M150 150L83.15 70.33M150 150L114.43 52.27M150 150L52.27 114.43"
				/>
			</g>
			<line
				className={styles.telescopeSightLine}
				x1="211.3"
				y1="70.6"
				x2="387.5"
				y2="-77.2"
			/>
			<g className={styles.telescopeMount}>
				<rect
					x="132"
					y="140"
					width="36"
					height="7"
					rx="2"
				/>
				<path d="M141 141L145 126H155L159 141Z" />
			</g>
			<g className={styles.telescopeTube}>
				<rect
					className={styles.tubeBody}
					x="124"
					y="113"
					width="80"
					height="18"
					rx="4"
				/>
				<rect
					className={styles.tubeShield}
					x="196"
					y="111"
					width="34"
					height="22"
					rx="3"
				/>
				<rect
					className={styles.tubeFocuser}
					x="116"
					y="117"
					width="8"
					height="10"
					rx="1.5"
				/>
				<rect
					className={styles.tubeRing}
					x="138"
					y="111"
					width="5"
					height="22"
					rx="1"
				/>
				<rect
					className={styles.tubeRing}
					x="178"
					y="111"
					width="5"
					height="22"
					rx="1"
				/>
				<rect
					className={styles.tubeFinder}
					x="150"
					y="104"
					width="30"
					height="5"
					rx="2"
				/>
				<ellipse
					className={styles.tubeLens}
					cx="230"
					cy="122"
					rx="2.6"
					ry="9.5"
				/>
				<circle
					className={styles.tubePivot}
					cx="150"
					cy="122"
					r="5.5"
				/>
			</g>
			<g className={styles.observatoryDrum}>
				<rect
					x="40"
					y="147"
					width="220"
					height="103"
					rx="3"
				/>
				<path d="M40 157H260M84 157V250M128 157V250M172 157V250M216 157V250" />
				<rect
					className={styles.drumDoor}
					x="139"
					y="212"
					width="22"
					height="38"
					rx="2"
				/>
			</g>
		</svg>
	);
}

/** The collections that light up across the sky in the launch: real field and index counts, as the catalogue counts
 * them (23 Dec 2026). They are written here by hand, so a model change means updating them. */
const OBSERVED_COLLECTIONS = [
	{ name: 'orders', facts: '35 fields · 17 indexes', x: 600, y: 61 },
	{ name: 'customers', facts: '21 fields · 6 indexes', x: 618, y: 162 },
	{ name: 'payments', facts: '7 fields · 3 indexes', x: 930, y: 84 },
	{ name: 'products', facts: '57 fields · 11 indexes', x: 772, y: 52 },
	{ name: 'shipments', facts: '7 fields · 5 indexes', x: 944, y: 176 },
	{ name: 'categories', facts: '24 fields · 4 indexes', x: 782, y: 238 },
	{ name: 'productVariants', facts: '27 fields · 5 indexes', x: 760, y: 150 },
	{ name: 'inventoryLedger', facts: '20 fields · 3 indexes', x: 590, y: 252 },
	{ name: 'purchaseInvoices', facts: '14 fields · 7 indexes', x: 920, y: 264 },
	{ name: 'reviews', facts: '13 fields · 6 indexes', x: 612, y: 334 },
	{ name: 'coupons', facts: '12 fields · 3 indexes', x: 766, y: 322 },
	{ name: 'mediaAssets', facts: '40 fields · 14 indexes', x: 948, y: 342 },
] as const;

/** Each collection after the first links to the nearest one already lit, so the lines read as a constellation. */
const OBSERVED_LINKS = OBSERVED_COLLECTIONS.slice(1).map((star, index) => {
	const lit = OBSERVED_COLLECTIONS.slice(0, index + 1);
	const from = lit.reduce((best, candidate) =>
		Math.hypot(candidate.x - star.x, candidate.y - star.y) < Math.hypot(best.x - star.x, best.y - star.y)
			? candidate
			: best,
	);
	return { from, to: star, order: index + 1 };
});

/** The first collection appears when the beam arrives (40% of the launch, see observedPop); each next one 120 ms later. */
const OBSERVED_STEP_MS = 120;

function SchemaObservatoryScene() {
	const stars = [
		{ x: 166, y: 65, name: 'products', facts: '57 fields · 11 indexes' },
		{ x: 244, y: 38, name: 'categories', facts: '24 fields · 4 indexes' },
		{ x: 326, y: 76, name: 'orders', facts: '35 fields · 17 indexes' },
		{ x: 350, y: 154, name: 'payments', facts: '7 fields · 3 indexes' },
		{ x: 280, y: 218, name: 'shipments', facts: '7 fields · 5 indexes' },
		{ x: 190, y: 208, name: 'customers', facts: '21 fields · 6 indexes' },
		{ x: 132, y: 138, name: 'productVariants', facts: '27 fields · 5 indexes' },
	];

	return (
		<div
			className={`${styles.scene} ${styles.observatoryScene}`}
			data-gateway-scene="true"
		>
			<div className={styles.observatoryFrame}>
				<ObservatoryArt mode="live" />
			</div>
			<svg
				className={styles.modelSky}
				viewBox="0 0 440 260"
				role="img"
				aria-label="A telescope resolving current MongoDB model constellations"
			>
				<g className={styles.skyConnections}>
					<path d="M166 65 244 38 326 76 350 154 280 218 190 208 132 138 166 65M132 138l218 16M166 65l114 153" />
				</g>
				<g className={styles.skyStars}>
					{stars.map((star, index) => (
						<g
							key={`${star.x}-${star.y}`}
							transform={`translate(${star.x} ${star.y})`}
						>
							<circle
								className={styles.starHalo}
								r="16"
							/>
							<circle r="6" />
							<text
								y="3"
								textAnchor="middle"
							>
								{index + 1}
							</text>
							<g className={styles.starLabel}>
								<text
									y="-24"
									textAnchor="middle"
								>
									{star.name}
								</text>
								<text
									className={styles.starFacts}
									y="-13"
									textAnchor="middle"
								>
									{star.facts}
								</text>
							</g>
							<title>{`${star.name}: ${star.facts}`}</title>
						</g>
					))}
				</g>
			</svg>
			<div
				className={styles.observatoryLens}
				aria-hidden="true"
			>
				<div>
					<span>MODEL 04</span>
					<strong>FIELDS · 17</strong>
					<small>INDEXES · 03</small>
				</div>
			</div>
			<div className={styles.evidenceConsole}>
				<span>SOURCE EVIDENCE</span>
				<i />
				<i />
				<i />
				<strong>CURRENT MODEL SET</strong>
			</div>
			<SceneTelemetry
				left="OPTICAL ARRAY · TRACKING"
				right="NO DATABASE CONNECTION"
			/>
		</div>
	);
}

function GatewayScene({ symbol }: { symbol: ChildToolSymbol }) {
	switch (symbol) {
		case 'component-forge':
			return <ComponentForgeScene />;
		case 'type-lattice':
			return <TypeLatticeScene />;
		case 'request-wormhole':
			return <RequestWormholeScene />;
		case 'schema-observatory':
			return <SchemaObservatoryScene />;
	}
}

function TransitionHeader({ persona }: { persona: GatewayPersona }) {
	return (
		<div className={styles.transitionHeader}>
			<span>
				<i />
				LIVE SYSTEM
			</span>
			<strong>{persona.awakening}</strong>
		</div>
	);
}

function TransitionPhases({ phases }: { phases: GatewayPersona['phases'] }) {
	return (
		<div className={styles.transitionPhases}>
			{phases.map((phase, index) => (
				<span key={phase}>
					<small>0{index + 1}</small>
					{phase}
				</span>
			))}
		</div>
	);
}

/** The six parts of the Chart Frame, each waiting in its own bay before it docks into the frame. */
const FORGE_PARTS = ['card', 'title', 'switch', 'bars', 'axis', 'menu'] as const;

/** The four theme tokens, applied to the assembled frame one after another. */
const FORGE_TOKENS = [
	{ token: 'colour', value: 'accent' },
	{ token: 'type', value: 'Inter' },
	{ token: 'space', value: '16 px' },
	{ token: 'depth', value: 'raised' },
] as const;

const FORGE_BEST_SELLERS = [
	{ name: 'Banarasi Katan', width: 94 },
	{ name: 'Dhakai Jamdani', width: 78 },
	{ name: 'Baluchari', width: 63 },
	{ name: 'Tant', width: 51 },
	{ name: 'Kantha silk', width: 38 },
];

function ForgePart({ part }: { part: (typeof FORGE_PARTS)[number] }) {
	switch (part) {
		case 'card':
			return <span className={styles.forgeCardFace} />;
		case 'title':
			return (
				<>
					<b>Best sellers</b>
					<small>Last 30 days</small>
				</>
			);
		case 'switch':
			return (
				<>
					<em data-on="true">₹</em>
					<em>Pieces</em>
					<em>Share %</em>
				</>
			);
		case 'bars':
			return (
				<>
					{FORGE_BEST_SELLERS.map((row) => (
						<span key={row.name}>
							<small>{row.name}</small>
							<i style={{ width: `${row.width}%` }} />
						</span>
					))}
				</>
			);
		case 'axis':
			return (
				<>
					<small>₹0</small>
					<small>₹1L</small>
					<small>₹2L</small>
					<small>₹3L</small>
				</>
			);
		case 'menu':
			return <b>⋯</b>;
	}
}

function ComponentForgeTransition({ persona }: { persona: GatewayPersona }) {
	return (
		<div className={`${styles.transition} ${styles.forgeTransition}`}>
			<TransitionHeader persona={persona} />
			<div className={styles.forgeTransitionBay}>
				<div className={styles.forgeStage}>
					{FORGE_PARTS.map((part, index) => (
						<div
							className={styles.forgeBay}
							data-bay={index + 1}
							key={`bay-${part}`}
						>
							<span>{part}</span>
						</div>
					))}
					<div className={styles.forgeFrame}>
						{FORGE_PARTS.map((part, index) => (
							<div
								className={styles.forgePart}
								data-part={part}
								data-bay={index + 1}
								key={part}
							>
								<ForgePart part={part} />
							</div>
						))}
						<div className={styles.forgeSpacing}>
							<i />
							<i />
							<small>16</small>
						</div>
					</div>
					<div className={styles.forgeTokens}>
						{FORGE_TOKENS.map((item, index) => (
							<span
								data-token={item.token}
								data-step={index + 1}
								key={item.token}
							>
								<small>{item.token}</small>
								{item.value}
							</span>
						))}
					</div>
				</div>
				<div className={styles.storybookBlueprint}>
					<div className={styles.blueprintNav}>
						<b>Component Forge</b>
						<small>ADMIN</small>
						<span data-on="true">Insights › Chart Frame</span>
						<span>Insights › Right-click Menu</span>
						<span>Forms › Period Picker</span>
						<span>Data › Export Menu</span>
						<small>STOREFRONT</small>
						<span>Forms › Shop Address Form</span>
						<span>Content › Cookie List</span>
					</div>
					<div className={styles.blueprintCanvas}>
						<div className={styles.blueprintCard}>
							<small>Admin · Insights</small>
							<strong>Chart Frame</strong>
							<div className={styles.blueprintBars}>
								{[92, 74, 61, 48, 33].map((width) => (
									<i
										key={width}
										style={{ width: `${width}%` }}
									/>
								))}
							</div>
						</div>
						<div className={styles.blueprintCard}>
							<small>Admin · Forms</small>
							<strong>Period Picker</strong>
							<div className={styles.blueprintChips}>
								<em data-on="true">Last 30 days</em>
								<em>This month</em>
								<em>This FY</em>
							</div>
						</div>
						<div className={styles.blueprintCard}>
							<small>Storefront · Forms</small>
							<strong>Shop Address Form</strong>
							<div className={styles.blueprintFields}>
								<em>Full name</em>
								<em>PIN code · 700026</em>
								<em>Kolkata · West Bengal</em>
							</div>
						</div>
					</div>
					<div className={styles.blueprintControls}>
						<span>
							height <code>300</code>
						</span>
						<span>
							loading <code>false</code>
						</span>
						<span>
							label <code>Best sellers</code>
						</span>
					</div>
				</div>
			</div>
			<TransitionPhases phases={persona.phases} />
			<div className={styles.forgeHandoff} />
		</div>
	);
}

function TypeLatticeTransition({ persona }: { persona: GatewayPersona }) {
	const glyphs = ['interface', 'type', 'schema', 'port', 'params', 'return'];
	return (
		<div className={`${styles.transition} ${styles.latticeTransition}`}>
			<TransitionHeader persona={persona} />
			<div className={styles.latticeTransitionField}>
				<div className={styles.exportGlyphs}>
					{glyphs.map((glyph, index) => (
						<span
							data-index={index + 1}
							key={glyph}
						>
							{glyph}
						</span>
					))}
				</div>
				<svg
					className={styles.constraintGraph}
					viewBox="0 0 1000 620"
					aria-hidden="true"
				>
					<path d="M80 100 300 190 495 78 708 184 920 112M80 510l220-320 198 342 210-348 212 326M80 100l418 432M920 112 300 190M80 510l628-326M920 510 495 78" />
				</svg>
				<div className={styles.crystalPrism}>
					<div className={styles.crystalFaceOne} />
					<div className={styles.crystalFaceTwo} />
					<div className={styles.crystalFaceThree} />
					<strong>TS</strong>
				</div>
				<div className={styles.prismRefractions}>
					<span>INTERFACES</span>
					<span>SIGNATURES</span>
					<span>PORTS</span>
					<span>SCHEMAS</span>
				</div>
				<div className={styles.referencePlane}>
					<div className={styles.referenceTree}>
						<small>contracts/src</small>
						<span data-on="true">insights.ts</span>
						<span>orders.ts</span>
						<span>reports.ts</span>
						<small>core-domain/src</small>
						<span>insights</span>
						<span>ports</span>
					</div>
					<div className={styles.referenceContent}>
						<small>Interface</small>
						<strong>InsightBreakdownRow</strong>
						<code>key: string</code>
						<code>label: InsightLabel</code>
						<code>splitKey: string | null</code>
						<code>value: number</code>
						<code>compareValue: number | null</code>
					</div>
					<div className={styles.referenceIndex}>
						<small>On this page</small>
						<span>key</span>
						<span>label</span>
						<span>value</span>
						<span>compareValue</span>
					</div>
				</div>
			</div>
			<TransitionPhases phases={persona.phases} />
			<div className={styles.latticeHandoff} />
		</div>
	);
}

function RequestWormholeTransition({ persona }: { persona: GatewayPersona }) {
	return (
		<div className={`${styles.transition} ${styles.wormholeTransition}`}>
			<TransitionHeader persona={persona} />
			<div className={styles.wormholeTransitionField}>
				<HorizonStage
					mode="launch"
					request={
						<div className={styles.operationPacket}>
							<span>REQUEST</span>
							<strong>POST</strong>
							<code>/admin/orders</code>
							<i>JSON BODY</i>
						</div>
					}
					response={
						<div className={styles.responseSignal}>
							<span>RESPONSE</span>
							<strong>201</strong>
							<code>Created</code>
							<i>TRACE COMPLETE</i>
						</div>
					}
				/>
				<div className={styles.flightConsole}>
					<div className={styles.flightOperation}>
						<strong>OPERATIONS</strong>
						<span>Orders</span>
						<b>POST /admin/orders</b>
						<span>GET /admin/orders/:id</span>
					</div>
					<div className={styles.flightRequest}>
						<strong>TEST REQUEST</strong>
						<span>POST /admin/orders</span>
						<code>{'{ "cart": {…}, "idempotencyKey": "…" }'}</code>
						<small>AUTH · CSRF · RBAC VERIFIED</small>
						<b>SEND REQUEST →</b>
					</div>
					<div className={styles.flightResponse}>
						<strong>RESPONSE</strong>
						<b>201 CREATED</b>
						<span>128 ms</span>
						<code>{'{ "order": { "orderNumber": "…" }, … }'}</code>
					</div>
				</div>
			</div>
			<TransitionPhases phases={persona.phases} />
			<div className={styles.wormholeHandoff} />
		</div>
	);
}

function SchemaObservatoryTransition({ persona }: { persona: GatewayPersona }) {
	return (
		<div className={`${styles.transition} ${styles.observatoryTransition}`}>
			<TransitionHeader persona={persona} />
			<div className={styles.observatoryTransitionField}>
				<div className={styles.observatoryStage}>
					<div className={styles.observatoryStageArt}>
						<ObservatoryArt mode="launch" />
					</div>
					<svg
						className={styles.observatorySky}
						viewBox="0 0 1100 560"
						aria-hidden="true"
					>
						<line
							className={styles.observatoryBeam}
							pathLength={1}
							x1="369.2"
							y1="255"
							x2={OBSERVED_COLLECTIONS[0].x}
							y2={OBSERVED_COLLECTIONS[0].y}
						/>
						{OBSERVED_LINKS.map((link) => (
							<line
								key={link.to.name}
								className={styles.observedLink}
								pathLength={1}
								x1={link.from.x}
								y1={link.from.y}
								x2={link.to.x}
								y2={link.to.y}
								style={{ animationDelay: `${link.order * OBSERVED_STEP_MS}ms` }}
							/>
						))}
					</svg>
					{OBSERVED_COLLECTIONS.map((star, index) => (
						<div
							className={styles.observedCollection}
							key={star.name}
							style={{
								left: `${star.x}px`,
								top: `${star.y}px`,
								animationDelay: `${index * OBSERVED_STEP_MS}ms`,
							}}
						>
							<i />
							<span>
								<b>{star.name}</b>
								<small>{star.facts}</small>
							</span>
						</div>
					))}
				</div>
				<div className={styles.catalogueProjection}>
					<div className={styles.catalogueNav}>
						<small>ORDERS</small>
						{['orders', 'payments', 'shipments', 'customers', 'products', 'categories', 'ledgers'].map(
							(name) => (
								<span
									key={name}
									data-on={name === 'orders' ? 'true' : undefined}
								>
									{name}
								</span>
							),
						)}
					</div>
					<div className={styles.catalogueModel}>
						<small>ORDERS · 35 FIELDS · 17 INDEXES</small>
						<strong>orders</strong>
						{[
							['orderNumber', 'String · required'],
							['currency', 'String · required'],
							['lines', 'Array'],
							['subtotalINR', 'Number · required'],
							['totalINR', 'Number · required'],
						].map(([field, shape]) => (
							<p key={field}>
								<code>{field}</code>
								<em>{shape}</em>
							</p>
						))}
					</div>
					<div className={styles.catalogueEvidence}>
						<small>INDEXES</small>
						<span>Unique · order number</span>
						<span>Customer, newest first</span>
						<span>Status</span>
						<span>Ships from, then status</span>
					</div>
				</div>
			</div>
			<TransitionPhases phases={persona.phases} />
			<div className={styles.observatoryHandoff} />
		</div>
	);
}

function GatewayTransition({ symbol, persona }: { symbol: ChildToolSymbol; persona: GatewayPersona }) {
	switch (symbol) {
		case 'component-forge':
			return <ComponentForgeTransition persona={persona} />;
		case 'type-lattice':
			return <TypeLatticeTransition persona={persona} />;
		case 'request-wormhole':
			return <RequestWormholeTransition persona={persona} />;
		case 'schema-observatory':
			return <SchemaObservatoryTransition persona={persona} />;
	}
}

function gatewayGlyph(symbol: ChildToolSymbol): string {
	switch (symbol) {
		case 'component-forge':
			return '⬡';
		case 'type-lattice':
			return '⌁';
		case 'request-wormhole':
			return '⇢';
		case 'schema-observatory':
			return '⌾';
	}
}

export function ChildToolGateway({
	toolName,
	target,
	eyebrow,
	title,
	description,
	launchLabel,
	symbol,
}: ChildToolGatewayProps) {
	const [launching, setLaunching] = useState(false);
	const [leaving, setLeaving] = useState(false);
	const [origin, setOrigin] = useState<React.CSSProperties>({});
	const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const gatewayRef = useRef<HTMLElement | null>(null);
	const navigationTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const persona = gatewayPersona(symbol);
	const childEntry = resolveChildEntry(target);

	useEffect(() => {
		const preloadLink = document.createElement('link');
		preloadLink.rel = 'prefetch';
		preloadLink.href = childEntry;
		document.head.appendChild(preloadLink);

		return () => {
			preloadLink.remove();
			if (navigationTimer.current) {
				clearTimeout(navigationTimer.current);
			}
			if (settleTimer.current) {
				clearTimeout(settleTimer.current);
			}
		};
	}, [childEntry]);

	const navigate = useCallback(() => {
		window.location.assign(childEntry);
	}, [childEntry]);

	const launch = useCallback(() => {
		if (launching || typeof window === 'undefined') {
			return;
		}
		const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		// The full-screen scene opens out of the card that was clicked, not as a hard cut.
		const bounds = gatewayRef.current?.getBoundingClientRect();
		if (bounds) {
			setOrigin({
				'--from-top': `${Math.max(0, bounds.top)}px`,
				'--from-right': `${Math.max(0, window.innerWidth - bounds.right)}px`,
				'--from-bottom': `${Math.max(0, window.innerHeight - bounds.bottom)}px`,
				'--from-left': `${Math.max(0, bounds.left)}px`,
			} as React.CSSProperties);
		}
		setLaunching(true);
		if (!reduceMotion) settleTimer.current = setTimeout(() => setLeaving(true), LAUNCH_DURATION_MS - SETTLE_MS);
		navigationTimer.current = setTimeout(navigate, reduceMotion ? 0 : LAUNCH_DURATION_MS);
	}, [launching, navigate]);

	const skip = useCallback(() => {
		if (navigationTimer.current) {
			clearTimeout(navigationTimer.current);
		}
		navigate();
	}, [navigate]);

	const trackPointer = useCallback((event: PointerEvent<HTMLElement>) => {
		const gateway = gatewayRef.current;
		if (!gateway) {
			return;
		}
		const gatewayBounds = gateway.getBoundingClientRect();
		const gatewayX = Math.max(0, Math.min(1, (event.clientX - gatewayBounds.left) / gatewayBounds.width));
		const gatewayY = Math.max(0, Math.min(1, (event.clientY - gatewayBounds.top) / gatewayBounds.height));
		gateway.style.setProperty('--pointer-x', `${(gatewayX * 100).toFixed(2)}%`);
		gateway.style.setProperty('--pointer-y', `${(gatewayY * 100).toFixed(2)}%`);

		const scene = gateway.querySelector<HTMLElement>('[data-gateway-scene="true"]');
		if (!scene) {
			return;
		}
		const bounds = scene.getBoundingClientRect();
		const insideScene =
			event.clientX >= bounds.left &&
			event.clientX <= bounds.right &&
			event.clientY >= bounds.top &&
			event.clientY <= bounds.bottom;
		if (!insideScene) {
			gateway.style.setProperty('--scene-cursor-opacity', '0');
			return;
		}
		const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
		const y = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height));
		gateway.style.setProperty('--scene-pointer-x', `${(x * 100).toFixed(2)}%`);
		gateway.style.setProperty('--scene-pointer-y', `${(y * 100).toFixed(2)}%`);
		gateway.style.setProperty('--scene-cursor-opacity', '1');
		gateway.style.setProperty('--scene-shift-x', `${((x - 0.5) * 18).toFixed(2)}px`);
		gateway.style.setProperty('--scene-shift-y', `${((y - 0.5) * 14).toFixed(2)}px`);
		gateway.style.setProperty('--scene-angle', `${((x - 0.5) * 10).toFixed(2)}deg`);
	}, []);

	const resetPointer = useCallback(() => {
		const gateway = gatewayRef.current;
		if (!gateway) {
			return;
		}
		gateway.style.setProperty('--pointer-x', '50%');
		gateway.style.setProperty('--pointer-y', '50%');
		gateway.style.setProperty('--scene-pointer-x', '50%');
		gateway.style.setProperty('--scene-pointer-y', '50%');
		gateway.style.setProperty('--scene-cursor-opacity', '0');
		gateway.style.setProperty('--scene-shift-x', '0px');
		gateway.style.setProperty('--scene-shift-y', '0px');
		gateway.style.setProperty('--scene-angle', '0deg');
	}, []);

	return (
		<>
			<section
				ref={gatewayRef}
				className={styles.gateway}
				data-symbol={symbol}
				aria-label={`${toolName} launch gateway`}
				aria-busy={launching}
				onPointerMove={trackPointer}
				onPointerLeave={resetPointer}
			>
				<div
					className={styles.gatewayStars}
					aria-hidden="true"
				/>
				<GatewayScene symbol={symbol} />
				<div className={styles.narrative}>
					<div
						className={styles.personaRail}
						aria-hidden="true"
					>
						<span>
							<i />
							LIVING INTERFACE
						</span>
						<span>{persona.mode}</span>
					</div>
					<p className={styles.eyebrow}>{eyebrow}</p>
					<h2>{title}</h2>
					<p>{description}</p>
					<button
						className={styles.launchButton}
						type="button"
						onClick={launch}
						disabled={launching}
					>
						<span
							className={styles.buttonGlyph}
							aria-hidden="true"
						>
							{gatewayGlyph(symbol)}
						</span>
						<span>{launching ? persona.awakening : launchLabel}</span>
						<span
							className={styles.buttonVector}
							aria-hidden="true"
						>
							→
						</span>
					</button>
					<span
						className={styles.srOnly}
						role="status"
						aria-live="polite"
					>
						{launching ? `${persona.awakening}. Preparing navigation.` : ''}
					</span>
				</div>
			</section>
			{launching &&
				typeof document !== 'undefined' &&
				createPortal(
					<div
						className={styles.transitionPortal}
						style={origin}
						data-leaving={leaving ? 'true' : undefined}
						data-symbol={symbol}
						role="dialog"
						aria-modal="true"
						aria-label={`${toolName} transition`}
					>
						<GatewayTransition
							symbol={symbol}
							persona={persona}
						/>
						<button
							className={styles.skipTransition}
							type="button"
							onClick={skip}
						>
							Skip transition
						</button>
					</div>,
					document.body,
				)}
		</>
	);
}
