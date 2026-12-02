// Read-only: compares every checksum in a lockfile with npm's, and shows the SDK's release history.
import fs from "node:fs"
const body = fs.readFileSync(process.argv[2], "utf8").split(/^packages:\n/m).pop().split(/^snapshots:\n/m)[0]
const items = [...body.matchAll(/^  '?([^'\n]+?)'?:\n    resolution: \{integrity: ([^,}]+)/gm)].map((m) => ({ id: m[1], lock: m[2] })).filter((p) => !p.id.includes("@runtime:"))
const get = async (url) => { for (let i = 0; i < 6; i++) { try { const r = await fetch(url, { signal: AbortSignal.timeout(20000) }); if (r.ok) return await r.json() } catch {} await new Promise((d) => setTimeout(d, 1000 * (i + 1))) } return null }
const different = [], failed = []
for (let i = 0; i < items.length; i += 8) await Promise.all(items.slice(i, i + 8).map(async ({ id, lock }) => {
  const at = id.lastIndexOf("@")
  const meta = await get(`https://registry.npmjs.org/${id.slice(0, at).replace("/", "%2f")}/${id.slice(at + 1)}`)
  if (!meta?.dist?.integrity) failed.push(id)
  else if (meta.dist.integrity !== lock) different.push(id)
}))
console.log("compared:", items.length, "| different:", different, "| could not check:", failed)
const doc = await get("https://registry.npmjs.org/@anthropic-ai%2fclaude-agent-sdk")
if (doc === null) console.log("SDK history: COULD NOT CHECK")
else for (const v of Object.keys(doc.versions).filter((x) => !x.includes("-")).sort((a, b) => Date.parse(doc.time[a]) - Date.parse(doc.time[b])).slice(-6)) {
  const m = doc.versions[v]
  console.log(v === "0.3.333" ? "->" : "  ", v, doc.time[v].slice(0, 16), "publisher:", m._npmUser?.name, "provenance:", !!m.dist.attestations, "files:", m.dist.fileCount, "KB:", Math.round((m.dist.unpackedSize ?? 0) / 1024), "license:", m.license, "deps:", Object.keys(m.dependencies ?? {}).join(",") || "-", "optional:", Object.keys(m.optionalDependencies ?? {}).length)
}
