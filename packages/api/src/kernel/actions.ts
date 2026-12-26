import { validateWith } from "../kernel/validation.js";
import type { ResourceMethodName } from "./method-registry.js";
import { resolveAppContext } from "../policy/request-context.js";

/** Custom actions inherit the resource policy of the mapped operation. */
const ACTION_METHOD_MAP: Record<string, ResourceMethodName> = {
  get: "list",
  post: "create",
  put: "update",
  patch: "update",
  delete: "delete",
};

/**
 * Mounts consumer-declared custom actions. Adapter resolution happens before
 * any work (so a missing adapter is reported early), followed by the app's
 * rate limiting, the same access check built-in methods run (fail-closed:
 * no resource policy and no explicit `public: true` on the action or the
 * resource means 403), and the action's own Standard Schema validation
 * before the action handler runs.
 */
export function mountCustomActions(app: any, deps: any) {
  const { config, globalConfig, getAdapter } = deps;

  if (!config.actions) return;

  for (const action of config.actions) {
    app[action.method](action.path, async (c: any) => {
      // Resolve the adapter early, so a missing one is reported before any
      // work is done.
      getAdapter(c);
      const appContext = deps.getContext ? await deps.getContext(c) : await resolveAppContext(c, globalConfig);
      await deps.checkRateLimit(c, appContext);
      await deps.checkAccess(appContext, ACTION_METHOD_MAP[action.method] ?? "list", undefined, {
        public: action.public,
        roles: action.roles,
        permission: action.permission,
      });
      let validatedData = undefined;

      if (action.validator) {
        const body = await c.req.json();
        validatedData = await validateWith(action.validator, body);
      }

      const result = await action.handler(c, appContext, validatedData);
      return c.json({ success: true, data: result });
    });
  }
}
