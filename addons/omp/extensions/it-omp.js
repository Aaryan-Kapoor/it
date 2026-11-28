// Copyright (c) 2026 Aaryan Kapoor. Part of It, which is source-available under the It License 1.1.
// The terms are in ../it-omp/LICENSE.md.

// The It add-on for Oh My Pi.
import { registerBridge } from '../it-omp/bridge.mjs'

export default function (api) {
  // Pi also discovers this file when pointed at the same agent directory.
  if (typeof api.registerLinkScheme === 'function') registerBridge(api, 'omp')
}
