/**
 * @author XING
 * @version v3.0.0
 * @license MIT
 * @file src/waitForElement.ts
 * @date 2026-02-05
 */

import {
  ObserveElementsOptions,
  WaitForElementError,
  WaitForElementOptions,
  WaitForElementsOptions,
} from "./types";

/* -------------------- 内部工具 -------------------- */

type RootNode = Document | DocumentFragment | Element;

function elementQueryAll(node: Node, selector: string): HTMLElement[] {
  if (!("querySelectorAll" in node)) return [];
  return Array.from(
    (node as ParentNode).querySelectorAll<HTMLElement>(selector),
  );
}

/** 按 DOM 顺序排序（compareDocumentPosition） */
function sortByDom(elements: HTMLElement[]): HTMLElement[] {
  return elements.slice().sort((a, b) => {
    if (a === b) return 0;
    return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
      ? -1
      : 1;
  });
}

/* -------------------- 状态机 -------------------- */

class SearchState {
  readonly found = new Set<HTMLElement>();
  private readonly called = new WeakSet<HTMLElement>();
  checkTimes = 0;
  callbackCount = 0;

  constructor(
    public readonly opts: WaitForElementsOptions | ObserveElementsOptions,
  ) {}

  addIfNew(el: HTMLElement): boolean {
    if (this.called.has(el)) return false;
    this.called.add(el);
    this.found.add(el);
    return true;
  }

  pruneRemoved(): void {
    for (const el of Array.from(this.found)) {
      if (!el.isConnected) this.found.delete(el);
    }
  }

  get hasAttemptLimit(): boolean {
    return (
      typeof this.opts.maxWaitTimes === "number" && this.opts.maxWaitTimes > 0
    );
  }

  /** 终止条件：时间/次数/数量/静默 */
  get reachedElementLimit(): boolean {
    const opts = this.opts as WaitForElementsOptions | ObserveElementsOptions;
    if (
      "maxElements" in opts &&
      typeof opts.maxElements === "number" &&
      opts.maxElements > 0
    ) {
      return this.found.size >= opts.maxElements;
    }
    return false;
  }

  get reachedCallbackLimit(): boolean {
    const opts = this.opts as WaitForElementsOptions | ObserveElementsOptions;
    return (
      typeof opts.maxCallbacks === "number" &&
      opts.maxCallbacks > 0 &&
      this.callbackCount >= opts.maxCallbacks
    );
  }
}

/* -------------------- 核心 searcher -------------------- */

type SearcherMode = "once" | "collect" | "observe";

class ElementSearcher {
  private observer: MutationObserver | null = null;
  private observerNeedsReconnect = false;
  private scheduledSearchId: ReturnType<typeof setTimeout> | null = null;
  private timeoutId: ReturnType<typeof setTimeout> | null = null;
  private quietTimerId: ReturnType<typeof setTimeout> | null = null;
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
    private readonly mode: SearcherMode,
    private readonly opts: WaitForElementsOptions | ObserveElementsOptions,
    state: SearchState,
    private readonly resolve: (value: [HTMLElement[], () => void]) => void,
    private readonly reject: (err: Error) => void,
    private readonly signal: AbortSignal,
    private readonly onStop?: () => void,
  ) {
    this.state = state;
    this.selectors = Array.from(
      new Set(Array.isArray(opts.selector) ? opts.selector : [opts.selector]),
    );
    this.root = this.pickRoot();
    this.bindAbort();
  }

  private log(level: "warn" | "error", ...args: unknown[]): void {
    if (this.opts.debug) {
      console[level]("[await-element]", ...args);
    }
  }

  start(): void {
    if (this.started || this.settled) return;
    this.started = true;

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

  private pickRoot(): RootNode {
    const { containerSelector } = this.opts;
    if (!containerSelector) return document;

    const container = document.querySelector(containerSelector);
    if (!container) return document;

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
      return document;
    }

    if (container.shadowRoot) return container.shadowRoot;
    return container;
  }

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
      if (this.mode === "observe") {
        this.stopObserve();
        return;
      }
      this.finishReject(new WaitForElementError("abort", this.collectResult()));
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
    if (!isFinite(timeout) || timeout <= 0) return;

    this.timeoutId = setTimeout(() => {
      if (this.mode === "observe") {
        this.stopObserve();
        return;
      }
      if (this.mode === "once") {
        this.finishReject(
          new WaitForElementError("timeout", this.collectResult()),
        );
      } else {
        this.finishResolve();
      }
    }, timeout);
  }

  /* ========== 静默期 ========== */

  private armQuietTimer(): void {
    const quiet = "quietMs" in this.opts ? this.opts.quietMs : undefined;
    if (
      this.settled ||
      this.mode !== "collect" ||
      typeof quiet !== "number" ||
      quiet <= 0
    ) {
      return;
    }
    if (this.quietTimerId !== null) {
      clearTimeout(this.quietTimerId);
    }
    this.quietTimerId = setTimeout(() => {
      this.quietTimerId = null;
      this.finishResolve();
    }, quiet);
  }

  /* ========== 核心查找 ========== */

  private searchOnce(): void {
    if (this.settled || this.signal.aborted) return;
    this.scheduledSearchId = null;
    this.state.checkTimes++;

    if (this.observer && this.observerNeedsReconnect) {
      if (this.observeRoot()) this.observerNeedsReconnect = false;
    }

    const mutations = this.pendingMutations;
    this.pendingMutations = [];
    const mutationOverflow = this.mutationOverflow;
    this.mutationOverflow = false;

    const currentRoot = this.pickRoot();
    let rootChanged = false;
    if (currentRoot !== this.root) {
      this.root = currentRoot;
      rootChanged = true;
      if (this.observer) {
        this.observer.disconnect();
        if (!this.observeRoot()) {
          this.observerNeedsReconnect = true;
        }
      }
    }

    let list: HTMLElement[];
    try {
      list = this.queryElements(mutations, rootChanged || mutationOverflow);
    } catch (e) {
      if (this.mode === "observe") {
        this.log("error", "invalid selector:", e);
        this.stopObserve();
        return;
      }
      this.finishReject(
        new WaitForElementError(
          "invalid-selector",
          [],
          `invalid selector "${this.selectors.join(", ")}": ${e}`,
        ),
      );
      return;
    }

    let collectedNew = false;
    for (const el of list) {
      if (!this.passesFilter(el)) continue;
      if (this.state.addIfNew(el)) {
        collectedNew = true;
        this.fireCallback(el);
        if (this.settled) return;

        if (this.state.reachedCallbackLimit) {
          this.log("warn", "maxCallbacks reached, stopping");
          if (this.mode === "observe") {
            this.stopObserve();
            return;
          }
          this.finishResolve();
          return;
        }

        if (this.mode === "once") {
          this.finishResolve();
          return;
        }

        // observe + once：回调第一个后自动停
        if (this.mode === "observe" && this.opts.once) {
          this.stopObserve();
          return;
        }

        // 达到数量上限
        if (this.state.reachedElementLimit) {
          if (this.mode === "observe") {
            this.stopObserve();
            return;
          }
          this.finishResolve();
          return;
        }
      }
    }

    // maxWaitTimes 耗尽
    const maxWaitTimes = this.opts.maxWaitTimes;
    if (
      typeof maxWaitTimes === "number" &&
      maxWaitTimes > 0 &&
      this.state.checkTimes >= maxWaitTimes
    ) {
      if (this.mode === "observe") {
        this.stopObserve();
      } else if (this.mode === "once") {
        this.finishReject(new WaitForElementError("max-attempts", []));
      } else {
        this.finishResolve();
      }
      return;
    }

    // 静默期重置
    if (
      this.mode === "collect" &&
      (collectedNew ||
        rootChanged ||
        mutations.length > 0 ||
        mutationOverflow ||
        this.state.found.size > 0)
    ) {
      this.armQuietTimer();
    }

    // 调度下一次检查
    if (
      !this.observer ||
      this.observerNeedsReconnect ||
      this.state.hasAttemptLimit
    ) {
      this.scheduleSearch(this.opts.interval ?? 100);
    }
  }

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

  private fireCallback(el: HTMLElement): void {
    const { callback } = this.opts;
    if (!callback) return;
    this.state.callbackCount++;
    // 找到命中的 selector（多 selector 时用于分派）
    let matched = "";
    for (const selector of this.selectors) {
      try {
        if (el.matches(selector)) {
          matched = selector;
          break;
        }
      } catch {
        /* ignore */
      }
    }
    try {
      const ret = callback(el, matched);
      //@ts-ignore
      if (ret && typeof (ret as Promise<unknown>).then === "function") {
        (ret as Promise<unknown>).catch((e) => {
          this.log("error", "async callback rejected:", e);
        });
      }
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

    if (this.scheduledSearchId !== null) return;

    this.scheduledSearchId = setTimeout(
      () => {
        this.scheduledSearchId = null;
        this.searchOnce();
      },
      Math.max(0, delay),
    );
  }

  /* ========== 结果收集与收尾 ========== */

  private collectResult(): HTMLElement[] {
    const opts = this.opts;
    if (opts.pruneRemoved) {
      this.state.pruneRemoved();
    }
    let arr = Array.from(this.state.found);
    if (opts.sortByDomOrder) {
      arr = sortByDom(arr);
    }
    return arr;
  }

  private finishResolve(): void {
    if (this.settled) return;
    this.settled = true;
    const result = this.collectResult();
    this.cleanup();
    this.resolve([result, this.cleanup]);
  }

  private finishReject(error: Error): void {
    if (this.settled) return;
    this.settled = true;
    this.cleanup();
    this.reject(error);
  }

  /** observe 模式停止：不 reject，静默清理并调用 onStop */
  private stopObserve(): void {
    if (this.settled) return;
    this.settled = true;
    this.cleanup();
    this.onStop?.();
  }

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
    if (this.quietTimerId !== null) {
      clearTimeout(this.quietTimerId);
      this.quietTimerId = null;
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

/* -------------------- 入参校验 -------------------- */

function validateSelectorSyntax(selector: string): Error | null {
  try {
    // 用 DocumentFragment 试探，不触发真实 DOM 查询
    const frag = document.createDocumentFragment();
    frag.querySelector(selector);
    return null;
  } catch {
    return new WaitForElementError(
      "invalid-selector",
      [],
      `invalid selector "${selector}"`,
    );
  }
}

function validateSelector(selector: string | string[]): Error | null {
  if (Array.isArray(selector)) {
    if (selector.length === 0)
      return new Error("selector array cannot be empty");
    if (selector.some((s) => typeof s !== "string" || !s.trim())) {
      return new Error("selector must be a non-empty string");
    }
    return null;
  }
  if (typeof selector !== "string" || !selector.trim()) {
    return new Error("selector is required");
  }
  return null;
}

function validateOptions(
  options: WaitForElementsOptions | ObserveElementsOptions,
): Error | null {
  if (!options || typeof options !== "object") {
    return new Error("options are required");
  }
  const err = validateSelector(options.selector);
  if (err) return new WaitForElementError("invalid-selector", [], err.message);
  if (typeof document === "undefined") {
    return new Error("document is not available");
  }
  // 新增：CSS 语法校验
  const selectors = Array.isArray(options.selector)
    ? options.selector
    : [options.selector];
  for (const s of selectors) {
    const syntaxErr = validateSelectorSyntax(s);
    if (syntaxErr) return syntaxErr;
  }
  return null;
}

/* -------------------- 共享启动 -------------------- */

function startSearch(
  mode: "once" | "collect",
  options: WaitForElementsOptions,
): Promise<[HTMLElement[], () => void]> {
  const err = validateOptions(options);
  if (err) return Promise.reject(err);

  return new Promise<[HTMLElement[], () => void]>((resolve, reject) => {
    const state = new SearchState(options);
    const searcher = new ElementSearcher(
      mode,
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
 * 等待第一个匹配元素出现，找到即返回单元素。
 * 超时/中止/非法选择器以 WaitForElementError reject。
 */
export async function waitForElement(
  options: WaitForElementOptions,
): Promise<[HTMLElement, () => void]> {
  return startSearch("once", {
    ...options,
    once: true,
  } as WaitForElementsOptions).then(([els, cleanup]) => {
    const el = els[0];
    if (!el) throw new WaitForElementError("timeout", []);
    return [el, cleanup] as [HTMLElement, () => void];
  });
}

/**
 * 等待匹配元素出现并收集。
 * 终止条件：timeout / maxWaitTimes / maxElements / quietMs / once。
 * once=true 时超时 reject；否则超时 resolve 已收集元素。
 */
export function waitForElements(
  options: WaitForElementsOptions,
): Promise<[HTMLElement[], () => void]> {
  const mode = options.once ? "once" : "collect";
  return startSearch(mode, options);
}

/**
 * 后台流式监听：元素出现即回调，同步返回 stop 句柄（不返回 Promise）。
 * 适合浏览器扩展 / 用户脚本平铺注册多个监听。
 *
 * - 超时/abort/maxElements/maxWaitTimes/once/maxCallbacks 触发时自动停止监听
 * - 不产生 UnhandledRejection（无 Promise）
 * - callback 第二参数为命中的 selector（多 selector 时用于分派）
 */
export function observeElements(options: ObserveElementsOptions): () => void {
  const err = validateOptions(options);
  if (err) {
    // observe 无 Promise，校验失败直接抛错
    throw err;
  }

  const state = new SearchState(options);
  let stopFn: () => void = () => {};
  const searcher = new ElementSearcher(
    "observe",
    options,
    state,
    () => {}, // observe 不 resolve
    (e) => {
      // observe 不应 reject，这里兜底日志
      if (options.debug) console.error("[await-element]", e);
    },
    options.signal ?? new AbortController().signal,
    () => {
      stopFn();
    },
  );

  // stop 句柄：外部手动停止
  const ac = new AbortController();
  stopFn = () => {
    ac.abort();
  };

  // 把外部 signal 与内部 stop 联动
  const combinedSignal = options.signal
    ? AbortSignal.any
      ? AbortSignal.any([options.signal, ac.signal])
      : (() => {
          // 降级：手动桥接
          const c = new AbortController();
          options.signal!.addEventListener("abort", () => c.abort(), {
            once: true,
          });
          ac.signal.addEventListener("abort", () => c.abort(), { once: true });
          return c.signal;
        })()
    : ac.signal;

  // 重新构造 searcher，绑定 combinedSignal
  const finalSearcher = new ElementSearcher(
    "observe",
    options,
    state,
    () => {},
    (e) => {
      if (options.debug) console.error("[await-element]", e);
    },
    combinedSignal,
    () => {
      ac.abort();
    },
  );
  finalSearcher.start();

  return () => {
    ac.abort();
  };
}

/** @deprecated 使用 waitForElement / waitForElements / observeElements */
export const waitForSelector = waitForElements;
