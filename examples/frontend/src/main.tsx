import React from "react";
import { createRoot } from "react-dom/client";
import { ReferenceApp } from "./App.js";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element in index.html");

createRoot(container).render(
  <React.StrictMode>
    <ReferenceApp />
  </React.StrictMode>
);
