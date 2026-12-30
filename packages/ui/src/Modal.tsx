import { useRef, type ReactNode } from "react";
import { useModalFocus } from "./useModalFocus";

export function Modal({
  className,
  onClose,
  children,
  labelledBy,
  label,
  panelRef,
  closeOnBackdrop = false,
}: {
  className?: string;
  onClose: () => void;
  children: ReactNode;
  labelledBy?: string;
  label?: string;
  panelRef?: React.RefObject<HTMLElement | null>;
  closeOnBackdrop?: boolean;
}) {
  const ownRef = useRef<HTMLElement>(null);
  const ref = panelRef ?? ownRef;
  useModalFocus(ref, onClose);
  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={ref}
        className={className ? `dialog ${className}` : "dialog"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={label}
      >
        {children}
      </section>
    </div>
  );
}
