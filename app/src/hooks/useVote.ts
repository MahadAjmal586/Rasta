import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { api } from '../api/client';
import { storage, type MyVote } from '../lib/storage';

/** "Still there" / "Cleared" for one alert. Remembers this device's vote, and the server counts it once. */
export function useVote(incidentId: number) {
  const qc = useQueryClient();
  const [mine, setMine] = useState<MyVote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let live = true;
    storage.getVotes().then((v) => live && setMine(v[incidentId] ?? null));
    return () => {
      live = false;
    };
  }, [incidentId]);

  const vote = async (up: boolean) => {
    const next: MyVote = up ? 'up' : 'down';
    if (busy || mine === next) return;
    const before = mine;
    setMine(next);
    setBusy(true);
    setError(false);
    try {
      await api.vote(incidentId, up, await storage.deviceId());
      await storage.setVote(incidentId, next);
      void qc.invalidateQueries({ queryKey: ['alerts'] });
    } catch {
      setMine(before);
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return { mine, vote, busy, error };
}
