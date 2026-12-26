// Where It keeps its files. It is apart from `lib.ts` for a hook, which needs this of it and no more.
import os from 'node:os'
import path from 'node:path'
import { installationHome } from './installation-home'

// An IT_HOME that is set and empty names no folder, and is taken for not being set. One named
// from where the shell stands is read from there once and for all: a file's address made from
// it is then the same file when it is written into a service or a launcher, which start from
// somewhere else.
let resolvedHome: { setting: string | undefined; folder: string } | undefined
export const home = () => {
  const setting = process.env.IT_HOME
  if (!resolvedHome || resolvedHome.setting !== setting)
    resolvedHome = { setting, folder: setting ? path.resolve(setting) : (installationHome() ?? path.join(os.homedir(), '.it')) }
  return resolvedHome.folder
}
export const inHome = (...parts: string[]) => path.join(home(), ...parts)

/** Written by `it hook codex` the first time Codex runs one of our hooks: proof they were approved. */
export const hookSeenFile = (id: string) => inHome('addons', `${id}.hooks-seen`)
