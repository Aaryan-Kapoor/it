// The add-ons as they are packed into the CLI: each harness's files, with the skill, the license
// and the note of which It folder installed it, and the two ids each add-on is known by.
// `addons.mjs` writes what this makes into the program; a test makes it with another skill.
// The Codex plugin's folder is packed as it is committed, and its fingerprint is kept here.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

/**
 * Where each harness's add-on wants the skill, relative to the add-on's folder. For Claude Code
 * and Codex that is beside the plugin and not inside it: `it setup` copies it from there into
 * the app's own skills folder, where the agent is shown it as "it". Inside the plugin it would
 * be shown as "it-bridge:it".
 */
const SKILL_AT = {
  'claude-code': 'skills/it/SKILL.md',
  codex: 'skills/it/SKILL.md',
  pi: 'skills/it/SKILL.md',
  omp: 'skills/it/SKILL.md',
  opencode: 'skills/it/SKILL.md',
  openclaw: 'skills/it/SKILL.md',
  // Beside the plugin, not inside it: Hermes lists skills from its own skills folder only
  hermes: 'skills/it/SKILL.md',
}
/**
 * Where the license goes in each add-on: the folder the harness copies as the add-on. OpenCode
 * is given no folder, only a file to load, and that file's first lines say the terms. Codex's
 * plugin folder carries a license of its own, committed in it (see `CODEX_PLUGIN`), so the
 * terms as they are now go beside that folder, at the root of the marketplace Codex reads.
 */
const LICENSE_AT = {
  'claude-code': 'it-bridge/LICENSE.md',
  codex: 'LICENSE.md',
  pi: 'LICENSE.md',
  omp: 'it-omp/LICENSE.md',
  openclaw: 'LICENSE.md',
  hermes: 'it-bridge/LICENSE.md',
}

/**
 * Where each add-on carries the note of which It folder installed it: inside what the harness
 * keeps as the add-on, so that the note goes wherever the add-on goes. OpenCode keeps no folder
 * for an add-on, so there it lies beside the skill. `it setup` fills in the folder's name. Codex's
 * note is committed in its plugin folder, as `plugins/it-bridge/it-home.json`, so that a change
 * to the wording here leaves that folder as it is.
 */
const HOME_AT = {
  'claude-code': 'it-bridge/it-home.json',
  pi: 'it-home.json',
  omp: 'it-omp/it-home.json',
  opencode: 'skills/it/it-home.json',
  openclaw: 'it-home.json',
  hermes: 'it-bridge/it-home.json',
}
const homeNote = `${JSON.stringify(
  {
    about: 'It put this add-on here. `home` is the It folder it was installed from, and only `it setup` run for that folder replaces or removes it.',
    home: null,
  },
  null,
  1,
)}\n`

function walk(dir, base = dir, out = {}) {
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name)
    if (name === '__pycache__') continue
    if (statSync(full).isDirectory()) walk(full, base, out)
    // An add-on's own tests are not part of what is installed
    else if (/\.test\.[a-z]+$|^test_.*\.py$|\.pyc$/.test(name)) continue
    else out[path.relative(base, full).split(path.sep).join('/')] = readFileSync(full, 'utf8')
  }
  return out
}

const digest = (files) => createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 12)
/**
 * Each add-on has two ids. `build` is the add-on's own code: what an agent app loads, and what
 * the add-on reports to the connector as the build it runs. The skill, the license and the note
 * of which It folder installed it are not part of it, since none of them changes what the code
 * does: an edit to the skill alone leaves every running add-on the build it was. `version` is
 * all of the files that are installed, the skill among them, and is what `it setup` goes by to
 * decide whether an add-on is to be installed again. Both are counted before either is written
 * into the files, so neither changes the other.
 */
export function packAddons({ root, skill, license }) {
  const addons = {}
  for (const id of readdirSync(root).sort()) {
    if (id === 'skill' || !statSync(path.join(root, id)).isDirectory()) continue
    const files = walk(path.join(root, id))
    if (id === 'omp') files['it-omp/bridge.mjs'] = readFileSync(path.join(root, 'pi/extensions/it.js'), 'utf8')
    const build = digest(files)
    if (SKILL_AT[id]) files[SKILL_AT[id]] = skill
    if (LICENSE_AT[id]) files[LICENSE_AT[id]] = license
    if (HOME_AT[id]) files[HOME_AT[id]] = homeNote
    const version = digest(files)
    for (const name of Object.keys(files)) files[name] = files[name].replaceAll('IT_ADDON_BUILD', build).replaceAll('IT_ADDON_VERSION', version)
    addons[id] = { version, build, files }
  }
  return addons
}

/** Where Codex's plugin is in its add-on: the folder Codex copies into its own and keeps. */
export const CODEX_PLUGIN_AT = 'plugins/it-bridge/'
/**
 * The fingerprint of Codex's plugin folder as it is packed, before `it setup` fills in the
 * address of the hook and the It folder it was installed from, which stay the same from one
 * release to the next on one machine. Codex 0.167 ties its approval of the plugin's hooks to
 * every file in that folder, so a release that changes any of them turns It's hooks off on
 * every machine that upgrades, until the person approves them again, and in T3 Code and the
 * Codex desktop app nothing asks them to. The folder is therefore committed whole and packed
 * as it is: no license, skill, version or wording from elsewhere is put into it. Change this
 * fingerprint only together with a change to the hooks that is worth that approval.
 */
export const CODEX_PLUGIN = 'd864bdcebce824f287cf7fa0fec30326c643a6ed0fa55f51665239b34df65e9a'

/** The fingerprint of the Codex plugin folder in add-ons packed by `packAddons`. */
export function codexPluginFingerprint(addons) {
  const files = Object.entries(addons.codex.files)
    .filter(([name]) => name.startsWith(CODEX_PLUGIN_AT))
    .map(([name, text]) => [name.slice(CODEX_PLUGIN_AT.length), text])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return createHash('sha256').update(JSON.stringify(files)).digest('hex')
}
