import { createRef } from "react";
import type { ReactNode } from "react";
import ReactDOM from "react-dom";
import { Dialog } from "../components/Dialog";

interface Action<Value extends string> {
  value: Value;
  label: ReactNode;
  primary?: boolean;
}

interface Options<Value extends string> {
  title: string;
  content?: ReactNode;
  actions: readonly Action<Value>[];
  actionClass?: string;
  cancelable?: boolean;
  signal?: AbortSignal;
}

export async function showDialog<Value extends string>({
  title,
  content,
  actions,
  actionClass = "",
  cancelable = true,
  signal,
}: Options<Value>): Promise<Value | undefined> {
  signal?.throwIfAborted();
  const host = document.createElement("div");
  const ref = createRef<HTMLDialogElement>();
  ReactDOM.render(
    <Dialog ref={ref} heading={title}>
      {content}
      <form method="dialog" className={`actions dialog-actions ${actionClass}`}>
        {actions.map(({ value, label, primary }) => (
          <button key={value} value={value} className={primary ? "primary" : undefined}>
            {label}
          </button>
        ))}
      </form>
    </Dialog>,
    host
  );
  const dialog = ref.current!;

  return new Promise((resolve, reject) => {
    function cleanup() {
      signal?.removeEventListener("abort", onAbort);
      dialog.removeEventListener("close", onClose);
      if (dialog.open) {
        dialog.close();
      }
      ReactDOM.unmountComponentAtNode(host);
      host.remove();
    }

    function onClose() {
      const result = actions.find(({ value }) => value === dialog.returnValue)?.value;
      cleanup();
      resolve(result);
    }

    function onAbort() {
      cleanup();
      reject(signal?.reason);
    }

    if (!cancelable) {
      dialog.addEventListener("cancel", (event) => event.preventDefault());
    }
    dialog.addEventListener("close", onClose, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
    document.body.append(host);
    try {
      dialog.showModal();
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

export async function confirmDialog(title: string, content?: ReactNode, signal?: AbortSignal) {
  const result = await showDialog({
    title,
    content,
    signal,
    actions: [
      { value: "cancel", label: "Отмена" },
      { value: "confirm", label: "Подтвердить", primary: true },
    ],
  });
  return result === "confirm";
}
