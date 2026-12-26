import os from 'node:os'
import { spawn } from 'node:child_process'
const n = os.cpus().length * 3; console.log('BUSY', n, 'programs on', os.cpus().length, 'processors')
for (let i = 0; i < n; i++) spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore', windowsHide: true })
setTimeout(() => {}, 1e8)
