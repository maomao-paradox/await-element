const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const { JSDOM } = require("jsdom");
const {
  waitForElement,
  waitForElements,
  WaitForElementError,
} = require("../dist/index.cjs");

let dom;
const globalNames = ["document", "MutationObserver", "Node", "HTMLElement"];
const previousGlobals = new Map(
  globalNames.map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ]),
);

function installDom(html = "<!doctype html><html><body></body></html>") {
  dom = new JSDOM(html);
  globalThis.document = dom.window.document;
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.Node = dom.window.Node;
  globalThis.HTMLElement = dom.window.HTMLElement;
}

afterEach(() => {
  dom?.window.close();
  dom = undefined;
  for (const [name, descriptor] of previousGlobals) {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor);
    } else {
      delete globalThis[name];
    }
  }
});

/* -------------------- waitForElement（等单个） -------------------- */

test("waitForElement: 解析已存在的元素并返回单元素", async () => {
  installDom(
    '<!doctype html><html><body><button id="ready"></button></body></html>',
  );

  const [element, cleanup] = await waitForElement({
    selector: "#ready",
  });

  assert.equal(element.id, "ready");
  assert.equal(typeof cleanup, "function");
  cleanup();
});

test("waitForElement: 元素插入后解析", async () => {
  installDom();
  const result = waitForElement({
    selector: ".late",
    timeout: 1_000,
  });
  const element = document.createElement("div");
  element.className = "late";
  document.body.append(element);

  const [found] = await result;
  assert.equal(found, element);
});

test("waitForElement: 超时以 timeout 原因 reject，携带已找到元素", async () => {
  installDom();

  await assert.rejects(
    waitForElement({ selector: "#missing", timeout: 10 }),
    (err) => {
      assert.ok(err instanceof WaitForElementError);
      assert.equal(err.reason, "timeout");
      assert.deepEqual(err.found, []);
      return true;
    },
  );
});

test("waitForElement: 超时 reject 时携带部分已收集元素", async () => {
  installDom();
  const result = waitForElement({
    selector: ".item",
    timeout: 30,
    // 不传 once：waitForElement 隐含 once，但这里用非匹配场景验证 found 为空
  });

  await assert.rejects(result, (err) => {
    assert.ok(err instanceof WaitForElementError);
    assert.equal(err.reason, "timeout");
    return true;
  });
});

test("waitForElement: abort 以 abort 原因 reject", async () => {
  installDom();
  const controller = new AbortController();
  const result = waitForElement({
    selector: "#never",
    signal: controller.signal,
  });

  controller.abort();

  await assert.rejects(result, (err) => {
    assert.ok(err instanceof WaitForElementError);
    assert.equal(err.reason, "abort");
    assert.deepEqual(err.found, []);
    return true;
  });
});

test("waitForElement: 非法选择器以 invalid-selector 原因 reject", async () => {
  installDom();

  await assert.rejects(waitForElement({ selector: "[" }), (err) => {
    assert.ok(err instanceof WaitForElementError);
    assert.equal(err.reason, "invalid-selector");
    return true;
  });
});

test("waitForElement: maxWaitTimes 耗尽以 max-attempts 原因 reject", async () => {
  installDom();

  await assert.rejects(
    waitForElement({ selector: "#never", maxWaitTimes: 3, interval: 10 }),
    (err) => {
      assert.ok(err instanceof WaitForElementError);
      assert.equal(err.reason, "max-attempts");
      return true;
    },
  );
});

test("waitForElement: initCallback 抛错以 init-failed 原因 reject", async () => {
  installDom();

  await assert.rejects(
    waitForElement({
      selector: "#ready",
      initCallback: () => {
        throw new Error("boom");
      },
    }),
    (err) => {
      assert.ok(err instanceof WaitForElementError);
      assert.equal(err.reason, "init-failed");
      return true;
    },
  );
});

/* -------------------- waitForElements（收集多个） -------------------- */

test("waitForElements: 默认收集所有匹配元素", async () => {
  installDom(
    "<!doctype html><html><body>" +
      '<div class="item" id="a"></div>' +
      '<div class="item" id="b"></div>' +
      "</body></html>",
  );

  const [elements, cleanup] = await waitForElements({
    selector: ".item",
    timeout: 50, // 超时 resolve，返回已收集的 2 个元素
  });

  assert.equal(elements.length, 2);
  assert.deepEqual(elements.map((el) => el.id).sort(), ["a", "b"]);
  cleanup();
});

test("waitForElements: once: true 只等第一个，返回数组", async () => {
  installDom(
    '<!doctype html><html><body><div class="item" id="first"></div></body></html>',
  );

  const [elements] = await waitForElements({
    selector: ".item",
    once: true,
    timeout: 1_000,
  });

  assert.equal(elements.length, 1);
  assert.equal(elements[0].id, "first");
});

test("waitForElements: 超时 resolve 已收集元素（非 reject）", async () => {
  installDom();

  const [elements, cleanup] = await waitForElements({
    selector: "#missing",
    timeout: 10,
  });

  assert.deepEqual(elements, []);
  cleanup();
});

test("waitForElements: maxWaitTimes 耗尽 resolve 已收集元素", async () => {
  installDom(
    '<!doctype html><html><body><div class="item" id="a"></div></body></html>',
  );

  const [elements] = await waitForElements({
    selector: ".item",
    maxWaitTimes: 3,
    interval: 10,
  });

  assert.equal(elements.length, 1);
  assert.equal(elements[0].id, "a");
});

test("waitForElements: callback 对每个新元素触发一次", async () => {
  installDom(
    "<!doctype html><html><body>" +
      '<div class="item" id="a"></div>' +
      '<div class="item" id="b"></div>' +
      "</body></html>",
  );

  const seen = [];
  const [elements] = await waitForElements({
    selector: ".item",
    timeout: 50,
    callback: (el) => seen.push(el.id),
  });

  assert.equal(elements.length, 2);
  assert.deepEqual(seen.sort(), ["a", "b"]);
});

test("waitForElements: filter 过滤匹配元素", async () => {
  installDom(
    "<!doctype html><html><body>" +
      '<div class="item" id="keep" data-ok="true"></div>' +
      '<div class="item" id="drop" data-ok="false"></div>' +
      "</body></html>",
  );

  const [elements] = await waitForElements({
    selector: ".item",
    timeout: 50,
    filter: (el) => el.dataset.ok === "true",
  });

  assert.equal(elements.length, 1);
  assert.equal(elements[0].id, "keep");
});

test("waitForElements: 多个选择器结果去重", async () => {
  installDom(
    '<!doctype html><html><body><div class="a b" id="both"></div></body></html>',
  );

  const [elements] = await waitForElements({
    selector: [".a", ".b"],
    timeout: 50,
  });

  assert.equal(elements.length, 1);
  assert.equal(elements[0].id, "both");
});

test("waitForElements: abort 以 abort 原因 reject", async () => {
  installDom();
  const controller = new AbortController();
  const result = waitForElements({
    selector: "#never",
    signal: controller.signal,
  });

  controller.abort();

  await assert.rejects(result, (err) => {
    assert.ok(err instanceof WaitForElementError);
    assert.equal(err.reason, "abort");
    return true;
  });
});

test("waitForElements: 非法选择器以 invalid-selector 原因 reject", async () => {
  installDom();

  await assert.rejects(waitForElements({ selector: "[" }), (err) => {
    assert.ok(err instanceof WaitForElementError);
    assert.equal(err.reason, "invalid-selector");
    return true;
  });
});

/* -------------------- 兼容性与边界 -------------------- */

test("cleanup 幂等：settle 后重复调用不抛错", async () => {
  installDom(
    '<!doctype html><html><body><button id="ready"></button></body></html>',
  );

  const [, cleanup] = await waitForElement({ selector: "#ready" });

  cleanup();
  cleanup();
  cleanup();
});

test("selector 数组为空时 reject", async () => {
  installDom();

  await assert.rejects(
    waitForElements({ selector: [] }),
    /selector array cannot be empty/,
  );
});

test("document 不可用时 reject", async () => {
  // 不调用 installDom，且 afterEach 已恢复全局
  const prevDocument = globalThis.document;
  delete globalThis.document;
  try {
    await assert.rejects(
      waitForElements({ selector: "#ready" }),
      /document is not available/,
    );
  } finally {
    if (prevDocument !== undefined) globalThis.document = prevDocument;
  }
});
