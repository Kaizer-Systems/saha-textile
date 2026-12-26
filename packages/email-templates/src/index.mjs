/**
 * The 30 email templates registered with MSG91 (22 from the message-templates document, plus order_payment_link,
 * payment_receipt, order_extra_delivery, the gift card's three, newsletter_confirm and payment_reminder). Each is
 * registered as `saha_textile_email_<name>` (`registeredName`); the `[[tokens]]` are filled per environment from
 * `values/<env>.json` (`tokenValues`, `registrable`) just before registering.
 */
export { TEMPLATES, render } from './templates.mjs';
export { checkTemplate, fillTokens, renderSample } from './check.mjs';
export { storeList, TAP_TO_SELECT } from './layout.mjs';
export { registeredName, registrable, tokenValues } from './register.mjs';
