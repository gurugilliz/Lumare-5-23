import type { Metadata } from "next";

const TITLE = "Lumare Flow — Free Options Flow & Float Intelligence";
const DESCRIPTION =
  "Free, real-time options flow signals, float/squeeze analysis, congressional trades, and insider Form 4 filings. Educational tool, not financial advice.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/flow" },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/flow",
    images: [{ url: "/api/og/flow", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: ["/api/og/flow"],
  },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "Lumare Flow",
  url: "https://app.lumare.io/flow",
  applicationCategory: "FinanceApplication",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  description: DESCRIPTION,
};

export default function FlowLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      {children}
    </>
  );
}
