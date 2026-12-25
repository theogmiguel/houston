import * as NodeSqliteClient from "@houston-app/shared/nodeSqliteClient";
import * as Layer from "effect/Layer";

import { applyWriteSettings } from "../persistence/writeSettings.ts";

/**
 * A database file that writes as the server's does. SQLite's own defaults flush the disk on every
 * commit, which on Windows made the workflow tests about ten times slower and ran some past their limit.
 */
export const databaseFileLayer = (filename: string) =>
  Layer.effectDiscard(applyWriteSettings).pipe(
    Layer.provideMerge(NodeSqliteClient.layer({ filename })),
  );
