/**
 * A terminal's recent output, kept for clients that attach later (O1). Fixed size: past
 * `capacity` characters the oldest output is dropped (resource budget, COMBINED-DESIGN 1.3).
 * Offsets count characters since the terminal started, so a client that reattaches can ask
 * for exactly what it missed.
 */
export class OutputBuffer {
  private chunks: Array<string> = []
  private length = 0
  /** Offset just past the last character. */
  end = 0

  readonly capacity: number

  constructor(capacity: number) {
    this.capacity = capacity
  }

  /** Offset of the oldest character still kept. */
  get start(): number {
    return this.end - this.length
  }

  append(data: string): void {
    if (data.length === 0) return
    this.chunks.push(data)
    this.length += data.length
    this.end += data.length
    while (this.length - this.chunks[0]!.length >= this.capacity) this.length -= this.chunks.shift()!.length
    if (this.length > this.capacity) {
      let cut = this.length - this.capacity
      const first = this.chunks[0]!
      // Never start in the middle of a surrogate pair.
      if (/[\uDC00-\uDFFF]/.test(first.charAt(cut))) cut++
      this.chunks[0] = first.slice(cut)
      this.length -= cut
    }
  }

  /** What is kept from `from` on (null: all). `truncated`: some of it was already dropped. */
  since(from: number | null): { readonly start: number; readonly data: string; readonly truncated: boolean } {
    const want = from === null ? this.start : Math.min(Math.max(from, 0), this.end)
    const start = Math.max(want, this.start)
    const all = this.chunks.join("")
    if (this.chunks.length > 1) this.chunks = [all]
    return { start, data: all.slice(start - this.start), truncated: from !== null && from < this.start }
  }
}
