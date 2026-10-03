// hive-auth-wrapper imports Node's "assert"; the browser polyfill needs `process`.
export default function assert(cond: unknown, msg?: string): asserts cond {
  if (!cond) throw new Error(msg || "assertion failed");
}
