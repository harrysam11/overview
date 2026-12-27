import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { VitePWA } from "vite-plugin-pwa";

const getLocalSecurityHeaders = (isDev: boolean) => ({
  "Content-Security-Policy": isDev
    ? "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss: http: https:; worker-src 'self' blob:; object-src 'none'; base-uri 'self';"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: http://127.0.0.1:11434 http://localhost:11434 ws: wss: https://tptwhamashnikffubjpd.supabase.co wss://tptwhamashnikffubjpd.supabase.co https://oauth2.googleapis.com https://www.googleapis.com https://graph.microsoft.com https://api.dropboxapi.com https://content.dropboxapi.com; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
});

export default defineConfig(({ mode }) => {
  const isDev = mode === "development";
  return {
    server: {
      host: "127.0.0.1",
      port: 8080,
      strictPort: true,
      headers: getLocalSecurityHeaders(isDev),
    },
    preview: {
      host: "127.0.0.1",
      port: 4173,
      strictPort: true,
      headers: getLocalSecurityHeaders(false),
    },
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      devOptions: {
        enabled: false,
      },
      workbox: {
        navigateFallbackDenylist: [/^\/~oauth/],
        globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
      },
      manifest: {
        name: "HabitFlow - Daily Habit Tracker",
        short_name: "HabitFlow",
        description: "Track your daily habits, journal your progress, and build streaks.",
        theme_color: "#0a0a0a",
        background_color: "#0a0a0a",
        display: "standalone",
        orientation: "portrait-primary",
        scope: "/",
        start_url: "/",
        icons: [
          {
            src: "/pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
    }),
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}; });
