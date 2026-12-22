import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0 };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createBufferSource() {
    return {
      buffer: null,
      connect() {},
      start() {
        audio.started += 1;
      },
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio();
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("plays one sound for threads that complete together", async () => {
    const { playNotificationSound } = await loadUnlocked();

    await Promise.all(
      Array.from({ length: 4 }, () => playNotificationSound("completion", () => true)),
    );

    expect(audio.started).toBe(1);
  });

  it("still plays an input alert over a completion sound", async () => {
    const { playNotificationSound } = await loadUnlocked();
    await playNotificationSound("completion", () => true);

    await playNotificationSound("input", () => true);

    expect(audio.started).toBe(2);
  });

  it("leaves the slot free when a sound is turned off before it plays", async () => {
    const { playNotificationSound } = await loadUnlocked();
    await playNotificationSound("completion", () => false);

    await playNotificationSound("completion", () => true);

    expect(audio.started).toBe(1);
  });
});

describe("waitingNotificationMode", () => {
  let waitingNotificationMode: (typeof import("./threadNotifications"))["waitingNotificationMode"];
  beforeEach(async () => {
    ({ waitingNotificationMode } = await import("./threadNotifications"));
  });

  it.each([
    ["off", false, false, "off"],
    ["off", true, false, "notifications"],
    ["off", false, true, "notifications"],
    ["notifications", false, false, "notifications"],
    ["notifications", true, true, "notifications"],
    ["sound", false, false, "notifications-and-sound"],
    ["sound", true, false, "notifications-and-sound"],
    ["notifications-and-sound", false, false, "notifications-and-sound"],
  ] as const)(
    "derives an unset mode from %s with the waiting notice %s and in-app notices %s",
    (notificationMode, notifyWhenThreadWaits, inAppNotificationsEnabled, expected) => {
      expect(
        waitingNotificationMode({
          notificationMode,
          notifyWhenThreadWaits,
          inAppNotificationsEnabled,
        }),
      ).toBe(expected);
    },
  );

  it("keeps a chosen mode over the older keys", () => {
    expect(
      waitingNotificationMode({
        notificationMode: "notifications-and-sound",
        notifyWhenThreadWaits: true,
        inAppNotificationsEnabled: true,
        waitingNotificationMode: "off",
      }),
    ).toBe("off");
  });
});
