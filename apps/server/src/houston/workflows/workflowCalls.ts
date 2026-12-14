// What a workflow file's `workflow(...)` calls declare, read from the code's syntax tree without
// running it. The approval view lists what comes out, so every spelling this reader does not
// recognise exactly is reported as `computed`, never as the narrower literal it resembles, and a
// file the parser cannot read at all is `computed` throughout.
import * as Acorn from "acorn";

/** The ways the code spells what a `workflow(...)` call declares, by what the approval view reports. */
export interface WorkflowCalls {
  /** `threads:send`, `mergeQueue:enqueue`; `computed` for any spelling that is not a plain literal. */
  readonly permissions: ReadonlyArray<string>;
  /**
   * The workflows this code starts or invokes, as the identifier its call passes. `computed` when
   * the call passes anything else, or names `invoke` or `start` in a way this reader cannot follow.
   */
  readonly starts: ReadonlyArray<string>;
  /** The name each `const X = workflow("name", …)` gives its identifier. */
  readonly defines: ReadonlyArray<readonly [string, string]>;
  /** The name of every `workflow("name", …)` call whose name is a string literal. */
  readonly declared: ReadonlyArray<string>;
  /**
   * What the code spells out that reaches off this machine, as the approval view lists it:
   * `webhook` for a trigger anything can post to, `github:write` for a comment, a new item or a
   * state change on an issue or pull request, `network` for `fetch`, `WebSocket` and the like, and
   * `computed` when a spelling cannot be followed. It reads the text only: code can reach the
   * network by ways the text does not name, so the list is what the file says, not all it can do.
   */
  readonly offMachine: ReadonlyArray<string>;
}

const COMPUTED: WorkflowCalls = {
  permissions: ["computed"],
  starts: ["computed"],
  defines: [],
  declared: [],
  offMachine: ["computed"],
};

/** The forge APIs whose calls with these names change something on the host. */
const FORGE_OBJECTS = new Set(["issues", "pullRequests"]);
const FORGE_WRITES = new Set(["comment", "setState", "create", "act"]);

/** Globals that open a network connection, by the name the code spells. */
const NETWORK_GLOBALS = new Set(["fetch", "WebSocket", "EventSource", "XMLHttpRequest"]);
/** Reaches a Node built-in without an import statement, so which one cannot be read. */
const BUILTIN_LOADERS = new Set(["getBuiltinModule", "binding", "dlopen"]);

/** The names of the functions that make or start workflows; no other use of them is followed. */
const WORKFLOW_FUNCTIONS = new Set(["workflow", "invoke", "start"]);
/** Objects that hold the workflow functions, or every global, so a computed key into one may reach them. */
const WHOLE_NAMESPACES = new Set(["Houston", "T3", "globalThis", "global", "self", "window"]);
/** The workflow API itself: only `Houston.name` reaches into it. */
const API_OBJECTS = new Set(["Houston", "T3"]);
/** These build code from text, which nothing here can read, however they are reached. */
const CODE_FROM_TEXT = new Set(["eval", "Function", "constructor", "Reflect"]);

type Node = Acorn.Node & { readonly [key: string]: any };

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as Node).type === "string";

/** The string a literal or a template with no substitution spells, or undefined for anything else. */
const stringOf = (node: Node | null | undefined): string | undefined => {
  if (node === null || node === undefined) return undefined;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0].value.cooked ?? undefined;
  }
  return undefined;
};

/** The words of a `threads` or `mergeQueue` value spelled as one string or a list of strings. */
const wordsOf = (value: Node): ReadonlyArray<string> | undefined => {
  const one = stringOf(value);
  if (one !== undefined) return [one];
  if (value.type !== "ArrayExpression" || value.elements.length === 0) return undefined;
  const words: Array<string> = [];
  for (const element of value.elements as Array<Node | null>) {
    const word = stringOf(element);
    if (word === undefined) return undefined;
    words.push(word);
  }
  return words;
};

/** A property that is a plain `key: value`, not computed, shorthand, a method or an accessor. */
const isPlainProperty = (property: Node) =>
  property.type === "Property" &&
  !property.computed &&
  !property.shorthand &&
  !property.method &&
  property.kind === "init";

/** The permissions an object literal spells as `{ threads: "send", mergeQueue: ["enqueue"] }`. */
const permissionsOfObject = (value: Node): ReadonlyArray<string> => {
  if (value.type !== "ObjectExpression") return ["computed"];
  const found: Array<string> = [];
  for (const property of value.properties as Array<Node>) {
    if (!isPlainProperty(property) || property.key.type !== "Identifier") return ["computed"];
    const name: string = property.key.name;
    const words = wordsOf(property.value);
    if ((name !== "threads" && name !== "mergeQueue") || words === undefined) return ["computed"];
    for (const word of words) found.push(`${name}:${word}`);
  }
  return found;
};

/** The permissions a `workflow` call's options declare. */
const permissionsOfOptions = (options: Node | undefined): ReadonlyArray<string> => {
  if (options === undefined) return [];
  if (options.type !== "ObjectExpression") return ["computed"];
  const declared: Array<ReadonlyArray<string>> = [];
  for (const property of options.properties as Array<Node>) {
    if (property.type !== "Property") return ["computed"];
    // `__proto__: { permissions }` hands the options a prototype that declares them.
    if (!property.computed && (property.key.name ?? String(property.key.value)) === "__proto__") {
      return ["computed"];
    }
    // A key that is computed, or that is spelled as a string, is a declaration the plain reading
    // would not see, whatever the string says.
    if (property.computed) return ["computed"];
    const key = property.key as Node;
    if (key.type === "Literal") {
      if (String(key.value) === "permissions") return ["computed"];
      continue;
    }
    if (key.type !== "Identifier" || key.name !== "permissions") continue;
    if (!isPlainProperty(property)) return ["computed"];
    declared.push(permissionsOfObject(property.value));
  }
  // A second declaration overrides the first, and which one wins is not for this reading to say.
  if (declared.length > 1) return ["computed"];
  return declared[0] ?? [];
};

/** The name a callee goes by when it is `name(…)` or `anything.name(…)`, or undefined. */
const calleeName = (callee: Node): string | undefined => {
  if (callee.type === "Identifier") return callee.name;
  if (
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.property.type === "Identifier"
  ) {
    return callee.property.name;
  }
  return undefined;
};

/** What a call's argument names when it is one plain identifier, as `computed` otherwise. */
const identifierOf = (argument: Node | undefined): string =>
  argument?.type === "Identifier" ? argument.name : "computed";

/**
 * Whether the identifier is handed on as a value, which is how a function is renamed or passed to
 * code this reading does not follow: assigned, returned, listed, spread or given as an argument.
 * `start` is also a common name for a time, so a plain read of it is not one.
 */
const passedOn = (node: Node, parent: Node | undefined): boolean => {
  switch (parent?.type) {
    case "VariableDeclarator":
      return parent.init === node;
    case "AssignmentExpression":
      return parent.right === node;
    case "Property":
      return parent.value === node;
    case "CallExpression":
    case "NewExpression":
      return parent.callee !== node;
    case "MemberExpression":
      // `start.call(…)`, `start.bind(…)`, or the member itself read as a value.
      return parent.object === node || (parent.property === node && !parent.computed);
    case "TaggedTemplateExpression":
      return parent.tag === node;
    case "AssignmentPattern":
      return parent.right === node;
    case "SequenceExpression":
    case "AwaitExpression":
    case "ArrayExpression":
    case "SpreadElement":
    case "ReturnStatement":
    case "ExportSpecifier":
    case "ExportDefaultDeclaration":
    case "ConditionalExpression":
    case "LogicalExpression":
    case "ArrowFunctionExpression":
      return true;
    default:
      return false;
  }
};

const parse = (code: string): Node | undefined => {
  try {
    return Acorn.parse(code, {
      ecmaVersion: "latest",
      sourceType: "module",
      allowHashBang: true,
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
    }) as Node;
  } catch {
    return undefined;
  }
};

/**
 * Reads `code`, JavaScript, for what its `workflow(...)` calls declare and which other workflows
 * it may start. It does not run it. Spellings it cannot follow, such as the workflow function
 * renamed, passed around as a value or reached by a computed key, are reported as `computed`.
 */
export const readWorkflowCalls = (code: string): WorkflowCalls => {
  const tree = parse(code);
  if (tree === undefined) return COMPUTED;
  const permissions = new Set<string>();
  const starts = new Set<string>();
  const defines: Array<readonly [string, string]> = [];
  const declared = new Set<string>();
  const offMachine = new Set<string>();
  const unreadable = () => {
    permissions.add("computed");
    starts.add("computed");
    offMachine.add("computed");
  };
  // The callee names and the options objects the reading has accounted for; any other appearance
  // of a workflow function, or of a `permissions` key, is one it did not see.
  const followed = new Set<Node>();
  // `import * as H from …` and `import H from …`: whole modules a computed key could reach into.
  const namespaces = new Set<string>(WHOLE_NAMESPACES);
  const visit = (node: Node, parent: Node | undefined): void => {
    if (node.type === "ImportDeclaration") {
      for (const specifier of node.specifiers as Array<Node>) {
        if (specifier.type !== "ImportSpecifier") namespaces.add(specifier.local.name);
      }
      // `import { workflow as make }`: calls of `make` are not followed.
      for (const specifier of node.specifiers as Array<Node>) {
        if (
          specifier.type === "ImportSpecifier" &&
          WORKFLOW_FUNCTIONS.has(specifier.imported.name ?? specifier.imported.value) &&
          specifier.local.name !== (specifier.imported.name ?? specifier.imported.value)
        ) {
          unreadable();
        }
      }
      return;
    }
    if (node.type === "CallExpression" || node.type === "NewExpression") {
      const callee = node.callee as Node;
      const name = calleeName(callee);
      const args = node.arguments as Array<Node>;
      if (name !== undefined && CODE_FROM_TEXT.has(name)) unreadable();
      if (node.type === "CallExpression" && name === "webhook") offMachine.add("webhook");
      if (
        node.type === "CallExpression" &&
        name !== undefined &&
        FORGE_WRITES.has(name) &&
        callee.type === "MemberExpression" &&
        FORGE_OBJECTS.has(calleeName(callee.object as Node) ?? "")
      ) {
        offMachine.add("github:write");
      }
      if (node.type === "CallExpression" && name !== undefined && WORKFLOW_FUNCTIONS.has(name)) {
        followed.add(callee.type === "Identifier" ? callee : callee.property);
        if (args.some((argument) => argument.type === "SpreadElement")) {
          unreadable();
        } else if (name === "workflow") {
          for (const word of permissionsOfOptions(args[1])) permissions.add(word);
          const title = stringOf(args[0]);
          if (title !== undefined) declared.add(title);
          // `const X = workflow("name", …)`: the name the rest of the bundle can start by `X`.
          if (
            title !== undefined &&
            parent?.type === "VariableDeclarator" &&
            parent.init === node &&
            parent.id.type === "Identifier"
          ) {
            defines.push([parent.id.name, title]);
          }
        } else if (name === "invoke") {
          // `invoke(name, definition, payload)`.
          starts.add(identifierOf(args[1]));
        } else if (args.length >= 2) {
          // `start(definition, payload, options)`; another `start`, a timer's, has fewer arguments.
          starts.add(identifierOf(args[0]));
        }
      } else if (
        callee.type === "MemberExpression" &&
        callee.computed &&
        stringOf(callee.property) === undefined
      ) {
        // `Houston[name](…)` may be any of them.
        unreadable();
      }
    } else if (node.type === "ObjectPattern") {
      // `const { workflow: make } = Houston` takes the function under another name.
      for (const property of node.properties as Array<Node>) {
        const key = property.type === "Property" ? (property.key as Node) : undefined;
        const named = key === undefined ? undefined : (key.name ?? String(key.value));
        if (named !== undefined && (WORKFLOW_FUNCTIONS.has(named) || CODE_FROM_TEXT.has(named))) {
          unreadable();
        }
      }
    } else if (node.type === "Identifier" && !followed.has(node)) {
      const objectKey =
        parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand;
      // `fetch(…)`, `new WebSocket(…)`, or `globalThis.fetch`; another object's `.fetch` is its own.
      const memberOf =
        parent?.type === "MemberExpression" && parent.property === node && !parent.computed
          ? (parent.object as Node)
          : undefined;
      if (
        NETWORK_GLOBALS.has(node.name) &&
        !objectKey &&
        (memberOf === undefined ||
          (memberOf.type === "Identifier" && WHOLE_NAMESPACES.has(memberOf.name)))
      ) {
        offMachine.add("network");
      }
      if (BUILTIN_LOADERS.has(node.name) && memberOf !== undefined) offMachine.add("computed");
      // `eval` or `Function` however it is reached: the code it builds is not in the text.
      if (CODE_FROM_TEXT.has(node.name) && !objectKey) unreadable();
      // The API handed on whole (`{ ...Houston }`, `Object.entries(Houston)`), or reached into by
      // a computed key, gives its functions without naming them.
      if (
        API_OBJECTS.has(node.name) &&
        !(parent?.type === "MemberExpression" && parent.object === node && !parent.computed)
      ) {
        unreadable();
      }
      // The function under another name, or passed around as a value: `const make = workflow`.
      if ((node.name === "workflow" || node.name === "invoke") && !objectKey) {
        unreadable();
      } else if (node.name === "start" && !objectKey && passedOn(node, parent)) {
        unreadable();
      }
    } else if (node.type === "MemberExpression" && node.computed) {
      // `Houston["workflow"]`: the same function by a spelling no call pattern sees; and a key
      // that is not spelled out, into an object that holds them or every global.
      const word = stringOf(node.property);
      const into = node.object.type === "Identifier" && namespaces.has(node.object.name);
      if (word !== undefined ? WORKFLOW_FUNCTIONS.has(word) || CODE_FROM_TEXT.has(word) : into) {
        unreadable();
      }
    } else if (
      node.type === "MemberExpression" &&
      !node.computed &&
      CODE_FROM_TEXT.has(node.property.name)
    ) {
      // `(() => {}).constructor("…")` is `Function`.
      unreadable();
    } else if (node.type === "Property" && !optionsOf.has(parent as Node)) {
      // An object that spells `permissions` anywhere but in a workflow call's options.
      const key = node.key as Node;
      const spelled = node.computed
        ? stringOf(key)
        : key.type === "Identifier"
          ? key.name
          : String(key.value);
      if (spelled === "permissions") permissions.add("computed");
    }
    for (const key of Object.keys(node)) {
      if (key === "type" || key === "start" || key === "end") continue;
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) if (isNode(item)) visit(item, node);
      } else if (isNode(child)) {
        visit(child, node);
      }
    }
  };
  // The options of every `workflow(…)` call are read by `permissionsOfOptions`, which judges their
  // keys itself, so their direct properties are not read again here.
  const optionsOf = new Set<Node>();
  const collect = (node: Node): void => {
    if (node.type === "CallExpression" && calleeName(node.callee as Node) === "workflow") {
      const options = (node.arguments as Array<Node>)[1];
      if (options?.type === "ObjectExpression") optionsOf.add(options);
    }
    for (const key of Object.keys(node)) {
      if (key === "type" || key === "start" || key === "end") continue;
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) if (isNode(item)) collect(item);
      } else if (isNode(child)) {
        collect(child);
      }
    }
  };
  collect(tree);
  visit(tree, undefined);
  return {
    permissions: [...permissions].toSorted(),
    starts: [...starts].toSorted(),
    defines,
    declared: [...declared].toSorted(),
    offMachine: [...offMachine].toSorted(),
  };
};
