import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import QuickMenuApp from "./QuickMenuApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QuickMenuApp />
  </StrictMode>
);
