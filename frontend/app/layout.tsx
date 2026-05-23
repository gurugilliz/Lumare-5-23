import type { Metadata } from "next";
import { Inter, Space_Grotesk, Space_Mono } from "next/font/google";
import { Sidebar } from "@/components/layout/Sidebar";
import { MobileNav } from "@/components/layout/MobileNav";
import { TopBar } from "@/components/layout/TopBar";
import { AnalyzePanel } from "@/components/AnalyzePanel";
import { ToastContainer } from "@/components/Toast";
import { KeyboardShortcuts } from "@/components/KeyboardShortcuts";
import { ApiHealthBanner } from "@/components/ApiHealthBanner";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-space-grotesk",
  display: "swap",
});

const spaceMono = Space_Mono({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-space-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Lumare | Capital Intelligence Platform",
  description:
    "Institutional-grade portfolio intelligence, analysis, and execution.",
  icons: {
    icon: "/favicon.ico",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${spaceGrotesk.variable} ${spaceMono.variable}`}
    >
      <head>
        {/* Pre-hydration theme restorer — runs before React mounts so the
            user-selected theme is applied on first paint (no flash). Mirrors
            the logic in hooks/useTheme.ts. Keep it tiny + defensive. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem('lumare:theme');if(t==='light')document.documentElement.setAttribute('data-theme','light');}catch(e){}})();`,
          }}
        />
      </head>
      <body className="bg-bg-primary text-text-primary font-body antialiased">
        {/* Desktop layout: sidebar + main */}
        <div className="flex min-h-screen">
          <Sidebar />
          <div className="flex-1 min-w-0 flex flex-col">
            <TopBar />
            <main className="flex-1 min-w-0 pb-20 lg:pb-0 overflow-y-auto">
              <ErrorBoundary label="the page">
                {children}
              </ErrorBoundary>
            </main>
          </div>
        </div>

        {/* Universal Analyze Panel */}
        <AnalyzePanel />

        {/* Global toast notifications (Stage Order fills, scans, config saves) */}
        <ToastContainer />

        {/* Global keyboard shortcuts (/ focus, g+key navigate, Esc close modal) */}
        <KeyboardShortcuts />

        {/* API health banner — only renders when backend is down */}
        <ApiHealthBanner />

        {/* Mobile bottom nav */}
        <MobileNav />
      </body>
    </html>
  );
}
