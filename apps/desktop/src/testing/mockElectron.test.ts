import * as Electron from "electron";
import { describe, expect, it } from "vite-plus/test";

describe("mockElectron setup", () => {
  it("mocks electron by default so Node tests never evaluate the electron npm loader", () => {
    expect(Object.keys(Electron)).toEqual([]);
  });
});
