import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

// The oldest browsers the site is for. An iPhone 8 or X stays on iOS 16. This target changes the syntax only: a newer function needs a way
// around it in the code, and tests/older-browser.mjs runs the pages without such functions.
export default defineConfig({ plugins: [reactRouter()],
  build: { target: ["chrome111", "edge111", "firefox115", "safari16.4", "ios16.4"] } });
