import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import SettingsApp from "./SettingsApp";
import ChatHistoryApp from "./ChatHistoryApp";

const windowType = new URLSearchParams(window.location.search).get("window");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {windowType === "settings" ? (
      <SettingsApp />
    ) : windowType === "chat-history" ? (
      <ChatHistoryApp />
    ) : (
      <App />
    )}
  </StrictMode>
);