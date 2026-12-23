/**
 * The two stores the Users and Roles build added (23 Dec 2026), bound in `access.module.ts`: a person's extra
 * permissions, and the staff ID reservation shared by invitations and accounts. Both are repository interfaces of
 * core-domain's persistence ports, implemented by the Mongo adapter like every other; replacing the database means
 * changing the two bindings in the module beside this file.
 */
export const EXTRA_PERMISSION_REPOSITORY = Symbol('AdminUserExtraPermissionRepository');
export const STAFF_ID_RESERVATION_REPOSITORY = Symbol('StaffIdReservationRepository');
