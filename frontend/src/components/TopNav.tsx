import { Link, useLocation } from "react-router-dom";
import { useTheme } from "../hooks/useTheme";

export interface TopNavProps {
  fullWidth?: boolean;
}

export function TopNav({ fullWidth = false }: TopNavProps) {
  const { pathname } = useLocation();
  const { theme, toggleTheme } = useTheme();

  const isLanding = pathname === "/";
  const isSimulator = pathname === "/app";
  const isValidation = pathname === "/validation" || pathname === "/about";
  const isContact = pathname === "/contact" || pathname === "/faq";

  return (
    <header className="topbar">
      <div className={fullWidth ? "topbar__inner topbar__inner--full" : "topbar__inner"}>
        <Link to="/" className="topbar__brand">
          <svg
            className="topbar__mark"
            width="20"
            height="20"
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="1.5"
              y="1.5"
              width="17"
              height="17"
              rx="4.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeOpacity="0.35"
            />
            <circle cx="6.2" cy="10" r="2.2" fill="var(--color-accent)" />
            <circle cx="13.8" cy="6.6" r="1.8" fill="var(--color-accent-2)" />
            <circle cx="13.8" cy="13.4" r="1.8" fill="currentColor" fillOpacity="0.6" />
            <path
              d="M8.3 9.1L12 7.3M8.3 10.9L12 12.7"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeOpacity="0.7"
            />
          </svg>
          <span>CausalTwin</span>
        </Link>

        <nav className="topbar__nav" aria-label="Primary navigation">
          <Link
            to="/"
            className="nav-link"
            aria-current={isLanding ? "page" : undefined}
          >
            Landing
          </Link>
          <Link
            to="/app"
            className="nav-link"
            aria-current={isSimulator ? "page" : undefined}
          >
            Simulator
          </Link>
          <Link
            to="/validation"
            className="nav-link"
            aria-current={isValidation ? "page" : undefined}
          >
            Validation &amp; Benchmarks
          </Link>
          <Link
            to="/contact"
            className="nav-link"
            aria-current={isContact ? "page" : undefined}
          >
            FAQ / Contact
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
            <span>{theme === "dark" ? "Light mode" : "Dark mode"}</span>
          </button>
          {!isSimulator && (
            <Link to="/app" className="btn btn--primary btn--sm">
              Launch Simulator
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
