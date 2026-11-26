import fs from 'node:fs'
import path from 'node:path'

export type PathInsideOptions = {
  /** Allow `candidate` to resolve to the exact same path as `root`. Default: false (strict descendant). */
  allowEqual?: boolean
  /** Canonicalize existing paths (or existing parent directories) via `fs.realpathSync` before comparing. Default: false. */
  realpath?: boolean
}

function canonicalize(target: string): string {
  const abs = path.resolve(target)
  if (fs.existsSync(abs)) {
    try {
      return fs.realpathSync(abs)
    } catch {
      return abs
    }
  }
  const suffix: string[] = []
  let cursor = abs
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor)
    if (parent === cursor) return abs
    suffix.unshift(path.basename(cursor))
    cursor = parent
  }
  try {
    return path.join(fs.realpathSync(cursor), ...suffix)
  } catch {
    return abs
  }
}

/**
 * Canonical path containment check.
 * By default (`allowEqual: false, realpath: false`) preserves exact lexical `workspaces.inside()` semantics.
 * Enable `realpath: true` for security boundaries where symlink escapes or macOS `/var` -> `/private/var` aliases apply.
 */
export function isInside(root: string, candidate: string, options: PathInsideOptions = {}): boolean {
  const lhs = options.realpath ? canonicalize(root) : path.resolve(root)
  const rhs = options.realpath ? canonicalize(candidate) : path.resolve(candidate)
  const rel = path.relative(lhs, rhs)
  if (!rel) return Boolean(options.allowEqual)
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

/**
 * Strict canonical path resolution inside `root`:
 * rejects NUL bytes, `..` traversal segments, absolute paths outside `root`, and any escaping symlinks.
 */
export function resolveSafePath(root: string, rel?: string): string {
  if (!root || !fs.existsSync(root)) throw Error('Target root directory does not exist')
  const canonicalRoot = fs.realpathSync(root)
  if (!rel || rel === '.' || rel === './') return canonicalRoot
  if (rel.includes('\0')) throw Error('Invalid path: contains NUL byte')
  if (path.isAbsolute(rel)) {
    const realAbs = canonicalize(rel)
    if (!isInside(canonicalRoot, realAbs, { allowEqual: true })) {
      throw Error('Path escapes allowed storage boundary')
    }
    return realAbs
  }
  const segments = rel.split(/[\\/]+/).filter(Boolean)
  if (segments.some((seg) => seg === '..')) throw Error('Path traversal (..) is forbidden')
  let current = canonicalRoot
  for (const seg of segments) {
    const next = path.join(current, seg)
    if (fs.existsSync(next)) {
      const lstat = fs.lstatSync(next)
      if (lstat.isSymbolicLink()) {
        const target = fs.realpathSync(next)
        if (!isInside(canonicalRoot, target, { allowEqual: true })) {
          throw Error('Symlink target escapes allowed storage boundary')
        }
        current = target
        continue
      }
    }
    if (!isInside(canonicalRoot, next, { allowEqual: true })) {
      throw Error('Path escapes allowed storage boundary')
    }
    current = next
  }
  return current
}
