// A fake agent for ptyd tests: prints "tick <n>" every TICK_MS, answers each input line
// with "got: <line>", and with BURST set prints that many characters per tick.
const tick = Number(process.env.TICK_MS ?? 50)
const burst = Number(process.env.BURST ?? 0)
let n = 0
setInterval(() => {
  process.stdout.write(`tick ${n++}\n${burst > 0 ? "x".repeat(burst) + "\n" : ""}`)
}, tick)
process.stdin.setEncoding("utf8")
process.stdin.on("data", (text) => {
  for (const line of text.split(/\r?\n|\r/).filter(Boolean)) process.stdout.write(`got: ${line}\n`)
})
