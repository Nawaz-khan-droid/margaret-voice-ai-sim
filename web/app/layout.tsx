import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Margaret - Aged-Care Communication Practice",
  description:
    "Live voice practice for respectful, unhurried communication with Margaret, an aged-care resident.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
