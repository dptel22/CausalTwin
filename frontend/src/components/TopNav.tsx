import { Link, useLocation } from "react-router-dom";

export function TopNav() {
  const { pathname } = useLocation();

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
            Control room
          </Link>
          <Link
            to="/about"
            className="nav-link"
            aria-current={pathname === "/about" ? "page" : undefined}
          >
            Evaluation
          </Link>
        </nav>
      </div>
    </header>
  );
}
