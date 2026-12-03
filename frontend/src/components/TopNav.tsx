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
          CausalTwin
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
            className="btn btn--sm"
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            onClick={toggleTheme}
            data-testid="topbar-theme-toggle"
          >
            {theme === "dark" ? "Light mode" : "Dark mode"}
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
