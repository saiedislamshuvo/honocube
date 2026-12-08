/**
 * Identity namespace — who is calling. Separate from `policy/`, which decides
 * what that identity is allowed to do. All auth adapters are external ports:
 * the kernel owns no sessions, passwords, 2FA or impersonation.
 */
export type { Actor, ThirdPartyAuthPort, BaseAuthPort } from "./port.js";
export { resolveActor, resolveActorObject } from "./resolver.js";
export { authorizePermission, createPermissionChecker, toContractsPermissionInput } from "./permission.js";
