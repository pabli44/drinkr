import { NextRequest, NextResponse } from "next/server";
import { expirePendingOrders } from "@/lib/order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isAuthorized(request: NextRequest): boolean {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return false;

  const authHeader = request.headers.get("authorization");
  return authHeader === `Bearer ${cronSecret}`;
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }

  try {
    const expired = await expirePendingOrders();
    return NextResponse.json({ expired });
  } catch (error) {
    console.error("[expire-orders-cron]", error);
    return NextResponse.json(
      { error: "Error al expirar reservas" },
      { status: 500 }
    );
  }
}
