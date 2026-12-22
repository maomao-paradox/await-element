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
const { installDom, sleep } = require("./helpers.cjs");



/* ============================================================
 * 二、waitForElements（收集，终止条件组合）
 * ============================================================ */

test("waitForElements: 默认收集所有匹配元素（maxElements 结束）", async () => {
  installDom(
    "<!doctype html><html><body>" +
      '<div class="item" id="a"></div>' +
      '<div class="item" id="b"></div>' +
      "</body></html>",
  );

  const [els, cleanup] = await waitForElements({
    selector: ".item",
    maxElements: 2,
    timeout: 1_000,
  });

  assert.equal(els.length, 2);
  assert.deepEqual(els.map((e) => e.id).sort(), ["a", "b"]);
  cleanup();
});

test("waitForElements: once: true 返回数组且长度 <= 1", async () => {
  installDom(
    '<!doctype html><html><body><div class="item" id="a"></div><div class="item" id="b"></div></body></html>',
  );

  const [els] = await waitForElements({
    selector: ".item",
    once: true,
    timeout: 1_000,
  });
  assert.equal(els.length, 1);
  assert.equal(els[0].id, "a");
});

test("waitForElements: once: true 超时 reject", async () => {
  installDom();

  await assert.rejects(
    waitForElements({ selector: "#never", once: true, timeout: 30 }),
    (err) => {
      assert.ok(err instanceof WaitForElementError);
      assert.equal(err.reason, "timeout");
      return true;
    },
  );
});

test("waitForElements: 非 once 超时 resolve 已收集元素", async () => {
  installDom(
    '<!doctype html><html><body><div class="item" id="a"></div></body></html>',
  );

  const [els] = await waitForElements({ selector: ".item", timeout: 50 });
  assert.equal(els.length, 1);
  assert.equal(els[0].id, "a");
});

test("waitForElements: 无匹配超时 resolve 空数组", async () => {
  installDom();

  const [els] = await waitForElements({ selector: "#missing", timeout: 30 });
  assert.deepEqual(els, []);
});

test("waitForElements: maxElements 达到数量即 resolve", async () => {
  installDom(
    "<!doctype html><html><body>" +
      '<div class="item" id="a"></div>' +
      '<div class="item" id="b"></div>' +
      '<div class="item" id="c"></div>' +
      "</body></html>",
  );

  const [els] = await waitForElements({
    selector: ".item",
    maxElements: 2,
    timeout: 1_000,
  });
  assert.equal(els.length, 2);
});

// quietMs 用例（放宽到 < 2_000，插入前 sleep(20)）
test("waitForElements: quietMs 静默期后 resolve，不等 timeout", async () => {
  installDom();
  const startedAt = Date.now();

  const promise = waitForElements({
    selector: ".item",
    quietMs: 80,
    timeout: 5_000,
  });

  await sleep(20);
  const a = document.createElement("div");
  a.className = "item";
  a.id = "a";
  document.body.append(a);

  await sleep(20);
  const b = document.createElement("div");
  b.className = "item";
  b.id = "b";
  document.body.append(b);

  const [els] = await promise;
  const elapsed = Date.now() - startedAt;

  assert.equal(els.length, 2);
  assert.ok(
    elapsed < 2_000,
    `expected quietMs resolve well before timeout, got ${elapsed}ms`,
  );
});

test("waitForElements: quietMs 无任何变化时不提前 resolve（仍等 timeout）", async () => {
  installDom();
  const startedAt = Date.now();

  const [els] = await waitForElements({
    selector: "#missing",
    quietMs: 50,
    timeout: 150,
  });
  const elapsed = Date.now() - startedAt;

  assert.deepEqual(els, []);
  // 没有任何 DOM 变化，静默期不应 arm，应等满 timeout
  assert.ok(elapsed >= 130, `expected wait until timeout, got ${elapsed}ms`);
});

test("waitForElements: callback 对每个新元素触发一次，第二参数为命中 selector", async () => {
  installDom(
    "<!doctype html><html><body>" +
      '<div class="item" id="a"></div>' +
      '<div class="item" id="b"></div>' +
      "</body></html>",
  );

  const seen = [];
  const [els] = await waitForElements({
    selector: ".item",
    maxElements: 2,
    timeout: 1_000,
    callback: (el, selector) => seen.push([el.id, selector]),
  });

  assert.equal(els.length, 2);
  assert.equal(seen.length, 2);
  assert.ok(seen.every(([, sel]) => sel === ".item"));
});

test("waitForElements: 多 selector 时 callback 第二参数区分来源", async () => {
  installDom(
    "<!doctype html><html><body>" +
      '<div class="a" id="el-a"></div>' +
      '<div class="b" id="el-b"></div>' +
      "</body></html>",
  );

  const seen = [];
  await waitForElements({
    selector: [".a", ".b"],
    maxElements: 2,
    timeout: 1_000,
    callback: (el, selector) => seen.push({ id: el.id, selector }),
  });

  const byId = Object.fromEntries(seen.map((s) => [s.id, s.selector]));
  assert.equal(byId["el-a"], ".a");
  assert.equal(byId["el-b"], ".b");
});

test("waitForElements: maxCallbacks 达到上限后停止", async () => {
  installDom();

  let count = 0;
  const promise = waitForElements({
    selector: ".item",
    maxCallbacks: 2,
    timeout: 5_000,
    callback: () => count++,
  });

  // 陆续插入 5 个
  for (let i = 0; i < 5; i++) {
    const el = document.createElement("div");
    el.className = "item";
    el.id = `i${i}`;
    document.body.append(el);
    await sleep(10);
  }

  await promise;
  assert.ok(count <= 2, `expected callback count <= 2, got ${count}`);
});

test("waitForElements: filter 过滤生效", async () => {
  installDom(
    "<!doctype html><html><body>" +
      '<div class="item" id="keep" data-ok="true"></div>' +
      '<div class="item" id="drop" data-ok="false"></div>' +
      "</body></html>",
  );

  const [els] = await waitForElements({
    selector: ".item",
    maxElements: 1,
    timeout: 1_000,
    filter: (e) => e.dataset.ok === "true",
  });
  assert.equal(els.length, 1);
  assert.equal(els[0].id, "keep");
});

test("waitForElements: 多 selector 结果去重", async () => {
  installDom(
    '<!doctype html><html><body><div class="a b" id="both"></div></body></html>',
  );

  const [els] = await waitForElements({
    selector: [".a", ".b"],
    maxElements: 1,
    timeout: 1_000,
  });
  assert.equal(els.length, 1);
  assert.equal(els[0].id, "both");
});

test("waitForElements: sortByDomOrder 按 DOM 顺序返回", async () => {
  installDom(
    "<!doctype html><html><body>" +
      '<div class="item" id="a"></div>' +
      '<div class="item" id="b"></div>' +
      '<div class="item" id="c"></div>' +
      "</body></html>",
  );

  const [els] = await waitForElements({
    selector: ".item",
    maxElements: 3,
    timeout: 1_000,
    sortByDomOrder: true,
  });
  assert.deepEqual(
    els.map((e) => e.id),
    ["a", "b", "c"],
  );
});

test("waitForElements: pruneRemoved 剔除已移除元素", async () => {
  installDom();
  const promise = waitForElements({
    selector: ".item",
    timeout: 150,
    pruneRemoved: true,
  });

  const a = document.createElement("div");
  a.className = "item";
  a.id = "a";
  document.body.append(a);

  await sleep(30);
  a.remove();

  const b = document.createElement("div");
  b.className = "item";
  b.id = "b";
  document.body.append(b);

  const [els] = await promise;
  const ids = els.map((e) => e.id);
  assert.ok(ids.includes("b"));
  assert.ok(!ids.includes("a"), "a 已移除，应被剔除");
});

test("waitForElements: abort 以 abort 原因 reject", async () => {
  installDom();
  const ac = new AbortController();
  const promise = waitForElements({ selector: "#never", signal: ac.signal });

  ac.abort();

  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof WaitForElementError);
    assert.equal(err.reason, "abort");
    return true;
  });
});

test("waitForElements: 非法选择器 reject", async () => {
  installDom();

  await assert.rejects(waitForElements({ selector: "[" }), (err) => {
    assert.ok(err instanceof WaitForElementError);
    assert.equal(err.reason, "invalid-selector");
    return true;
  });
});

test("waitForElements: 空 selector 数组 reject", async () => {
  installDom();

  await assert.rejects(
    waitForElements({ selector: [] }),
    /selector array cannot be empty/,
  );
});
