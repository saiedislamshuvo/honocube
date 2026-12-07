/**
 * Resolves the caller's roles through the optional auth port `getRole` or by
 * inspecting the appContext's role fields (idiomatic Better Auth shape).
 * Identity lives in auth/ — this is the role projection policy uses for RBAC.
 */
export async function getUserRoles(globalConfig: any, appContext: any): Promise<string[]> {
  if (globalConfig?.auth?.getRole) {
    const customRole = await globalConfig.auth.getRole(appContext);
    if (customRole == null) return [];
    return Array.isArray(customRole) ? customRole.map(String) : [String(customRole)];
  }

  const roles = new Set<string>();
  const candidates = [
    appContext?.role,
    appContext?.roles,
    appContext?.user?.role,
    appContext?.user?.roles,
    appContext?.member?.role,
    appContext?.member?.roles,
    appContext?.session?.user?.role,
    appContext?.session?.user?.roles,
    appContext?.session?.member?.role,
    appContext?.session?.member?.roles,
  ];

  for (const val of candidates) {
    if (val != null) {
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item != null) roles.add(String(item));
        }
      } else {
        roles.add(String(val));
      }
    }
  }

  return Array.from(roles);
}
