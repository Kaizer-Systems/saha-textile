/**
 * The gateway simulator: a test-only stand-in for CCAvenue, PayPal (Orders v2) and the Contact Us mailbox's Gmail on
 * this computer. A local or test API
 * keeps its real gateway settings and reaches the simulator through the test-only redirect (`preload.ts`); a browser
 * test reaches its pages through `routeGatewaysToSimulator`. See docs/payments/gateway-simulator.md.
 */
export { main, printLine, runAsProgram, settingsFromArgs, stopOnSignals } from './cli.ts';
export { CONTROL_ROUTES, startGatewaySimulator, type RunningSimulator } from './server.ts';
export {
	CCAVENUE_TEST_HOSTS,
	DEFAULT_SETTINGS,
	LOCAL_TEST_KEYS,
	TEST_CONTACT_ADDRESS,
	TEST_MAIL_DOMAIN,
	apiSettingsFor,
	mailSettingsFor,
	preloadOption,
	type SimulatorSettings,
} from './settings.ts';
export { CCAVENUE_OUTCOMES, PAYPAL_OUTCOMES, PAYMENT_WAYS, type Plan, type PlacedMail } from './state.ts';
export {
	CCAVENUE_OPERATIONS,
	GMAIL_OPERATIONS,
	PAYPAL_OPERATIONS,
	clientOf,
	type Client,
	type Fault,
} from './faults.ts';
export { KitCipher } from './ccavenue.ts';
export { installGatewayRedirect, simulatorTarget, type GatewayRedirect } from './redirect.ts';
export {
	browserOrigin,
	isGatewayHost,
	routeGatewaysToSimulator,
	type GatewayRoute,
	type GatewayRouting,
	type Routable,
} from './gateway-hosts.ts';
