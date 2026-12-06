/** Read a required environment variable (with optional default). Never logs values. */
export function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`Missing required env var ${name}`);
  return v;
}
export function envInt(name: string, fallback: number): number {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : Number.parseInt(v, 10);
}
export function envBool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : ["1", "true", "yes"].includes(v.toLowerCase());
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
