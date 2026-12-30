import { Select } from "@arg/ui";
import { useEffect, useMemo, useState } from "react";
import { readReplay, type Replay } from "../../teachingReplay";
import { DocumentSnapshot } from "../documents/DocumentSnapshot";

type ReplayPanelProps = {
  owner?: string;
  documentId?: string;
  cloud?: Replay;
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

export function ReplayPanel({ owner, documentId, cloud }: ReplayPanelProps) {
  const replay = useMemo(
    () => cloud ?? readReplay(owner ?? "", documentId ?? ""),
    [cloud, owner, documentId],
  );
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [skip, setSkip] = useState(true);
  const events = replay.events;
  const event = events[index];

  useEffect(() => {
    setIndex(0);
    setPlaying(false);
  }, [replay]);

  useEffect(() => {
    if (!playing) return;
    const next = events[index + 1];
    if (!event || !next) {
      setPlaying(false);
      return;
    }
    const interval = next.at - event.at;
    const timer = window.setTimeout(
      () => setIndex((current) => current + 1),
      Math.max(80, (skip ? Math.min(interval, 2400) : interval) / speed),
    );
    return () => window.clearTimeout(timer);
  }, [index, playing, speed, skip, events, event]);

  function toggle() {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (index >= events.length - 1) setIndex(0);
    setPlaying(true);
  }

  function scrub(value: number) {
    if (!Number.isFinite(value)) return;
    setIndex(
      Math.min(Math.max(0, Math.trunc(value)), Math.max(0, events.length - 1)),
    );
  }

  return (
    <section className="workflow-card stack" aria-label="教学操作回放">
      <h3>教学操作回放</h3>
      {!event ? <p>此练习尚无可播放的编辑事件。</p> : null}
      {replay.gap ? (
        <p className="banner">
          {cloud
            ? `录制存在缺口${replay.missing ? "，缺少操作 " + replay.missing : ""}。以下只显示已收到的事件。`
            : "较早的操作超过留存上限，回放从现有第一项开始。"}
        </p>
      ) : null}
      {replay.paused?.length ? (
        <p className="banner">
          以下时段未开启过程记录，未采集对应操作：
          {replay.paused.map(timeRange).join("；")}
        </p>
      ) : null}
      {event ? (
        <>
          <div className="compact-actions">
            <button disabled={events.length < 2} onClick={toggle}>
              {playing ? "暂停" : "播放"}
            </button>
            <Select
              value={speed}
              aria-label="播放倍速"
              onChange={(changeEvent) =>
                setSpeed(Number(changeEvent.target.value) || 1)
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
                onChange={(changeEvent) => setSkip(changeEvent.target.checked)}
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
          {event.document ? (
            <DocumentSnapshot
              key={event.document.versionId}
              title="事件关联的已保存版本"
              document={event.document}
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export default ReplayPanel;
