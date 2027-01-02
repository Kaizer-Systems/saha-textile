/** Who may do and give what, and where, for the admin's browser build (`@saha-textile/core-domain/access`). */
export { isWithinTier } from './effective-permissions';
export { extrasNeedingSee, extrasWithSee, mayGivePermissions } from './grant-rules';
export { finishedSigningUp } from './signup-policy';
export { staffIdLetters } from './staff-id';
export { everyPlaceOf, placeIn, placeReach } from '../locations/location-rules';
