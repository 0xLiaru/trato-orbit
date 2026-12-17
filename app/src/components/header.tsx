"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { shortAddress } from "@/lib/format";
import { LangSwitch, useT } from "@/lib/i18n";
import { useWallet } from "@/lib/wallet";
import { ConnectOptions, MenuItem } from "./connect";
import { Button } from "./ui";

export function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
      {/* The T's crossbar is two pieces: seller and buyer meeting in one deal. Same mark as app/icon.svg. */}
      <svg viewBox="0 0 512 512" className="h-7 w-7" aria-hidden>
        <rect width="512" height="512" rx="112" className="fill-ink" />
        <path d="M108 128H246V200H292V408H220V200H108Z" className="fill-paper" />
        <rect x="266" y="128" width="138" height="72" className="fill-accent" />
      </svg>
      Trato
    </Link>
  );
}

const NAV = [
  { href: "/deals/new", label: "New deal" },
  { href: "/deals", label: "Deals" },
];

export function Header() {
  const t = useT();
  // relative z-30: backdrop-blur makes the header its own stacking context; without a z-index the
  // landing page's deal card painted over the open wallet menu.
  return (
    <header className="relative z-30 border-b border-line bg-paper/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-8 px-6">
        <Logo />
        <Suspense fallback={<NavLinks pathname={null} />}>
          <ActiveNav />
        </Suspense>
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden rounded-full border border-warn/30 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn sm:inline">
            {t("Testnet")}
          </span>
          <LangSwitch />
          <WalletButton />
        </div>
      </div>
    </header>
  );
}

/** The current path is runtime data, so it is read inside a Suspense boundary. */
function ActiveNav() {
  return <NavLinks pathname={usePathname()} />;
}

function NavLinks({ pathname }: { pathname: string | null }) {
  const t = useT();
  return (
    <nav className="flex items-center gap-1 text-sm">
      {NAV.map((n) => {
        const active = pathname === n.href;
        return (
          <Link
            key={n.href}
            href={n.href}
            className={`rounded-md px-3 py-1.5 transition-colors ${active ? "bg-ink/5 font-medium" : "text-muted hover:text-ink"}`}
          >
            {t(n.label)}
          </Link>
        );
      })}
    </nav>
  );
}

function WalletButton() {
  const w = useWallet();
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  return (
    <div className="relative" ref={ref}>
      {w.address ? (
        <Button variant="secondary" onClick={() => setOpen((o) => !o)}>
          <span className="h-2 w-2 rounded-full bg-ok" />
          {w.label ? `${t(w.label)} · ` : ""}
          <span className="font-mono">{shortAddress(w.address)}</span>
        </Button>
      ) : (
        <Button onClick={() => setOpen((o) => !o)} busy={w.connecting}>
          {t("Connect wallet")}
        </Button>
      )}

      {open && (
        <div className="absolute right-0 z-20 mt-2 w-72 rounded-xl border border-line bg-card p-2 shadow-lg">
          {w.address ? (
            <>
              <p className="px-3 py-2 text-xs text-muted">
                {w.kind === "passkey"
                  ? t("Signed in with a passkey")
                  : w.kind === "dev"
                    ? t("Demo role: {role}", { role: w.label ? t(w.label) : t("test account") })
                    : t("Connected with {wallet}", { wallet: w.walletName ?? t("a Stellar wallet") })}
              </p>
              <p className="break-all px-3 pb-3 font-mono text-xs">{w.address}</p>
              <MenuItem
                onClick={() => {
                  w.disconnect();
                  setOpen(false);
                }}
              >
                {t("Disconnect")}
              </MenuItem>
            </>
          ) : (
            <ConnectOptions onDone={() => setOpen(false)} />
          )}
        </div>
      )}
      {w.error && !open && (
        <div className="absolute right-0 z-20 mt-2 w-72 rounded-lg bg-bad-soft px-3 py-2 text-xs text-bad">{t(w.error)}</div>
      )}
    </div>
  );
}
