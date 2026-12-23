/**
 * Change records raised in one place and followed in another (owner pick R3-B d). Kept apart from both sides, so a
 * module that raises a topic need not import the module whose cache follows it.
 */

/** People's names as staff screens show them (`PurchasingSupport.names`); raised when someone's name changes. */
export const STAFF_NAMES_TOPIC = 'staff-names';

/** The ranked Trending lists (`SearchInsightsService`); raised when the shop's searchable products change. */
export const TRENDING_TOPIC = 'trending-searches';
