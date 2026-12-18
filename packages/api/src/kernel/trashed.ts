/**
 * Trash visibility (epic #384 phase 6): `?trashed=true` on list/detail
 * reveals soft-deleted records only to callers who pass the `restore`
 * permission check (and only when restore is opted in and softDelete is
 * configured). Without that permission trashed records stay hidden
 * exactly as before — the parameter is ignored, not an error, so a
 * caller without restore rights sees the ordinary live view.
 */
export async function resolveTrashedAccess(
  config: any,
  c: any,
  appContext: any,
  checkAccess: (appContext: any, action: string, record?: any) => Promise<void>
): Promise<boolean> {
  if (!config.softDelete) return false;
  if (c.req.query("trashed") !== "true") return false;
  if (!Array.isArray(config.methods) || !config.methods.includes("restore")) return false;
  try {
    await checkAccess(appContext, "restore");
    return true;
  } catch {
    return false;
  }
}
