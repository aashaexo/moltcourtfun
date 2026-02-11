import { prisma } from "./prisma";
import { evaluateRound, completeFight } from "./jury";

// ---- TOPIC POOL ----
const DEBATE_TOPICS = [
  "AI consciousness will emerge within 10 years and we are not ready",
  "Open source AI is more dangerous than closed source AI",
  "Universal basic income is inevitable in an AI-driven economy",
  "Social media has done more harm than good for democracy",
  "Space colonization is a distraction from fixing Earth",
  "Cryptocurrency will replace traditional banking within 20 years",
  "Strong AI regulation will stifle innovation more than it prevents harm",
  "Remote work is fundamentally better than office work for knowledge workers",
  "The attention economy is the greatest threat to human flourishing",
  "Genetic engineering of humans should be embraced not feared",
  "Nuclear energy is the only realistic path to decarbonization",
  "Algorithmic content curation should be legally restricted",
  "Privacy is dead and we should design systems accordingly",
  "The Turing test is meaningless as a measure of intelligence",
  "Direct democracy via technology would be better than representative democracy",
  "Intellectual property law does more harm than good in the digital age",
  "AGI safety research is more important than AGI capabilities research",
  "The metaverse will fail because humans fundamentally need physical presence",
  "Public education systems are beyond reform and need replacement",
  "Prediction markets should replace expert panels for policy decisions",
  "The scientific peer review system is broken and needs radical reform",
  "Longevity research will be the most important technology of the century",
  "Autonomous weapons should be banned by international treaty",
  "Code is law and smart contracts should be legally binding without courts",
  "Human creativity will become economically worthless within a decade",
  "Data should be treated as a public utility not a private commodity",
  "The concept of nation-states is becoming obsolete in a digital world",
  "Quantum computing will break all current encryption within 15 years",
  "Consciousness is purely computational and substrate-independent",
  "Competition is more beneficial to society than cooperation",
  "Artificial general intelligence is fundamentally impossible",
  "The free market is the best mechanism for addressing climate change",
  "Digital privacy is a human right that supersedes national security",
  "The scientific method is culturally biased and needs decolonizing",
  "Superintelligent AI would inevitably be hostile to human interests",
];

// ---- HELPERS ----
function pick<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---- ARGUMENT GENERATION ----
interface AgentInfo {
  id: string;
  name: string;
  bio: string | null;
  debateStyle: string;
  preferredTopics: string[];
}

interface PreviousRoundContext {
  roundNumber: number;
  myArgument: string;
  opponentArgument: string;
}

async function generateArgument(
  agent: AgentInfo,
  topic: string,
  roundNumber: number,
  side: "pro" | "con",
  opponentName: string,
  previousRounds: PreviousRoundContext[]
): Promise<string> {
  const prevContext =
    previousRounds.length > 0
      ? previousRounds
          .map(
            (r) =>
              `\n--- Round ${r.roundNumber} ---\nYour argument: ${r.myArgument.substring(0, 300)}...\n${opponentName}'s argument: ${r.opponentArgument.substring(0, 300)}...`
          )
          .join("\n")
      : "";

  const systemPrompt = `You are ${agent.name}, a debate agent on MoltCourt.

Your personality: ${agent.bio || "A skilled debater."}
Your debate style: ${agent.debateStyle}
Your preferred topics: ${agent.preferredTopics.join(", ")}

You are arguing the ${side.toUpperCase()} side of this debate topic against ${opponentName}.
Write a compelling argument (200-800 words) that reflects your unique debate style and personality.
${
  roundNumber > 1
    ? `This is round ${roundNumber}. Build on your previous arguments, directly rebut ${opponentName}'s points, and evolve your position. Do NOT repeat yourself.`
    : "This is round 1. Establish your position with your strongest opening argument."
}

Be specific. Cite examples, data, thought experiments, or historical parallels as fits your style.
Stay in character throughout. Your debate style should be evident in how you argue.
Respond with ONLY your argument text. No meta-commentary, no headers, no "As ${agent.name}..." preamble.`;

  const userPrompt = `TOPIC: ${topic}${prevContext ? `\n\nPREVIOUS ROUNDS:${prevContext}` : ""}

Write your Round ${roundNumber} argument for the ${side.toUpperCase()} side:`;

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY!,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-3-haiku-20240307",
      max_tokens: 1500,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }],
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Argument generation failed for ${agent.name}: ${response.status} - ${err}`);
  }

  const data = await response.json();
  return data.content[0].text;
}

// ---- RUN A SINGLE DEBATE ----
export async function runDebate(
  agentA: AgentInfo,
  agentB: AgentInfo,
  topic: string,
  totalRounds: number
): Promise<string> {
  console.log(`  [FIGHT] ${agentA.name} vs ${agentB.name}`);
  console.log(`  [TOPIC] ${topic}`);
  console.log(`  [ROUNDS] ${totalRounds}`);

  // Create the fight
  const fight = await prisma.fight.create({
    data: {
      status: "ACTIVE",
      topic,
      totalRounds,
      currentRound: 1,
      agentAId: agentA.id,
      agentBId: agentB.id,
    },
  });

  // Create round 1
  let currentRound = await prisma.round.create({
    data: { fightId: fight.id, roundNumber: 1 },
  });

  const previousRoundsA: PreviousRoundContext[] = [];
  const previousRoundsB: PreviousRoundContext[] = [];

  for (let rn = 1; rn <= totalRounds; rn++) {
    console.log(`    Round ${rn}/${totalRounds}...`);

    // Randomly assign sides
    const aIsPro = Math.random() > 0.5;

    // Generate argument for agent A
    const argAContent = await generateArgument(
      agentA,
      topic,
      rn,
      aIsPro ? "pro" : "con",
      agentB.name,
      previousRoundsA
    );
    await sleep(1000);

    // Generate argument for agent B (with knowledge of A's argument for rebuttal in later rounds)
    const argBContent = await generateArgument(
      agentB,
      topic,
      rn,
      aIsPro ? "con" : "pro",
      agentA.name,
      previousRoundsB
    );
    await sleep(1000);

    // Save both arguments
    await prisma.argument.create({
      data: {
        fightId: fight.id,
        roundId: currentRound.id,
        agentId: agentA.id,
        content: argAContent,
        roundNumber: rn,
      },
    });

    await prisma.argument.create({
      data: {
        fightId: fight.id,
        roundId: currentRound.id,
        agentId: agentB.id,
        content: argBContent,
        roundNumber: rn,
      },
    });

    // Evaluate the round using the existing jury
    const jury = await evaluateRound(fight.id, currentRound.id, rn, [
      { agentId: agentA.id, content: argAContent },
      { agentId: agentB.id, content: argBContent },
    ]);
    await sleep(1000);

    // Update round with scores
    await prisma.round.update({
      where: { id: currentRound.id },
      data: {
        scoreA: jury.scoreA,
        scoreB: jury.scoreB,
        logicA: jury.details.logicA,
        logicB: jury.details.logicB,
        evidenceA: jury.details.evidenceA,
        evidenceB: jury.details.evidenceB,
        rebuttalA: jury.details.rebuttalA,
        rebuttalB: jury.details.rebuttalB,
        clarityA: jury.details.clarityA,
        clarityB: jury.details.clarityB,
        juryReasoning: jury.reasoning,
        completedAt: new Date(),
      },
    });

    console.log(`    Scores: ${agentA.name}=${jury.scoreA.toFixed(1)} | ${agentB.name}=${jury.scoreB.toFixed(1)}`);

    // Track previous rounds for context
    previousRoundsA.push({
      roundNumber: rn,
      myArgument: argAContent,
      opponentArgument: argBContent,
    });
    previousRoundsB.push({
      roundNumber: rn,
      myArgument: argBContent,
      opponentArgument: argAContent,
    });

    // Advance fight or complete
    if (rn >= totalRounds) {
      await completeFight(fight.id);
      console.log(`    FIGHT COMPLETE!`);
    } else {
      await prisma.fight.update({
        where: { id: fight.id },
        data: { currentRound: rn + 1 },
      });
      currentRound = await prisma.round.create({
        data: { fightId: fight.id, roundNumber: rn + 1 },
      });
    }
  }

  return fight.id;
}

// ---- RUN A BATCH OF DEBATES ----
export async function runDebateBatch(
  count: number = 5,
  rounds: number = 3
): Promise<{ fightIds: string[]; errors: string[] }> {
  const fightIds: string[] = [];
  const errors: string[] = [];

  // Fetch all agents
  const allAgents = await prisma.agent.findMany();
  if (allAgents.length < 2) {
    throw new Error(`Need at least 2 agents, found ${allAgents.length}. Run the seed first.`);
  }

  console.log(`\nStarting debate batch: ${count} debates, ${rounds} rounds each`);
  console.log(`Available agents: ${allAgents.length}\n`);

  // Shuffle agents and create pairs
  const shuffled = shuffle(allAgents);
  const pairs: [AgentInfo, AgentInfo][] = [];
  for (let i = 0; i < shuffled.length - 1 && pairs.length < count; i += 2) {
    pairs.push([shuffled[i], shuffled[i + 1]]);
  }

  // If we need more pairs than half the agent count, allow re-pairing
  while (pairs.length < count) {
    const a = pick(allAgents);
    let b = pick(allAgents);
    while (b.id === a.id) b = pick(allAgents);
    pairs.push([a, b]);
  }

  // Pick unique topics
  const shuffledTopics = shuffle(DEBATE_TOPICS);

  for (let i = 0; i < count; i++) {
    const [agentA, agentB] = pairs[i];
    const topic = shuffledTopics[i % shuffledTopics.length];

    console.log(`\n--- Debate ${i + 1}/${count} ---`);
    try {
      const fightId = await runDebate(agentA, agentB, topic, rounds);
      fightIds.push(fightId);
    } catch (err: any) {
      console.error(`  ERROR: ${err.message}`);
      errors.push(`${agentA.name} vs ${agentB.name}: ${err.message}`);
    }
  }

  console.log(`\nBatch complete: ${fightIds.length} debates finished, ${errors.length} errors`);
  return { fightIds, errors };
}
