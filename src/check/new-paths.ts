import YAML from 'yaml'
import type { Finding } from '../findings.js'
import { isLongText, PATH_RE } from '../paths.js'
import { findSet, parseProjectApi } from '../wporg/api.js'
import type { HttpClient } from '../wporg/client.js'
import { apiUrl } from '../wporg/urls.js'
import { REPO_MAINTAINER } from './scope.js'

export const MAX_NEW_PATHS = 20
/** The share of strings translated and approved that a locale's TM project needs (CONTRIBUTING). */
export const MIN_PERCENT = 90

interface Entry { path: string; exception?: string }

function entries(text: string | undefined): Entry[] {
  if (!text) return []
  try {
    const doc = YAML.parse(text) as { projects?: Array<{ path?: unknown; exception?: unknown }> } | null
    return (doc?.projects ?? [])
      .filter((p): p is { path: string; exception?: unknown } => typeof p?.path === 'string')
      .map((p) => ({ path: p.path, ...(typeof p.exception === 'string' && p.exception.trim() ? { exception: p.exception.trim() } : {}) }))
  } catch {
    return []
  }
}

const paths = (text: string | undefined): string[] => entries(text).map((e) => e.path)

/** The exception of each project in a tm.yaml, by path: why it stays under MIN_PERCENT. */
export function exceptions(text: string | undefined): Map<string, string> {
  return new Map(entries(text).flatMap((e) => (e.exception ? [[e.path, e.exception] as const] : [])))
}

/**
 * Exceptions a tm.yaml sets or changes against its base. Only the repository
 * maintainer may set one: an exception lets a project under MIN_PERCENT through.
 */
export function changedExceptions(baseText: string | undefined, headText: string): string[] {
  const before = exceptions(baseText)
  return [...exceptions(headText)].filter(([p, why]) => before.get(p) !== why).map(([p]) => p)
}

/**
 * New project paths in a tm.yaml. A path that fails PATH_RE is already a
 * schema error; it is dropped here so it neither counts towards the cap nor
 * reaches a URL.
 */
export function addedPaths(baseText: string | undefined, headText: string): string[] {
  const before = new Set(paths(baseText))
  return paths(headText).filter((p) => !before.has(p) && PATH_RE.test(p))
}

/**
 * One pull request may add at most MAX_NEW_PATHS paths, so a stranger's pull
 * request cannot make CI hammer translate.wordpress.org. The repository
 * maintainer is not capped.
 */
export function newPathsCap(count: number, author: string): Finding | undefined {
  if (count <= MAX_NEW_PATHS || author === REPO_MAINTAINER) return undefined
  return { level: 'error', check: 'new-paths', message: `${count} new paths; at most ${MAX_NEW_PATHS} per pull request, split it` }
}

/** The maintainer's new core projects are not requested; the build reports a path that does not exist. */
export function maintainerLine(count: number): string {
  return `${count} new core path${count === 1 ? '' : 's'}, not checked on translate.wordpress.org: the repository maintainer checks them`
}

/**
 * Checks new project paths on translate.wordpress.org: each must exist and
 * have approved strings for every given locale, and a project that is not
 * long text needs MIN_PERCENT approved. A path in `exceptions` may be under
 * MIN_PERCENT; its line says why. The cap is skipped only for the repository
 * maintainer; nothing else is.
 */
export async function newPathFindings(added: string[], locales: Array<{ code: string; slug: string; set: string }>, client: HttpClient, opts: { author?: string; exceptions?: ReadonlyMap<string, string> } = {}): Promise<{ findings: Finding[]; lines: string[] }> {
  const findings: Finding[] = []
  const lines: string[] = []
  const err = (message: string) => findings.push({ level: 'error', check: 'new-paths', message })
  const cap = newPathsCap(added.length, opts.author ?? '')
  if (cap) return { findings: [cap], lines }
  for (const path of added) {
    const r = await client.get(apiUrl(path))
    const parsed = r.ok ? parseProjectApi(r.body) : undefined
    if (!r.ok || !parsed?.ok) { err(`${path}: not found on translate.wordpress.org (${r.ok ? 'not a project' : r.error})`); continue }
    for (const l of locales) {
      const set = findSet(parsed.sets, l)
      if (!set || set.currentCount === 0) { err(`${path}, ${l.code}: no approved strings`); continue }
      const line = `${path}, ${l.code}: ${set.currentCount.toLocaleString('en')} approved of ${set.allCount.toLocaleString('en')} (${set.percent}%)`
      const under = !isLongText(path) && set.percent < MIN_PERCENT
      const why = opts.exceptions?.get(path)
      lines.push(under && why ? `${line}, under ${MIN_PERCENT}% by exception: ${why}` : line)
      if (under && !why) err(`${path}, ${l.code}: ${set.percent}% approved, at least ${MIN_PERCENT}% is needed`)
    }
  }
  return { findings, lines }
}
