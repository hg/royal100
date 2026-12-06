import { flushSync } from "react-dom";

export function transitionView(type: "screen" | "zen", update: () => void) {
  if (
    !document.startViewTransition ||
    !CSS.supports("selector(:active-view-transition-type(screen))") ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    update();
    return;
  }

  // Capture the new view after React has committed the navigation or layout change.
  const transition = document.startViewTransition({
    types: [type],
    update: () => flushSync(update),
  });
  // A newer action can skip the animation without canceling the update.
  void transition.ready.catch(() => undefined);
  void transition.finished.catch((error) => console.error(error));
}
