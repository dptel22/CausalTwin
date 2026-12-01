import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AboutEvalPage } from "./pages/AboutEvalPage";
import { LandingPage } from "./pages/LandingPage";
import { TwinWorkspacePage } from "./pages/TwinWorkspacePage";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/app" element={<TwinWorkspacePage />} />
        <Route path="/about" element={<AboutEvalPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
export default App;
