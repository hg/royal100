interface Options {
  kind?: "info" | "success" | "error";
  description?: string;
  duration?: number;
}

export function notify(
  title: string,
  { kind = "info", description, duration = 5000 }: Options = {}
) {
  const notice = document.createElement("div");
  notice.className = `notice ${kind}`;

  const heading = document.createElement("strong");
  heading.textContent = title;
  notice.append(heading);

  if (description) {
    const text = document.createElement("p");
    text.textContent = description;
    notice.append(text);
  }

  const close = document.createElement("button");
  close.type = "button";
  close.className = "notice-close";
  close.textContent = "×";
  close.setAttribute("aria-label", "Закрыть уведомление");
  notice.append(close);

  let timer: ReturnType<typeof setTimeout>;
  function dismiss() {
    clearTimeout(timer);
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
