/** Escapes a literal token for embedding in a `RegExp`. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const tokenRegExpCache = new Map<string, RegExp>()

/** True when `token` appears as a word in `source`. */
export function tokenAppears(source: string, token: string): boolean {
  let pattern = tokenRegExpCache.get(token)
  if (!pattern) {
    pattern = new RegExp(`\\b${escapeRegExp(token)}\\b`)
    // A stateful flag (`g`/`y`) would make `.test` depend on `lastIndex`; the
    // pattern has no flags today, but guard so a future flag cannot be cached.
    if (!pattern.global && !pattern.sticky) tokenRegExpCache.set(token, pattern)
  }
  return pattern.test(source)
}

/** Memoises a pure string transform keyed by the full input string. */
export function memoString(fn: (s: string) => string): (s: string) => string {
  const cache = new Map<string, string>()
  return (s: string) => {
    const cached = cache.get(s)
    if (cached !== undefined) return cached
    const result = fn(s)
    cache.set(s, result)
    return result
  }
}

const callPatternCache = new Map<string, RegExp>()

/** Cached `\b<name>\s*\(` call-site pattern; it has no `g`/`y` flag, so `.test` is stateless. */
export function callPattern(name: string): RegExp {
  let pattern = callPatternCache.get(name)
  if (!pattern) {
    pattern = new RegExp(`\\b${escapeRegExp(name)}\\s*\\(`)
    if (!pattern.global && !pattern.sticky) callPatternCache.set(name, pattern)
  }
  return pattern
}
