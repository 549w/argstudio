import { useEffect, useState } from "react";

// Avoid flashing loading text for fast requests; only surface it after a delay.
export function useDelayedFlag(active: boolean, delay = 280) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = window.setTimeout(() => setShown(true), delay);
    return () => window.clearTimeout(timer);
  }, [active, delay]);
  return active && shown;
}
