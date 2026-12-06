import { useSyncExternalStore } from "react";
import { localStore } from "../utils/store.ts";
import { en } from "./en.ts";
import { ru } from "./ru.ts";

const messages = { en, ru };
export type Locale = keyof typeof messages;

const storageKey = "ui/locale";

function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "ru";
}

function initialLocale(): Locale {
  try {
    const stored = localStore.get<Locale>(storageKey);
    if (isLocale(stored)) return stored;
  } catch {
    // The browser may block access to local storage.
  }

  const preferences = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const language of preferences) {
    const primary = language.toLowerCase().split("-")[0];
    if (isLocale(primary)) return primary;
  }
  return "en";
}

let locale = initialLocale();
const listeners = new Set<() => void>();

export function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setLocale(value: Locale) {
  try {
    localStore.set(storageKey, value);
  } catch {
    // The selected language still applies for this visit.
  }

  locale = value;
  listeners.forEach((listener) => listener());
}

export function useLocale() {
  return useSyncExternalStore(subscribeLocale, () => locale);
}

export function useMessages() {
  return messages[useLocale()];
}

export function getMessages() {
  return messages[locale];
}
