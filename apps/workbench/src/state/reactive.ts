// A small external-store reactivity layer. It keeps the original workbench
// state machine (refs, deep-reactive entries, computed values) decoupled from
// Vue while React subscribes through useSyncExternalStore.

type Listener = () => void;
const RAW = Symbol("arg.raw");

export interface Ref<T> {
  value: T;
}

export interface ReadonlyRef<T> {
  readonly value: T;
}

export interface ReactiveScope {
  ref<T>(value: T): Ref<T>;
  reactive<T extends object>(target: T): T;
  computed<T>(getter: () => T): ReadonlyRef<T>;
  subscribe(listener: Listener): () => void;
  getVersion(): number;
}

const mutatingMapMethods = new Set([
  "set",
  "delete",
  "clear",
  "add",
]);

export function createReactiveScope(): ReactiveScope {
  let version = 0;
  const listeners = new Set<Listener>();
  const proxyCache = new WeakMap<object, object>();

  const notify = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };

  const rawOf = <T>(value: T): T => {
    if (value && typeof value === "object" && RAW in value)
      return (value as Record<symbol, T>)[RAW]!;
    return value;
  };

  const isObservableTarget = (value: unknown): value is object => {
    if (!value || typeof value !== "object") return false;
    if (Array.isArray(value)) return true;
    if (value instanceof Map || value instanceof Set) return true;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  };

  const mapMethodCache = new WeakMap<object, Map<string, unknown>>();

  const wrap = <T>(value: T): T => {
    if (!isObservableTarget(value)) return value;
    if (RAW in value) return value;
    const cached = proxyCache.get(value);
    if (cached) return cached as T;
    const proxy = new Proxy(value, {
      get(target, property) {
        if (property === RAW) return target;
        const current = Reflect.get(target, property, target);
        if (typeof current === "function") {
          if (target instanceof Map || target instanceof Set) {
            return (...args: unknown[]) => {
              const result = (current as (...input: unknown[]) => unknown).apply(
                target,
                args,
              );
              if (
                typeof property === "string" &&
                mutatingMapMethods.has(property)
              )
                notify();
              return wrap(result);
            };
          }
          let cache = mapMethodCache.get(target);
          if (!cache) {
            cache = new Map();
            mapMethodCache.set(target, cache);
          }
          const key = String(property);
          if (cache.has(key)) return cache.get(key);
          const bound = current.bind(proxy);
          cache.set(key, bound);
          return bound;
        }
        if (property === "size" && target instanceof Map)
          return (target as Map<unknown, unknown>).size;
        return wrap(current);
      },
      set(target, property, value) {
        const next = rawOf(value);
        const previous = Reflect.get(target, property, target);
        if (Object.is(previous, next)) return true;
        const ok = Reflect.set(target, property, next, target);
        if (ok) notify();
        return ok;
      },
      deleteProperty(target, property) {
        const had = Reflect.has(target, property);
        const ok = Reflect.deleteProperty(target, property);
        if (ok && had) notify();
        return ok;
      },
      defineProperty(target, property, descriptor) {
        const ok = Reflect.defineProperty(target, property, descriptor);
        if (ok) notify();
        return ok;
      },
    });
    proxyCache.set(value, proxy);
    return proxy as T;
  };

  function ref<T>(initial: T): Ref<T> {
    let value = rawOf(initial);
    return {
      get value() {
        return wrap(value);
      },
      set value(next: T) {
        const raw = rawOf(next);
        if (Object.is(value, raw)) return;
        value = raw;
        notify();
      },
    };
  }

  function computed<T>(getter: () => T): ReadonlyRef<T> {
    let cachedVersion = -1;
    let cachedValue: T;
    return {
      get value() {
        if (cachedVersion !== version) {
          cachedValue = getter();
          cachedVersion = version;
        }
        return cachedValue;
      },
    };
  }

  return {
    ref,
    reactive: wrap,
    computed,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getVersion: () => version,
  };
}
