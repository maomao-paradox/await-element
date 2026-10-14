# await-element

一个浏览器端 DOM 工具：等待一个或多个 CSS 选择器匹配到元素。默认使用
`MutationObserver` 监听 DOM 变化，并在不支持观察器或配置检查次数上限时轮询兜底。

## 安装

```sh
npm install await-element
```

## 使用

```ts
import { waitForSelector } from 'await-element'

const [elements, cleanup] = await waitForSelector({
  selector: '#app-ready',
  once: true,
  timeout: 10_000,
})

if (elements.length > 0) {
  console.log('页面已就绪', elements[0])
}

// Promise 完成后监听器和计时器会自动清理。
// cleanup 可安全地再次调用。
cleanup()
```

CommonJS:

```js
const { waitForSelector } = require('await-element')
```

传入多个选择器时，匹配到的元素会去重：

```ts
const [elements] = await waitForSelector({
  selector: ['.primary-action', '[data-ready="true"]'],
  timeout: 5_000,
})
```

## API

```ts
waitForSelector(options): Promise<[HTMLElement[], cleanup]>
```

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `selector` | `string \| string[]` | 必填 | 一个或多个 CSS 选择器。空值或非法选择器会使 Promise reject。 |
| `once` | `boolean` | `false` | 找到第一个符合条件的元素后立即完成。 |
| `timeout` | `number` | `30000` | 最长等待毫秒数。设为 `0` 或负数会禁用超时。超时时 Promise **resolve**，返回已找到的元素（可能为空数组）。 |
| `interval` | `number` | `100` | 轮询间隔毫秒数；设置为 `0` 时使用默认间隔。 |
| `maxWaitTimes` | `number` | 不限 | 最大检查次数。仅正数生效；达到次数后 Promise resolve，返回已找到的元素。 |
| `callback` | `(element, ...args) => void` | — | 每个新匹配元素被收录时调用一次。回调抛出的异常会记录到控制台，不会中断等待。 |
| `callbackArgs` | `any[]` | `[]` | 作为额外参数传给 `callback`。 |
| `filter` | `(element: HTMLElement) => boolean` | — | 只收录返回 `true` 的匹配元素。过滤器抛错会记录到控制台，该元素会被忽略。 |
| `initCallback` | `() => void` | — | 开始查找时调用一次。 |
| `useMutationObserver` | `boolean` | `true` | 设为 `false` 时只使用轮询。 |
| `observerOptions` | `MutationObserverInit` | `{ childList: true, subtree: true }` | 自定义 `MutationObserver` 监听选项。 |
| `signal` | `AbortSignal` | — | 中止等待；Promise 会以 `Error("aborted")` reject，并清理资源。 |
| `iframeSelector` | `string` | — | 在匹配到的同源 iframe 文档中查找；跨域或尚未就绪时会回退到主文档。 |

Promise 返回一个二元组：匹配到的 `HTMLElement[]` 和清理函数。默认会持续收集元素，
直到超时或达到 `maxWaitTimes`；如需找到第一个元素就立即完成，请设置 `once: true`。
超时或达到 `maxWaitTimes` 是正常完成，不会 reject；使用 `AbortSignal` 或传入非法
选择器时会 reject。找到的元素只会收录一次。每当等待结束时，内部观察器、计时器及
事件监听器都会自动清理；返回的 `cleanup` 可用于额外的显式清理。

此包依赖浏览器 DOM API，只能在 `document` 可用的环境中调用。

## 开发

```sh
npm install
npm test
npm pack --dry-run
```

`npm pack` 和 `npm publish` 会在打包前自动构建 ESM、CommonJS 和 TypeScript 声明文件。
