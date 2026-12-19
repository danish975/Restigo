import type { Metadata } from "next";
import { Alata, Radio_Canada_Big, Source_Code_Pro } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/providers/theme-provider";

const alata = Alata({
  subsets: ["latin"],
  weight: ["400"],
  variable: "--font-alata",
  display: "swap",
});

const radioCanada = Radio_Canada_Big({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-radio-canada",
  display: "swap",
});

const sourceCode = Source_Code_Pro({
  subsets: ["latin"],
  weight: ["500"],
  variable: "--font-source-code",
  display: "swap",
});

export const metadata: Metadata = {
  title: "RESTIGO — AI-Powered Hourly Stays & Micro-Bookings",
  description: "Book hotels, workspaces, rest pods, and lounges by the hour. AI-optimized dynamic pricing for flexible micro-stays and short-duration accommodations.",
  keywords: ["hourly booking", "micro stay", "short stay hotel", "coworking", "nap pod", "transit hotel", "flexible accommodation"],
  openGraph: {
    title: "RESTIGO — Book Spaces by the Hour",
    description: "AI-powered platform for hourly hotels, workspaces, and rest spaces.",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${alata.variable} ${radioCanada.variable} ${sourceCode.variable} font-sans antialiased`}>
        <ThemeProvider
          attribute="class"
          defaultTheme="light"
          enableSystem={false}
          disableTransitionOnChange
        >
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
