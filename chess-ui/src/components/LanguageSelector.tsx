import { setLocale, useLocale, useMessages } from "../i18n";

export function LanguageSelector() {
  const locale = useLocale();
  const { language } = useMessages();

  return (
    <div className="language-selector" role="group" aria-label={language}>
      <button type="button" lang="en" aria-pressed={locale === "en"} onClick={() => setLocale("en")}>
        English
      </button>
      <button type="button" lang="ru" aria-pressed={locale === "ru"} onClick={() => setLocale("ru")}>
        Русский
      </button>
    </div>
  );
}
