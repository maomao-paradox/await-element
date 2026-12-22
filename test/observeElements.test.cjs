const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const { JSDOM } = require("jsdom");
const {
  waitForElement,
  waitForElements,
  observeElements,
  waitForSelector,
  WaitForElementError,
  WaitForSelectorError,
} = require("../dist/index.cjs");
const { installDom, sleep } = require('./helpers.cjs')

/* ============================================================
 * 三、observeElements（后台流式监听，同步返回 stop）
 * ============================================================ */

test("observeElements: 同步返回 stop 函数，不返回 Promise", () => {
  installDom();

  const stop = observeElements({
    selector: ".item",
    timeout: 1_000,
    callback: () => {},
  });

  assert.equal(typeof stop, "function");
  assert.notEqual(typeof stop.then, "function");
  stop();
});
// 所有 observeElements 用例都必须显式 stop()，防泄漏
test('observeElements: 元素出现即回调，每个新元素一次', async () => {
  installDom()

  const seen = []
  const stop = observeElements({
    selector: '.item',
    timeout: 2_000,
    callback: (el) => seen.push(el.id),
  })

  const a = document.createElement('div')
  a.className = 'item'
  a.id = 'a'
  document.body.append(a)

  await sleep(50)
  const b = document.createElement('div')
  b.className = 'item'
  b.id = 'b'
  document.body.append(b)

  await sleep(100)
  try {
    assert.deepEqual(seen.sort(), ['a', 'b'])
  } finally {
    stop()
  }
})

test("observeElements: 非法选择器同步抛错", () => {
  installDom();
  assert.throws(
    () => observeElements({ selector: "[", callback: () => {} }),
    (err) => {
      assert.ok(err instanceof WaitForElementError);
      assert.equal(err.reason, "invalid-selector");
      return true;
    },
  );
});

test("observeElements: 多监听平铺互不阻塞", async () => {
  installDom();

  const hits = [];
  const stop1 = observeElements({
    selector: ".one",
    timeout: 2_000,
    callback: () => hits.push("one"),
  });
  const stop2 = observeElements({
    selector: ".two",
    timeout: 2_000,
    callback: () => hits.push("two"),
  });

  // 第二个 selector 的元素先出现
  const two = document.createElement("div");
  two.className = "two";
  document.body.append(two);

  await sleep(50);
  const one = document.createElement("div");
  one.className = "one";
  document.body.append(one);

  await sleep(100);
  stop1();
  stop2();

  assert.ok(hits.includes("one"));
  assert.ok(hits.includes("two"));
});

test("observeElements: once: true 命中第一个后自动停止", async () => {
  installDom();

  const seen = [];
  observeElements({
    selector: ".item",
    once: true,
    timeout: 2_000,
    callback: (el) => seen.push(el.id),
  });

  const a = document.createElement("div");
  a.className = "item";
  a.id = "a";
  document.body.append(a);

  await sleep(50);
  const b = document.createElement("div");
  b.className = "item";
  b.id = "b";
  document.body.append(b);

  await sleep(100);
  assert.deepEqual(seen, ["a"]);
});

test("observeElements: maxElements 达到后自动停止", async () => {
  installDom();

  const seen = [];
  observeElements({
    selector: ".item",
    maxElements: 2,
    timeout: 2_000,
    callback: (el) => seen.push(el.id),
  });

  for (let i = 0; i < 5; i++) {
    const el = document.createElement("div");
    el.className = "item";
    el.id = `i${i}`;
    document.body.append(el);
    await sleep(20);
  }

  await sleep(100);
  assert.equal(seen.length, 2);
});

test("observeElements: 外部 stop 后不再回调", async () => {
  installDom();

  const seen = [];
  const stop = observeElements({
    selector: ".item",
    timeout: 2_000,
    callback: (el) => seen.push(el.id),
  });

  stop();

  const a = document.createElement("div");
  a.className = "item";
  a.id = "a";
  document.body.append(a);

  await sleep(50);
  assert.deepEqual(seen, []);
});

test("observeElements: signal abort 后停止", async () => {
  installDom();
  const ac = new AbortController();

  const seen = [];
  observeElements({
    selector: ".item",
    signal: ac.signal,
    callback: (el) => seen.push(el.id),
  });

  ac.abort();

  const a = document.createElement("div");
  a.className = "item";
  a.id = "a";
  document.body.append(a);

  await sleep(50);
  assert.deepEqual(seen, []);
});

test("observeElements: timeout 后自动停止", async () => {
  installDom();

  const seen = [];
  observeElements({
    selector: ".item",
    timeout: 50,
    callback: (el) => seen.push(el.id),
  });

  await sleep(80);
  const a = document.createElement("div");
  a.className = "item";
  a.id = "a";
  document.body.append(a);

  await sleep(50);
  assert.deepEqual(seen, []);
});

test("observeElements: callback 抛错不影响后续监听", async () => {
  installDom();

  const seen = [];
  const stop = observeElements({
    selector: ".item",
    timeout: 2_000,
    callback: (el) => {
      seen.push(el.id);
      if (el.id === "a") throw new Error("boom");
    },
  });

  const a = document.createElement("div");
  a.className = "item";
  a.id = "a";
  document.body.append(a);

  await sleep(50);
  const b = document.createElement("div");
  b.className = "item";
  b.id = "b";
  document.body.append(b);

  await sleep(150);
  assert.deepEqual(seen.sort(), ["a", "b"]);
  stop();
});
