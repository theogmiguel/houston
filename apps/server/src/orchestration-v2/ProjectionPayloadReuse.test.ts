import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  OrchestrationV2ConversationMessageJson,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2TurnItem,
  OrchestrationV2TurnItemJson,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
} from "@houston-app/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layerTest = Layer.merge(EventStore.layer, ProjectionStore.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);
const layer = it.layer(layerTest);

// The projection's own encoders, restated here so the test fails if either path drifts.
const encodeTurnItemPayload = Schema.encodeSync(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const encodeMessagePayload = Schema.encodeSync(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);
const decodeTurnItemPayload = Schema.decodeSync(Schema.fromJsonString(OrchestrationV2TurnItemJson));
const decodeMessagePayload = Schema.decodeSync(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);

const driver = ProviderDriverKind.make("claudeAgent");
const providerInstanceId = ProviderInstanceId.make("claudeAgent");

layer("Projection payload reuse", (it) => {
  it.effect("stores and replays the event the caller appended, with the payload encoded once", () =>
    Effect.gen(function* () {
      const store = yield* EventStore.EventStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:payload-reuse-store");
      const payload: OrchestrationV2TurnItem = {
        id: TurnItemId.make("turn-item:payload-reuse-store"),
        type: "assistant_message",
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running",
        title: null,
        messageId: MessageId.make("message:payload-reuse-store"),
        text: "lorem ipsum dolor sit amet ".repeat(150),
        streaming: true,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };
      const event: OrchestrationV2DomainEvent = {
        id: EventId.make("event:payload-reuse-store"),
        type: "turn-item.updated",
        threadId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload,
      };

      const appended = yield* store.append({ events: [event] });
      const entry = appended[0]!;
      const expected = encodeTurnItemPayload(payload);

      assert.deepEqual(entry.stored.event, event);
      assert.equal(entry.payloadJson, expected);
      const rows = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE stream_id = ${threadId}
      `;
      assert.deepEqual(rows, [{ payload_json: expected }]);

      const replayed = yield* store.read({ threadId }).pipe(Stream.runCollect);
      assert.deepEqual(replayed, [entry.stored]);
    }),
  );

  it.effect("projection writes identical bytes with and without the pre-encoded payload", () =>
    Effect.gen(function* () {
      const store = yield* EventStore.EventStoreV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:payload-reuse-projection");

      const turnItem: OrchestrationV2TurnItem = {
        id: TurnItemId.make("turn-item:payload-reuse-projection"),
        type: "assistant_message",
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running",
        title: null,
        messageId: MessageId.make("message:payload-reuse-projection"),
        text: "lorem ipsum dolor sit amet ".repeat(150),
        streaming: true,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      };
      const turnItemEvent: OrchestrationV2DomainEvent = {
        id: EventId.make("event:payload-reuse-projection:turn-item"),
        type: "turn-item.updated",
        threadId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: turnItem,
      };
      const [appended] = yield* store.append({ events: [turnItemEvent] });
      yield* projections.applyWithEncodedPayload(turnItemEvent, appended!.payloadJson);
      const turnItemRows = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = ${turnItem.id}
      `;
      assert.deepEqual(turnItemRows, [{ payload_json: encodeTurnItemPayload(turnItem) }]);

      // The reuse path must use the string it is given, not silently re-encode.
      const sentinel = '{"reused":true}';
      yield* projections.applyWithEncodedPayload(turnItemEvent, sentinel);
      const reusedRows = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = ${turnItem.id}
      `;
      assert.deepEqual(reusedRows, [{ payload_json: sentinel }]);

      const message: OrchestrationV2ConversationMessage = {
        id: MessageId.make("message:payload-reuse-projection:message"),
        threadId,
        runId: null,
        nodeId: null,
        createdBy: "agent",
        creationSource: "server",
        role: "assistant",
        text: "second path",
        attachments: [],
        streaming: true,
        createdAt: now,
        updatedAt: now,
      };
      const messageEvent: OrchestrationV2DomainEvent = {
        id: EventId.make("event:payload-reuse-projection:message"),
        type: "message.updated",
        threadId,
        driver,
        providerInstanceId,
        occurredAt: now,
        payload: message,
      };
      const [appendedMessage] = yield* store.append({ events: [messageEvent] });
      assert.equal(appendedMessage!.payloadJson, encodeMessagePayload(message));
      // The store skips its stored-event decode for these types; decoding their payload adds nothing.
      assert.deepEqual(decodeTurnItemPayload(encodeTurnItemPayload(turnItem)), turnItem);
      assert.deepEqual(decodeMessagePayload(encodeMessagePayload(message)), message);
      yield* projections.apply(messageEvent);
      const messageRows = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_messages
        WHERE message_id = ${message.id}
      `;
      assert.deepEqual(messageRows, [{ payload_json: encodeMessagePayload(message) }]);

      yield* projections.applyWithEncodedPayload(messageEvent, sentinel);
      const reusedMessageRows = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_messages
        WHERE message_id = ${message.id}
      `;
      assert.deepEqual(reusedMessageRows, [{ payload_json: sentinel }]);
    }),
  );
});
