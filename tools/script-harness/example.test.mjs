import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadScript } from './index.mjs'

const script = new URL('../../docs/scripts/link-cleaner/script.ts', import.meta.url)

test('registers a link interceptor and a settings page', async () => {
  const harness = await loadScript(script)
  assert.deepEqual(harness.registrations.map((item) => item.kind).sort(), ['interceptLink', 'registerSettings'])
  assert.deepEqual(harness.definition.grants, ['interceptLink'])
  await harness.unload()
})

test('strips utm parameters and click ids, keeps the rest', async () => {
  const harness = await loadScript(script)
  assert.deepEqual(
    await harness.link('https://example.com/page?utm_source=x&id=5&fbclid=abc#top'),
    { verdict: 'open', url: 'https://example.com/page?id=5#top' })
  assert.equal(harness.storage.get('cleaned'), 1)
  await harness.unload()
})

test('leaves links without tracking parameters alone', async () => {
  const harness = await loadScript(script)
  const url = 'https://example.com/page?id=5'
  assert.deepEqual(await harness.link(url), { verdict: 'open', url })
  assert.equal(harness.storage.get('cleaned'), undefined)
  await harness.unload()
})

test('the settings field adds parameters to strip', async () => {
  const harness = await loadScript(script, { storage: { cleaned: 41 } })
  const input = harness.settings().find((item) => item.type === 'input')
  input.onChange('ref, source')
  assert.equal(harness.storage.get('extra'), 'ref, source')
  assert.deepEqual(
    await harness.link('https://example.com/?ref=chat&q=1'),
    { verdict: 'open', url: 'https://example.com/?q=1' })
  assert.equal(harness.settings().find((item) => item.type === 'item').value, '42')
  await harness.unload()
})
