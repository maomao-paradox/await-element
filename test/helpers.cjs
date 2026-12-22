const { afterEach } = require("node:test");
const { JSDOM } = require("jsdom");

const globalNames = ["document", "MutationObserver", "Node", "HTMLElement"];
const previousGlobals = new Map(
  globalNames.map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ]),
);

let dom;

function installDom(html = "<!doctype html><html><body></body></html>") {
  dom = new JSDOM(html);
  globalThis.document = dom.window.document;
  globalThis.MutationObserver = dom.window.MutationObserver;
  globalThis.Node = dom.window.Node;
  globalThis.HTMLElement = dom.window.HTMLElement;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// 在引入本 helper 的文件中注册 afterEach 清理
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

module.exports = { installDom, sleep };
