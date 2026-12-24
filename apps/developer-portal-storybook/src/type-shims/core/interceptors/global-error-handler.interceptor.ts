/**
 * `@core/*` resolves to the storefront first, but the admin marks its quiet requests with
 * its own `QUIET_ERRORS`. This shim gives Storybook the storefront handler plus the admin token,
 * so both apps' code type-checks together.
 */
export * from '../../../../../storefront/src/app/core/interceptors/global-error-handler.interceptor';
export { QUIET_ERRORS } from '../../../../../admin/src/app/core/interceptors/request-flags';
