"use client";

import { useEffect, useState } from "react";
import { loadTimeline, type EventTone, type TimelineEvent } from "@/lib/timeline";
import { useLang, useT } from "@/lib/i18n";
import { DATE_LOCALE } from "@/lib/format";
import type { Deal } from "@/lib/trato";
import { Card, Skeleton, TxLink } from "./ui";

const SOURCE_BADGE = { trato: "Trato", escrow: "Escrow", cctp: "Circle CCTP", deposit: "Deposit address" } as const;

const DOT: Record<EventTone, string> = {
  neutral: "bg-ink/30",
  accent: "bg-accent",
  ok: "bg-ok",
  bad: "bg-bad",
};

/** On-chain history of a deal: Trato contract events and Trustless Work escrow events, in order. */
export function Timeline({ deal, version }: { deal: Deal; version: number }) {
  const key = `${deal.id}:${deal.escrow ?? ""}:${version}`;
  const [state, setState] = useState<{ key?: string; events?: TimelineEvent[]; error?: string }>({});

  useEffect(() => {
    let alive = true;
    loadTimeline(deal)
      .then((events) => alive && setState({ key, events }))
      .catch((e) => alive && setState({ key, error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
    // `key` captures every input that changes the history.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const current = state.key === key ? state : {};
  const t = useT();
  const lang = useLang();

  return (
    <Card>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-semibold">{t("Activity")}</h2>
      </div>
      <p className="mt-1 text-xs text-muted">{t("Read from Stellar events. Every entry links to its transaction.")}</p>

      {current.error ? (
        <p className="mt-4 text-sm text-muted">{t("Could not load the history right now.")}</p>
      ) : !current.events ? (
        <div className="mt-5 space-y-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : (
        <ol className="relative mt-5 space-y-5 before:absolute before:top-2 before:bottom-2 before:left-[5px] before:w-px before:bg-line">
          {current.events.map((e) => (
            <li key={e.id} className="relative pl-6">
              <span className={`absolute top-1.5 left-0 h-[11px] w-[11px] rounded-full ring-4 ring-card ${DOT[e.tone]}`} />
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p className="text-sm font-medium">
                  {t(e.title)}
                  {e.subject && ` · ${t(e.subject)}`}
                  <span className="ml-2 rounded bg-ink/5 px-1.5 py-0.5 align-middle text-[10px] font-normal text-muted">
                    {t(SOURCE_BADGE[e.source])}
                  </span>
                </p>
                <time className="num text-xs text-muted" dateTime={e.at.toISOString()}>
                  {e.at.toLocaleString(DATE_LOCALE[lang], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                </time>
              </div>
              {(e.detail || e.tx) && (
                <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted">
                  {e.detail && <span className="num">{t(e.detail)}</span>}
                  <TxLink hash={e.tx} />
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
