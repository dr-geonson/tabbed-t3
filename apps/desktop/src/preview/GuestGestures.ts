// Pure gesture decisions for the preview guest preload, judged from DOM wheel
// events and reported to the host as discrete actions (thresholds mirror ServerBrowserSurface).
export const PINCH_ZOOM_STEP_PX = 48;
export const PINCH_GESTURE_GAP_MS = 200;
export const WHEEL_SWIPE_TRIGGER_PX = 140;
export const WHEEL_SWIPE_DOMINANCE = 3;
export const WHEEL_SWIPE_GESTURE_GAP_MS = 180;

export type GuestGestureAction =
  | { readonly type: "zoom"; readonly direction: "in" | "out" }
  | { readonly type: "history"; readonly delta: -1 | 1 };

export interface GuestWheelGestureState {
  pinchSum: number;
  pinchLastTime: number;
  swipeSumX: number;
  swipeSumY: number;
  swipeLastTime: number;
  swipeTriggered: boolean;
}

export interface GuestWheelGestureInput {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

export function createGuestWheelGestureState(): GuestWheelGestureState {
  return {
    pinchSum: 0,
    pinchLastTime: 0,
    swipeSumX: 0,
    swipeSumY: 0,
    swipeLastTime: 0,
    swipeTriggered: false,
  };
}

/**
 * Judges one wheel gesture. `consume` means the preload must swallow the event
 * (pinch always; a swipe only once it triggers, plus the rest of that gesture)
 * so the page does not also pinch-zoom or sideways-scroll.
 */
export function guestWheelGestureActions(
  state: GuestWheelGestureState,
  wheel: GuestWheelGestureInput,
  now: number,
): { readonly actions: GuestGestureAction[]; readonly consume: boolean } {
  if (wheel.ctrlKey || wheel.metaKey) {
    state.pinchSum =
      now - state.pinchLastTime <= PINCH_GESTURE_GAP_MS
        ? state.pinchSum + wheel.deltaY
        : wheel.deltaY;
    state.pinchLastTime = now;
    const direction = state.pinchSum < 0 ? "in" : "out";
    const steps = Math.floor(Math.abs(state.pinchSum) / PINCH_ZOOM_STEP_PX);
    state.pinchSum -= Math.sign(state.pinchSum) * steps * PINCH_ZOOM_STEP_PX;
    return {
      actions: Array.from({ length: steps }, () => ({ type: "zoom" as const, direction })),
      consume: true,
    };
  }
  if (wheel.shiftKey || wheel.altKey) return { actions: [], consume: false };
  if (now - state.swipeLastTime > WHEEL_SWIPE_GESTURE_GAP_MS) {
    state.swipeSumX = 0;
    state.swipeSumY = 0;
    state.swipeTriggered = false;
  }
  state.swipeSumX += wheel.deltaX;
  state.swipeSumY += wheel.deltaY;
  state.swipeLastTime = now;
  if (state.swipeTriggered) return { actions: [], consume: true };
  if (
    Math.abs(state.swipeSumX) >= WHEEL_SWIPE_TRIGGER_PX &&
    Math.abs(state.swipeSumX) > Math.abs(state.swipeSumY) * WHEEL_SWIPE_DOMINANCE
  ) {
    state.swipeTriggered = true;
    return {
      actions: [{ type: "history", delta: state.swipeSumX > 0 ? 1 : -1 }],
      consume: true,
    };
  }
  return { actions: [], consume: false };
}

/** The host treats every guest message as untrusted shape-checked input. */
export function decodeGuestGestureAction(raw: unknown): GuestGestureAction | null {
  if (typeof raw !== "object" || raw === null) return null;
  if (!("type" in raw)) return null;
  if (raw.type === "zoom") {
    return "direction" in raw && (raw.direction === "in" || raw.direction === "out")
      ? { type: "zoom", direction: raw.direction }
      : null;
  }
  if (raw.type === "history") {
    return "delta" in raw && (raw.delta === 1 || raw.delta === -1)
      ? { type: "history", delta: raw.delta }
      : null;
  }
  return null;
}
