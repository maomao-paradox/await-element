# await-element

一个浏览器端 DOM 工具：等待一个或多个 CSS 选择器匹配到元素。默认使用 `MutationObserver` 监听 DOM 变化，在不支持观察器或配置了检查次数上限时用轮询兜底。支持真 `<iframe>`、shadow DOM 与 wujie 等微前端容器。

面向**浏览器扩展 / 用户脚本 / 运行时 DOM 监听**场景：平铺注册多个监听、元素出现即回调、组件卸载可停止、不产生 UnhandledRejection。

## 安装

```sh
npm install await-element
```

## 使用

### 1. 等单个元素（await）

`waitForElement` 是 `document.querySelector` 的异步版本，找到第一个匹配元素即返回：

```ts
import { waitForElement, WaitForElementError } from "await-element";

try {
  const [btn] = await waitForElement({
    selector: '[data-testid="auth-login-submit-button"]',
    timeout: 5_000,
  });
  enrichQuickLogin(btn, { strategy: PositionStrategy.Down, offset: { y: 10 } });
} catch (e) {
  if (e instanceof WaitForElementError && e.reason === "timeout") {
    console.warn("5 秒内未找到登录按钮");
  }
}
```

### 2. 收集一批元素（await）

`waitForElements` 是 `document.querySelectorAll` 的异步版本，适合"列表渲染完统一处理"：

```ts
import { waitForElements } from "await-element";

// 等列表稳定：最后一次 DOM 变化后 300ms 无变化即 resolve，不用干等 timeout
const [items, cleanup] = await waitForElements({
  selector: ".list-item",
  quietMs: 300,
  timeout: 10_000,
  callback: (el) => bindItem(el),
});

// 等待结束后监听器与计时器已自动清理；cleanup 仍可安全地再次调用
cleanup();
```

也可以按数量结束：

```ts
// 收集到 5 个即 resolve
const [items] = await waitForElements({
  selector: ".list-item",
  maxElements: 5,
  timeout: 5_000,
});
```

### 3. 后台流式监听（扩展主场景）

`observeElements` **同步返回 `stop` 句柄，不返回 Promise**。适合平铺注册多个监听，元素出现即回调，不阻塞后续注册，也没有 UnhandledRejection 风险：

```ts
import { observeElements } from "await-element";

const stopTitle = observeElements({
  selector: "#app > div > form > div.title",
  timeout: 10_000,
  callback: (el) => enrichQuickLogin(el, { strategy: "right", containment: "inside" }),
});

const stopNav = observeElements({
  selector: "#app > div > div.navbar > div.right-menu",
  timeout: 10_000,
  callback: (el) => enrichQuickLogin(el, { strategy: "left", containment: "outside" }),
});

const stopBtn = observeElements({
  selector: "button.el-button",
  filter: (el) => el.innerText === "完成编辑",
  once: true, // 命中第一个后自动停止监听
  timeout: 30_000,
  callback: (el) => injectSyncFormButton(el, "afterbegin"),
});

// 页面卸载 / 路由切换 / 扩展 content script 销毁时
stopTitle();
stopNav();
stopBtn();
```

`observeElements` 的停止条件：`stop()` 手动停止、`signal` abort、`timeout` 到达、`maxWaitTimes` 耗尽、`maxElements` 达到、`once` 命中第一个、`maxCallbacks` 达到。任一触发即静默清理，不 reject。

### 4. 多个选择器

传入数组时匹配结果会去重，`callback` 第二参数会告诉你命中的是哪个 selector：

```ts
const [elements] = await waitForElements({
  selector: [".primary-action", '[data-ready="true"]'],
  timeout: 5_000,
  callback: (el, matchedSelector) => {
    console.log(el, "由", matchedSelector, "命中");
  },
});
```

### 5. CommonJS

```js
const { waitForElement, waitForElements, observeElements } = require("await-element");
```

## API

```ts
waitForElement(options): Promise<[HTMLElement, () => void]>
waitForElements(options): Promise<[HTMLElement[], () => void]>
observeElements(options): () => void
```

三个入口职责：

| 入口               | 返回                       | 场景                                   |
| ------------------ | -------------------------- | -------------------------------------- |
| `waitForElement`   | `[HTMLElement, cleanup]`   | 等第一个匹配元素，命中即返回           |
| `waitForElements`  | `[HTMLElement[], cleanup]` | 收集一批元素，靠 `quietMs` / `maxElements` / `timeout` 结束 |
| `observeElements`  | `() => void`（同步 stop）  | 后台流式监听，扩展平铺注册多个监听     |

### 公共选项

| 选项                  | 类型                                | 默认值                               | 说明                                                                                                                                                                   |
| --------------------- | ----------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `selector`            | `string \| string[]`                | 必填                                 | 一个或多个 CSS 选择器。空值或非法选择器会在入口直接报错（`waitForElement(s)` reject，`observeElements` 同步 throw）。                                                  |
| `containerSelector`   | `string`                            | —                                    | 查找根容器。支持真 `<iframe>`（取 `contentDocument`）、shadow host（取 `shadowRoot`）、wujie / 普通容器（同层渲染，直接在容器内查询）。找不到容器时回退到 `document`。 |
| `timeout`             | `number`                            | `30000`                              | 最长等待毫秒数。`0` 或负数禁用超时。与 `maxWaitTimes` 互斥。                                                                                                           |
| `maxWaitTimes`        | `number`                            | 不限                                 | 最大检查次数，仅正数生效。与 `timeout` 互斥。**新代码建议用 `timeout` 或 `maxElements`**。                                                                             |
| `interval`            | `number`                            | `100`                                | 轮询间隔毫秒数；`0` 使用默认值。                                                                                                                                       |
| `filter`              | `(element: HTMLElement) => boolean` | —                                    | 只收录返回 `true` 的匹配元素。用于**动态条件**（如可见性 `el.offsetParent !== null`）；静态属性匹配请直接写进 `selector`。过滤器抛错会记录到控制台，该元素被忽略。     |
| `initCallback`        | `() => void`                        | —                                    | 搜索开始前调用一次。抛错会以 `reason: "init-failed"` reject（`observeElements` 下停止监听）。                                                                          |
| `useMutationObserver` | `boolean`                           | `true`                               | 设为 `false` 时只使用轮询。                                                                                                                                            |
| `observerOptions`     | `MutationObserverInit`              | `{ childList: true, subtree: true }` | 自定义 `MutationObserver` 监听选项。开启 `attributes` / `characterData` 会退化为全量扫描。                                                                             |
| `signal`              | `AbortSignal`                       | —                                    | 中止等待 / 停止监听。`waitForElement(s)` 以 `reason: "abort"` reject；`observeElements` 静默停止。                                                                      |
| `debug`               | `boolean`                           | `false`                              | 打开内部日志（observer 失败、callback 异常、cleanup 异常等）。生产环境保持关闭。                                                                                       |
| `sortByDomOrder`      | `boolean`                           | `false`                              | 返回前按 DOM 顺序重排收集到的元素。                                                                                                                                    |
| `pruneRemoved`        | `boolean`                           | `false`                              | 返回前剔除已脱离文档的元素（SPA 重渲染场景）。                                                                                                                         |

### `waitForElements` 额外选项

| 选项          | 类型       | 默认值 | 说明                                                                 |
| ------------- | ---------- | ------ | -------------------------------------------------------------------- |
| `once`        | `boolean`  | `false` | 找到第一个即结束（返回数组长度 ≤ 1）。`once: true` 时超时 **reject**。 |
| `maxElements` | `number`   | 不限   | 收集到 N 个后 resolve。                                             |
| `minElements` | `number`   | 不限   | 至少 N 个才 resolve（不足则等到终止条件）。                           |
| `quietMs`     | `number`   | —      | 静默期（ms）：最后一次 DOM 变化后 N ms 无变化即 resolve，不等 timeout。 |
| `callback`    | `(element: HTMLElement, selector: string) => void` | — | 每个新元素回调一次，第二参数为命中的 selector。 |
| `maxCallbacks`| `number`   | 不限   | 回调次数上限，防 callback 修改 DOM 导致死循环。                       |

### `observeElements` 额外选项

| 选项          | 类型       | 默认值 | 说明                                                         |
| ------------- | ---------- | ------ | ------------------------------------------------------------ |
| `callback`    | `(element: HTMLElement, selector: string) => void` | 必填 | 每个新元素回调一次，第二参数为命中的 selector。 |
| `once`        | `boolean`  | `false` | 命中第一个后自动停止监听。                                   |
| `maxElements` | `number`   | 不限   | 最多回调 N 个后自动停止。                                    |
| `maxCallbacks`| `number`   | 不限   | 回调次数上限，防死循环。                                     |

### 返回值

- `waitForElement` 返回 `[HTMLElement, cleanup]`，元素一定存在（否则 reject）。
- `waitForElements` 返回 `[HTMLElement[], cleanup]`，数组可能为空（非 `once` 模式下 `timeout` 到达且未找到）。
- `observeElements` 返回 `stop: () => void`，同步调用，幂等。

等待结束时内部观察器、计时器及事件监听器会自动清理；返回的 `cleanup` 幂等，settle 后调用为 no-op。

### 错误处理

`waitForElement(s)` 失败统一 reject `WaitForElementError`，通过 `reason` 区分：

```ts
import { waitForElement, WaitForElementError } from "await-element";

try {
  await waitForElement({ selector: ".submit", timeout: 5_000 });
} catch (e) {
  if (e instanceof WaitForElementError) {
    switch (e.reason) {
      case "timeout":          // 超过 timeout
      case "abort":            // signal.abort()
      case "max-attempts":     // once 模式下 maxWaitTimes 耗尽
      case "invalid-selector": // 非法 CSS 选择器
      case "init-failed":      // initCallback 抛错
    }
    console.log("已收集到的元素：", e.found);
  }
}
```

`observeElements` 不返回 Promise，不会 reject；非法选择器在调用时**同步抛出** `WaitForElementError`（`reason: "invalid-selector"`）。

### 废弃 API

- `waitForSelector` 保留为 `waitForElements` 的别名，旧代码零改动可运行。
- `WaitForSelectorError` 保留为 `WaitForElementError` 的别名。
- `WaitForSelectorOptions` 保留为 `WaitForElementsOptions` 的别名。

新代码请使用 `waitForElement` / `waitForElements` / `observeElements`。

此包依赖浏览器 DOM API，只能在 `document` 可用的环境中调用。

## 更新日志

### v2.0.0（2026-02-05）

**新增**

- `observeElements(options): () => void` 入口：后台流式监听，同步返回 `stop` 句柄，不返回 Promise。适合浏览器扩展 / 用户脚本平铺注册多个监听，元素出现即回调，无 UnhandledRejection 风险。
- `quietMs` 选项：静默期判定。最后一次 DOM 变化后 N ms 无变化即 resolve，无需干等 `timeout`。仅 `waitForElements` 非 `once` 模式生效。
- `maxElements` / `maxCallbacks` 选项：分别控制收集数量上限与回调次数上限（后者防 callback 修改 DOM 导致死循环）。
- `callback` 第二参数 `selector: string`：多 selector 场景下告知命中的是哪个选择器。
- `pruneRemoved` 选项：返回前剔除已脱离文档的元素（SPA 重渲染场景）。
- `sortByDomOrder` 选项：返回前按 DOM 顺序重排元素。
- 入口预校验 CSS 选择器语法，非法选择器在调用时立即报错，不等 `searchOnce`。

**变更**

- `WaitForElementError`（原 `WaitForSelectorError`）统一作为失败错误类，携带 `reason` 与 `found`。`WaitForSelectorError` 保留为别名。
- `waitForElement` 返回单元素 `[HTMLElement, cleanup]`；`waitForElements` 返回数组 `[HTMLElement[], cleanup]`。
- `maxWaitTimes` 与 `timeout` 互斥（类型层判别联合约束）。`maxWaitTimes` 保留但建议新代码用 `timeout` / `maxElements`。
- `callback` 类型收紧为 `(element: HTMLElement, selector: string) => void`，删除 `callbackArgs`（改用闭包捕获参数）。
- `waitForElements` 非 `once` 超时 resolve 已收集元素；`once: true` 超时 reject（`reason: "timeout"`）。
- 入口预校验非法选择器：`waitForElement(s)` reject `WaitForElementError("invalid-selector")`；`observeElements` 同步 throw 同类型错误。

**修复**

- 静默期 arm 条件补 `found.size > 0`：元素已存在且页面稳定时，`quietMs` 也能正确触发 resolve。
- root 切换时 observer 观察失败被永久置 `null` 的问题：新增 `observerNeedsReconnect` 标记，下次检查尝试重连。
- `scheduleSearch` 每次调用都 `clearTimeout` 重置、高频 mutation 饿死调度的问题：改为 trailing 去抖，已有调度时不重置。
- `queryElements` 因存在 `filter` 而放弃增量查询优化的问题：已删除该限制。
- `cleanup` 重复执行问题：新增 `cleanedUp` 标志，幂等。
- `bindIframeLoadListener` 对 wujie 容器空转监听 `load` 的问题：仅对真 `<iframe>` 绑定。

**废弃**

- `waitForSelector` 保留为 `waitForElements` 别名。
- `WaitForSelectorError` 保留为 `WaitForElementError` 别名。
- `WaitForSelectorOptions` 保留为 `WaitForElementsOptions` 别名。

**破坏性变更**

- `waitForSelector` 的超时行为从 resolve 空数组改为 reject（`once: true` 时）或按 `waitForElements` 语义处理。依赖旧行为的调用方需改为 `try/catch` 或判断 `reason`。
- `iframeSelector` 改名为 `containerSelector`，语义扩展为"查找根容器"，兼容 wujie / shadow DOM。旧参数名不再识别。
- `callbackArgs` 已删除，改用闭包。
- `maxWaitTimes` 与 `timeout` 互斥，同时传入会类型报错（运行时可能行为未定义）。

---

### v1.0.1（2026-02-05）

**新增**

- 双入口：`waitForElement`（返回单元素，隐含 `once: true`）与 `waitForElements`（返回数组，默认收集全部）。
- `WaitForSelectorError` 错误类，携带 `reason` 与 `found`。
- `debug` 选项。
- `containerSelector` 支持 shadow host 与 wujie 等普通容器。

**变更**

- `iframeSelector` 改名为 `containerSelector`。
- 超时行为从 resolve 空数组改为 reject `WaitForSelectorError(reason: "timeout")`。
- `maxWaitTimes` 与 `timeout` 改为互斥。
- `callback` 类型收紧，删除 `callbackArgs`。
- `initCallback` 抛错改为 reject。
- `once: true` 且 `maxWaitTimes` 耗尽时改为 reject。

**修复**

- observer 重连、trailing 去抖、增量查询去掉 `!filter` 限制、cleanup 幂等、iframe load listener 仅对真 iframe 绑定。

**废弃**

- `waitForSelector` / `WaitForSelectorOptions` 保留为别名。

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