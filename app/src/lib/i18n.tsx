"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { setNumberLang, type UiLang } from "./format";
import { ES, ES_PATTERNS } from "./i18n-es";
import { PT, PT_PATTERNS } from "./i18n-pt";
import { TR, TR_PATTERNS } from "./i18n-tr";

/**
 * Tiny i18n layer. English text is the key: `t("Deals")` returns the entry of
 * the chosen language and falls back to the English text when a string has no
 * translation yet. `{name}` placeholders are filled from vars.
 */
export type Lang = UiLang;

export type Patterns = [RegExp, (m: RegExpMatchArray, tr: (s: string) => string) => string][];

const DICTS: Record<Exclude<Lang, "en">, { dict: Record<string, string>; patterns: Patterns }> = {
  es: { dict: ES, patterns: ES_PATTERNS },
  pt: { dict: PT, patterns: PT_PATTERNS },
  tr: { dict: TR, patterns: TR_PATTERNS },
};

/** Order of the language switch. */
export const LANGS: readonly Lang[] = ["en", "es", "pt", "tr"];
const LANG_NAMES: Record<Lang, string> = { en: "English", es: "Español", pt: "Português", tr: "Türkçe" };

const KEY = "trato.lang";
const listeners = new Set<() => void>();

function isLang(v: unknown): v is Lang {
  return typeof v === "string" && (LANGS as readonly string[]).includes(v);
}

function readLang(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (isLang(saved)) return saved;
  } catch {
    /* storage blocked */
  }
  const browser = navigator.language?.toLowerCase().slice(0, 2);
  return isLang(browser) ? browser : "en";
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => e.key === KEY && cb();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function setLang(lang: Lang) {
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* storage blocked */
  }
  listeners.forEach((l) => l());
}

export function useLang(): Lang {
  const lang = useSyncExternalStore(subscribe, readLang, () => "en" as Lang);
  setNumberLang(lang);
  return lang;
}

export type Vars = Record<string, string | number>;

function lookup(lang: Exclude<Lang, "en">, text: string): string {
  const { dict, patterns } = DICTS[lang];
  const hit = dict[text];
  if (hit !== undefined) return hit;
  for (const [re, fn] of patterns) {
    const m = text.match(re);
    if (m) return fn(m, (s) => lookup(lang, s));
  }
  return text;
}

export function translate(lang: Lang, text: string, vars?: Vars): string {
  let out = lang === "en" ? text : lookup(lang, text);
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
  return out;
}

export type T = (text: string, vars?: Vars) => string;

export function useT(): T {
  const lang = useLang();
  return useCallback((text: string, vars?: Vars) => translate(lang, text, vars), [lang]);
}

/** Translated text for server components: `<Tr>Deals</Tr>`. */
export function Tr({ children, vars }: { children: string; vars?: Vars }) {
  return <>{useT()(children, vars)}</>;
}

/** Keeps <html lang> in step with the chosen language. */
export function HtmlLang() {
  const lang = useLang();
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  return null;
}

export function LangSwitch() {
  const lang = useLang();
  return (
    <div className="flex rounded-full border border-line bg-card p-0.5 text-xs font-medium" role="group" aria-label="Language">
      {LANGS.map((l) => (
        <button
          key={l}
          type="button"
          onClick={() => setLang(l)}
          aria-pressed={lang === l}
          title={LANG_NAMES[l]}
          lang={l}
          className={`rounded-full px-2 py-0.5 uppercase transition-colors ${lang === l ? "bg-ink text-paper" : "text-muted hover:text-ink"}`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}
