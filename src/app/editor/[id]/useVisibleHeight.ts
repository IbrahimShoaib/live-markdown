import { useEffect } from "react";

/**
 * Keeps --visible-height at the height that the on-screen keyboard leaves free.
 *
 * Android makes the page smaller by itself (see `viewport` in layout.tsx).
 * iPhones cover the bottom of the page instead, and slide the page up, which
 * would push the header off the screen.
 */
export function useVisibleHeight() {
  useEffect(() => {
    const screen = window.visualViewport;
    if (!screen) return;
    const { style } = document.documentElement;

    const update = () => {
      // Zooming in with two fingers also changes the height. Leave that alone.
      if (screen.scale > 1.01) return;
      style.setProperty("--visible-height", `${screen.height}px`);
      window.scrollTo(0, 0);
    };
    update();
    screen.addEventListener("resize", update);
    screen.addEventListener("scroll", update);
    return () => {
      screen.removeEventListener("resize", update);
      screen.removeEventListener("scroll", update);
      style.removeProperty("--visible-height");
    };
  }, []);
}
