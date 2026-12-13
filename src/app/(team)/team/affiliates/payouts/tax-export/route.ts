// GET /team/affiliates/payouts/tax-export?year=2026
// The accountant's CSV for one tax year: cash paid to each referrer with
// their W-9 details and FULL tax ID (opened from the vault only here), so
// the accountant can file the 1099-NECs.
//
// Needs billing.settings (superadmins) after two-factor; the database
// function refuses everyone else and writes an audit entry for each
// download (payouts.tax_export). The file is never cached.
import { type NextRequest } from "next/server";
import { getAuth } from "@/lib/auth/session";
import { exportCsv } from "@/lib/payouts/tax-forms";

export async function GET(request: NextRequest) {
  const auth = await getAuth();
  if (!auth.state.signedIn || !auth.state.staffRole || auth.state.aal !== "aal2" || auth.state.viewingAs) {
    return new Response("Not allowed", { status: 403 });
  }
  const year = Number(request.nextUrl.searchParams.get("year"));
  if (!Number.isInteger(year) || year < 2026 || year > 2100) return new Response("Bad year", { status: 400 });
  const csv = await exportCsv(auth.supabase, year);
  if (csv === null) return new Response("Not allowed", { status: 403 });
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="miodio-1099-${year}.csv"`,
      "cache-control": "no-store",
    },
  });
}
