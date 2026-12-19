import { describe, expect, it } from "vite-plus/test";

import {
  createGuestWheelGestureState,
  decodeGuestGestureAction,
  guestWheelGestureActions,
  type GuestWheelGestureInput,
} from "./GuestGestures.ts";

const wheel = (overrides: Partial<GuestWheelGestureInput>): GuestWheelGestureInput => ({
  deltaX: 0,
  deltaY: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...overrides,
});

describe("guest wheel gestures", () => {
  it("turns ctrl+wheel pinch into zoom steps and consumes every pinch event", () => {
    const state = createGuestWheelGestureState();
    expect(guestWheelGestureActions(state, wheel({ ctrlKey: true, deltaY: -60 }), 0)).toEqual({
      actions: [{ type: "zoom", direction: "in" }],
      consume: true,
    });
    expect(guestWheelGestureActions(state, wheel({ ctrlKey: true, deltaY: -10 }), 10)).toEqual({
      actions: [],
      consume: true,
    });
    expect(guestWheelGestureActions(state, wheel({ metaKey: true, deltaY: 130 }), 20)).toEqual({
      actions: [
        { type: "zoom", direction: "out" },
        { type: "zoom", direction: "out" },
      ],
      consume: true,
    });
  });

  it("navigates once for a strong horizontal swipe and consumes the rest of the gesture", () => {
    const state = createGuestWheelGestureState();
    expect(guestWheelGestureActions(state, wheel({ deltaX: 60 }), 0).consume).toBe(false);
    expect(guestWheelGestureActions(state, wheel({ deltaX: 60 }), 10).consume).toBe(false);
    expect(guestWheelGestureActions(state, wheel({ deltaX: 60 }), 20)).toEqual({
      actions: [{ type: "history", delta: 1 }],
      consume: true,
    });
    expect(guestWheelGestureActions(state, wheel({ deltaX: 60 }), 30)).toEqual({
      actions: [],
      consume: true,
    });
    // A later gesture can navigate again.
    expect(guestWheelGestureActions(state, wheel({ deltaX: -60 }), 500).consume).toBe(false);
    guestWheelGestureActions(state, wheel({ deltaX: -60 }), 510);
    expect(guestWheelGestureActions(state, wheel({ deltaX: -60 }), 520)).toEqual({
      actions: [{ type: "history", delta: -1 }],
      consume: true,
    });
  });

  it("leaves vertical scrolling and shifted wheel alone", () => {
    const state = createGuestWheelGestureState();
    for (let index = 0; index < 3; index += 1) {
      expect(
        guestWheelGestureActions(state, wheel({ deltaX: 10, deltaY: 80 }), index * 10).consume,
      ).toBe(false);
    }
    expect(guestWheelGestureActions(state, wheel({ deltaX: 200, shiftKey: true }), 100)).toEqual({
      actions: [],
      consume: false,
    });
  });

  it("decodes only well-formed gesture actions from the guest", () => {
    expect(decodeGuestGestureAction({ type: "zoom", direction: "in" })).toEqual({
      type: "zoom",
      direction: "in",
    });
    expect(decodeGuestGestureAction({ type: "history", delta: -1 })).toEqual({
      type: "history",
      delta: -1,
    });
    expect(decodeGuestGestureAction({ type: "zoom", direction: "sideways" })).toBeNull();
    expect(decodeGuestGestureAction({ type: "history", delta: 2 })).toBeNull();
    expect(decodeGuestGestureAction({ type: "navigate", delta: 1 })).toBeNull();
    expect(decodeGuestGestureAction(null)).toBeNull();
    expect(decodeGuestGestureAction("zoom")).toBeNull();
  });
});
