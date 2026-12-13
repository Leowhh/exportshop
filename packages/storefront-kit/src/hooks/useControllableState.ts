import { useCallback, useState } from "react"

export function useControllableState<T>(
  value: T | undefined,
  defaultValue: T,
  onChange?: (value: T) => void
): [T, (next: T | ((previous: T) => T)) => void] {
  const [internal, setInternal] = useState(defaultValue)
  const controlled = value !== undefined
  const current = controlled ? (value as T) : internal

  const setValue = useCallback(
    (next: T | ((previous: T) => T)) => {
      const resolved =
        typeof next === "function" ? (next as (previous: T) => T)(current) : next
      if (!controlled) setInternal(resolved)
      onChange?.(resolved)
    },
    [controlled, current, onChange]
  )

  return [current, setValue]
}
