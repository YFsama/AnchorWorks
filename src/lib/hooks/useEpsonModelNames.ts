import { useEffect, useState } from 'react';
import { ensureEpsonModelDatabase, epsonModelNames, subscribeEpsonModelDatabase } from '../epsonModels';

/**
 * Every known Epson model name, sorted — and the extended model table loaded
 * while the caller is mounted (it is a separate chunk, so the startup bundle
 * stays small). The list updates once that chunk has arrived.
 */
export function useEpsonModelNames(): string[] {
  const [names, setNames] = useState(epsonModelNames);
  useEffect(() => {
    const off = subscribeEpsonModelDatabase(() => setNames(epsonModelNames()));
    void ensureEpsonModelDatabase();
    return off;
  }, []);
  return names;
}
