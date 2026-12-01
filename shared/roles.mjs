export const roles = Object.freeze(['member', 'admin']);

const permissions = Object.freeze({ member: Object.freeze([]), admin: Object.freeze(['admin']) });

export function hasPermission(role, permission) {
  return roles.includes(role) && permissions[role].includes(permission);
}

/** An administrator may give an account only permissions the administrator holds. */
export function canGrantRole(actor, role) {
  return (
    hasPermission(actor, 'admin') &&
    roles.includes(role) &&
    permissions[role].every((permission) => permissions[actor].includes(permission))
  );
}
