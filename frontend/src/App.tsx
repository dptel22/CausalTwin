import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AboutEvalPage } from "./pages/AboutEvalPage";
import { ContactPage } from "./pages/ContactPage";
import { LandingPage } from "./pages/LandingPage";
import { TwinWorkspacePage } from "./pages/TwinWorkspacePage";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/app" element={<TwinWorkspacePage />} />
        <Route path="/validation" element={<AboutEvalPage />} />
        <Route path="/about" element={<Navigate to="/validation" replace />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
export default App;
