// Read-only check of newly added packages. Sends only public package names and versions to npm.
// Usage: node audit-new-packages.mjs <file with one name@version per line>
import fs from "node:fs"
const list = fs.readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map((line) => {
  const at = line.lastIndexOf("@")
  return { name: line.slice(0, at), version: line.slice(at + 1) }
})
const retry = async (run) => {
  for (let i = 0; i < 6; i++) {
    try {
      const response = await run()
      if (response.ok) return await response.json()
    } catch {}
    await new Promise((done) => setTimeout(done, 1000 * (i + 1)))
  }
  return null
}
const now = Date.now(), day = 24 * 3600e3
const out = { young: [], recent: [], scripts: [], deprecated: [], noIntegrity: [], oddSource: [], failed: [], licenses: {}, bytes: 0, attested: 0 }
for (let i = 0; i < list.length; i += 6) {
  await Promise.all(list.slice(i, i + 6).map(async ({ name, version }) => {
    const doc = await retry(() => fetch(`https://registry.npmjs.org/${name.replace("/", "%2f")}`, { signal: AbortSignal.timeout(20000) }))
    const meta = doc?.versions?.[version], time = doc?.time?.[version]
    if (!meta || !time) return out.failed.push(`${name}@${version}`)
    const age = now - Date.parse(time), id = `${name}@${version}`
    if (age < day) out.young.push(`${id} ${time}`)
    else if (age < 7 * day) out.recent.push(`${id} ${time}`)
    const scripts = ["preinstall", "install", "postinstall"].filter((k) => meta.scripts?.[k])
    if (scripts.length || meta.hasInstallScript) out.scripts.push(`${id} [${scripts}]`)
    if (meta.deprecated) out.deprecated.push(`${id}: ${String(meta.deprecated).slice(0, 80)}`)
    if (!meta.dist?.integrity) out.noIntegrity.push(id)
    if (!String(meta.dist?.tarball).startsWith("https://registry.npmjs.org/")) out.oddSource.push(`${id} ${meta.dist?.tarball}`)
    if (meta.dist?.attestations) out.attested++
    const license = typeof meta.license === "string" ? meta.license : JSON.stringify(meta.license ?? "none")
    ;(out.licenses[license] ??= []).push(id)
    out.bytes += meta.dist?.unpackedSize ?? 0
  }))
}
const body = {}
for (const { name, version } of list) (body[name] ??= []).push(version)
const advisories = await retry(() => fetch("https://registry.npmjs.org/-/npm/v1/security/advisories/bulk", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
}))
console.log("checked:", list.length, "| could not check:", out.failed)
console.log("younger than 24h:", out.young)
console.log("published in the last 7 days:", out.recent)
console.log("install scripts:", out.scripts)
console.log("deprecated:", out.deprecated)
console.log("no checksum:", out.noIntegrity, "| unusual source:", out.oddSource)
console.log("licenses:", Object.fromEntries(Object.entries(out.licenses).map(([k, v]) => [k, v.length > 4 ? v.length : v])))
console.log("total unpacked MB:", (out.bytes / 1e6).toFixed(1), "| with build provenance:", out.attested)
if (advisories === null) console.log("advisories: COULD NOT CHECK")
else {
  const found = Object.entries(advisories).flatMap(([name, items]) => items.map((a) => `${name} ${body[name]} | ${a.severity} | ${a.vulnerable_versions} | ${a.title} | ${a.url}`))
  console.log("known advisories for these versions:", found)
}
