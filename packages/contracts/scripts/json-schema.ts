/** Writes schema/c3code.schema.json. The contracts test fails until the file matches. */
import { writeFileSync } from "node:fs"
import { contractsJsonSchemaText } from "../src/jsonSchema.ts"

writeFileSync(new URL("../schema/c3code.schema.json", import.meta.url), contractsJsonSchemaText())
console.log("written schema/c3code.schema.json")
