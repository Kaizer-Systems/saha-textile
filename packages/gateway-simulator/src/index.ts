/**
 * The gateway simulator: a test-only stand-in for CCAvenue and PayPal (Orders v2) on this computer, reached by the
 * API through its address settings alone (local stacks only). See docs/payments/gateway-simulator.md.
 */
export { main, printLine, runAsProgram, settingsFromArgs, stopOnSignals } from './cli.ts';
export { CONTROL_ROUTES, startGatewaySimulator, type RunningSimulator } from './server.ts';
export { DEFAULT_SETTINGS, LOCAL_TEST_KEYS, apiSettingsFor, type SimulatorSettings } from './settings.ts';
export { CCAVENUE_OUTCOMES, PAYPAL_OUTCOMES, PAYMENT_WAYS, type Plan } from './state.ts';
export { CCAVENUE_OPERATIONS, PAYPAL_OPERATIONS, type Fault } from './faults.ts';
export { KitCipher } from './ccavenue.ts';
