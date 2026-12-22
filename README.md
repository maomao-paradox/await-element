# await-element

一个浏览器端 DOM 工具：等待一个或多个 CSS 选择器匹配到元素。默认使用 `MutationObserver` 监听 DOM 变化，在不支持观察器或配置了检查次数上限时用轮询兜底。支持真 `<iframe>`、shadow DOM 与 wujie 等微前端容器。

## 安装

```sh
npm install await-element
```

## 使用

### 等单个元素

`waitForElement` 是 `document.querySelector` 的异步版本，找到第一个匹配元素即返回：

```ts
import { waitForElement, WaitForSelectorError } from "await-element";

try {
  const [btn] = await waitForElement({
    selector: '[data-testid="auth-login-submit-button"]',
    timeout: 5_000,
  });
  enrichQuickLogin(btn, { strategy: PositionStrategy.Down, offset: { y: 10 } });
} catch (e) {
  if (e instanceof WaitForSelectorError && e.reason === "timeout") {
    console.warn("5 秒内未找到登录按钮");
  }
}
```

### 收集多个元素

`waitForElements` 是 `document.querySelectorAll` 的异步版本，默认持续收集直到超时或达到 `maxWaitTimes`：

```ts
import { waitForElements } from "await-element";

const [items, cleanup] = await waitForElements({
  selector: ".list-item",
  maxWaitTimes: 10,
  interval: 200,
  callback: (el) => bindItem(el),
});

// 等待结束后监听器与计时器已自动清理；cleanup 仍可安全地再次调用
cleanup();
```

### 多个选择器

传入数组时匹配结果会去重：

```ts
const [elements] = await waitForElements({
  selector: [".primary-action", '[data-ready="true"]'],
  timeout: 5_000,
});
```

### CommonJS

```js
const { waitForElement, waitForElements } = require("await-element");
```

## API

```ts
waitForElement(options): Promise<[HTMLElement, () => void]>
waitForElements(options): Promise<[HTMLElement[], () => void]>
```

两个入口共享同一套选项，区别只在返回形态与 `once` 语义：

| 入口              | 返回                       | `once`              | 语义             |
| ----------------- | -------------------------- | ------------------- | ---------------- |
| `waitForElement`  | `[HTMLElement, cleanup]`   | 隐含 `true`，无需传 | 等第一个匹配元素 |
| `waitForElements` | `[HTMLElement[], cleanup]` | 可选，默认 `false`  | 收集全部匹配元素 |

### 选项

| 选项                  | 类型                                | 默认值                               | 说明                                                                                                                                                                   |
| --------------------- | ----------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `selector`            | `string \| string[]`                | 必填                                 | 一个或多个 CSS 选择器。空值或非法选择器会使 Promise reject。                                                                                                           |
| `containerSelector`   | `string`                            | —                                    | 查找根容器。支持真 `<iframe>`（取 `contentDocument`）、shadow host（取 `shadowRoot`）、wujie / 普通容器（同层渲染，直接在容器内查询）。找不到容器时回退到 `document`。 |
| `timeout`             | `number`                            | `30000`                              | 最长等待毫秒数。`0` 或负数禁用超时。超时以 `WaitForSelectorError`（`reason: "timeout"`）**reject**，`found` 携带已收集的元素。与 `maxWaitTimes` 互斥。                 |
| `maxWaitTimes`        | `number`                            | 不限                                 | 最大检查次数，仅正数生效。与 `timeout` 互斥。达到上限时：`waitForElement` 以 `reason: "max-attempts"` reject；`waitForElements` resolve 返回已收集元素。               |
| `interval`            | `number`                            | `100`                                | 轮询间隔毫秒数；`0` 使用默认值。                                                                                                                                       |
| `callback`            | `(element: HTMLElement) => void`    | —                                    | 每个新匹配元素被收录时调用一次。回调抛出的异常会记录到控制台，不中断等待。                                                                                             |
| `filter`              | `(element: HTMLElement) => boolean` | —                                    | 只收录返回 `true` 的匹配元素。用于**动态条件**（如可见性 `el.offsetParent !== null`）；静态属性匹配请直接写进 `selector`。过滤器抛错会记录到控制台，该元素被忽略。     |
| `initCallback`        | `() => void`                        | —                                    | 搜索开始前调用一次。抛错会以 `reason: "init-failed"` reject。                                                                                                          |
| `useMutationObserver` | `boolean`                           | `true`                               | 设为 `false` 时只使用轮询。                                                                                                                                            |
| `observerOptions`     | `MutationObserverInit`              | `{ childList: true, subtree: true }` | 自定义 `MutationObserver` 监听选项。开启 `attributes` / `characterData` 会退化为全量扫描。                                                                             |
| `signal`              | `AbortSignal`                       | —                                    | 中止等待；Promise 以 `WaitForSelectorError`（`reason: "abort"`）reject，并清理资源。                                                                                   |
| `debug`               | `boolean`                           | `false`                              | 打开内部日志（observer 失败、callback 异常、cleanup 异常等）。生产环境保持关闭。                                                                                       |

### 返回值

Promise 返回二元组：匹配到的元素与清理函数。

- `waitForElement` 返回 `[HTMLElement, cleanup]`，元素一定存在（否则 reject）。
- `waitForElements` 返回 `[HTMLElement[], cleanup]`，数组可能为空（`maxWaitTimes` 耗尽且未找到）。

等待结束时内部观察器、计时器及事件监听器会自动清理；返回的 `cleanup` 幂等，settle 后调用为 no-op，可用于额外的显式清理。

### 错误处理

失败统一 reject `WaitForSelectorError`，通过 `reason` 区分：

```ts
import { WaitForSelectorError } from "await-element";

try {
  await waitForElement({ selector: ".submit", timeout: 5_000 });
} catch (e) {
  if (e instanceof WaitForSelectorError) {
    switch (e.reason) {
      case "timeout": // 超过 timeout
      case "abort": // signal.abort()
      case "max-attempts": // once 模式下 maxWaitTimes 耗尽
      case "invalid-selector": // 非法 CSS 选择器
      case "init-failed": // initCallback 抛错
    }
    console.log("已收集到的元素：", e.found);
  }
}
```

### 废弃 API

`waitForSelector` 保留为 `waitForElements` 的别名，旧代码零改动可运行，但会显示 deprecation 提示。新代码请使用 `waitForElement` / `waitForElements`。

此包依赖浏览器 DOM API，只能在 `document` 可用的环境中调用。

## 更新日志

### v1.0.1（2026-02-05）

**新增**

- 双入口：`waitForElement`（返回单元素，隐含 `once: true`）与 `waitForElements`（返回数组，默认收集全部），分别对齐 `querySelector` / `querySelectorAll` 的异步语义。
- `WaitForSelectorError` 错误类，携带 `reason`（`timeout` / `abort` / `max-attempts` / `invalid-selector` / `init-failed`）与已收集的 `found` 元素。
- `debug` 选项，打开内部日志。
- `containerSelector` 支持 shadow host 与 wujie 等普通容器（同层渲染）。

**变更**

- `iframeSelector` 改名为 `containerSelector`，语义扩展为"查找根容器"。**修复 wujie 场景参数失效问题**：旧实现只处理 `contentDocument` / `shadowRoot`，wujie 容器两者都没有，会静默退回 `document`。
- 超时行为从 resolve 空数组改为 **reject** `WaitForSelectorError(reason: "timeout")`，调用方可显式区分超时与"找到 0 个"。
- `maxWaitTimes` 与 `timeout` 改为**互斥**（类型层判别联合约束），避免 `maxWaitTimes` 强制轮询覆盖 observer 调度节奏。
- `callback` 类型收紧为 `(element: HTMLElement) => void`，删除 `callbackArgs`（改用闭包捕获参数）。
- `initCallback` 抛错改为 reject（`reason: "init-failed"`），不再静默继续。
- `once: true` 且 `maxWaitTimes` 耗尽时改为 reject（`reason: "max-attempts"`），不再 resolve 空数组。

**修复**

- root 切换时 observer 观察失败被永久置 `null` 的问题：新增 `observerNeedsReconnect` 标记，下次检查尝试重连。
- `scheduleSearch` 每次调用都 `clearTimeout` 重置、高频 mutation 饿死调度的问题：改为 trailing 去抖，已有调度时不重置。
- `queryElements` 因存在 `filter` 而放弃增量查询优化的问题：候选元素已在文档中，`filter` 在其上执行不影响正确性，已删除该限制。
- `cleanup` 重复执行问题：新增 `cleanedUp` 标志，幂等。
- `bindIframeLoadListener` 对 wujie 容器空转监听 `load` 的问题：仅对真 `<iframe>` 绑定。

**废弃**

- `waitForSelector` 保留为 `waitForElements` 别名。
- `WaitForSelectorOptions` 保留为 `WaitForElementsOptions` 别名。

---

### v1.0.0

初始版本。提供 `waitForSelector(options): Promise<[HTMLElement[], cleanup]>`，支持 `MutationObserver` + 轮询兜底、`once`、`timeout`、`maxWaitTimes`、`callback`、`filter`、`iframeSelector` 等选项。超时与 `maxWaitTimes` 耗尽以 resolve 返回已收集元素。

## 开发

```sh
npm install
npm test
npm pack --dry-run
```

`npm pack` 和 `npm publish` 会在打包前自动构建 ESM、CommonJS 和 TypeScript 声明文件。
