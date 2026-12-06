/**
 * Decoding rule 6: JSON Schema for clients not written in TypeScript. The server still
 * decodes everything fully, because a custom check may not survive the export.
 */
import * as Schema from "effect/Schema"
import { Event, UserRequest } from "./base.ts"
import { Capabilities, ProviderInfo } from "./capabilities.ts"
import { AgentTools } from "./mcp.ts"
import { EventEntry, TeamSnapshot } from "./rpc.ts"

const toolParameters = Schema.Struct(
  Object.fromEntries(Object.entries(AgentTools).map(([name, tool]) => [name, tool.parameters])),
)

/** One document; each contract is a property of its root, sharing one pool of definitions. */
export const contractsJsonSchema = () =>
  Schema.toJsonSchemaDocument(
    Schema.Struct({
      UserRequest,
      Event,
      EventEntry,
      TeamSnapshot,
      Capabilities,
      ProviderInfo,
      toolParameters,
    }),
    // The same rule as decoding: unknown properties are errors.
    { onExcessProperty: "error" },
  )

export const contractsJsonSchemaText = () => `${JSON.stringify(contractsJsonSchema(), null, 2)}\n`
