import {
  activeObservers,
  ElementSearcher,
  registerObserver,
  startSearch,
  validateOptions,
} from "./core";
import {
  ObserveElementsOptions,
  WaitForElementError,
  WaitForElementOptions,
  WaitForElementsOptions,
} from "./types";

class _SearchState {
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
}

/* -------------------- 对外入口 -------------------- */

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

export function waitForElements(
  options: WaitForElementsOptions,
): Promise<[HTMLElement[], () => void]> {
  const mode = options.once ? "once" : "collect";
  return startSearch(mode, options);
}

export function observeElements(options: ObserveElementsOptions): () => void {
  const err = validateOptions(options);
  if (err) throw err;

  const ac = new AbortController();
  const combinedSignal = options.signal
    ? typeof AbortSignal !== "undefined" && "any" in AbortSignal
      ? (AbortSignal as any).any([options.signal, ac.signal])
      : (() => {
          const c = new AbortController();
          options.signal!.addEventListener("abort", () => c.abort(), {
            once: true,
          });
          ac.signal.addEventListener("abort", () => c.abort(), { once: true });
          return c.signal;
        })()
    : ac.signal;

  // 注意：ElementSearcher 需要 SearchState 实例，这里复用 core 里的构造；
  // 为简化 index 不重复实现，提供工厂
  const state = createState(options);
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

  const rawStop = () => {
    ac.abort();
  };
  const stop = registerObserver(options, rawStop);
  finalSearcher.start();

  return stop;
}

/** 工厂：避免 index 重复实现 SearchState */
import { SearchState as _State } from "./core";
function createState(
  opts: WaitForElementsOptions | ObserveElementsOptions,
): _State {
  return new _State(opts);
}

export { WaitForElementError, WaitForSelectorError } from "./types";
export type {
  WaitForElementOptions,
  WaitForElementsOptions,
  ObserveElementsOptions,
  WaitForSelectorOptions,
  WaitReason,
} from "./types";

/** 便于排查：读取当前活跃监听 */
export function getActiveObservers(): ReadonlyMap<string, () => void> {
  return activeObservers;
}

/** @deprecated 使用 waitForElement / waitForElements / observeElements */
export const waitForSelector = waitForElements;
