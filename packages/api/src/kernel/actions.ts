import { validateWith } from "../core/validation.js";

/**
 * Mounts consumer-declared custom actions. Adapter resolution happens before
 * any work (so a missing adapter is reported early), followed by the app's
 * rate limiting and the action's own Standard Schema validation before the
 * action handler runs. The consumer action owns its authorization.
 */
export function mountCustomActions(app: any, deps: any) {
  const { config, globalConfig, getAdapter } = deps;

  if (!config.actions) return;

  for (const action of config.actions) {
    app[action.method](action.path, async (c: any) => {
      // Resolve the adapter early, so a missing one is reported before any
      // work is done.
      getAdapter(c);
      const appContext = (globalConfig?.getContext ? await globalConfig.getContext(c) : {});
      await deps.checkRateLimit(c, appContext);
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
