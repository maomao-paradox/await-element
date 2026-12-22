const assert = require('node:assert/strict')
const { afterEach, test } = require('node:test')
const { JSDOM } = require('jsdom')
const {
  waitForElement,
  waitForElements,
  observeElements,
  waitForSelector,
  WaitForElementError,
  WaitForSelectorError,
} = require('../dist/index.cjs')
const { installDom, sleep } = require('./helpers.cjs')

/* ============================================================
 * 一、waitForElement（等单个，命中即返回）
 * ============================================================ */

test('waitForElement: 已存在元素立即返回单元素', async () => {
  installDom('<!doctype html><html><body><button id="ready"></button></body></html>')

  const [el, cleanup] = await waitForElement({ selector: '#ready' })

  assert.equal(el.id, 'ready')
  assert.equal(typeof cleanup, 'function')
  cleanup()
})

test('waitForElement: 元素稍后插入后返回', async () => {
  installDom()
  const promise = waitForElement({ selector: '.late', timeout: 1_000 })

  const el = document.createElement('div')
  el.className = 'late'
  document.body.append(el)

  const [found] = await promise
  assert.equal(found, el)
})

test('waitForElement: 多个 selector 命中任意一个即返回', async () => {
  installDom('<!doctype html><html><body><div class="b" id="hit"></div></body></html>')

  const [el] = await waitForElement({ selector: ['.a', '.b', '.c'], timeout: 1_000 })
  assert.equal(el.id, 'hit')
})

test('waitForElement: filter 过滤，命中满足条件的元素', async () => {
  installDom(
    '<!doctype html><html><body>' +
      '<div class="item" id="drop" data-ok="false"></div>' +
      '<div class="item" id="keep" data-ok="true"></div>' +
      '</body></html>',
  )

  const [el] = await waitForElement({
    selector: '.item',
    filter: (e) => e.dataset.ok === 'true',
    timeout: 1_000,
  })
  assert.equal(el.id, 'keep')
})

test('waitForElement: 超时以 timeout 原因 reject', async () => {
  installDom()

  await assert.rejects(waitForElement({ selector: '#missing', timeout: 30 }), (err) => {
    assert.ok(err instanceof WaitForElementError)
    assert.equal(err.reason, 'timeout')
    assert.deepEqual(err.found, [])
    return true
  })
})

test('waitForElement: abort 以 abort 原因 reject', async () => {
  installDom()
  const ac = new AbortController()
  const promise = waitForElement({ selector: '#never', signal: ac.signal, timeout: 5_000 })

  ac.abort()

  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof WaitForElementError)
    assert.equal(err.reason, 'abort')
    return true
  })
})

test('waitForElement: 非法选择器以 invalid-selector reject', async () => {
  installDom()

  await assert.rejects(waitForElement({ selector: '[' }), (err) => {
    assert.ok(err instanceof WaitForElementError)
    assert.equal(err.reason, 'invalid-selector')
    return true
  })
})

test('waitForElement: maxWaitTimes 耗尽以 max-attempts reject', async () => {
  installDom()

  await assert.rejects(
    waitForElement({ selector: '#never', maxWaitTimes: 3, interval: 10 }),
    (err) => {
      assert.ok(err instanceof WaitForElementError)
      assert.equal(err.reason, 'max-attempts')
      return true
    },
  )
})

test('waitForElement: initCallback 抛错以 init-failed reject', async () => {
  installDom()

  await assert.rejects(
    waitForElement({
      selector: '#ready',
      initCallback: () => {
        throw new Error('boom')
      },
    }),
    (err) => {
      assert.ok(err instanceof WaitForElementError)
      assert.equal(err.reason, 'init-failed')
      return true
    },
  )
})

test('waitForElement: 多元素已存在时只返回第一个', async () => {
  installDom(
    '<!doctype html><html><body>' +
      '<div class="item" id="a"></div>' +
      '<div class="item" id="b"></div>' +
      '</body></html>',
  )

  const [el] = await waitForElement({ selector: '.item' })
  assert.equal(el.id, 'a')
})
