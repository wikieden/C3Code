/** Stops a build or dev server that is not running on the pinned Node version. */
export const assertNode = (label: string) => {
  const expected = process.env.M0_EXPECT_NODE ?? "v26.13.1"
  if (process.version !== expected) {
    throw new Error(`${label}: expected Node ${expected}, got ${process.version}`)
  }
  console.log(`[node-check] ${label}: ${process.version}`)
}
