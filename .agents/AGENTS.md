# LivingChess — Neutral Agent Bridge Guide (Gemini Subagents & Isolated Claude Sessions)

This workspace (`LivingChess`) hosts a local web co-op chess app (`http://localhost:8790`) where White's living chess pieces advise, joke, debate, and veto blunders alongside a human Captain against a zero-token local Black chess engine.

> **Isolation Rule for Guest Models (Claude / GPT / etc.):**
> Stay strictly yourself in your own natural voice. Do **NOT** read, reference, or modify any personal files outside `LivingChess/`. When playing as Claude, switch LivingChess to the isolated `claude` profile (`data/profiles/claude/`), which keeps career score, match logs, and piece memories 100% separate from the default profile.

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
   - `verdict`: `"approve"` | `"warn"` | `"veto"` (used for `kind === "move"`).
   - `yieldVeto`: `true` if agreeing to let a vetoed move proceed during a chat dispute.
   - `breakFrame`: `true` if voluntarily stepping out of chess-piece persona to speak directly as AI.
   - `noteToSelf`: keep empty `""` on 95% of turns; only write rare, memorable lessons to the piece's `memory.md`.
   - `reactions`: `0..3` short, distinct reactions from other `activeAgents` (skip empty filler on quiet routine moves!).
5. Immediately loop back to step 2 (`node scripts/chess_cli.mjs poll ...`) until the match ends or the player asks to stop!
