import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@arg/ui/styles.css";
import "@arg/workbench-ui/styles.css";
import "../style.css";
import "../styles/redesign.css";
import "./gallery.css";
import { GalleryApp } from "./GalleryApp";

createRoot(document.getElementById("gallery")!).render(
  <StrictMode>
    <GalleryApp />
  </StrictMode>,
);
