/**
 * @author XING
 * @version v2.1.0
 * @license MIT
 * @file src/waitForElement.ts
 * @date 2026-02-05
 */

/* -------------------- 类型定义 -------------------- */

/** 等待失败的原因 */
export type WaitReason =
  | "timeout" // 超过 timeout 仍未满足条件
  | "abort" // 外部 signal.abort()
  | "max-attempts" // once 模式下 maxWaitTimes 耗尽仍未找到
  | "invalid-selector"
  | "init-failed"; // initCallback 抛错

/**
 * 等待失败时抛出的错误，携带已收集到的元素。
 * 调用方可通过 `err instanceof WaitForSelectorError` 区分失败原因。
 */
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

/** 通用配置（不含终止条件与 once） */
interface BaseWaitOptions {
  /**
   * CSS 选择器，数组表示 OR 关系。
   * ⚠️ 优先使用稳定属性锚点（如 `[data-testid="submit"]`），
   *    避免层级路径（`#app > div > div > button`）——上游多包一层 div 即失效。
   */
  selector: string | string[];

  /**
   * 每命中一个新元素触发一次（流式处理用）。
   * 若只需最终结果，建议用 `await` 返回值而非 callback。
   */
  callback?: (element: HTMLElement) => void;

  /**
   * 查找根容器。不传则使用 `document`。
   *
   * 支持三种形态（`pickRoot` 自动分派）：
   * - 真 `<iframe>`：取 `contentDocument`
   * - shadow host：取 `shadowRoot`
   * - wujie / 普通容器：同层渲染，直接在容器内查询
   *
   * ⚠️ 原 `iframeSelector` 只处理 `contentDocument`，wujie 容器（`<wujie-app>`）
   *    两者都没有，会静默退回 `document` 导致参数失效。已改名并修正。
   */
  containerSelector?: string;

  /** 轮询间隔（ms），默认 100 */
  interval?: number;

  /**
   * 命中后的二次过滤，用于**动态条件**（如可见性 `el.offsetParent !== null`）。
   * 静态属性匹配请直接写进 `selector`，不要用 filter。
   */
  filter?: (element: HTMLElement) => boolean;

  /** 是否使用 MutationObserver，默认 true。显式 false 时退化为纯轮询 */
  useMutationObserver?: boolean;

  /**
   * 传给 `MutationObserver.observe` 的配置，默认 `{ childList: true, subtree: true }`。
   * 若开启 `attributes` / `characterData`，增量查询优化会退化为全量扫描。
   */
  observerOptions?: MutationObserverInit;

  /** 外部取消信号。不传则只能靠 timeout / maxWaitTimes 结束 */
  signal?: AbortSignal;

  /** 搜索开始前执行；抛错会以 `init-failed` reject */
  initCallback?: () => void;

  /** 打开内部日志（默认 false，生产环境保持关闭） */
  debug?: boolean;
}

/**
 * 终止条件：`timeout` 与 `maxWaitTimes` **互斥**。
 * 原实现两者并存且 `maxWaitTimes` 会强制开启轮询、覆盖 observer 节奏，
 * 这里用判别联合从类型上禁止同时传入。
 */
type StopCondition =
  | { timeout?: number; maxWaitTimes?: never }
  | { maxWaitTimes: number; timeout?: never };

/** waitForElement 的配置（隐含 once 语义，无需再传 once） */
export type WaitForElementOptions = BaseWaitOptions & StopCondition;

/** waitForElements 的配置（默认收集全部，可传 once 显式只等第一个） */
export type WaitForElementsOptions = BaseWaitOptions &
  StopCondition & {
    /** 找到第一个匹配后立即停止；此时返回值仍为数组（长度 ≤ 1） */
    once?: boolean;
  };

/* -------------------- 内部工具 -------------------- */

/** 查询根节点类型：三者都有 querySelectorAll，且都是 Node（可被 observe） */
type RootNode = Document | DocumentFragment | Element;

/** 在任意 Node 上做 querySelectorAll，非查询节点返回空数组 */
function elementQueryAll(node: Node, selector: string): HTMLElement[] {
  if (!("querySelectorAll" in node)) return [];
  return Array.from(
    (node as ParentNode).querySelectorAll<HTMLElement>(selector),
  );
}

/* -------------------- 状态机 -------------------- */

class SearchState {
  /** 已找到的元素（强引用，settle 前持有） */
  readonly found = new Set<HTMLElement>();
  /** 已触发过回调的元素（WeakSet，不阻碍 GC） */
  private readonly called = new WeakSet<HTMLElement>();
  /** 已执行的检查次数 */
  checkTimes = 0;

  constructor(public readonly opts: WaitForElementsOptions) {}

  /** 尝试收录一个元素；返回 true 表示是"新"元素 */
  addIfNew(el: HTMLElement): boolean {
    if (this.called.has(el)) return false;
    this.called.add(el);
    this.found.add(el);
    return true;
  }

  /** 是否设置了 maxWaitTimes（需要轮询推进计数） */
  get hasAttemptLimit(): boolean {
    return (
      typeof this.opts.maxWaitTimes === "number" && this.opts.maxWaitTimes > 0
    );
  }
}

/* -------------------- 真正干活的 searcher -------------------- */

class ElementSearcher {
  private observer: MutationObserver | null = null;
  /** observer 观察失败时标记，下次 searchOnce 尝试重连 */
  private observerNeedsReconnect = false;
  private scheduledSearchId: ReturnType<typeof setTimeout> | null = null;
  private timeoutId: ReturnType<typeof setTimeout> | null = null;
  private cleanupFunctions: Array<() => void> = [];
  private readonly state: SearchState;
  private root: RootNode;
  private started = false;
  private settled = false;
  private cleanedUp = false;
  private iframeLoadBound = false;
  private abortHandler: (() => void) | null = null;
  private pendingMutations: MutationRecord[] = [];
  private mutationOverflow = false;
  private readonly selectors: string[];

  constructor(
    private readonly opts: WaitForElementsOptions,
    state: SearchState,
    private readonly resolve: (value: [HTMLElement[], () => void]) => void,
    private readonly reject: (err: Error) => void,
    private readonly signal: AbortSignal,
  ) {
    this.state = state;
    this.selectors = Array.from(
      new Set(Array.isArray(opts.selector) ? opts.selector : [opts.selector]),
    );
    this.root = this.pickRoot();
    this.bindAbort();
  }

  /** 统一日志出口，受 debug 开关控制 */
  private log(level: "warn" | "error", ...args: unknown[]): void {
    if (this.opts.debug) {
      console[level]("[waitForElement]", ...args);
    }
  }

  /** 开始第一次查找 */
  start(): void {
    if (this.started || this.settled) return;
    this.started = true;

    // initCallback 异常应 reject，而非静默继续
    if (typeof this.opts.initCallback === "function") {
      try {
        this.opts.initCallback();
      } catch (e) {
        this.finishReject(
          new WaitForElementError(
            "init-failed",
            [],
            `initCallback failed: ${e}`,
          ),
        );
        return;
      }
    }
    if (this.settled) return;

    this.scheduleTimeout();
    this.bindIframeLoadListener();
    if (this.opts.useMutationObserver !== false) {
      this.buildObserver();
    }
    this.searchOnce();
  }

  /* ========== 根节点解析 ========== */

  /**
   * 解析查找根节点。支持：
   * - 真 iframe：取 contentDocument（等 load 完成）
   * - shadow host：取 shadowRoot
   * - wujie / 普通容器：同层渲染，直接返回容器本身
   */
  private pickRoot(): RootNode {
    const { containerSelector } = this.opts;
    if (!containerSelector) return document;

    const container = document.querySelector(containerSelector);
    if (!container) return document;

    // 真 iframe
    if (container.tagName === "IFRAME") {
      const iframe = container as HTMLIFrameElement;
      try {
        const doc = iframe.contentDocument ?? iframe.contentWindow?.document;
        if (doc && (!doc.readyState || doc.readyState !== "loading")) {
          return doc;
        }
      } catch (e) {
        this.log("warn", "iframe access error, fallback to main document", e);
      }
      return document; // iframe 仍在加载，等 load 事件后 searchOnce 重新解析
    }

    // shadow host
    if (container.shadowRoot) return container.shadowRoot;

    // wujie / 普通容器：同层渲染，DOM 就在容器内
    return container;
  }

  /** 监听 iframe load 事件，仅对真 iframe 绑定（wujie 无需） */
  private bindIframeLoadListener(): void {
    const { containerSelector } = this.opts;
    if (!containerSelector || this.iframeLoadBound) return;

    const container = document.querySelector(containerSelector);
    if (!container || container.tagName !== "IFRAME") return;

    const handleLoad = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        target.tagName === "IFRAME" &&
        typeof target.matches === "function" &&
        target.matches(containerSelector)
      ) {
        this.scheduleSearch(0);
      }
    };

    document.addEventListener("load", handleLoad, true);
    this.iframeLoadBound = true;
    this.cleanupFunctions.push(() => {
      document.removeEventListener("load", handleLoad, true);
      this.iframeLoadBound = false;
    });
  }

  /* ========== 取消与超时 ========== */

  private bindAbort(): void {
    this.abortHandler = () => {
      this.finishReject(
        new WaitForElementError("abort", Array.from(this.state.found)),
      );
    };
    if (this.signal.aborted) {
      this.abortHandler();
      return;
    }
    this.signal.addEventListener("abort", this.abortHandler, { once: true });
  }

  private scheduleTimeout(): void {
    if (this.settled) return;
    const timeout = this.opts.timeout ?? 30000;
    if (timeout <= 0) return;
    this.timeoutId = setTimeout(() => {
      if (this.opts.once) {
        // 等单个：超时是失败
        this.finishReject(
          new WaitForElementError("timeout", Array.from(this.state.found)),
        );
      } else {
        // 收集多个：超时是正常结束，返回已收集元素
        this.finishResolve();
      }
    }, timeout);
  }

  /* ========== 核心查找 ========== */

  /** 单次查找 + 回调 + 终止判断 */
  private searchOnce(): void {
    if (this.settled || this.signal.aborted) return;
    this.scheduledSearchId = null;
    this.state.checkTimes++;

    // 尝试重连 observer（root 切换时观察可能失败）
    if (this.observer && this.observerNeedsReconnect) {
      if (this.observeRoot()) this.observerNeedsReconnect = false;
    }

    const mutations = this.pendingMutations;
    this.pendingMutations = [];
    const mutationOverflow = this.mutationOverflow;
    this.mutationOverflow = false;

    // 重新解析 root（容器可能晚出现 / iframe 可能刚加载完）
    const currentRoot = this.pickRoot();
    let rootChanged = false;
    if (currentRoot !== this.root) {
      this.root = currentRoot;
      rootChanged = true;
      if (this.observer) {
        this.observer.disconnect();
        if (!this.observeRoot()) {
          this.observerNeedsReconnect = true; // 不置 null，下次重试
        }
      }
    }

    let list: HTMLElement[];
    try {
      list = this.queryElements(mutations, rootChanged || mutationOverflow);
    } catch (e) {
      this.finishReject(
        new WaitForElementError(
          "invalid-selector",
          [],
          `invalid selector "${this.selectors.join(", ")}": ${e}`,
        ),
      );
      return;
    }

    for (const el of list) {
      if (!this.passesFilter(el)) continue;
      if (this.state.addIfNew(el)) {
        this.fireCallback(el);
        if (this.settled) return;
        if (this.opts.once) {
          this.finishResolve();
          return;
        }
      }
    }

    // maxWaitTimes 耗尽：once 模式视为失败，非 once 视为收集结束
    const maxWaitTimes = this.opts.maxWaitTimes;
    if (
      typeof maxWaitTimes === "number" &&
      maxWaitTimes > 0 &&
      this.state.checkTimes >= maxWaitTimes
    ) {
      if (this.opts.once) {
        this.finishReject(new WaitForElementError("max-attempts", []));
      } else {
        this.finishResolve();
      }
      return;
    }

    // 调度下一次检查：
    // - 无 observer：纯轮询
    // - observer 需要重连：轮询兜底
    // - 有 maxWaitTimes：需轮询推进 checkTimes
    if (
      !this.observer ||
      this.observerNeedsReconnect ||
      this.state.hasAttemptLimit
    ) {
      this.scheduleSearch(this.opts.interval ?? 100);
    }
  }

  /**
   * 查询匹配元素。
   * 首次检查 / 复杂 MutationObserver 配置 / 存在 removedNodes / :has() 选择器
   * 时执行全量查询；否则只查新增子树。
   *
   * 注意：filter 已不再阻止增量查询——候选元素已在文档中，filter 在其上执行
   * 不影响正确性。
   */
  private queryElements(
    mutations: MutationRecord[],
    forceFullScan = false,
  ): HTMLElement[] {
    const observerOptions = this.opts.observerOptions;
    const canUseAddedSubtrees =
      !forceFullScan &&
      mutations.length > 0 &&
      (!observerOptions ||
        (observerOptions.childList === true &&
          !observerOptions.attributes &&
          !observerOptions.characterData)) &&
      this.selectors.every((selector) => !/:has\s*\(/i.test(selector)) &&
      mutations.every(
        (mutation) =>
          mutation.removedNodes.length === 0 &&
          Array.from(mutation.addedNodes).every(
            (node) =>
              node.nodeType === Node.ELEMENT_NODE ||
              node.nodeType === Node.DOCUMENT_FRAGMENT_NODE,
          ),
      );

    if (!canUseAddedSubtrees) return this.queryRoot();

    const candidates = new Set<HTMLElement>();
    for (const mutation of mutations) {
      for (const node of Array.from(mutation.addedNodes)) {
        if (
          node.nodeType !== Node.ELEMENT_NODE &&
          node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE
        ) {
          continue;
        }
        for (const selector of this.selectors) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            const el = node as HTMLElement;
            if (el.matches(selector)) candidates.add(el);
          }
          elementQueryAll(node, selector).forEach((el) => candidates.add(el));
        }
      }
    }
    return Array.from(candidates);
  }

  private queryRoot(): HTMLElement[] {
    const elements = new Set<HTMLElement>();
    for (const selector of this.selectors) {
      this.root
        .querySelectorAll<HTMLElement>(selector)
        .forEach((el) => elements.add(el));
    }
    return Array.from(elements);
  }

  /** 触发外部回调（类型安全，无 any） */
  private fireCallback(el: HTMLElement): void {
    const { callback } = this.opts;
    if (!callback) return;
    try {
      callback(el);
    } catch (e) {
      this.log("error", "callback error:", e);
    }
  }

  private passesFilter(el: HTMLElement): boolean {
    const { filter } = this.opts;
    if (!filter) return true;
    try {
      return filter(el);
    } catch (e) {
      this.log("error", "filter error:", e);
      return false;
    }
  }

  /* ========== MutationObserver ========== */

  private buildObserver(): void {
    if (this.signal.aborted || typeof MutationObserver === "undefined") return;
    try {
      this.observer = new MutationObserver((records) => {
        // 一轮内可能收到大量记录，合并为一次检查
        this.scheduleSearch(Math.min(this.opts.interval ?? 100, 50), records);
      });
      if (!this.observeRoot()) {
        this.observer = null;
      }
    } catch (e) {
      this.log("warn", "MutationObserver failed, fallback to polling:", e);
      this.observer = null;
    }
  }

  /** 观察当前 root；root 变化时复用同一个 observer */
  private observeRoot(): boolean {
    if (!this.observer || this.settled) return false;
    try {
      this.observer.observe(
        this.root,
        this.opts.observerOptions ?? { childList: true, subtree: true },
      );
      return true;
    } catch (e) {
      this.log("warn", "failed to observe root:", e);
      return false;
    }
  }

  /**
   * 合并轮询和 MutationObserver 的检查调度。
   * trailing 去抖：已有调度时不重置，避免高频 mutation 饿死调度。
   */
  private scheduleSearch(
    delay: number,
    mutations: MutationRecord[] = [],
  ): void {
    if (this.settled) return;

    if (mutations.length > 0) {
      if (this.pendingMutations.length + mutations.length > 500) {
        this.pendingMutations = [];
        this.mutationOverflow = true;
      } else if (!this.mutationOverflow) {
        this.pendingMutations.push(...mutations);
      }
    }

    // 已有调度：不重置（trailing 去抖）
    if (this.scheduledSearchId !== null) return;

    this.scheduledSearchId = setTimeout(
      () => {
        this.scheduledSearchId = null;
        this.searchOnce();
      },
      Math.max(0, delay),
    );
  }

  /* ========== 收尾 ========== */

  private finishResolve(): void {
    if (this.settled) return;
    this.settled = true;
    this.cleanup();
    // 返回的 cleanup 是幂等的，settle 后调用为 no-op
    this.resolve([Array.from(this.state.found), this.cleanup]);
  }

  private finishReject(error: Error): void {
    if (this.settled) return;
    this.settled = true;
    this.cleanup();
    this.reject(error);
  }

  /** 清理所有资源（幂等） */
  private cleanup = (): void => {
    if (this.cleanedUp) return;
    this.cleanedUp = true;

    this.observer?.disconnect();
    this.observer = null;
    this.pendingMutations = [];
    this.mutationOverflow = false;

    if (this.scheduledSearchId !== null) {
      clearTimeout(this.scheduledSearchId);
      this.scheduledSearchId = null;
    }
    if (this.timeoutId !== null) {
      clearTimeout(this.timeoutId);
      this.timeoutId = null;
    }
    if (this.abortHandler) {
      this.signal.removeEventListener("abort", this.abortHandler);
      this.abortHandler = null;
    }

    this.cleanupFunctions.forEach((fn) => {
      try {
        fn();
      } catch (e) {
        this.log("warn", "cleanup error:", e);
      }
    });
    this.cleanupFunctions = [];
  };
}

/* -------------------- 内部共享实现 -------------------- */

/**
 * 校验入参并启动搜索器。
 * 返回统一形态 `[HTMLElement[], cleanup]`，由外层入口按语义适配。
 */
function startSearch(
  options: WaitForElementsOptions,
): Promise<[HTMLElement[], () => void]> {
  if (!options || typeof options !== "object") {
    return Promise.reject(new Error("options are required"));
  }
  if (Array.isArray(options.selector)) {
    if (options.selector.length === 0) {
      return Promise.reject(new Error("selector array cannot be empty"));
    }
    if (
      options.selector.some(
        (selector) => typeof selector !== "string" || !selector.trim(),
      )
    ) {
      return Promise.reject(new Error("selector must be a non-empty string"));
    }
  } else if (typeof options.selector !== "string" || !options.selector.trim()) {
    return Promise.reject(new Error("selector is required"));
  }
  if (typeof document === "undefined") {
    return Promise.reject(new Error("document is not available"));
  }

  return new Promise<[HTMLElement[], () => void]>((resolve, reject) => {
    const state = new SearchState(options);
    const searcher = new ElementSearcher(
      options,
      state,
      resolve,
      reject,
      options.signal ?? new AbortController().signal,
    );
    searcher.start();
  });
}

/* -------------------- 对外入口 -------------------- */

/**
 * 等待**第一个**匹配元素出现，找到即返回。
 *
 * 语义对齐 `document.querySelector` 的异步版本：
 * 返回单个 `HTMLElement`，内部隐含 `once: true`，无需再传 `once`。
 *
 * @example
 * ```ts
 * try {
 *   const [btn] = await waitForElement({
 *     selector: '[data-testid="auth-login-submit-button"]',
 *     timeout: 5000,
 *   });
 *   enrichQuickLogin(btn, { strategy: PositionStrategy.Down, offset: { y: 10 } });
 * } catch (e) {
 *   if (e instanceof WaitForSelectorError && e.reason === "timeout") {
 *     // 显式超时分支
 *   }
 * }
 * ```
 */
export function waitForElement(
  options: WaitForElementOptions,
): Promise<[HTMLElement, () => void]> {
  return startSearch({ ...options, once: true }).then(([els, cleanup]) => {
    const el = els[0];
    if (!el) {
      // 理论上不会发生：once 模式只有找到才 resolve
      // 若出现说明内部状态机异常，抛错以便定位
      throw new WaitForElementError("timeout", []);
    }
    return [el, cleanup] as [HTMLElement, () => void];
  });
}

/**
 * 等待匹配元素出现并收集。
 *
 * 语义对齐 `document.querySelectorAll` 的异步版本：
 * 默认收集全部匹配元素；传 `once: true` 时只等第一个，但返回值仍为数组。
 *
 * @example 收集列表
 * ```ts
 * const [items, cleanup] = await waitForElements({
 *   selector: ".list-item",
 *   maxWaitTimes: 10,
 *   interval: 200,
 *   callback: (el) => bindItem(el),
 * });
 * ```
 *
 * @example 只想等第一个（仍返回数组）
 * ```ts
 * const [els] = await waitForElements({
 *   selector: ".submit",
 *   once: true,
 *   timeout: 5000,
 * });
 * ```
 */
export function waitForElements(
  options: WaitForElementsOptions,
): Promise<[HTMLElement[], () => void]> {
  return startSearch(options);
}
