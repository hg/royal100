import { forwardRef } from "react";
import type { ComponentPropsWithoutRef } from "react";
import { useMessages } from "../i18n";

interface Props extends ComponentPropsWithoutRef<"dialog"> {
  heading: string;
}

export const Dialog = forwardRef<HTMLDialogElement, Props>(
  ({ heading, className = "", children, ...props }, ref) => (
    <dialog ref={ref} className={`dialog ${className}`} aria-label={heading} {...props}>
      <h2>{heading}</h2>
      {children}
    </dialog>
  )
);

export function DialogClose() {
  const { close } = useMessages();
  return (
    <form method="dialog" className="actions dialog-actions">
      <button className="primary">{close}</button>
    </form>
  );
}
