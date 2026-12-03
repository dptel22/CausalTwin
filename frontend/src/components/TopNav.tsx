import { Link, useLocation } from "react-router-dom";

export function TopNav() {
  const { pathname } = useLocation();
  const isValidation = pathname === "/validation" || pathname === "/about";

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
            Simulator
          </Link>
          <Link
            to="/validation"
            className="nav-link"
            aria-current={isValidation ? "page" : undefined}
          >
            Validation &amp; FAQ
          </Link>
          <Link
            to="/contact"
            className="nav-link"
            aria-current={pathname === "/contact" ? "page" : undefined}
          >
            Contact
          </Link>
        </nav>

        <div className="topbar__actions">
          <Link to="/app" className="btn btn--primary btn--sm">
            Launch Simulator
          </Link>
        </div>
      </div>
    </header>
  );
}
