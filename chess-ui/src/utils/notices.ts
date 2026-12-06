import { getMessages, subscribeLocale } from "../i18n";
import type { Messages } from "../i18n/en";

type NoticeText = (messages: Messages) => string;

interface Options {
  kind?: "info" | "success" | "error";
  description?: NoticeText;
  duration?: number;
}

export function notify(
  title: NoticeText,
  { kind = "info", description, duration = 5000 }: Options = {}
) {
  const notice = document.createElement("div");
  notice.className = `notice ${kind}`;

  const heading = document.createElement("strong");
  notice.append(heading);

  const text = description && document.createElement("p");
  if (text) notice.append(text);

  const close = document.createElement("button");
  close.type = "button";
  close.className = "notice-close";
  close.textContent = "×";
  notice.append(close);

  function localize() {
    const messages = getMessages();
    heading.textContent = title(messages);
    if (text && description) text.textContent = description(messages);
    close.setAttribute("aria-label", messages.closeNotice);
  }

  localize();
  const unsubscribe = subscribeLocale(localize);
  let timer: ReturnType<typeof setTimeout>;
  function dismiss() {
    clearTimeout(timer);
    unsubscribe();
    notice.remove();
  }
  function resume() {
    clearTimeout(timer);
    timer = setTimeout(dismiss, duration);
  }

  close.addEventListener("click", dismiss);
  notice.addEventListener("mouseenter", () => clearTimeout(timer));
  notice.addEventListener("mouseleave", () => {
    if (!notice.contains(document.activeElement)) resume();
  });
  notice.addEventListener("focusin", () => clearTimeout(timer));
  notice.addEventListener("focusout", () => {
    if (!notice.matches(":hover")) resume();
  });
  document.getElementById("notices")!.append(notice);
  resume();
}
