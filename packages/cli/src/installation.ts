import { lstatSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import path from 'node:path'
import { HARNESSES } from '@it/protocol'
import { INSTALLATION, INSTALLATION_FILE, installationRecord, legacyInstallation } from './installation-home'
import { Problem, writePrivate } from './lib'
import { installationFile, ROOT_FILES } from './uninstall-files'

export { INSTALLATION, INSTALLATION_FILE, installationHome, legacyInstallation } from './installation-home'

const saidUnread = new Set<string>()

/** A damaged record is kept aside, but never proves that a folder belongs to It. */
export function markedInstallation(folder: string): boolean {
  const marked = installationRecord(folder)
  if (marked !== false) return marked === true
  const file = path.join(folder, INSTALLATION_FILE)
  let kept = INSTALLATION_FILE
  let reason = ''
  try {
    // As with runs.json, never replace an earlier unreadable record. Discovery can still
    // use the installed program and its terms; uninstall requires that independent proof.
    if (lstatSync(`${file}.unreadable`, { throwIfNoEntry: false })) reason = 'An earlier unreadable record is already kept aside.'
    else {
      renameSync(file, `${file}.unreadable`)
      kept += '.unreadable'
    }
  } catch (err) {
    reason = `It could not move the record aside: ${err instanceof Error ? err.message : String(err)}.`
  }
  if (!saidUnread.has(file)) {
    saidUnread.add(file)
    console.error(
      `It could not read installation.json. It is kept as ${kept}.${reason ? ` ${reason}` : ''} The record cannot authorise removal of this folder.`,
    )
  }
  return false
}

/** Login must check before consuming an invite that no unreadable record would prevent marking the joined folder afterwards. */
export function checkInstallationRecord(folder: string): boolean {
  const marked = markedInstallation(folder)
  const file = path.join(folder, INSTALLATION_FILE)
  if (!marked && lstatSync(file, { throwIfNoEntry: false }))
    throw new Problem(`${file} is not the installation record It wrote.`, 'record_unread', 'Inspect the unreadable records before installing It here again.')
  return marked
}

/** Check before setup writes even a lock or a reporting record, so its own writes cannot make a project look like an existing home. */
export function checkInstallationFolder(folder: string): void {
  if (!lstatSync(folder, { throwIfNoEntry: false })) return
  const records = ROOT_FILES.filter((name) => name !== 'LICENSE.md' && name !== 'THIRD_PARTY_NOTICES.md')
  if (
    installationFile(folder, INSTALLATION_FILE) ||
    records.some((name) => installationFile(folder, name)) ||
    HARNESSES.some((name) => installationFile(folder, `addons/${name}.json`)) ||
    legacyInstallation(folder) ||
    readdirSync(folder).length === 0
  )
    return
  throw new Problem(
    "The chosen folder contains files but no It records. Setup cannot use it because uninstall removes It's own subfolders whole.",
    'invalid',
    'Set IT_HOME to an empty folder or an existing It home, or unset IT_HOME to use the usual installation folder.',
  )
}

/** Setup deliberately chooses this folder. Existing files are never taken for a marker. */
export function markInstallation(folder: string): void {
  checkInstallationFolder(folder)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (!checkInstallationRecord(folder)) writePrivate(path.join(folder, INSTALLATION_FILE), INSTALLATION)
}
