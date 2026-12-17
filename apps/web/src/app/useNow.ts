import { useEffect, useState } from "react"

/** The time, brought up to date when `next` is reached (the moment it next changes what is shown). */
export const useNow = (next: (now: number) => number | null): number => {
  const [now, setNow] = useState(() => Date.now())
  const at = next(now)
  useEffect(() => {
    if (at === null) return
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(at - Date.now(), 0) + 10, 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [at, now])
  return now
}
