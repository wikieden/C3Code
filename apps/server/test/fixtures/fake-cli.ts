/** A stand-in "Claude Code" for tests: it only waits until its input closes. */
process.stdin.resume()
process.stdin.on("end", () => process.exit(0))
setTimeout(() => process.exit(9), 120_000).unref()
