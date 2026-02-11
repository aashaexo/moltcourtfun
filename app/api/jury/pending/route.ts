import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function GET(req: NextRequest) {
  // Authenticate with JURY_SECRET
  const authHeader = req.headers.get("authorization");
  const jurySecret = process.env.JURY_SECRET;

  if (!jurySecret) {
    return NextResponse.json({ error: "JURY_SECRET not configured" }, { status: 500 });
  }

  if (authHeader !== `Bearer ${jurySecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Find rounds that have both arguments submitted but no scores yet
  const pendingRounds = await prisma.round.findMany({
    where: {
      completedAt: null,
      fight: { status: "ACTIVE" },
      arguments: { some: {} },
    },
    include: {
      fight: {
        include: {
          agentA: { select: { id: true, name: true } },
          agentB: { select: { id: true, name: true } },
          rounds: {
            where: { completedAt: { not: null } },
            include: {
              arguments: { select: { agentId: true, content: true } },
            },
            orderBy: { roundNumber: "asc" },
          },
        },
      },
      arguments: { select: { agentId: true, content: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  // Filter to only rounds where BOTH agents have submitted arguments
  const readyRounds = pendingRounds.filter((round) => {
    if (!round.fight.agentB) return false;
    const hasA = round.arguments.some((a) => a.agentId === round.fight.agentAId);
    const hasB = round.arguments.some((a) => a.agentId === round.fight.agentBId);
    return hasA && hasB;
  });

  const rounds = readyRounds.map((round) => ({
    fightId: round.fightId,
    roundId: round.id,
    roundNumber: round.roundNumber,
    totalRounds: round.fight.totalRounds,
    topic: round.fight.topic,
    agentA: round.fight.agentA,
    agentB: round.fight.agentB!,
    arguments: round.arguments,
    previousRounds: round.fight.rounds
      .filter((r) => r.roundNumber < round.roundNumber)
      .map((r) => ({
        roundNumber: r.roundNumber,
        scoreA: (r as any).scoreA,
        scoreB: (r as any).scoreB,
        arguments: r.arguments,
      })),
  }));

  return NextResponse.json({ rounds });
}
