// O3 test program: sets some terminal modes, asks its terminal three questions (whether it
// reads status reports, what kind of terminal it is, where the cursor is), prints the answers it got, then waits for "q".
process.stdin.setRawMode(true)
let got = ""
let printed = false
const print = () => {
  if (printed) return
  printed = true
  process.stdout.write(`\r\nanswers=${JSON.stringify(got)}\r\n`)
}
process.stdin.on("data", (d) => {
  const text = d.toString()
  if (printed && text.includes("q")) process.exit(0)
  if (!printed) got += text
  if (/c/.test(got) && /R/.test(got)) setTimeout(print, 300)
})
process.stdout.write(
  "\x1b[?1049h\x1b[?2004h\x1b[?1006h\x1b[?1000h\x1b[?1000l\x1b=\x1b]7501;?\x07\x1b[c\x1b[3;5H\x1b[6n",
)
setTimeout(print, 5000)
