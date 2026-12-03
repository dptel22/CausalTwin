import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { TopNav } from "./components/TopNav";
import { AboutEvalPage } from "./pages/AboutEvalPage";
import { ContactPage } from "./pages/ContactPage";
import { LandingPage } from "./pages/LandingPage";
import { TwinWorkspacePage } from "./pages/TwinWorkspacePage";

export function SiteLayout() {
  const { pathname } = useLocation();
  const isRoom = pathname === "/app";

  return (
    <div className={isRoom ? "app-shell app-shell--room" : "app-shell"}>
      <TopNav fullWidth={isRoom} />
      <Outlet />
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
