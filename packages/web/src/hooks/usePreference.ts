import { useEffect, useState } from "preact/hooks"

export function usePreference<T extends string>(key: string, options: readonly T[], fallback: T) {
  const [value, setValue] = useState<T>(fallback)
  // Restore once after hydration so the first client render matches the server.
  useEffect(() => {
    setValue(options.find((value) => value === localStorage.getItem(key)) ?? fallback)
  }, [options, fallback, key])
  const update = (next: T) => {
    setValue(next)
    localStorage.setItem(key, next)
  }
  return [value, update] as const
}
