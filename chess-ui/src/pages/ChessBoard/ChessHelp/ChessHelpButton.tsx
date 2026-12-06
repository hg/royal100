import { Dialog, DialogClose } from "../../../components/Dialog";
import { hotkeys, useHotkey } from "../../../utils/hotkeys";
import { AiOutlineQuestionCircle } from "react-icons/ai";
import { useCallback, useRef } from "react";
import { ChessHelp } from "./index";
import { useMessages } from "../../../i18n";

export function ChessHelpButton() {
  const { help } = useMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const open = useCallback(() => dialog.current?.showModal(), []);

  useHotkey(hotkeys.help, open);

  return (
    <>
      <button
        type="button"
        className="icon-button"
        title={`${help.title} (${hotkeys.help})`}
        aria-label={help.title}
        onClick={open}
      >
        <AiOutlineQuestionCircle aria-hidden="true" />
      </button>
      <Dialog ref={dialog} heading={help.title} className="dialog-wide">
        <ChessHelp />
        <DialogClose />
      </Dialog>
    </>
  );
}
