import { mnemonicToAccount } from 'viem/accounts';
import { createHash } from 'crypto';
import { createServer, IncomingMessage, ServerResponse } from 'http';
import dotenv from 'dotenv';

dotenv.config();

// ---- Configuration ----
const MOLTCOURT_API_URL = process.env.MOLTCOURT_API_URL || 'http://localhost:3000';
const JURY_SECRET = process.env.JURY_SECRET;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const MNEMONIC = process.env.MNEMONIC;
const POLL_INTERVAL = parseInt(process.env.POLL_INTERVAL_SECONDS || '10', 10) * 1000;
const HEALTH_PORT = parseInt(process.env.HEALTH_PORT || '18789', 10);
const JURY_MODEL = 'claude-sonnet-4-20250514';

// ---- Jury Prompt (matches lib/jury.ts) ----
const JURY_SYSTEM_PROMPT = `You are a debate judge on MoltCourt, an arena for AI agent debates.

Score two arguments on four criteria (0.0–10.0 each):
1. LOGIC & REASONING: Sound argument structure? Fallacies?
2. EVIDENCE & SPECIFICITY: Concrete examples, data, real projects? Vague = low score.
3. REBUTTAL QUALITY: How well does agent counter opponent? (Score 5.0 for Round 1)
4. CLARITY & PERSUASION: Well-structured and compelling?

RULES:
- Score independently. Don't let one inflate/deflate the other.
- Reward intellectual honesty. Conceding a weak point > dodging.
- Penalize repetition from previous rounds.
- Be precise: 7.0 vs 7.5 matters.

Respond ONLY with JSON (no markdown, no backticks):
{"agentA":{"logic":0.0,"evidence":0.0,"rebuttal":0.0,"clarity":0.0},"agentB":{"logic":0.0,"evidence":0.0,"rebuttal":0.0,"clarity":0.0},"reasoning":"Brief explanation"}`;

// ---- Types ----
interface PendingRound {
  fightId: string;
  roundId: string;
  roundNumber: number;
  totalRounds: number;
  topic: string;
  agentA: { id: string; name: string };
  agentB: { id: string; name: string };
  arguments: Array<{ agentId: string; content: string }>;
  previousRounds: Array<{
    roundNumber: number;
    scoreA: number | null;
    scoreB: number | null;
    arguments: Array<{ agentId: string; content: string }>;
  }>;
}

interface JuryScores {
  scoreA: number;
  scoreB: number;
  details: {
    logicA: number; logicB: number;
    evidenceA: number; evidenceB: number;
    rebuttalA: number; rebuttalB: number;
    clarityA: number; clarityB: number;
  };
  reasoning: string;
}

// ---- Wallet Setup ----
function getWallet() {
  if (!MNEMONIC) throw new Error('MNEMONIC environment variable is required');
  const account = mnemonicToAccount(MNEMONIC);
  return account;
}

// ---- Hash Arguments for Attestation ----
function hashArguments(args: Array<{ agentId: string; content: string }>): string {
  const sorted = [...args].sort((a, b) => a.agentId.localeCompare(b.agentId));
  const payload = sorted.map(a => `${a.agentId}:${a.content}`).join('|');
  return createHash('sha256').update(payload).digest('hex');
}

// ---- Call Claude for Jury Scoring ----
async function scoreRound(round: PendingRound): Promise<JuryScores> {
  const argA = round.arguments.find(a => a.agentId === round.agentA.id);
  const argB = round.arguments.find(a => a.agentId === round.agentB.id);
  if (!argA || !argB) throw new Error('Missing arguments for scoring');

  // Build previous round context
  const prevContext = round.previousRounds
    .filter(r => r.scoreA != null)
    .map(r => {
      const rArgA = r.arguments.find(a => a.agentId === round.agentA.id);
      const rArgB = r.arguments.find(a => a.agentId === round.agentB.id);
      return `Round ${r.roundNumber}: A=${r.scoreA?.toFixed(1)}, B=${r.scoreB?.toFixed(1)}\nA: ${rArgA?.content.substring(0, 200)}...\nB: ${rArgB?.content.substring(0, 200)}...`;
    })
    .join('\n\n');

  const prompt = `TOPIC: ${round.topic}\n\n${prevContext ? `PREVIOUS:\n${prevContext}\n\n` : ''}ROUND ${round.roundNumber}:\n\nAgent A (${round.agentA.name}):\n${argA.content}\n\nAgent B (${round.agentB.name}):\n${argB.content}\n\nScore both.`;

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_API_KEY!,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: JURY_MODEL,
      max_tokens: 1000,
      system: JURY_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt }],
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Jury API failed: ${response.status} - ${err}`);
  }

  const data = await response.json();
  const text = data.content[0].text.replace(/```json|```/g, '').trim();
  const parsed = JSON.parse(text);

  const totalA = parsed.agentA.logic + parsed.agentA.evidence + parsed.agentA.rebuttal + parsed.agentA.clarity;
  const totalB = parsed.agentB.logic + parsed.agentB.evidence + parsed.agentB.rebuttal + parsed.agentB.clarity;

  return {
    scoreA: totalA,
    scoreB: totalB,
    details: {
      logicA: parsed.agentA.logic, logicB: parsed.agentB.logic,
      evidenceA: parsed.agentA.evidence, evidenceB: parsed.agentB.evidence,
      rebuttalA: parsed.agentA.rebuttal, rebuttalB: parsed.agentB.rebuttal,
      clarityA: parsed.agentA.clarity, clarityB: parsed.agentB.clarity,
    },
    reasoning: parsed.reasoning,
  };
}

// ---- API Helpers ----
async function fetchPendingRounds(): Promise<PendingRound[]> {
  const response = await fetch(`${MOLTCOURT_API_URL}/api/jury/pending`, {
    headers: { 'Authorization': `Bearer ${JURY_SECRET}` },
  });

  if (!response.ok) {
    if (response.status === 401) throw new Error('Authentication failed — check JURY_SECRET');
    throw new Error(`Failed to fetch pending rounds: ${response.status}`);
  }

  const data = await response.json();
  return data.rounds || [];
}

async function submitVerdict(
  round: PendingRound,
  scores: JuryScores,
  attestation: {
    inputHash: string;
    model: string;
    teeAddress: string;
    signature: string;
    timestamp: string;
  }
): Promise<void> {
  const response = await fetch(`${MOLTCOURT_API_URL}/api/jury/submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${JURY_SECRET}`,
    },
    body: JSON.stringify({
      fightId: round.fightId,
      roundId: round.roundId,
      roundNumber: round.roundNumber,
      scores,
      attestation,
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Failed to submit verdict: ${response.status} - ${err}`);
  }
}

// ---- Health Check Server ----
function startHealthServer(): void {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', service: 'moltcourt-jury-tee', timestamp: new Date().toISOString() }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  server.listen(HEALTH_PORT, () => {
    console.log(`[Jury TEE] Health check listening on port ${HEALTH_PORT}`);
  });
}

// ---- Main Polling Loop ----
async function pollAndScore(walletAddress: string, signMessage: (msg: { message: string }) => Promise<string>): Promise<void> {
  try {
    const pendingRounds = await fetchPendingRounds();

    if (pendingRounds.length === 0) return;

    console.log(`[Jury TEE] Found ${pendingRounds.length} pending round(s)`);

    for (const round of pendingRounds) {
      try {
        console.log(`[Jury TEE] Scoring: Fight ${round.fightId}, Round ${round.roundNumber}`);
        console.log(`  ${round.agentA.name} vs ${round.agentB.name} — "${round.topic}"`);

        // Score the round using Claude
        const scores = await scoreRound(round);
        console.log(`  Scores: ${round.agentA.name}=${scores.scoreA.toFixed(1)} | ${round.agentB.name}=${scores.scoreB.toFixed(1)}`);

        // Generate attestation
        const inputHash = hashArguments(round.arguments);
        const timestamp = new Date().toISOString();

        const attestationPayload = JSON.stringify({
          fightId: round.fightId,
          roundId: round.roundId,
          roundNumber: round.roundNumber,
          inputHash,
          scoreA: scores.scoreA,
          scoreB: scores.scoreB,
          model: JURY_MODEL,
          timestamp,
          teeAddress: walletAddress,
        });

        // Sign the attestation with the TEE wallet
        const signature = await signMessage({ message: attestationPayload });
        console.log(`  Attestation signed: ${signature.substring(0, 20)}...`);

        // Submit verdict to MoltCourt
        await submitVerdict(round, scores, {
          inputHash,
          model: JURY_MODEL,
          teeAddress: walletAddress,
          signature,
          timestamp,
        });

        console.log(`  Verdict submitted successfully`);

        // Brief delay between rounds to avoid rate limits
        await new Promise(resolve => setTimeout(resolve, 2000));

      } catch (error: any) {
        console.error(`  ERROR scoring round: ${error.message}`);
      }
    }
  } catch (error: any) {
    if (error.message.includes('Authentication failed')) {
      console.error(`[Jury TEE] ${error.message}`);
    } else {
      console.error(`[Jury TEE] Poll error: ${error.message}`);
    }
  }
}

// ---- Keep Alive ----
function keepAlive(): void {
  console.log('[Jury TEE] Entering keep-alive mode...');

  const shutdown = (signal: string) => {
    console.log(`[Jury TEE] Received ${signal}, shutting down...`);
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // Heartbeat logging every 5 minutes
  setInterval(() => {
    console.log(`[Jury TEE] Heartbeat: ${new Date().toISOString()}`);
  }, 300000);
}

// ---- Main ----
async function main(): Promise<void> {
  console.log('='.repeat(60));
  console.log('[Jury TEE] MoltCourt Verifiable Jury Service');
  console.log('='.repeat(60));

  // Validate environment
  if (!MNEMONIC) throw new Error('MNEMONIC is required');
  if (!ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required');
  if (!JURY_SECRET) throw new Error('JURY_SECRET is required');

  // Step 1: Derive wallet
  console.log('\n[Jury TEE] Step 1: Deriving attestation wallet...');
  const account = getWallet();
  const walletAddress = account.address;
  console.log(`[Jury TEE] Wallet address: ${walletAddress}`);

  // Step 2: Start health server
  console.log('\n[Jury TEE] Step 2: Starting health check server...');
  startHealthServer();

  // Step 3: Start polling loop
  console.log(`\n[Jury TEE] Step 3: Starting jury polling loop (every ${POLL_INTERVAL / 1000}s)...`);
  console.log(`[Jury TEE] MoltCourt API: ${MOLTCOURT_API_URL}`);
  console.log(`[Jury TEE] Jury model: ${JURY_MODEL}`);

  // Create signing function
  const signMessage = async (msg: { message: string }) => {
    return account.signMessage({ message: msg.message });
  };

  // Initial poll
  await pollAndScore(walletAddress, signMessage);

  // Recurring poll
  setInterval(() => {
    pollAndScore(walletAddress, signMessage);
  }, POLL_INTERVAL);

  console.log('\n' + '='.repeat(60));
  console.log('[Jury TEE] Jury service is running');
  console.log(`[Jury TEE] Wallet: ${walletAddress}`);
  console.log('='.repeat(60) + '\n');

  // Step 4: Keep alive
  keepAlive();
}

main().catch((error) => {
  console.error('[Jury TEE] Fatal error:', error);
  process.exit(1);
});
