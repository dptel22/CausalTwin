import { Link, useLocation } from "react-router-dom";
import { useTheme } from "../hooks/useTheme";

export interface TopNavProps {
  fullWidth?: boolean;
}

/** Geometric converging-node mark for Rootline: two upstream lines converge into one origin node. */
export function RootlineMark({ size = 22 }: { size?: number }) {
  return (
    <svg
      className="topbar__mark"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x="1.5"
        y="1.5"
        width="21"
        height="21"
        rx="6"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeOpacity="0.22"
      />
      <path
        d="M5.5 7.5C8.2 7.5 9.2 12 12.2 12M5.5 16.5C8.2 16.5 9.2 12 12.2 12M12.2 12H18.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity="0.88"
      />
      <circle cx="5.5" cy="7.5" r="1.75" fill="var(--color-accent-2)" />
      <circle cx="5.5" cy="16.5" r="1.75" fill="var(--color-accent-2)" fillOpacity="0.72" />
      <circle cx="12.2" cy="12" r="2.6" fill="var(--color-accent)" />
      <circle cx="18.5" cy="12" r="1.65" fill="currentColor" fillOpacity="0.72" />
    </svg>
  );
}

const prefetchedRoutes = new Set<string>();
function prefetchRoute(route: "app" | "validation" | "contact"): void {
  if (prefetchedRoutes.has(route)) return;
  prefetchedRoutes.add(route);
  if (route === "app") {
    void import("../pages/TwinWorkspacePage");
  } else if (route === "validation") {
    void import("../pages/AboutEvalPage");
  } else {
    void import("../pages/ContactPage");
  }
}

export function TopNav({ fullWidth = false }: TopNavProps) {
  const { pathname } = useLocation();
  const { theme, toggleTheme } = useTheme();

  const isHome = pathname === "/";
  const isSimulator = pathname === "/app";
  const isBenchmarks = pathname === "/validation" || pathname === "/about";
  const isContact = pathname === "/contact" || pathname === "/faq";

  return (
    <header className="topbar">
      <div className={fullWidth ? "topbar__inner topbar__inner--full" : "topbar__inner"}>
        <Link to="/" className="topbar__brand">
          <RootlineMark size={22} />
          <span>Rootline</span>
        </Link>

        <nav className="topbar__nav" aria-label="Primary navigation">
          <Link to="/" className="nav-link" aria-current={isHome ? "page" : undefined}>
            Home
          </Link>
          <Link
            to="/app"
            className="nav-link"
            aria-current={isSimulator ? "page" : undefined}
            onMouseEnter={() => prefetchRoute("app")}
            onFocus={() => prefetchRoute("app")}
          >
            Simulator
          </Link>
          <Link
            to="/validation"
            className="nav-link"
            aria-current={isBenchmarks ? "page" : undefined}
            onMouseEnter={() => prefetchRoute("validation")}
            onFocus={() => prefetchRoute("validation")}
          >
            Benchmarks
          </Link>
          <Link
            to="/contact"
            className="nav-link"
            aria-current={isContact ? "page" : undefined}
            onMouseEnter={() => prefetchRoute("contact")}
            onFocus={() => prefetchRoute("contact")}
          >
            Contact
          </Link>
        </nav>

        <div className="topbar__actions">
          <button
            type="button"
            className="btn btn--sm topbar__theme-btn"
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            onClick={toggleTheme}
            data-testid="topbar-theme-toggle"
          >
            {theme === "dark" ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="3" stroke="currentColor" strokeWidth="1.5" />
                <path
                  d="M8 1.5V3M8 13V14.5M1.5 8H3M13 8H14.5M3.4 3.4L4.5 4.5M11.5 11.5L12.6 12.6M12.6 3.4L11.5 4.5M4.5 11.5L3.4 12.6"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M13.2 9.8A5.6 5.6 0 0 1 6.2 2.8a5.8 5.8 0 1 0 7 7Z"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
            )}
            <span>{theme === "dark" ? "Light" : "Dark"}</span>
          </button>
          {!isSimulator && (
            <Link
              to="/app"
              className="btn btn--primary btn--sm"
              onMouseEnter={() => prefetchRoute("app")}
              onFocus={() => prefetchRoute("app")}
            >
              Launch Simulator
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
