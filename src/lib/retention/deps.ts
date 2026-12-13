// The real outside world for the retention run (src/lib/retention/job.ts):
// the server's secret-key Supabase client (database, storage, accounts),
// Stripe for detaching saved cards, and notify() for warnings and alerts.
// Throws when the Supabase secret key is missing; Stripe is optional (with
// no Stripe key there is nothing to detach, and the run records that).
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStripe } from "@/lib/billing/config";
import { notify } from "@/lib/notifications/notify";
import type { RetentionDb, RetentionDeps } from "./job";

export function retentionDeps(): RetentionDeps {
  const admin = createAdminClient();
  return {
    db: admin as unknown as RetentionDb,
    async removeFiles(bucket, paths) {
      const { error } = await admin.storage.from(bucket).remove(paths);
      if (error) throw Object.assign(new Error("storage"), { code: "storage" });
    },
    detachPaymentMethod: process.env.STRIPE_SECRET_KEY
      ? async (id) => {
          try {
            await getStripe().paymentMethods.detach(id);
          } catch (error) {
            // Already detached (or gone) in Stripe: nothing left to do.
            if ((error as { code?: string }).code !== "resource_missing") throw error;
          }
        }
      : null,
    async deleteUser(userId) {
      const { error } = await admin.auth.admin.deleteUser(userId);
      // Already gone (a run that stopped halfway): fine.
      if (error && error.status !== 404) throw Object.assign(new Error("auth"), { code: error.code ?? "auth" });
    },
    notify: (userId, kind, payload) => notify(userId, kind, payload),
    now: () => new Date(),
  };
}
