import { Icon } from "@arg/ui";

export type DocumentStepState = "done" | "active" | "pending";

export type DocumentStep = {
  key: string;
  label: string;
  state: DocumentStepState;
};

export type DocumentProgressProps = {
  steps: DocumentStep[];
  statusText?: string;
  detailLabel?: string;
  label?: string;
  className?: string;
};

// Compact five/three step progress for a single document workspace.
export function DocumentProgress({
  steps,
  statusText,
  detailLabel,
  label = "文书阶段进度",
  className,
}: DocumentProgressProps) {
  return (
    <section
      className={
        className ? `arg-doc-progress ${className}` : "arg-doc-progress"
      }
      aria-label={label}
    >
      <ol className="arg-doc-steps">
        {steps.map((step) => (
          <li
            key={step.key}
            className={`arg-doc-step state-${step.state}`}
            aria-current={step.state === "active" ? "step" : undefined}
          >
            <span className="arg-doc-node" aria-hidden="true">
              {step.state === "done" ? (
                <Icon name="check" size={11} />
              ) : (
                <i />
              )}
            </span>
            <span className="arg-doc-label">{step.label}</span>
          </li>
        ))}
      </ol>
      {statusText || detailLabel ? (
        <div className="arg-doc-status" role="status">
          {detailLabel ? <strong>{detailLabel}</strong> : null}
          {statusText ? <span>{statusText}</span> : null}
        </div>
      ) : null}
    </section>
  );
}
