import { z } from "zod";

import { type Item, MARKS, problemsOf } from "./diagram";

// The shape of a diagram written as data. Kept apart from diagram.ts so the page, which only draws, never loads zod:
// zod tries eval when it first parses, which the page's content security policy reports.
const id = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, "an id is lower case letters, digits and _, starting with a letter")
  // carry.py renumbers anything that reads as a hunk's id when a rebuild moves the hunks.
  .refine(value => !/^f\d+(h\d+)?$/.test(value), { message: "an id can't look like a hunk's (f3, f3h2)" });
// One line mermaid can carry anywhere: no line break, and none of the characters it reads as syntax.
const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\n;#"]+$/, 'no line break, ";", "#" or double quote');
const explain = z.string().trim().min(1).max(280);
const repo = z.string().regex(/^[\w.-]+\/[\w.-]+$/, "a repo is owner/name");
const path = z
  .string()
  .min(1)
  .max(400)
  .refine(value => !value.startsWith("/") && !value.startsWith("-") && !value.split("/").includes("..") && !/[\0\n]/.test(value), {
    message: "a path is relative to its repo's root",
  });

export { path as pathSchema, repo as repoSchema };

// Where a part's code is: a hunk or file of this change by the diff's id ("f3h2", "12:f3h2" on a stack), or lines at a
// commit in this repo or another. quote is the first of those lines, trimmed: it proves the numbers and survives a move.
export const targetSchema = z.union([
  z.strictObject({ hunk: z.string().regex(/^(\d+:)?f\d+(h\d+)?$/) }),
  z.strictObject({
    repo: repo.optional(),
    sha: z.string().regex(/^[0-9a-f]{40}$/),
    path,
    lines: z.tuple([z.number().int().min(1), z.number().int().min(1)]).refine(([from, to]) => to >= from && to - from < 200, {
      message: "lines are [first, last], at most 200",
    }),
    quote: z.string().min(1).max(200),
  }),
]);
export type Target = z.infer<typeof targetSchema>;
export type HunkTarget = Extract<Target, { hunk: string }>;
export type LinesTarget = Exclude<Target, { hunk: string }>;

const part = {
  id,
  mark: z.enum(MARKS).optional(),
  // What this part is or does, in a sentence, for whoever clicks it.
  explain: explain.optional(),
  code: z.array(targetSchema).max(4).default([]),
  // Set when the part was changed after the diagram was last built and checked: what changed, in a line.
  edited: z.string().trim().min(1).max(200).optional(),
};

const actorSchema = z.strictObject({
  ...part,
  label,
  kind: z.enum(["person", "service", "store", "queue", "external"]).default("service"),
  // The repo it lives in, when that isn't this change's.
  repo: repo.optional(),
});

const stepSchema = z.strictObject({
  ...part,
  type: z.literal("step").default("step"),
  from: id,
  to: id,
  label,
  style: z.enum(["call", "reply", "async"]).default("call"),
});

const noteSchema = z.strictObject({
  ...part,
  type: z.literal("note"),
  over: z.array(id).min(1).max(2),
  label: label.max(60),
});

export type Step = z.infer<typeof stepSchema>;
export type Note = z.infer<typeof noteSchema>;

const itemSchema: z.ZodType<Item> = z.lazy(() => z.union([stepSchema, noteSchema, blockSchema]));
const branchSchema = z.strictObject({
  id,
  // The condition this branch runs under, or what a loop repeats over.
  label,
  explain: explain.optional(),
  code: z.array(targetSchema).max(4).default([]),
  edited: part.edited,
  items: z.array(itemSchema).min(1),
});
const blockSchema = z
  .strictObject({
    id,
    type: z.enum(["alt", "opt", "loop", "par", "critical", "break"]),
    branches: z.array(branchSchema).min(1).max(6),
    // The function, by its id in the diagram's functions, whose code decides between these branches.
    in: id.optional(),
  })
  .refine(block => ["alt", "par", "critical"].includes(block.type) || block.branches.length === 1, {
    message: "only alt, par and critical take more than one branch",
  });

// A way out of a function: the line that returns, throws or raises, what it is, and the part of the diagram that
// draws it or folds it in with others. skip is for one the change leaves alone, one that can't happen in the flow
// drawn, or a line that only looks like one.
const exitSchema = z
  .strictObject({
    line: z.number().int().min(1),
    is: z.string().trim().min(1).max(120),
    // More than one part when the same line leads to several branches.
    part: z.union([id, z.array(id).min(1).max(4)]).optional(),
    skip: z.enum(["unchanged", "not-an-exit", "elsewhere"]).optional(),
  })
  .refine(exit => (exit.part === undefined) !== (exit.skip === undefined), {
    message: "an exit names the part that draws it, or says why it is skipped",
  });

// A function the diagram draws the outcomes of, with every way out of it accounted for: diagrams.mjs fails one whose
// lines hold a return, throw or raise that isn't listed.
const functionSchema = z.strictObject({
  id,
  repo: repo.optional(),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  path,
  lines: z.tuple([z.number().int().min(1), z.number().int().min(1)]).refine(([from, to]) => to >= from && to - from < 400, {
    message: "lines are [first, last] of the function, at most 400",
  }),
  quote: z.string().min(1).max(200),
  exits: z.array(exitSchema).max(40),
});
export type DrawnFunction = z.infer<typeof functionSchema>;

const sequenceSchema = z.strictObject({
  type: z.literal("sequence"),
  actors: z.array(actorSchema).min(2).max(8),
  items: z.array(itemSchema).min(1),
  functions: z.array(functionSchema).max(8).default([]),
});

const nodeSchema = z.strictObject({
  ...part,
  label,
  shape: z.enum(["box", "round", "store", "queue", "decision", "external"]).default("box"),
  group: id.optional(),
  repo: repo.optional(),
});
const edgeSchema = z.strictObject({
  ...part,
  from: id,
  to: id,
  label: label.max(40).optional(),
  style: z.enum(["solid", "dashed"]).default("solid"),
});
const groupSchema = z.strictObject({ id, label, repo: repo.optional() });

const flowSchema = z.strictObject({
  type: z.literal("flow"),
  direction: z.enum(["LR", "TD"]).default("LR"),
  groups: z.array(groupSchema).max(6).default([]),
  nodes: z.array(nodeSchema).min(1).max(24),
  edges: z.array(edgeSchema).max(40).default([]),
});

const stateSchema = z.strictObject({ ...part, label: label.max(40) });
const transitionSchema = z.strictObject({
  ...part,
  from: id,
  to: id,
  // What causes it: the event, call or condition. Never empty, since an arrow alone says nothing.
  label: label.max(40),
});

// The type, enum or column whose values the states are, with every value accounted for: diagrams.mjs fails a quoted
// value in those lines that isn't listed. skip says why a value has no state of its own.
const valuesSchema = z.strictObject({
  repo: repo.optional(),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  path,
  lines: z.tuple([z.number().int().min(1), z.number().int().min(1)]).refine(([from, to]) => to >= from && to - from < 200, {
    message: "lines are [first, last] of the type, at most 200",
  }),
  quote: z.string().min(1).max(200),
  is: z
    .array(
      z
        .strictObject({
          value: z.string().min(1).max(80),
          state: id.optional(),
          skip: z.string().trim().min(1).max(120).optional(),
        })
        .refine(one => (one.state === undefined) !== (one.skip === undefined), {
          message: "a value names the state that draws it, or says why it is skipped",
        }),
    )
    .min(1)
    .max(30),
});

// Few enough states and transitions to read at a glance: past these it is two diagrams.
const stateChartSchema = z.strictObject({
  type: z.literal("state"),
  direction: z.enum(["TD", "LR"]).default("TD"),
  // The state it starts in, and those it ends in when it ends at all.
  initial: id,
  final: z.array(id).max(4).default([]),
  states: z.array(stateSchema).min(2).max(10),
  transitions: z.array(transitionSchema).min(1).max(20),
  values: valuesSchema.optional(),
});

// A class, type or table as the code names it, so the check can find it there: "AuthStore", "Result<T>", "auth.users".
const codeName = z
  .string()
  .max(40)
  .regex(/^[A-Za-z_$][\w$.]*(<[\w$., ]+>)?$/, "the name the code gives it: letters, digits, _, . and one <T>");
const memberName = z.string().regex(/^[A-Za-z_$][\w$]{0,59}$/, "a name as the code writes it");
const typeText = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[\w$.[\]<>,| ?]+$/, "a type as the code writes it, with no quotes, brackets but [], ; or #");

const memberSchema = z.strictObject({
  name: memberName,
  kind: z.enum(["field", "method"]).default("field"),
  type: typeText.optional(),
  // A method's parameters, as the code lists them.
  args: z
    .string()
    .trim()
    .max(60)
    .regex(/^[\w$.[\]<>,| ?:]*$/, "parameters as the code lists them, with no quotes or brackets but []")
    .optional(),
  visibility: z.enum(["public", "private", "protected", "package"]).optional(),
});
const classSchema = z.strictObject({
  ...part,
  label: codeName,
  stereotype: z.enum(["interface", "abstract", "enum", "type"]).optional(),
  // Only those the reader needs to follow the change, never every one.
  members: z.array(memberSchema).max(12).default([]),
  repo: repo.optional(),
});
const multiplicity = z.enum(["0..1", "1", "0..*", "1..*", "*"]);
const relationSchema = z.strictObject({
  ...part,
  from: id,
  to: id,
  // Read as "from <kind> to": a Square inherits Shape, an Order owns its lines (composition), a Cart holds Items
  // (aggregation), a Session refers to a User (association), a Handler uses a Client (dependency).
  kind: z.enum(["inherits", "implements", "composition", "aggregation", "association", "dependency"]),
  label: label.max(30).optional(),
  multiplicity: z.strictObject({ from: multiplicity.optional(), to: multiplicity.optional() }).optional(),
});
const classChartSchema = z.strictObject({
  type: z.literal("class"),
  direction: z.enum(["TD", "LR"]).default("TD"),
  classes: z.array(classSchema).min(2).max(10),
  relations: z.array(relationSchema).min(1).max(16),
});

const columnSchema = z.strictObject({
  name: memberName,
  type: z
    .string()
    .max(30)
    .regex(/^[A-Za-z]\w*(\(\d+(,\d+)?\))?(\[\])?$/, "a column type in one word, such as int, varchar(255) or text[]"),
  keys: z
    .array(z.enum(["PK", "FK", "UK"]))
    .max(3)
    .default([]),
  comment: label.max(40).optional(),
});
const entitySchema = z.strictObject({
  ...part,
  label: codeName,
  // Only those the reader needs to follow the change: keys, and the columns it adds or reads.
  columns: z.array(columnSchema).max(14).default([]),
  repo: repo.optional(),
});
const count = z.enum(["zero-or-one", "one", "zero-or-many", "one-or-many"]);
const relationshipSchema = z.strictObject({
  ...part,
  from: id,
  to: id,
  // What one row of each side has of the other: a user has zero-or-many memberships, a membership has one user.
  fromHas: count,
  toHas: count,
  label: label.max(30),
  // False when a row on the to side can exist without one on the from side, as with a nullable foreign key.
  identifying: z.boolean().default(true),
});
const erChartSchema = z.strictObject({
  type: z.literal("er"),
  direction: z.enum(["TD", "LR"]).default("LR"),
  entities: z.array(entitySchema).min(2).max(8),
  relationships: z.array(relationshipSchema).min(1).max(12),
});

export type Sequence = z.infer<typeof sequenceSchema>;
export type StateChart = z.infer<typeof stateChartSchema>;
export type ClassChart = z.infer<typeof classChartSchema>;
export type ErChart = z.infer<typeof erChartSchema>;
export type Flow = z.infer<typeof flowSchema>;
export type FlowNode = z.infer<typeof nodeSchema>;
export type FlowEdge = z.infer<typeof edgeSchema>;
export type Actor = z.infer<typeof actorSchema>;
export type DiagramModel = Sequence | Flow | StateChart | ClassChart | ErChart;

export const diagramModelSchema = z
  .discriminatedUnion("type", [sequenceSchema, flowSchema, stateChartSchema, classChartSchema, erChartSchema])
  .superRefine((model, context) => {
    for (const message of problemsOf(model)) {
      context.addIssue({ code: "custom", message });
    }
  });
