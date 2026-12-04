import { useEffect, useRef, useState, type ReactNode } from "react";

export type RevealDirection = "left" | "right" | "up";

export interface ScrollRevealProps {
  children: ReactNode;
  direction?: RevealDirection;
  delayMs?: number;
  className?: string;
}

/**
 * Progressive-enhancement directional scroll reveal.
 * - Content renders visible by default when JS or IntersectionObserver is unavailable
 *   or when prefers-reduced-motion: reduce is active (Hallmark Floor #7 + Emil Kowalski rules).
 * - Uses GPU-only transform + opacity transitions with subtle physical travel (+/-24px X, +16px Y).
 */
export function ScrollReveal({
  children,
  direction = "up",
  delayMs = 0,
  className = "",
}: ScrollRevealProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<"idle" | "pending" | "visible">("idle");

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === "undefined" || typeof IntersectionObserver === "undefined") {
      return;
    }

    const prefersReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      setState("visible");
      return;
    }

    // If element is already inside or above the viewport on mount, keep it immediately visible.
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.94) {
      setState("visible");
      return;
    }

    document.documentElement.classList.add("js");
    setState("pending");

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setState("visible");
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.12, rootMargin: "0px 0px -36px 0px" }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const revealClass = [
    "rl-reveal",
    `rl-reveal--${direction}`,
    state === "pending" ? "rl-reveal--pending" : "",
    state === "visible" ? "rl-reveal--visible" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={ref}
      className={revealClass}
      style={delayMs > 0 ? { transitionDelay: `${delayMs}ms` } : undefined}
    >
      {children}
    </div>
  );
}
