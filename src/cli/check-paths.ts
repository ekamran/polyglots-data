/**
 * Checks the project paths that the working tree adds to locales/<locale>/tm.yaml,
 * before the repository maintainer commits them. It runs the same check as
 * PR CI, with no maintainer bypass: each new path must exist on
 * translate.wordpress.org and, unless it is long text or has an exception,
 * be at least 90% approved for its locale. Uncommitted and untracked files
 * count. core/tm.yaml is not checked here.
 *
 *   npm run check-paths                 # against the merge base with origin/main
 *   npm run check-paths -- --base main  # against another ref
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { showFile } from '../check/git.js'
import { addedPaths, exceptions, newPathFindings } from '../check/new-paths.js'
import { REPO_MAINTAINER } from '../check/scope.js'
import { loadWpLocales } from '../locales.js'
import { createClient } from '../wporg/client.js'

const { values } = parseArgs({ options: { base: { type: 'string' } } })
const root = process.cwd()
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const base = values.base ?? git('merge-base', 'HEAD', 'origin/main').trim()
git('rev-parse', '--verify', '--quiet', `${base}^{commit}`)

const files = new Set([
  ...git('diff', '-z', '--name-only', '--no-renames', base).split('\0'),
  ...git('ls-files', '-z', '--others', '--exclude-standard').split('\0'),
].filter((f) => /^locales\/[^/]+\/tm\.yaml$/.test(f)))

const wp = loadWpLocales(root)
const client = createClient()
let failed = false
let count = 0
for (const f of [...files].sort()) {
  const code = f.split('/')[1]!
  const loc = wp.get(code)
  if (!loc) { console.log(`✗ ${f}: ${code} is not a known locale`); failed = true; continue }
  let headText = ''
  try { headText = readFileSync(join(root, f), 'utf8') } catch { continue }
  const added = addedPaths(showFile(base, f), headText)
  if (!added.length) continue
  count += added.length
  console.log(`${f}: ${added.length} new path${added.length === 1 ? '' : 's'}`)
  const r = await newPathFindings(added, [{ code, ...loc }], client, // The maintainer is not capped; the check itself has no bypass.
  { author: REPO_MAINTAINER, exceptions: exceptions(headText) })
  for (const l of r.lines) console.log(`    ${l}`)
  for (const e of r.findings) console.log(`  ✗ ${e.message}`)
  if (r.findings.length) failed = true
}
if (!count && !failed) console.log(`No new path in locales/*/tm.yaml against ${base.slice(0, 12)}.`)
process.exit(failed ? 1 : 0)
