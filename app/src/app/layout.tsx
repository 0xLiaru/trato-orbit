import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Header } from "@/components/header";
import { HtmlLang, Tr } from "@/lib/i18n";
import { WalletProvider } from "@/lib/wallet";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Trato · Cross-border trade deals on Stellar",
  description:
    "Invoice in your currency, settle in USDC. FX rate locked on-chain with Reflector, milestone escrow with Trustless Work.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <WalletProvider>
          <HtmlLang />
          <Header />
          <main className="flex-1">{children}</main>
          <footer className="border-t border-line">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-6 py-6 text-xs text-muted">
              <span>
                Trato · Stellar Hacks: Full Orbit · <Tr>Stellar testnet</Tr>
              </span>
              <a href="https://github.com/0xLiaru/trato-orbit" className="hover:text-ink" target="_blank" rel="noreferrer">
                github.com/0xLiaru/trato-orbit
              </a>
            </div>
          </footer>
        </WalletProvider>
      </body>
    </html>
  );
}
