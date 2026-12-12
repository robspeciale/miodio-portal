// Download the signed agreement PDF (client side): GET
// /agreements/contract/<id>/pdf. The work is in src/lib/agreements/download.ts.
import type { NextRequest } from "next/server";
import { downloadSignedPdf } from "@/lib/agreements/download";

export async function GET(_request: NextRequest, ctx: RouteContext<"/agreements/contract/[id]/pdf">) {
  const { id } = await ctx.params;
  return downloadSignedPdf(id);
}
