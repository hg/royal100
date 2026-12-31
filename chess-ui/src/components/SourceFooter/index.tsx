import { useMessages } from "../../i18n";
import css from "./index.module.css";

export function SourceFooter() {
  const { sourceCode } = useMessages();
  const build = import.meta.env.VITE_BUILD_INFO;
  return (
    <footer className={css.footer}>
      <a href="https://github.com/hg/royal100">
        {sourceCode} {build && ` · ${build}`}
      </a>
    </footer>
  );
}
