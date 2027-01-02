/**
 * The e-way bill limit as a page judges it before it asks the API (`@saha-textile/core-domain/eway-limit`): the value of a
 * transfer not made yet, by the rates the API sends with it, and whether it is above the limit.
 */
export { transferOutlookINR } from '../locations/transfer-rules';
export { aboveEWayBillLimit } from './eway-limit';
