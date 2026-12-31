import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

process.chdir(resolve(import.meta.dirname, '../..'))
const show = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' })
show('git', 'status', '-sb')
show('git', 'log', '-1', '--format=%H %s')
process.env.OPENSPEC_TELEMETRY = '0'
const cli = 'tools/quality/node_modules/@fission-ai/openspec/bin/openspec.js'
for (const args of [['--version'], ['list'], ['list', '--specs']]) {
  show(process.execPath, cli, ...args)
}
