const assert = require("node:assert/strict");
const { test } = require("node:test");
const { installDom, sleep } = require("./helpers.cjs");
const {
  observeElements,
  getActiveObservers,
  WaitForElementError,
} = require("../dist/index.cjs");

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

test("observeElements: 元素出现即回调，每个新元素一次", async () => {
  installDom();
  const seen = [];
  const stop = observeElements({
    selector: ".item",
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
  try {
    assert.deepEqual(seen.sort(), ["a", "b"]);
  } finally {
    stop();
  }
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
  const stop = observeElements({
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
  try {
    assert.deepEqual(seen, ["a"]);
  } finally {
    stop();
  }
});

test("observeElements: maxElements 达到后自动停止", async () => {
  installDom();
  const seen = [];
  const stop = observeElements({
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
  stop();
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
    timeout: 2_000,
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
  const stop = observeElements({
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
  stop();
  assert.deepEqual(seen, []);
});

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

test("observeElements: selector 数组含非法项同步抛错", () => {
  installDom();
  assert.throws(
    () => observeElements({ selector: [".ok", "["], callback: () => {} }),
    (err) => {
      assert.ok(err instanceof WaitForElementError);
      assert.equal(err.reason, "invalid-selector");
      return true;
    },
  );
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
  await sleep(100);
  try {
    assert.deepEqual(seen.sort(), ["a", "b"]);
  } finally {
    stop();
  }
});

/* ============================================================
 * 覆盖模式去重 + 共享池
 * ============================================================ */

test("observeElements: 同 selector 同 container 重复调用，旧的先停，不双回调", async () => {
  installDom();
  const hitsOld = [];
  const hitsNew = [];

  const stopOld = observeElements({
    selector: ".item",
    timeout: 2_000,
    callback: (el) => hitsOld.push(el.id),
  });

  const stopNew = observeElements({
    selector: ".item",
    timeout: 2_000,
    callback: (el) => hitsNew.push(el.id),
  });

  const a = document.createElement("div");
  a.className = "item";
  a.id = "a";
  document.body.append(a);
  await sleep(100);

  stopNew();
  // 旧监听应已被覆盖停止，不会收到回调
  assert.deepEqual(hitsOld, []);
  assert.deepEqual(hitsNew, ["a"]);
});

test("observeElements: 指定 id 时按 id 覆盖，同 id 旧监听先停", async () => {
  installDom();
  const hitsOld = [];
  const hitsNew = [];

  observeElements({
    id: "my-feature",
    selector: ".item",
    timeout: 2_000,
    callback: (el) => hitsOld.push(el.id),
  });

  const stopNew = observeElements({
    id: "my-feature",
    selector: ".other",
    timeout: 2_000,
    callback: (el) => hitsNew.push(el.id),
  });

  // 两个不同 selector，但 id 相同 → 旧的被覆盖停止
  const a = document.createElement("div");
  a.className = "item";
  a.id = "a";
  document.body.append(a);
  const b = document.createElement("div");
  b.className = "other";
  b.id = "b";
  document.body.append(b);

  await sleep(100);
  stopNew();

  assert.deepEqual(hitsOld, []);
  assert.deepEqual(hitsNew, ["b"]);
});

test("observeElements: 不同 selector 不同 id 互不覆盖，并行运行", async () => {
  installDom();
  const hitsA = [];
  const hitsB = [];

  const stopA = observeElements({
    selector: ".a",
    timeout: 2_000,
    callback: (el) => hitsA.push(el.id),
  });
  const stopB = observeElements({
    selector: ".b",
    timeout: 2_000,
    callback: (el) => hitsB.push(el.id),
  });

  const a = document.createElement("div");
  a.className = "a";
  a.id = "a1";
  document.body.append(a);
  const b = document.createElement("div");
  b.className = "b";
  b.id = "b1";
  document.body.append(b);

  await sleep(100);
  stopA();
  stopB();

  assert.deepEqual(hitsA, ["a1"]);
  assert.deepEqual(hitsB, ["b1"]);
});

test("observeElements: stop 后从活跃表移除，再次注册可正常覆盖", async () => {
  installDom();
  const hits1 = [];
  const hits2 = [];

  const stop1 = observeElements({
    selector: ".item",
    timeout: 2_000,
    callback: (el) => hits1.push(el.id),
  });
  stop1();

  const stop2 = observeElements({
    selector: ".item",
    timeout: 2_000,
    callback: (el) => hits2.push(el.id),
  });

  const a = document.createElement("div");
  a.className = "item";
  a.id = "a";
  document.body.append(a);
  await sleep(100);
  try {
    assert.deepEqual(hits1, []);
    assert.deepEqual(hits2, ["a"]);
  } finally {
    stop2();
  }
});

test("getActiveObservers: 注册后可见，stop 后移除", () => {
  installDom();
  const before = getActiveObservers().size;
  const stop = observeElements({
    id: "active-test",
    selector: ".item",
    timeout: 2_000,
    callback: () => {},
  });
  const afterAdd = getActiveObservers().size;
  assert.equal(afterAdd, before + 1);

  stop();
  const afterStop = getActiveObservers().size;
  assert.equal(afterStop, before);
});

test("共享 MutationObserver: 多个观察者共用，元素插入都触发", async () => {
  installDom();
  const hits1 = [];
  const hits2 = [];

  const stop1 = observeElements({
    selector: ".one",
    timeout: 2_000,
    callback: (el) => hits1.push(el.id),
  });
  const stop2 = observeElements({
    selector: ".two",
    timeout: 2_000,
    callback: (el) => hits2.push(el.id),
  });

  const one = document.createElement("div");
  one.className = "one";
  one.id = "one";
  document.body.append(one);
  const two = document.createElement("div");
  two.className = "two";
  two.id = "two";
  document.body.append(two);

  await sleep(100);
  stop1();
  stop2();

  assert.deepEqual(hits1, ["one"]);
  assert.deepEqual(hits2, ["two"]);
});
