/**
 * Resolves the caller's roles through the optional auth port `getRole` or by
 * inspecting the appContext's role fields (idiomatic Better Auth shape).
 * Identity lives in policy/auth-*.ts — this is the role projection policy uses for RBAC.
 *
 * Memoised per (globalConfig, appContext) identity: the appContext is the
 * request-start capability snapshot (see policy/request-context.ts), so one
 * request pays one `getRole` call no matter how many rows/fields check
 * roles, and a fresh request (fresh appContext) re-reads them. Rejections
 * are evicted, never cached. Non-object configs/contexts skip the memo.
 */
const roleMemos = new WeakMap<object, WeakMap<object, Promise<string[]>>>();

async function resolveUserRoles(globalConfig: any, appContext: any): Promise<string[]> {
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

const isObjectLike = (v: any): v is object =>
  v !== null && (typeof v === "object" || typeof v === "function");

export async function getUserRoles(globalConfig: any, appContext: any): Promise<string[]> {
  if (!isObjectLike(globalConfig) || !isObjectLike(appContext)) {
    return resolveUserRoles(globalConfig, appContext);
  }
  let byContext = roleMemos.get(globalConfig);
  if (!byContext) {
    byContext = new WeakMap();
    roleMemos.set(globalConfig, byContext);
  }
  let memo = byContext.get(appContext);
  if (!memo) {
    memo = resolveUserRoles(globalConfig, appContext);
    byContext.set(appContext, memo);
    memo.catch(() => {
      if (byContext!.get(appContext) === memo) byContext!.delete(appContext);
    });
  }
  // Copy so a caller mutating its array cannot poison the memo.
  return [...(await memo)];
}
