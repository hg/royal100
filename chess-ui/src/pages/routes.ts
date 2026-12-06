import { navigate } from "wouter/use-hash-location";
import { transitionView } from "../utils/viewTransition";

export const routes = {
  home: "/",
  chess: "/chess",
};

interface NavigationOptions {
  replace?: boolean;
  prepare?: () => void;
}

export function navigateTo(path: string, { replace, prepare }: NavigationOptions = {}) {
  const from = location.hash;
  transitionView("screen", () => {
    // Ignore a queued click if the user has already left this screen.
    if (location.hash !== from) return;
    prepare?.();
    navigate(path, { replace });
  });
}
