import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { fieldVisitsApi, type FieldHome } from './field-visits-api';

/**
 * This person's field-visit state, fresh whenever the screen using it comes
 * into view. `home` is null when they don't record field visits: the
 * server's rule, the same as the website's home card (never owners, only
 * the people the company's rules include, and only with the module on).
 * Nothing is shown while it loads or when it can't be loaded.
 */
export function useFieldHome() {
  const [home, setHome] = useState<FieldHome | null>(null);

  const reload = useCallback(async () => {
    const res = await fieldVisitsApi.load();
    if (res.ok) setHome(res.home);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  return { home, reload };
}
