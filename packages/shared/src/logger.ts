import { currentTrace } from "./trace";

export type Logger = ReturnType<typeof createLogger>;
/** Structured JSON logs to stdout; every line carries the current trace ID when there is one. */
export function createLogger(service: string) {
  const write = (level: string, msg: string, extra: Record<string, unknown> = {}) =>
    console.log(JSON.stringify({ ts: new Date().toISOString(), level, service, traceId: currentTrace()?.traceId, msg, ...extra }));
  return {
    info: (msg: string, extra?: Record<string, unknown>) => write("info", msg, extra),
    warn: (msg: string, extra?: Record<string, unknown>) => write("warn", msg, extra),
    error: (msg: string, extra?: Record<string, unknown>) => write("error", msg, extra),
  };
}
