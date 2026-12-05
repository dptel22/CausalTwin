import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { TopNav } from "./components/TopNav";
import { LandingPage } from "./pages/LandingPage";

const TwinWorkspacePage = lazy(() =>
  import("./pages/TwinWorkspacePage").then((m) => ({ default: m.TwinWorkspacePage }))
);
const AboutEvalPage = lazy(() =>
  import("./pages/AboutEvalPage").then((m) => ({ default: m.AboutEvalPage }))
);
const ContactPage = lazy(() =>
  import("./pages/ContactPage").then((m) => ({ default: m.ContactPage }))
);

function RouteLoadingFallback() {
  return (
    <div
      className="route-loading"
      role="status"
      aria-live="polite"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        minHeight: "60vh",
        color: "var(--color-ink-muted)",
        fontSize: "0.9rem",
      }}
    >
      Loading workspace…
    </div>
  );
}

export function SiteLayout() {
  const { pathname } = useLocation();
  const isRoom = pathname === "/app";

  return (
    <div className={isRoom ? "app-shell app-shell--room" : "app-shell"}>
      <TopNav fullWidth={isRoom} />
      <Suspense fallback={<RouteLoadingFallback />}>
        <Outlet />
      </Suspense>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<SiteLayout />}>
          <Route path="/" element={<LandingPage />} />
          <Route path="/app" element={<TwinWorkspacePage />} />
          <Route path="/validation" element={<AboutEvalPage />} />
          <Route path="/about" element={<Navigate to="/validation" replace />} />
          <Route path="/contact" element={<ContactPage />} />
          <Route path="/faq" element={<Navigate to="/contact#faq" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

export default App;
