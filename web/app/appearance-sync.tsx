"use client";

import { useEffect } from "react";

export function AppearanceSync() {
  useEffect(() => {
    function applyAppearance() {
      try {
        const mode = JSON.parse(localStorage.getItem("odds.appearance") ?? "null");
        if (mode === "Light" || mode === "Dark" || mode === "System") document.documentElement.dataset.theme = mode.toLowerCase();
      } catch {}
    }
    applyAppearance();
    window.addEventListener("storage", applyAppearance);
    return () => window.removeEventListener("storage", applyAppearance);
  }, []);
  return null;
}
