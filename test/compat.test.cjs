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
 * 四、容器 / 去重 / 兼容性
 * ============================================================ */

test("containerSelector: 限定在容器内查找", async () => {
  installDom(
    "<!doctype html><html><body>" +
      '<div id="outside" class="item"></div>' +
      '<div id="scope"><div id="inside" class="item"></div></div>' +
      "</body></html>",
  );

  const [el] = await waitForElement({
    selector: ".item",
    containerSelector: "#scope",
    timeout: 1_000,
  });
  assert.equal(el.id, "inside");
});

test("containerSelector: 容器不存在时回退到 document", async () => {
  installDom(
    '<!doctype html><html><body><div class="item" id="fallback"></div></body></html>',
  );

  const [el] = await waitForElement({
    selector: ".item",
    containerSelector: "#not-exist",
    timeout: 1_000,
  });
  assert.equal(el.id, "fallback");
});

test("waitForSelector: deprecated 别名仍可用", async () => {
  installDom(
    '<!doctype html><html><body><div class="item" id="a"></div></body></html>',
  );

  const [els] = await waitForSelector({
    selector: ".item",
    once: true,
    timeout: 1_000,
  });
  assert.equal(els.length, 1);
  assert.equal(els[0].id, "a");
});

test("WaitForSelectorError 是 WaitForElementError 的别名", () => {
  assert.equal(WaitForSelectorError, WaitForElementError);
});

test("cleanup 幂等：settle 后重复调用不抛错", async () => {
  installDom(
    '<!doctype html><html><body><button id="ready"></button></body></html>',
  );

  const [, cleanup] = await waitForElement({ selector: "#ready" });
  cleanup();
  cleanup();
  cleanup();
});

test("document 不可用时 reject", async () => {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, "document");
  delete globalThis.document;
  try {
    await assert.rejects(
      waitForElements({ selector: "#ready" }),
      /document is not available/,
    );
  } finally {
    if (prevDesc) Object.defineProperty(globalThis, "document", prevDesc);
  }
});
