const { afterEach } = require('node:test')
const { JSDOM } = require('jsdom')

const globalNames = ['document', 'MutationObserver', 'Node', 'HTMLElement']
const previousGlobals = new Map(
  globalNames.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
)

let dom

function installDom(html = '<!doctype html><html><body></body></html>') {
  dom = new JSDOM(html)
  globalThis.document = dom.window.document
  globalThis.MutationObserver = dom.window.MutationObserver
  globalThis.Node = dom.window.Node
  globalThis.HTMLElement = dom.window.HTMLElement
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

afterEach(async () => {
  // 给 pending mutation/timer 一个 tick，避免 observer 泄漏触发异步错误
  await sleep(20)
  dom?.window.close()
  dom = undefined
  for (const [name, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete globalThis[name]
  }
})

module.exports = { installDom, sleep }