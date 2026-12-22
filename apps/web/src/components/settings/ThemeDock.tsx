import { lazy, Suspense } from "react";

import { useThemeDockStore } from "./themeDockStore";

const ThemeDockPanel = lazy(() =>
  import("./ThemeDockPanel").then((module) => ({ default: module.ThemeDockPanel })),
);

export function ThemeDock() {
  const open = useThemeDockStore((store) => store.open);
  return open ? (
    <Suspense fallback={null}>
      <ThemeDockPanel />
    </Suspense>
  ) : null;
}
