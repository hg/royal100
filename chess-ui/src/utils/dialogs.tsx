import type { ReactNode, SyntheticEvent } from "react";
import { createRoot } from "react-dom/client";
import { Dialog } from "../components/Dialog";
import { getMessages } from "../i18n";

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

  return new Promise((resolve, reject) => {
    const root = createRoot(host, { onUncaughtError: fail });
    let dialog: HTMLDialogElement | null = null;
    let settled = false;

    function cleanup() {
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      if (dialog?.open) {
        dialog.close();
      }
      // An abort can come from another root's effect cleanup.
      queueMicrotask(() => {
        root.unmount();
        host.remove();
      });
    }

    function fail(error: unknown) {
      if (settled) return;
      cleanup();
      reject(error);
    }

    function onClose(event: SyntheticEvent<HTMLDialogElement>) {
      if (settled) return;
      const result = actions.find(({ value }) => value === event.currentTarget.returnValue)?.value;
      cleanup();
      resolve(result);
    }

    function onAbort() {
      fail(signal?.reason);
    }

    function openDialog(element: HTMLDialogElement | null) {
      if (!element || settled) return;
      dialog = element;
      try {
        element.showModal();
      } catch (error) {
        fail(error);
      }
    }

    signal?.addEventListener("abort", onAbort, { once: true });
    document.body.append(host);
    root.render(
      <Dialog
        ref={openDialog}
        heading={title}
        onClose={onClose}
        onCancel={cancelable ? undefined : (event) => event.preventDefault()}
      >
        {content}
        <form method="dialog" className={`actions dialog-actions ${actionClass}`}>
          {actions.map(({ value, label, primary }) => (
            <button key={value} value={value} className={primary ? "primary" : undefined}>
              {label}
            </button>
          ))}
        </form>
      </Dialog>
    );
  });
}

export async function confirmDialog(title: string, content?: ReactNode, signal?: AbortSignal) {
  const { cancel, confirm } = getMessages();
  const result = await showDialog({
    title,
    content,
    signal,
    actions: [
      { value: "cancel", label: cancel },
      { value: "confirm", label: confirm, primary: true },
    ],
  });
  return result === "confirm";
}
