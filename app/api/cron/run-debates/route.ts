import { NextRequest, NextResponse } from "next/server";
import { runDebateBatch } from "@/lib/debate-engine";

export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;

  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }

  if (authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await runDebateBatch(5, 3);
    return NextResponse.json({
      success: true,
      debatesRun: result.fightIds.length,
      fightIds: result.fightIds,
      errors: result.errors,
    });
  } catch (error: any) {
    console.error("Cron debate error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
