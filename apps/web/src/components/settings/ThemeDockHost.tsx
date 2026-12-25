import { lazy, Suspense } from "react";

import { useThemeDockStore } from "./themeDockStore";

const ThemeDock = lazy(() =>
  import("./ThemeDock").then((module) => ({ default: module.ThemeDock })),
);

export function ThemeDockHost() {
  const open = useThemeDockStore((store) => store.open);
  return open ? (
    <Suspense fallback={null}>
      <ThemeDock />
    </Suspense>
  ) : null;
}
