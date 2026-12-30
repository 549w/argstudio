import type { ReactNode } from "react";
import { Avatar, Icon, UserName } from "@arg/ui";
import { TaskProgress, type PhaseStep } from "./TaskProgress";

export type TaskCardModel = {
  id: string;
  title: string;
  statusText: string;
  statusTone?: "default" | "success" | "warning" | "danger" | "muted" | "brand";
  creator?: {
    display: string;
    avatar?: string | null;
    prefix?: string;
  };
  deadlineText?: string;
  meta?: string[];
  workText?: string;
  workTone?: "default" | "warning" | "success";
  continueLabel?: string;
  onContinue?: () => void;
  onContinueTitle?: string;
  manageLabel?: string;
  onManage?: () => void;
  hint?: string;
  phases?: PhaseStep[];
  details?: ReactNode;
};

export type TaskCardProps = {
  task: TaskCardModel;
  className?: string;
};

// Presentation-only task card driven by a view model and callbacks.
export function TaskCard({ task, className }: TaskCardProps) {
  const hasActions = Boolean(
    (task.continueLabel && task.onContinue) || (task.manageLabel && task.onManage),
  );
  return (
    <article
      className={
        className ? `arg-task-card ${className}` : "arg-task-card"
      }
      aria-label={task.title}
    >
      <header className="arg-task-card-head">
        <div className="arg-task-card-title">
          <h3>{task.title}</h3>
          <span
            className={`arg-task-badge tone-${task.statusTone ?? "default"}`}
          >
            {task.statusText}
          </span>
        </div>
        {task.creator ? (
          <p className="arg-task-creator">
            <Avatar
              person={{
                display: task.creator.display,
                avatar: task.creator.avatar,
              }}
              size={20}
            />
            {task.creator.prefix ? (
              <span>{task.creator.prefix}</span>
            ) : (
              <>
                <UserName>{task.creator.display}</UserName>
                <span>创建</span>
              </>
            )}
            {task.deadlineText ? (
              <>
                <span className="arg-task-sep">·</span>
                <span>{task.deadlineText}</span>
              </>
            ) : null}
          </p>
        ) : task.deadlineText ? (
          <p className="arg-task-creator">
            <span>{task.deadlineText}</span>
          </p>
        ) : null}
      </header>
      {task.phases?.length ? (
        <TaskProgress phases={task.phases} label={`${task.title} 阶段进度`} />
      ) : null}
      {task.meta?.length ? (
        <p className="arg-task-meta">{task.meta.join(" · ")}</p>
      ) : null}
      {task.workText || task.hint || hasActions ? (
        <div className="arg-task-card-foot">
          <div className="arg-task-work">
            {task.workText ? (
              <strong className={`work-${task.workTone ?? "default"}`}>
                {task.workText}
              </strong>
            ) : null}
            {task.hint ? <small>{task.hint}</small> : null}
          </div>
          <div className="arg-task-actions">
            {task.continueLabel && task.onContinue ? (
              <button
                type="button"
                className="link-action arg-task-continue"
                title={task.onContinueTitle}
                onClick={task.onContinue}
              >
                {task.continueLabel}
                <Icon name="arrow-right" size={14} />
              </button>
            ) : null}
            {task.manageLabel && task.onManage ? (
              <button
                type="button"
                className="link-action"
                onClick={task.onManage}
              >
                {task.manageLabel}
                <Icon name="arrow-right" size={14} />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {task.details}
    </article>
  );
}
