import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary"; // 🆕 إصلاح رقم 6

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);

// 📱 PWA: تسجيل Service Worker (برودكشن فقط) — يخلي التطبيق يتفتح أوفلاين ويتثبت على الشاشة
// مفيش أي auto-reload: التحديث بيوصل طبيعي أول ما التبويب يتقفل ويتفتح، والبيانات دايمًا لايف (مفيش كاش لـ /api)
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* مفيش داعي لأي صوت — لو التسجيل فشل التطبيق شغال عادي أونلاين */
    });
  });
}
