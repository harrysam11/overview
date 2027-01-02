import { useCallback, useEffect, useRef } from "react";
import {
  CLOUD_SYNC_CONFIG_CHANGED_EVENT,
  LOCAL_VAULT_CHANGED_EVENT,
  getCloudSyncPassphrase,
} from "@/lib/local/vault";

/**
 * Optional encrypted cloud sync for a local-first vault.
 *
 * IMPORTANT: Supabase modules are dynamically imported only after a cloud
 * sync passphrase has been configured. This keeps the local-only app bootable
 * without Supabase environment variables (which are intentionally optional).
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

      // Do not evaluate the Supabase client during React's initial module load.
      // Local Termux installs intentionally work without cloud credentials.
      const [{ supabase }, { syncEncryptedCloudVault }] = await Promise.all([
        import("@/integrations/supabase/client"),
        import("@/lib/data/encryptedCloudVault"),
      ]);

      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session) return;

      await syncEncryptedCloudVault(passphrase);
      retryDelay.current = 5_000;
      if (retryTimer.current !== null) {
        window.clearTimeout(retryTimer.current);
        retryTimer.current = null;
      }
    } catch (error) {
      // Local writes are already committed in the encrypted vault.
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

    return () => {
      if (debounceTimer.current !== null) window.clearTimeout(debounceTimer.current);
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
      window.removeEventListener(LOCAL_VAULT_CHANGED_EVENT, scheduleSync);
      window.removeEventListener(CLOUD_SYNC_CONFIG_CHANGED_EVENT, scheduleSync);
      window.removeEventListener("online", scheduleSync);
      window.removeEventListener("focus", scheduleSync);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [syncNow]);
};
