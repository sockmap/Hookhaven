import "@fontsource/bungee";
import "@fontsource-variable/gabarito";
import "@fontsource-variable/martian-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./style.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
