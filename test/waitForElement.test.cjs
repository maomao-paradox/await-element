const assert = require('node:assert/strict')
const { afterEach, test } = require('node:test')
const { JSDOM } = require('jsdom')
const { waitForSelector } = require('../dist/index.cjs')

let dom
const globalNames = ['document', 'MutationObserver', 'Node', 'HTMLElement']
const previousGlobals = new Map(
  globalNames.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
)

function installDom(html = '<!doctype html><html><body></body></html>') {
  dom = new JSDOM(html)
  globalThis.document = dom.window.document
  globalThis.MutationObserver = dom.window.MutationObserver
  globalThis.Node = dom.window.Node
  globalThis.HTMLElement = dom.window.HTMLElement
}

afterEach(() => {
  dom?.window.close()
  dom = undefined
  for (const [name, descriptor] of previousGlobals) {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor)
    } else {
      delete globalThis[name]
    }
  }
})

test('resolves existing elements and honors once', async () => {
  installDom('<!doctype html><html><body><button id="ready"></button></body></html>')

  const [elements, cleanup] = await waitForSelector({
    selector: '#ready',
    once: true,
  })

  assert.equal(elements.length, 1)
  assert.equal(elements[0].id, 'ready')
  assert.equal(typeof cleanup, 'function')
  cleanup()
})

test('resolves when a matching element is inserted', async () => {
  installDom()
  const result = waitForSelector({
    selector: '.late',
    once: true,
    timeout: 1_000,
  })
  const element = document.createElement('div')
  element.className = 'late'
  document.body.append(element)

  const [elements] = await result
  assert.equal(elements.length, 1)
  assert.equal(elements[0], element)
})

test('resolves with an empty list on timeout', async () => {
  installDom()

  const [elements, cleanup] = await waitForSelector({
    selector: '#missing',
    timeout: 10,
  })

  assert.deepEqual(elements, [])
  cleanup()
})

test('rejects and cleans up when aborted', async () => {
  installDom()
  const controller = new AbortController()
  const result = waitForSelector({
    selector: '#never',
    signal: controller.signal,
  })

  controller.abort()

  await assert.rejects(result, { message: 'aborted' })
})

test('rejects an invalid selector', async () => {
  installDom()

  await assert.rejects(waitForSelector({ selector: '[' }), /invalid selector/)
})
