import { Link, useLocation } from "react-router-dom";
import { useTheme } from "../hooks/useTheme";

export function TopNav() {
  const { pathname } = useLocation();
  const { theme, toggleTheme } = useTheme();

  return (
    <header className="topbar">
      <div className="topbar__inner">
        <Link to="/" className="topbar__brand">
          CausalTwin
        </Link>

        <nav className="topbar__nav" aria-label="Primary navigation">
          <Link
            to="/"
            className="nav-link"
            aria-current={pathname === "/" ? "page" : undefined}
          >
            Overview
          </Link>
          <Link
            to="/app"
            className="nav-link"
            aria-current={pathname === "/app" ? "page" : undefined}
          >
            Control Room
          </Link>
          <Link
            to="/about"
            className="nav-link"
            aria-current={pathname === "/about" ? "page" : undefined}
          >
            Evaluations &amp; Guide
          </Link>
        </nav>

        <div className="topbar__actions">
          <button
            type="button"
            className="btn btn--sm"
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            onClick={toggleTheme}
          >
            {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
          <Link to="/app" className="btn btn--primary btn--sm">
            Open Control Room
          </Link>
        </div>
      </div>
    </header>
  );
}
