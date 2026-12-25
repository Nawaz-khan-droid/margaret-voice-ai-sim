import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Margaret - Aged-Care Communication Practice",
  description:
    "Live voice practice for respectful, unhurried communication with Margaret, an aged-care resident.",
};

// Apply persisted or system theme before first paint to prevent a light/dark flash.
const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("margaret-theme");if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme="light";}})();`;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
