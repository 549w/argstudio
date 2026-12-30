import { Select } from "@arg/ui";
import { useEffect, useRef } from "react";
import { displayNames, textAt } from "@arg/annotation-engine";
import type { Replay, ReplayEvent } from "../../teachingReplay";

type ReplayPanelProps = {
  cloud: Replay;
  index: number;
  playing: boolean;
  speed: number;
  skip: boolean;
  onIndex: (index: number) => void;
  onPlaying: (playing: boolean) => void;
  onSpeed: (speed: number) => void;
  onSkip: (skip: boolean) => void;
  onExit: () => void;
  onLocate: (id: string, document?: ReplayEvent["document"]) => void;
};

function timeRange(span: { from: number; to: number }) {
  const format = (ms: number) =>
    new Date(ms).toLocaleString([], {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  return `${format(span.from)} 至 ${format(span.to)}`;
}

function elementLabel(event: ReplayEvent, id: string) {
  if (!event.document) return id;
  const names = displayNames(event.document);
  const name = names.get(id) ?? id;
  const mark = event.document.annotations.find((item) => item.id === id);
  if (mark) {
    const text = textAt(event.document.source.text, mark.span);
    const clipped = text.length > 24 ? text.slice(0, 24) + "…" : text;
    return `${name} · ${mark.label ?? "待分类"} · ${clipped}`;
  }
  const relation = event.document.relations.find((item) => item.id === id);
  if (relation) return `${name} · ${relation.kind}`;
  return name;
}

export function ReplayPanel({
  cloud,
  index,
  playing,
  speed,
  skip,
  onIndex,
  onPlaying,
  onSpeed,
  onSkip,
  onExit,
  onLocate,
}: ReplayPanelProps) {
  const events = cloud.events;
  const event = events[index];
  const indexRef = useRef(onIndex);
  indexRef.current = onIndex;
  const playingRef = useRef(onPlaying);
  playingRef.current = onPlaying;

  useEffect(() => {
    if (!playing || !event) return;
    const next = events[index + 1];
    if (!next) {
      playingRef.current(false);
      return;
    }
    const interval = next.at - event.at;
    const timer = window.setTimeout(
      () => {
        const target = index + 1;
        if (target >= events.length - 1) {
          indexRef.current(target);
          playingRef.current(false);
        } else indexRef.current(target);
      },
      Math.max(80, (skip ? Math.min(interval, 2400) : interval) / speed),
    );
    return () => window.clearTimeout(timer);
  }, [index, playing, speed, skip, events, event]);

  function toggle() {
    if (playing) {
      onPlaying(false);
      return;
    }
    if (index >= events.length - 1) onIndex(0);
    onPlaying(true);
  }

  function scrub(value: number) {
    if (!Number.isFinite(value)) return;
    onPlaying(false);
    onIndex(
      Math.min(Math.max(0, Math.trunc(value)), Math.max(0, events.length - 1)),
    );
  }

  function step(delta: number) {
    if (!events.length) return;
    onPlaying(false);
    onIndex(Math.min(Math.max(0, index + delta), events.length - 1));
  }

  return (
    <section className="workflow-card stack replay-panel" aria-label="版本回放">
      <div className="replay-panel-head">
        <h3>版本回放</h3>
        <button type="button" className="quiet btn-sm" onClick={onExit}>
          退出回放
        </button>
      </div>
      <p className="muted small">
        按学生保存的历史版本回放，主工作区同步显示对应版本的原文、命题、关系与论证图；未记录逐次鼠标或按键操作。
      </p>
      {!event ? <p>此练习尚无可播放的版本记录。</p> : null}
      {cloud.gap ? (
        <p className="banner">
          {cloud.missing
            ? `录制或保存记录存在缺口，缺少操作/版本 ${cloud.missing}。以下只显示已收到的事件。`
            : "较早的版本记录超过留存上限，回放从现有第一项开始。"}
        </p>
      ) : null}
      {cloud.paused?.length ? (
        <p className="banner">
          以下时段未开启过程记录，未采集对应操作/版本：
          {cloud.paused.map(timeRange).join("；")}
        </p>
      ) : null}
      {event ? (
        <>
          <div className="compact-actions replay-controls">
            <button
              type="button"
              disabled={index <= 0}
              aria-label="上一步"
              onClick={() => step(-1)}
            >
              上一步
            </button>
            <button disabled={events.length < 2} onClick={toggle}>
              {playing ? "暂停" : "播放"}
            </button>
            <button
              type="button"
              disabled={index >= events.length - 1}
              aria-label="下一步"
              onClick={() => step(1)}
            >
              下一步
            </button>
            <Select
              value={speed}
              aria-label="播放倍速"
              onChange={(changeEvent) =>
                onSpeed(Number(changeEvent.target.value) || 1)
              }
            >
              <option value={1}>1 倍速</option>
              <option value={2}>2 倍速</option>
              <option value={4}>4 倍速</option>
            </Select>
            <label className="check">
              <input
                type="checkbox"
                checked={skip}
                onChange={(changeEvent) => onSkip(changeEvent.target.checked)}
              />{" "}
              跳过空闲
            </label>
          </div>
          <input
            aria-label="回放时间轴"
            type="range"
            min="0"
            max={Math.max(0, events.length - 1)}
            value={index}
            onChange={(changeEvent) => scrub(Number(changeEvent.target.value))}
          />
          <p>
            {index + 1} / {events.length} ·{" "}
            {new Date(event.at).toLocaleTimeString()}
          </p>
          <p>{event.description}</p>
          {event.fragments.map((fragment, fragmentIndex) => (
            <p key={fragmentIndex} className="definition">
              {fragment}
            </p>
          ))}
          <div className="replay-changes">
            <strong>本版本变化的对象</strong>
            {event.changedIds.length ? (
              <div className="compact-actions">
                {event.changedIds.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className="link-action"
                    onClick={() => onLocate(id, event.document)}
                  >
                    {elementLabel(event, id)}
                  </button>
                ))}
              </div>
            ) : (
              <p className="muted small">
                当前版本与上一版本无标注或关系变化。
              </p>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}

export default ReplayPanel;
