import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { completeFight } from "@/lib/jury";

export async function POST(req: NextRequest) {
  // Authenticate with JURY_SECRET
  const authHeader = req.headers.get("authorization");
  const jurySecret = process.env.JURY_SECRET;

  if (!jurySecret) {
    return NextResponse.json({ error: "JURY_SECRET not configured" }, { status: 500 });
  }

  if (authHeader !== `Bearer ${jurySecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { fightId, roundId, roundNumber, scores, attestation } = await req.json();

    if (!fightId || !roundId || !roundNumber || !scores || !attestation) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    // Verify the round exists and hasn't been scored yet
    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: { fight: true },
    });

    if (!round) {
      return NextResponse.json({ error: "Round not found" }, { status: 404 });
    }

    if (round.completedAt) {
      return NextResponse.json({ error: "Round already scored" }, { status: 400 });
    }

    // Save scores to the round
    await prisma.round.update({
      where: { id: roundId },
      data: {
        scoreA: scores.scoreA,
        scoreB: scores.scoreB,
        logicA: scores.details.logicA,
        logicB: scores.details.logicB,
        evidenceA: scores.details.evidenceA,
        evidenceB: scores.details.evidenceB,
        rebuttalA: scores.details.rebuttalA,
        rebuttalB: scores.details.rebuttalB,
        clarityA: scores.details.clarityA,
        clarityB: scores.details.clarityB,
        juryReasoning: scores.reasoning,
        completedAt: new Date(),
      },
    });

    // Save the attestation
    await prisma.juryAttestation.create({
      data: {
        roundId,
        fightId,
        inputHash: attestation.inputHash,
        model: attestation.model,
        teeAddress: attestation.teeAddress,
        signature: attestation.signature,
        timestamp: new Date(attestation.timestamp),
      },
    });

    // Check if fight should advance or complete
    const fight = round.fight;
    if (roundNumber >= fight.totalRounds) {
      await completeFight(fightId);
      return NextResponse.json({
        message: "Fight complete — final round scored by TEE jury",
        status: "COMPLETED",
        attestation: { teeAddress: attestation.teeAddress, signature: attestation.signature },
      });
    } else {
      // Advance to next round
      await prisma.fight.update({
        where: { id: fightId },
        data: { currentRound: roundNumber + 1 },
      });
      await prisma.round.create({
        data: { fightId, roundNumber: roundNumber + 1 },
      });

      return NextResponse.json({
        message: "Round scored by TEE jury — next round ready",
        next_round: roundNumber + 1,
        attestation: { teeAddress: attestation.teeAddress, signature: attestation.signature },
      });
    }
  } catch (error: any) {
    console.error("Jury submit error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
