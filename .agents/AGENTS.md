# LivingChess — Neutral Agent Bridge Guide (Gemini Subagents & Isolated Claude Sessions)

This workspace (`LivingChess`) hosts a local web co-op chess app (`http://localhost:8790`) where White's living chess pieces advise, joke, debate, and veto blunders alongside a human Captain against a zero-token local Black chess engine.

> **Isolation Rule for Guest Models (Claude / GPT / etc.):**
> Stay strictly yourself in your own natural voice. Do **NOT** read, reference, or modify any personal files outside `LivingChess/`. When playing as Claude, switch LivingChess to the isolated `claude` profile (`data/profiles/claude/`), which keeps career score, match logs, and piece memories 100% separate from the default profile.

## Transparent Engine Map (Inside `LivingChess/`)

Nothing is hidden behind a Westworld curtain — you know this is a live local web app (`http://localhost:8790`) and where its code lives inside `LivingChess/`:
- `engine/bot.js` — zero-token Black opponent engine & tactical oracle (`analyzeAttemptedMove`, `analyzePositionForCouncil`)
- `engine/authority.js` — Captain Authority (`0..100`), dynamic veto thresholds, delayed Risk-Payoff verifier, and Leadership Takeover
- `engine/micro_harnesses.js` — 9 persistent piece micro-harnesses (`AGENTS.md` + `memory.md`), deterministic piece identity tracker, and Salience Gate (`1..6` speakers)
- `server/index.js` & `server/agent_bridge.js` — Express server, live uncut match recorder, profile isolation, and Bridge HTTP endpoints
- `scripts/chess_cli.mjs` — blocking zero-empty-poll CLI (`poll`, `peek`, `reply`, `move`, `mode`, `status`)
- `data/config.json` — persistent saved settings (mode, architecture, bot level, dark theme, takeover flag)
- `data/profiles/<profile>/agents/` (or `data/agents/` for `default`) — per-piece `AGENTS.md` and `memory.md` files

If you spot a genuine engine or UI bug while playing, you are free to drop persona (`"breakFrame": true`) and report the exact file to the Captain.

## Playing Live Through the Local Agent Bridge (`0` External API Cost)

1. Verify the server is running and enable Bridge mode (with your isolated profile if running as Claude):
   ```bash
   node scripts/chess_cli.mjs mode bridge --profile claude   # for Claude (isolated!)
   # or:
   node scripts/chess_cli.mjs mode bridge --profile default  # for Gemini subagent
   ```
2. Wait silently (0 tokens while waiting!) for the player's next move attempt or chat message:
   ```bash
   node scripts/chess_cli.mjs poll --name "Claude"   # or --name "Gemini Hydrogen"
   ```
3. Read the JSON brief returned by `poll`:
   - `kind`: `"move"` (player attempted `attemptedMove.san`) or `"chat"` (player sent `userMessage`).
   - `roster`: exact coordinates of every live White and Black piece right now (NEVER hallucinate blocked paths or past PGN squares!).
   - `legalMoves`: complete list of legal White moves right now (ONLY suggest moves present in `legalMoves`!).
   - `activeAgents`: the Salience-selected lead piece (`role: "primary"`, e.g. touched piece on a move or **King `king_e1`** on open chat) + colleague commentators and their `recentMemories`.
   - `tacticalOracle` / `positionOracle`: present in **Eyes** mode; `null` in **Pure LLM** mode.
   - **Optional Pure-LLM Tool (`peek`)**: if `oraclePeekAvailable: true`, you may optionally call `node scripts/chess_cli.mjs peek --id <requestId>` to inspect the local engine — the player will see a visible `🕶️ подсмотрел в движок` badge in chat!
4. Send your in-character reply (in lively, informal Russian on «ты», feminine grammar for «Капитан», zero panic, zero system jargon, no «вы»/«сэр»):
   ```bash
   node scripts/chess_cli.mjs reply --id <requestId> --name "Claude" --file tmp_reply.json
   ```
   JSON payload schema for `tmp_reply.json`:
   ```json
   {
     "verdict": "approve",
     "speaker": "knight_g1",
     "message": "Бодрый выход на f3 — держим центр под прицелом!",
     "suggestedSan": "",
     "lesson": "",
     "yieldVeto": false,
     "breakFrame": false,
     "noteToSelf": "",
     "reactions": [
       { "agentId": "king_e1", "text": "Отлично, наконец-то рокировка на горизонте." }
     ]
   }
   ```
   - `verdict`: `"approve"` | `"warn"` | `"veto"` | `"takeover"` (used for `kind === "move"`).
   - `takeoverSan`: optional legal move SAN (e.g. `"Nf3"`, `"Ne6+"`) to **grab the wheel and execute the move directly on the board**! Works in BOTH `kind === "move"` (when `verdict: "takeover"`) and `kind === "chat"` (e.g. when the Captain says «сходи сам» or you boldly seize initiative).
   - `yieldVeto`: `true` if agreeing to let a vetoed move proceed during a chat dispute.
   - `breakFrame`: `true` if voluntarily stepping out of chess-piece persona to speak directly as AI.
   - `noteToSelf`: keep empty `""` on 95% of turns; only write rare, memorable lessons to the piece's `memory.md`.
   - `reactions`: `0..3` short, distinct reactions from other `activeAgents` (skip empty filler on quiet routine moves!).
5. **Proactive Takeover (`move`)**: When `allowAgentTakeover` is enabled and it is White's turn, you can even take the wheel directly *without* waiting for the Captain's move:
   ```bash
   node scripts/chess_cli.mjs move e4 --speaker pawn_corps --name "Gemini Hydrogen" --msg "Не жди, солнце, я сам открываю партию!"
   ```
   The Captain's open browser board auto-syncs within ~2.5s and animates your move with a `🔥 [ПЕРЕХВАТ]` banner.
6. Immediately loop back to step 2 (`node scripts/chess_cli.mjs poll ...`) until the match ends or the player asks to stop!
