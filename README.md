# 更新说明

## await-element v2.0.1

**发布日期**：2026-02-05
**类型**：minor 功能增强 + 内部性能优化
**兼容性**：向后兼容，无破坏性变更

---

## 一、概述

本次更新针对 `observeElements` 在浏览器扩展 / 用户脚本场景下的**重复注册问题**与**多观察者性能开销**做了两项增强：

1. **覆盖模式去重**：同 `id` 或同 `selector + containerSelector` 重复调用 `observeElements` 时，自动先停止旧监听再启用新监听，避免重复回调与资源泄漏。
2. **共享 `MutationObserver` 池**：多个订阅者共用一个全局 `MutationObserver`，避免每个监听各建一个 observer 的开销。

---

## 二、新增特性

### 2.1 `id` 选项 + 覆盖模式去重

`observeElements` 新增可选的 `id` 参数，用于标识一个监听：

```ts
observeElements({
  id: "radius.enrichQuickLogin",   // 可选；不填则用 selector + containerSelector 自动生成 key
  selector: 'button[data-testid="auth-login-submit-button"]',
  timeout: 10_000,
  callback: (el) => enrichQuickLogin(el, ...),
});
```

**行为**：

| 场景 | 行为 |
|---|---|
| 同 `id` 再次调用 `observeElements` | 先 `stop()` 旧监听，再启动新监听（覆盖模式） |
| 未传 `id`，同 `selector` + 同 `containerSelector` 再次调用 | 按自动生成的 hash key 去重，旧监听先停 |
| 未传 `id`，不同 `selector` 或不同 `containerSelector` | key 不同，互不覆盖，并行运行 |
| 同 `id` 但不同 `selector` | 按 `id` 覆盖，旧监听先停（`id` 优先于 selector） |

**解决的问题**：扩展 content script 被重复注入、路由回调重入、热重载时，旧监听泄漏导致重复回调 / 重复注入按钮。现在同 key 会自动覆盖，不会双回调。

**注意**：覆盖模式是"先停旧再启新"，**不是"复用旧监听"**。如果同一 selector 需要两个不同 callback 并行监听，请显式传不同 `id`：

```ts
observeElements({ id: "feature-a", selector: ".item", callback: cbA });
observeElements({ id: "feature-b", selector: ".item", callback: cbB });
```

### 2.2 `getActiveObservers()` 调试辅助

新增导出 `getActiveObservers(): ReadonlyMap<string, () => void>`，返回当前活跃的 `observeElements` 监听表（key → stop 句柄），便于排查"某个监听是否还活着 / 是否被覆盖"：

```ts
import { getActiveObservers } from "await-element";

console.log(getActiveObservers().size); // 当前活跃监听数
for (const [key, stop] of getActiveObservers()) {
  console.log("active:", key);
}
```

### 2.3 共享 `MutationObserver` 池

多个 `observeElements` / `waitForElement(s)` 共享一个全局 `MutationObserver`，观察 `document.documentElement`，监听 `{ childList: true, subtree: true }`。

**适用条件**（满足才走共享池，否则走独立 observer）：

- 未设置 `useMutationObserver: false`
- 未传自定义 `observerOptions`（自定义配置走独立 observer，避免配置冲突）
- `containerSelector` 不是真 `<iframe>` 或 shadow host（这两类有自己的 root，共享池的 `documentElement` 覆盖不到）
- wujie / 普通容器（同层渲染）**可以共享**，因为 DOM 就在主文档里

**收益**：订阅者多时，不必每个 searcher 各建一个 `MutationObserver` 实例；共享池收到 records 后按订阅者的 root 过滤再广播（容器 root 用 `contains` 过滤出子树内的 mutation）。

**代价**：共享池观察整个 `documentElement`，页面高频变化时每个订阅者都会收到过滤逻辑（`contains` 判断，O(depth)，很轻）。`scheduleSearch` 有 trailing 去抖，高频 mutation 不会叠加调度。

---

## 三、API 变更

### `CommonOptions` 新增

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `id` | `string` | — | 可选监听 ID。用于 `observeElements` 覆盖模式去重；不填时默认用 `selector + containerSelector` 计算的 hash key。 |

### 新增导出

| 导出 | 类型 | 说明 |
|---|---|---|
| `getActiveObservers` | `() => ReadonlyMap<string, () => void>` | 返回当前活跃的 `observeElements` 监听表，用于调试。 |

### 未变更

- `waitForElement` / `waitForElements` / `observeElements` 的函数签名与返回值不变
- `WaitForElementError` / `WaitForSelectorError` / 所有类型别名不变
- 所有既有选项的语义不变
- 超时 / 数量上限 / 静默期 / callback 等终止条件不变

---

## 四、内部改进

| 改进 | 说明 |
|---|---|
| 覆盖模式注册表 | 模块级 `activeObservers: Map<key, stop>`，`observeElements` 入口按 key 先停旧再注册新；`stop()` 调用后自动从表移除（幂等） |
| 共享 observer 池 | `SharedMutationObserver` 单例，`subscribe(fn)` 返回 unsubscribe；订阅者清零时自动 `disconnect()` |
| 容器 root 过滤 | 共享池广播全文档 records，容器 root 的订阅者用 `root.contains(target)` 过滤，只保留容器内 mutation |
| `key` 生成 | `id` 优先；无 `id` 时用 `selector.join("\0") + "@@" + containerSelector` 的 FNV-1a hash，避免数组字面量顺序差异导致误判 |

---

## 五、迁移指南

**无破坏性变更，现有代码零改动可运行。**

### 可选：显式传 `id` 提升可读性

```ts
// 旧：靠 selector 自动生成 key，覆盖行为隐式
observeElements({
  selector: ".submit",
  callback: fn,
});

// 新：显式 id，意图更清晰
observeElements({
  id: "login-submit",
  selector: ".submit",
  callback: fn,
});
```

### 可选：需要同 selector 多 callback 并行时，传不同 `id`

```ts
// 默认行为：同 selector 重复调用会覆盖旧监听
observeElements({ selector: ".item", callback: cbA });
observeElements({ selector: ".item", callback: cbB });
// → cbA 被覆盖停止，只有 cbB 生效

// 需要两个都生效：传不同 id
observeElements({ id: "a", selector: ".item", callback: cbA });
observeElements({ id: "b", selector: ".item", callback: cbB });
// → 两个都并行运行
```

---

## 六、边界与注意事项

1. **覆盖模式是"先停旧再启新"，不是"复用"**：同 key 再次调用会新建 `ElementSearcher`，旧的被 `stop()`。如果旧监听的 `callback` 里有清理逻辑（如移除注入的 DOM），需要自己在 `callback` 或外部清理函数里处理，覆盖模式不会替你调旧 callback 的清理。

2. **`id` 覆盖跨 selector**：如果第一次用 `id: "x"` + `selector: ".a"`，第二次用 `id: "x"` + `selector: ".b"`，旧监听（`.a`）会被覆盖停止。`id` 是主键，selector 只是配置的一部分。

3. **`waitForElement` / `waitForElements` 不走覆盖表**：它们是一次性等待，settle 后自动 cleanup，不需要覆盖语义。`id` 字段对它们无效（传了也不影响行为）。

4. **共享池的过滤开销**：容器 root 的订阅者会收到全文档 records 再 `contains` 过滤。如果页面 DOM 变化极其频繁且容器很小，独立 observer 可能更高效——但当前 `canShare` 只在"默认配置 + 主文档 / wujie 容器"时走共享池，自定义 `observerOptions` 仍走独立 observer。

5. **`getActiveObservers` 只反映 `observeElements`**：`waitForElement(s)` 的活跃等待不在表里（它们靠 Promise settle 自动清理，无法枚举）。

---

## 七、更新日志速览

### v2.0.1（2026-02-05）

**新增**

- `id` 选项：`observeElements` 按 `id` 覆盖去重；不填时按 `selector + containerSelector` 自动生成 key。
- `getActiveObservers()`：返回当前活跃监听表，便于调试。
- 共享 `MutationObserver` 池：多个订阅者共用一个全局 observer，观察 `document.documentElement`，收到 records 按 root 过滤后广播。

**变更**

- `observeElements` 重复调用（同 `id` 或同 key）时**先停止旧监听再启用新监听**，不再双回调。

**未变更**

- 所有既有 API 签名、错误类型、终止条件语义、废弃别名均不变。
- 向后兼容，无破坏性变更。

---

### v2.0.0（2026-02-05）

（详见前版更新说明：三入口拆分、`WaitForElementError`、`quietMs`、`maxElements`、`pruneRemoved`、`sortByDomOrder`、入口预校验等。）

### v1.0.1 / v1.0.0

（历史版本，见仓库 CHANGELOG。）

---

## 八、发布

```sh
npm test
npm publish
```