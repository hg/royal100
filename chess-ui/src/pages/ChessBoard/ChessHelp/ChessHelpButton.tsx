import { Dialog, DialogClose } from "../../../components/Dialog";
import { hotkeys, useHotkey } from "../../../utils/hotkeys";
import { AiOutlineQuestionCircle } from "react-icons/ai";
import { useCallback, useRef } from "react";
import { ChessHelp } from "./index";

export function ChessHelpButton() {
  const dialog = useRef<HTMLDialogElement>(null);
  const open = useCallback(() => dialog.current?.showModal(), []);

  useHotkey(hotkeys.help, open);

  return (
    <>
      <button
        type="button"
        className="icon-button"
        title={`Справка (${hotkeys.help})`}
        aria-label="Справка"
        onClick={open}
      >
        <AiOutlineQuestionCircle aria-hidden="true" />
      </button>
      <Dialog ref={dialog} heading="Справка" className="dialog-wide">
        <ChessHelp />
        <DialogClose />
      </Dialog>
    </>
  );
}
