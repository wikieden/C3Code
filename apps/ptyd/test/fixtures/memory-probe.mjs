// Loaded into ptyd by the soak test (NODE_OPTIONS --import), with C3_MEMORY_PROBE naming a file.
// On SIGUSR2 it makes V8 collect everything it can and adds one JSON line to that file:
//   live: bytes still in use, in V8's heap and outside it (Buffers);
//   youngPeak: the largest young generation since ptyd started.
import { appendFileSync } from "node:fs"
import { getHeapSpaceStatistics, setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"

const file = process.env.C3_MEMORY_PROBE
if (file !== undefined) {
  setFlagsFromString("--expose-gc")
  const collect = runInNewContext("gc")

  let youngPeak = 0
  const young = () => {
    const space = getHeapSpaceStatistics().find((s) => s.space_name === "new_space")
    youngPeak = Math.max(youngPeak, space.space_size)
  }
  setInterval(young, 250).unref()

  process.on("SIGUSR2", () => {
    young()
    // "last-resort" also gives V8's spare pages back to the system; a plain collection keeps them.
    collect({ type: "major", execution: "sync", flavor: "last-resort" })
    const { heapUsed, external } = process.memoryUsage()
    appendFileSync(file, `${JSON.stringify({ live: heapUsed + external, youngPeak })}\n`)
  })
}
