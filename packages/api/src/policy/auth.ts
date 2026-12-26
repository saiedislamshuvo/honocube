/**
 * Identity — who is calling. The rest of `policy/` decides
 * what that identity is allowed to do. All auth adapters are external ports:
 * the kernel owns no sessions, passwords, 2FA or impersonation.
 */
export type { Actor, ThirdPartyAuthPort, BaseAuthPort } from "./auth-port.js";
export { resolveActor, resolveActorObject } from "./auth-resolver.js";
export { authorizePermission, createPermissionChecker, toContractsPermissionInput } from "./auth-permission.js";
