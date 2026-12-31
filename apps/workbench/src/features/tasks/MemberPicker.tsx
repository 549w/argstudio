import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, workbenchApi, type Collaborator } from "../../api";
import { useDelayedFlag } from "../../hooks/useDelayedFlag";
import "../../styles/components/MemberPicker.css";

type Person = {
  actor: string;
  display: string;
  avatar?: string | null;
  meta?: string;
};

type MemberPickerProps = {
  token: string;
  value: string[];
  onChange: (next: string[]) => void;
  onUnauthorized?: (failure: ApiError) => void;
  exclude?: string[];
};

const PAGE_SIZE = 20;

function initial(name: string) {
  const text = name.trim();
  return text ? Array.from(text)[0]!.toUpperCase() : "·";
}

function fallbackPeople(data: {
  tasks?: Array<{ id: string; title: string; members?: Person[] }>;
  people?: Person[];
}): Person[] {
  if (Array.isArray(data.people) && data.people.length) {
    return data.people.map((person) => ({
      actor: person.actor,
      display: person.display,
      avatar: person.avatar,
    }));
  }
  const seen = new Set<string>();
  const list: Person[] = [];
  for (const task of Array.isArray(data.tasks) ? data.tasks : []) {
    for (const member of task.members ?? []) {
      if (!member?.actor || seen.has(member.actor)) continue;
      seen.add(member.actor);
      list.push({
        actor: member.actor,
        display: member.display,
        avatar: member.avatar,
      });
    }
  }
  return list;
}

export function MemberPicker({
  token,
  value,
  onChange,
  onUnauthorized,
  exclude,
}: MemberPickerProps) {
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [selfId, setSelfId] = useState("");
  const [legacy, setLegacy] = useState(false);
  const [legacyData, setLegacyData] = useState<{
    tasks?: Array<{ id: string; title: string; members?: Person[] }>;
    people?: Person[];
  } | null>(null);
  const [legacyLimit, setLegacyLimit] = useState(PAGE_SIZE);
  const requestRef = useRef(0);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const cursorRef = useRef<string | null>(null);
  cursorRef.current = nextCursor;

  const excluded = useMemo(() => {
    const set = new Set<string>(exclude ?? []);
    if (selfId) set.add(selfId);
    return set;
  }, [exclude, selfId]);

  const handleFailure = useCallback((failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 401) {
      unauthorizedRef.current?.(failure);
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    let cancelled = false;
    const api = workbenchApi(token);
    void api
      .myIdentity()
      .then((identity) => {
        if (cancelled) return;
        if (identity?.id) setSelfId(identity.id);
      })
      .catch((failure) => {
        if (!cancelled) handleFailure(failure);
      });
    return () => {
      cancelled = true;
    };
  }, [token, handleFailure]);

  useEffect(() => {
    const trimmed = query.trim();
    const timer = window.setTimeout(() => {
      const requestId = ++requestRef.current;
      setLoading(true);
      setError("");
      const api = workbenchApi(token);
      if (legacy) {
        void api
          .historyMembers()
          .then((data) => {
            if (requestId !== requestRef.current) return;
            setLegacyData(
              data && Array.isArray(data.tasks)
                ? data
                : { tasks: [], people: [] },
            );
          })
          .catch((failure) => {
            if (requestId !== requestRef.current) return;
            if (!handleFailure(failure)) setError("暂时无法读取历史成员");
          })
          .finally(() => {
            if (requestId === requestRef.current) setLoading(false);
          });
        return;
      }
      void api
        .collaborators({
          q: trimmed || undefined,
          limit: PAGE_SIZE,
          task: undefined,
        })
        .then((page) => {
          if (requestId !== requestRef.current) return;
          if (!page || !Array.isArray(page.people)) {
            setLegacy(true);
            return;
          }
          setPeople(
            page.people.map((person: Collaborator) => ({
              actor: person.actor,
              display: person.display,
              avatar: person.avatar,
            })),
          );
          setNextCursor(page.nextCursor ?? null);
        })
        .catch((failure) => {
          if (requestId !== requestRef.current) return;
          if (
            failure instanceof ApiError &&
            (failure.status === 404 || failure.status === 405)
          ) {
            setLegacy(true);
            return;
          }
          if (!handleFailure(failure)) setError("暂时无法读取历史成员");
        })
        .finally(() => {
          if (requestId === requestRef.current) setLoading(false);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [token, query, legacy, handleFailure]);

  useEffect(() => {
    if (!legacy) return;
    setLegacyLimit(PAGE_SIZE);
  }, [legacy, query]);

  const keyword = query.trim().toLocaleLowerCase();
  const source = useMemo<Person[]>(() => {
    if (!legacy) return people;
    const all = legacyData ? fallbackPeople(legacyData) : [];
    const filtered = keyword
      ? all.filter((person) =>
          String(person.display ?? "")
            .toLocaleLowerCase()
            .includes(keyword),
        )
      : all;
    return filtered.slice(0, legacyLimit);
  }, [legacy, legacyData, keyword, legacyLimit, people]);

  const visible = useMemo(
    () =>
      source.filter((person) => person.actor && !excluded.has(person.actor)),
    [source, excluded],
  );
  const selectedSet = useMemo(() => new Set(value), [value]);
  const hiddenSelected = useMemo(
    () =>
      value.filter((actor) => !visible.some((person) => person.actor === actor))
        .length,
    [value, visible],
  );
  const allVisibleSelected =
    visible.length > 0 &&
    visible.every((person) => selectedSet.has(person.actor));
  const hasMore = legacy
    ? Boolean(legacyData) &&
      fallbackPeople(legacyData!).filter((person) =>
        keyword
          ? String(person.display ?? "")
              .toLocaleLowerCase()
              .includes(keyword)
          : true,
      ).length > legacyLimit
    : Boolean(nextCursor);

  async function loadMore() {
    if (legacy) {
      setLegacyLimit((current) => current + PAGE_SIZE);
      return;
    }
    if (!nextCursor || loadingMore) return;
    const requestId = requestRef.current;
    setLoadingMore(true);
    setError("");
    try {
      const page = await workbenchApi(token).collaborators({
        q: query.trim() || undefined,
        limit: PAGE_SIZE,
        cursor: nextCursor,
      });
      if (requestId !== requestRef.current) return;
      const additions = (page.people ?? []).map((person: Collaborator) => ({
        actor: person.actor,
        display: person.display,
        avatar: person.avatar,
      }));
      setPeople((current) => {
        const seen = new Set(current.map((person) => person.actor));
        return [
          ...current,
          ...additions.filter((person) => !seen.has(person.actor)),
        ];
      });
      setNextCursor(page.nextCursor ?? null);
    } catch (failure) {
      if (!handleFailure(failure)) setError("暂时无法读取历史成员");
    } finally {
      setLoadingMore(false);
    }
  }

  function update(next: Set<string>) {
    changeRef.current([...next]);
  }

  function toggle(actor: string) {
    const next = new Set(selectedSet);
    if (next.has(actor)) next.delete(actor);
    else next.add(actor);
    update(next);
  }

  function toggleAll() {
    const next = new Set(selectedSet);
    if (allVisibleSelected) {
      for (const person of visible) next.delete(person.actor);
    } else {
      for (const person of visible) next.add(person.actor);
    }
    update(next);
  }

  function retry() {
    setLegacy(false);
    setPeople([]);
    setNextCursor(null);
    setQuery((current) => current);
    requestRef.current += 1;
    setError("");
    setLoading(true);
    void workbenchApi(token)
      .collaborators({ q: query.trim() || undefined, limit: PAGE_SIZE })
      .then((page) => {
        if (!page || !Array.isArray(page.people)) {
          setLegacy(true);
          return;
        }
        setPeople(
          page.people.map((person: Collaborator) => ({
            actor: person.actor,
            display: person.display,
            avatar: person.avatar,
          })),
        );
        setNextCursor(page.nextCursor ?? null);
      })
      .catch((failure) => {
        if (
          failure instanceof ApiError &&
          (failure.status === 404 || failure.status === 405)
        ) {
          setLegacy(true);
          return;
        }
        if (!handleFailure(failure)) setError("暂时无法读取历史成员");
      })
      .finally(() => setLoading(false));
  }

  function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    if (!query) return;
    event.preventDefault();
    event.stopPropagation();
    setQuery("");
  }

  const empty = !loading && !error && visible.length === 0;
  const showLoading = useDelayedFlag(
    loading && !people.length && !legacyData,
    260,
  );

  return (
    <div className="member-picker">
      <div className="member-picker-bar">
        <input
          type="search"
          className="member-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
          aria-label="搜索成员名称"
          placeholder="按名称搜索"
        />
        <button
          type="button"
          className="quiet btn-sm"
          disabled={!visible.length}
          onClick={toggleAll}
        >
          {query.trim()
            ? allVisibleSelected
              ? "取消选择搜索结果"
              : "全选搜索结果"
            : allVisibleSelected
              ? "取消全选"
              : "全选"}
        </button>
      </div>
      {error ? (
        <p className="form-error" role="status">
          {error}{" "}
          <button type="button" className="quiet btn-sm" onClick={retry}>
            重试
          </button>
        </p>
      ) : loading && !people.length && !legacyData ? (
        showLoading ? (
          <p className="muted small">正在读取…</p>
        ) : null
      ) : empty && !keyword ? (
        <p className="muted small">暂无可选成员</p>
      ) : empty ? (
        <p className="muted small">没有匹配名称的成员</p>
      ) : (
        <div className="member-groups" role="group" aria-label="最近合作的人">
          {visible.map((person) => (
            <label key={person.actor} className="member-row">
              <input
                type="checkbox"
                checked={selectedSet.has(person.actor)}
                aria-label={person.display}
                onChange={() => toggle(person.actor)}
              />
              {person.avatar ? (
                <img src={person.avatar} alt="" className="member-avatar" />
              ) : (
                <span className="member-avatar member-avatar-initial">
                  {initial(person.display)}
                </span>
              )}
              <span className="member-name">{person.display}</span>
            </label>
          ))}
          {hasMore ? (
            <button
              type="button"
              className="quiet member-load-more"
              disabled={loadingMore || loading}
              onClick={() => void loadMore()}
            >
              {loadingMore ? "正在读取…" : "加载更多"}
            </button>
          ) : null}
        </div>
      )}
      {value.length ? (
        <p className="muted small member-selected-summary">
          已选 {value.length} 位成员
          {hiddenSelected ? (
            <small>（其中 {hiddenSelected} 位不在当前列表中）</small>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

export default MemberPicker;
