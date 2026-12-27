import { pathToFileURL } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const plugin = (await import(pathToFileURL(path.join(homedir(), '.config/opencode/plugins/cbm-augment.ts')).href)).default
const feature = realpathSync(process.cwd())
const other = realpathSync(process.argv[2])
const project = process.argv[3]
const otherProject = process.argv[4]
assert.ok(project && otherProject && other !== feature)
const sessionID = 'isolated-' + randomUUID()
let cwd = other
let handler
await plugin.setup({
  session: { get: async () => ({ id: sessionID, location: { directory: cwd } }) },
  tool: { hook: async (event, fn) => {
    assert.equal(event, 'execute.after')
    handler = fn
  } }
})
async function after(tool, input) {
  const event = { sessionID, status: 'completed', result: { content: 'fixture' }, input, tool }
  await handler(event)
  assert.ok(event.result.content.startsWith('fixture'))
  return event.result.content.slice(7)
}
const start = await after('fixture', {})
assert.ok(start.includes('"' + otherProject + '"'), 'initial directory did not receive its own graph')
console.log('PASS first directory received its own graph.')
cwd = feature
const moved = await after('grep', { pattern: 'createHookRunner' })
assert.ok(moved.includes('"' + project + '"'), 'new directory did not receive its own lifecycle')
assert.ok(moved.includes(project + '.packages.web.server.lib.hooks.runner.createHookRunner'), 'wrong graph for grep')
assert.equal(moved.includes('"' + otherProject + '"'), false)
console.log('PASS same session moved. The new lifecycle and createHookRunner match the feature graph.')
const again = await after('grep', { pattern: 'createHookRunner' })
assert.ok(again.includes(project + '.packages.web.server.lib.hooks.runner.createHookRunner'))
assert.equal(again.includes('Session context.'), false)
console.log('PASS repeat search returned the feature symbol with no duplicate lifecycle.')
const read = await after('read', { filePath: path.join(feature, 'packages/web/server/lib/hooks/runner.ts') })
assert.ok(read.includes('unresolved_calls') && /(?:metadata|content)_match/.test(read))
console.log('PASS read emitted the coverage advisory for the active runner source.')
