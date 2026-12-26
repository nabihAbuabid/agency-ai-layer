import type { ScreenData, ScreenId, Step } from "./screens";

export type Reading<S extends ScreenId> =
  | { at: "expected"; data: ScreenData<S> }
  | { at: "login" }
  | { at: "other" };

/** מי שמזיז את העכבר וקורא את המסך. במערכת זה Claude, ובבדיקות מול הדמה זה סקריפט. */
export interface ScreenAgent {
  act(step: Step, signal: AbortSignal): Promise<void>;
  read<S extends ScreenId>(screen: S, signal: AbortSignal): Promise<Reading<S>>;
}
