import { useCallback, useEffect, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { syncEncryptedCloudVault } from "@/lib/data/encryptedCloudVault";
import {
  CLOUD_SYNC_CONFIG_CHANGED_EVENT,
  LOCAL_VAULT_CHANGED_EVENT,
  getCloudSyncPassphrase,
} from "@/lib/local/vault";

/**
 * The encrypted local vault is itself the durable offline queue. We upload a
 * fresh encrypted snapshot when local data changes and the device is online.
 * Sync is foreground-only and only runs while the local vault is unlocked.
 */
export const useEncryptedCloudSync = (): void => {
  const syncing = useRef(false);
  const rerun = useRef(false);
  const debounceTimer = useRef<number | null>(null);
  const retryTimer = useRef<number | null>(null);
  const retryDelay = useRef(5_000);

  const syncNow = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.onLine) return;
    if (syncing.current) {
      rerun.current = true;
      return;
    }

    syncing.current = true;
    try {
      const passphrase = await getCloudSyncPassphrase();
      if (!passphrase) return;

      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session) return;

      await syncEncryptedCloudVault(passphrase);
      retryDelay.current = 5_000;
      if (retryTimer.current !== null) {
        window.clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    } catch (error) {
      // Local writes are already committed in the encrypted IndexedDB vault.
      // A later online/focus/change event retries without discarding anything.
      console.warn("Encrypted cloud sync is pending:", error);
      if (navigator.onLine && retryTimer.current === null) {
        const delay = retryDelay.current;
        retryDelay.current = Math.min(60_000, retryDelay.current * 2);
        retryTimer.current = window.setTimeout(() => {
          retryTimer.current = null;
          void syncNow();
        }, delay);
      }
    } finally {
      syncing.current = false;
      if (rerun.current) {
        rerun.current = false;
        window.setTimeout(() => void syncNow(), 750);
      }
    }
  }, []);

  useEffect(() => {
    const scheduleSync = () => {
      if (debounceTimer.current !== null) window.clearTimeout(debounceTimer.current);
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
      debounceTimer.current = window.setTimeout(() => {
        debounceTimer.current = null;
        void syncNow();
      }, 900);
    };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") scheduleSync();
    };

    window.addEventListener(LOCAL_VAULT_CHANGED_EVENT, scheduleSync);
    window.addEventListener(CLOUD_SYNC_CONFIG_CHANGED_EVENT, scheduleSync);
    window.addEventListener("online", scheduleSync);
    window.addEventListener("focus", scheduleSync);
    document.addEventListener("visibilitychange", handleVisibility);

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session) scheduleSync();
    });
    scheduleSync();

    return () => {
      if (debounceTimer.current !== null) window.clearTimeout(debounceTimer.current);
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
      window.removeEventListener(LOCAL_VAULT_CHANGED_EVENT, scheduleSync);
      window.removeEventListener(CLOUD_SYNC_CONFIG_CHANGED_EVENT, scheduleSync);
      window.removeEventListener("online", scheduleSync);
      window.removeEventListener("focus", scheduleSync);
      document.removeEventListener("visibilitychange", handleVisibility);
      authListener.subscription.unsubscribe();
    };
  }, [syncNow]);
};
