// Read-only: compares recent releases with earlier ones of the same package.
const names = { "cross-spawn": "7.1.2", "@babel/runtime": "7.29.16", "ip-address": "10.7.7", hono: "4.13.23" }
for (const [name, version] of Object.entries(names)) {
  let doc = null
  for (let i = 0; i < 6 && doc === null; i++) {
    try { const r = await fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`, { signal: AbortSignal.timeout(20000) }); if (r.ok) doc = await r.json() } catch {}
    if (doc === null) await new Promise((d) => setTimeout(d, 1500))
  }
  if (doc === null) { console.log(name, "COULD NOT CHECK"); continue }
  const major = version.split(".")[0]
  const versions = Object.keys(doc.versions).filter((v) => v.split(".")[0] === major && !v.includes("-")).sort((a, b) => Date.parse(doc.time[a]) - Date.parse(doc.time[b])).slice(-6)
  console.log(`\n=== ${name} | latest: ${doc["dist-tags"].latest} | maintainers: ${doc.maintainers?.length}`)
  for (const v of versions) {
    const m = doc.versions[v]
    console.log(v === version ? "->" : "  ", v.padEnd(9), doc.time[v].slice(0, 16), "publisher:", String(m._npmUser?.name).padEnd(16), "trusted:", JSON.stringify(m._npmUser?.trustedPublisher?.id ?? null), "provenance:", !!m.dist.attestations, "files:", m.dist.fileCount, "KB:", Math.round((m.dist.unpackedSize ?? 0) / 1024), "deps:", Object.keys(m.dependencies ?? {}).join(",") || "-")
  }
}
