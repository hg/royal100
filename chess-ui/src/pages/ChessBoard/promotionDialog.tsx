import React, { Fragment } from "react";
import { Modal } from "antd";
import type { ButtonProps } from "antd/lib/button";
import { sound, Track } from "./audio";
import type { Color, Letter } from "chessgroundx/types";
import { Promotion } from "./Promotion";

const propsHide: ButtonProps = {
  style: { display: "none" },
};

export function confirmPrincessPromotion(signal: AbortSignal): Promise<boolean> {
  sound.play(Track.Confirm);

  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    function abort() {
      modal.destroy();
      reject(signal.reason);
    }
    function done(value: boolean) {
      signal.removeEventListener("abort", abort);
      resolve(value);
    }
    const modal = Modal.confirm({
      title: "Превращение принцессы в королеву",
      content: (
        <Fragment>
          <p>Ваша королева была взята.</p>
          <p>Желаете превратить принцессу в королеву?</p>
        </Fragment>
      ),
      onOk: () => done(true),
      onCancel: () => done(false),
    });
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function choosePromotion(
  side: Color,
  promotions: string[],
  signal: AbortSignal
): Promise<Letter> {
  sound.play(Track.Confirm);

  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    function abort() {
      modal.destroy();
      reject(signal.reason);
    }
    function done(promotion: Letter) {
      signal.removeEventListener("abort", abort);
      modal.destroy();
      resolve(promotion);
    }

    const modal = Modal.confirm({
      title: "Выберите фигуру",
      centered: true,
      closable: false,
      okCancel: false,
      cancelButtonProps: propsHide,
      okButtonProps: propsHide,
      content: (
        <div className="board-wrap royal" style={{ textAlign: "center" }}>
          <Promotion
            promotions={promotions}
            color={side}
            name="q"
            onClick={done}
          />
          <Promotion
            promotions={promotions}
            color={side}
            name="r"
            onClick={done}
          />
          <Promotion
            promotions={promotions}
            color={side}
            name="b"
            onClick={done}
          />
          <Promotion
            promotions={promotions}
            color={side}
            name="n"
            onClick={done}
          />
        </div>
      ),
    });
    signal.addEventListener("abort", abort, { once: true });
  });
}
