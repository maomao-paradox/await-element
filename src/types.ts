
/* -------------------- 类型定义 -------------------- */

/** 等待失败的原因 */
export type WaitReason =
  | "timeout"
  | "abort"
  | "max-attempts"
  | "invalid-selector"
  | "init-failed";

/** 等待失败时抛出，携带已收集元素 */
export class WaitForElementError extends Error {
  constructor(
    public readonly reason: WaitReason,
    public readonly found: HTMLElement[],
    message?: string,
  ) {
    super(message ?? `[waitForElement] ${reason}`);
    this.name = "WaitForElementError";
  }
}

/** @deprecated 使用 WaitForElementError */
export { WaitForElementError as WaitForSelectorError };

interface CommonOptions {
  /**
   * CSS 选择器，数组表示 OR 关系。
   * 优先使用稳定属性锚点，避免脆弱层级路径。
   */
  selector: string | string[];

  /**
   * 查找根容器。不传则使用 `document`。
   * 支持真 iframe、shadow host、wujie / 普通容器（同层渲染）。
   */
  containerSelector?: string;

  /** 轮询间隔（ms），默认 100 */
  interval?: number;

  /** 命中后的动态过滤（如可见性）；静态属性匹配请写进 selector */
  filter?: (element: HTMLElement) => boolean;

  /** 是否使用 MutationObserver，默认 true */
  useMutationObserver?: boolean;

  /** 传给 MutationObserver.observe 的配置，默认 { childList: true, subtree: true } */
  observerOptions?: MutationObserverInit;

  /** 外部取消信号 */
  signal?: AbortSignal;

  /** 搜索开始前执行；抛错以 init-failed reject */
  initCallback?: () => void;

  /** 打开内部日志，默认 false */
  debug?: boolean;

  /** 是否在返回前按 DOM 顺序重排 collected 元素，默认 false */
  sortByDomOrder?: boolean;

  /** 是否剔除已脱离文档的元素（SPA 重渲染场景），默认 false */
  pruneRemoved?: boolean;
}

/**
 * 等待/收集的终止条件（可组合）：
 * - timeout：时间上限（ms），Infinity 或省略表示不限
 * - maxWaitTimes：保留旧参数语义（检查次数上限），与 timeout 互斥
 * - quietMs：静默期，最后一次 DOM 变化后 N ms 无变化即结束
 */
type StopCondition =
  | { timeout?: number; maxWaitTimes?: never }
  | { maxWaitTimes: number; timeout?: never };

export type WaitForElementOptions = CommonOptions &
  StopCondition & {
    /** 找到第一个即 resolve（隐含 once） */
    quietMs?: never;
  };

export type WaitForElementsOptions = CommonOptions &
  StopCondition & {
    /** 收集到 N 个后结束；不传表示收集全部 */
    maxElements?: number;
    /** 至少 N 个才 resolve（不足则等到终止条件） */
    minElements?: number;
    /** 静默期（ms）：最后变化后 N ms 无变化即 resolve */
    quietMs?: number;
    /** 找到第一个即结束；返回数组长度 <= 1 */
    once?: boolean;
    /** 每个新元素回调一次（类型安全） */
    callback?: (element: HTMLElement, selector: string) => void;
    /** 回调次数上限，防 callback 修改 DOM 导致死循环 */
    maxCallbacks?: number;
  };

/**
 * 后台流式监听选项。
 * 不返回 Promise：同步返回 stop 句柄，适合扩展/用户脚本平铺注册多个监听。
 */
export type ObserveElementsOptions = CommonOptions &
  StopCondition & {
    /** 每个新元素回调一次 */
    callback: (element: HTMLElement, selector: string) => void;
    /** 找到第一个后自动停止监听 */
    once?: boolean;
    /** 最多回调 N 个后自动停止 */
    maxElements?: number;
    /** 回调次数上限，防死循环 */
    maxCallbacks?: number;
  };

/** @deprecated 使用 WaitForElementOptions / WaitForElementsOptions */
export type WaitForSelectorOptions = WaitForElementsOptions;
