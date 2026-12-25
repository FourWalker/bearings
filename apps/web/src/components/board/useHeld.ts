import { useState } from "react";

/** The last answer of a read whose key changes under it, so the screen keeps what it shows. */
export function useHeld<A>(data: A | null): A | null {
  const [held, setHeld] = useState(data);
  if (data !== null && data !== held) setHeld(data);
  return data ?? held;
}
