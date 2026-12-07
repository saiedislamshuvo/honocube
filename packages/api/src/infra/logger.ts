/** Framework logger adapter; runtime logging comes from consumer or console. */
export const defaultLogger = {
  info: (msg: string, ...meta: any[]) => console.log(`[HonoCube INFO] ${msg}`, ...meta),
  warn: (msg: string, ...meta: any[]) => console.warn(`[HonoCube WARN] ${msg}`, ...meta),
  error: (msg: string, err: any, ...meta: any[]) => console.error(`[HonoCube ERROR] ${msg}`, err, ...meta),
  debug: (msg: string, ...meta: any[]) => console.debug(`[HonoCube DEBUG] ${msg}`, ...meta),
};
