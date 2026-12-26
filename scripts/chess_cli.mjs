#!/usr/bin/env node
/**
 * LivingChess — Cross-Platform Live Agent Bridge CLI (Zero-Empty-Poll)
 *
 * Allows an Antigravity subagent (Gemini Hydrogen/Helium/Neon/Carbon) OR an isolated
 * Claude session to play co-op chess with the human over localhost HTTP at 0 extra API cost!
 *
 * Usage:
 *   node scripts/chess_cli.mjs status [--port 8790]
 *   node scripts/chess_cli.mjs poll [--name "Gemini Hydrogen"] [--timeout 45] [--port 8790]
 *   node scripts/chess_cli.mjs peek --id <requestId> [--port 8790]
 *   node scripts/chess_cli.mjs reply --id <requestId> --verdict approve --speaker knight_g1 --msg "Погнали на f3!" [--suggest Nf3] [--takeover Nf3] [--lesson "..."] [--yield] [--break-frame] [--note "..."] [--reactions '[...]']
 *   node scripts/chess_cli.mjs reply --file reply.json [--id <requestId>]
 *   node scripts/chess_cli.mjs move <SAN|UCI> [--speaker king_e1] [--name "Gemini Hydrogen"] [--msg "Перехватываю штурвал!"] [--file move.json]
 *   node scripts/chess_cli.mjs mode <bridge|micro|classic> [--profile default|claude] [--takeover on|off]
 */

import fs from 'fs';

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(tok);
    }
  }
  return args;
}

async function httpJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return data;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || 'status';
  const port = parseInt(args.port || process.env.PORT || '8790', 10);
  const room = args.room || 'default';
  const base = `http://127.0.0.1:${port}`;

  if (cmd === 'status') {
    const st = await httpJson(`${base}/api/bridge/status?room=${encodeURIComponent(room)}`);
    console.log(JSON.stringify(st, null, 2));
    return;
  }

  if (cmd === 'mode') {
    const arch = args._[1] || 'bridge';
    const body = { roomId: room, architecture: arch };
    if (args.profile) body.profile = args.profile;
    if (args.takeover === 'on' || args.takeover === 'true') body.allowAgentTakeover = true;
    if (args.takeover === 'off' || args.takeover === 'false') body.allowAgentTakeover = false;
    const st = await httpJson(`${base}/api/settings`, {
      method: 'POST',
      body: JSON.stringify(body)
    });
    console.log(
      JSON.stringify(
        {
          ok: true,
          architecture: st.architecture,
          profile: st.profile,
          mode: st.mode,
          allowAgentTakeover: st.allowAgentTakeover,
          bridge: st.bridge
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'move') {
    let payload = {};
    if (args.file) {
      payload = JSON.parse(fs.readFileSync(args.file, 'utf8'));
    } else if (args.json) {
      payload = JSON.parse(args.json);
    } else if (args.stdin) {
      payload = JSON.parse(fs.readFileSync(0, 'utf8'));
    }

    const moveSan = args._[1] || args.move || args.san || payload.move || payload.san || '';
    if (!moveSan) throw new Error('Укажи ход: node scripts/chess_cli.mjs move Nf3 --msg "..."');
    payload.roomId = room;
    payload.move = moveSan;
    if (args.speaker) payload.speaker = args.speaker;
    if (args.name) payload.agentName = args.name;
    if (args.msg) payload.message = args.msg;
    if (args.message) payload.message = args.message;
    if (args.lesson) payload.lesson = args.lesson;
    if (args.note) payload.noteToSelf = args.note;
    if (args['break-frame']) payload.breakFrame = true;
    if (args.reactions) {
      payload.reactions = typeof args.reactions === 'string' ? JSON.parse(args.reactions) : args.reactions;
    }

    const res = await httpJson(`${base}/api/bridge/move`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'poll') {
    const name = args.name || 'Live Agent';
    const timeoutSec = Math.max(5, Math.min(parseInt(args.timeout || '45', 10) || 45, 115));
    const loop = !args.once;

    // Blocking loop: stays silent at 0 tokens until a REAL move or chat request arrives!
    while (true) {
      try {
        const res = await httpJson(
          `${base}/api/bridge/poll?room=${encodeURIComponent(room)}&name=${encodeURIComponent(name)}&timeout=${timeoutSec}`
        );
        if (res.pending && res.request) {
          console.log(JSON.stringify(res.request, null, 2));
          return;
        }
        if (!loop) {
          console.log(JSON.stringify({ pending: false, idle: true }));
          return;
        }
      } catch (err) {
        if (!loop) throw err;
        // Brief retry if server restarts mid-poll
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }

  if (cmd === 'peek') {
    const res = await httpJson(`${base}/api/bridge/peek`, {
      method: 'POST',
      body: JSON.stringify({ roomId: room, requestId: args.id || null })
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'reply') {
    let payload = {};
    if (args.file) {
      payload = JSON.parse(fs.readFileSync(args.file, 'utf8'));
    } else if (args.json) {
      payload = JSON.parse(args.json);
    } else if (args.stdin) {
      const raw = fs.readFileSync(0, 'utf8');
      payload = JSON.parse(raw);
    }

    if (args.verdict) payload.verdict = args.verdict;
    if (args.speaker) payload.speaker = args.speaker;
    if (args.msg) payload.message = args.msg;
    if (args.message) payload.message = args.message;
    if (args.suggest) payload.suggestedSan = args.suggest;
    if (args.move) payload.takeoverSan = args.move;
    if (args.takeover) payload.takeoverSan = args.takeover;
    if (args.lesson) payload.lesson = args.lesson;
    if (args.note) payload.noteToSelf = args.note;
    if (args.yield) payload.yieldVeto = true;
    if (args['break-frame']) payload.breakFrame = true;
    if (args.reactions) {
      payload.reactions = typeof args.reactions === 'string' ? JSON.parse(args.reactions) : args.reactions;
    }

    const res = await httpJson(`${base}/api/bridge/reply`, {
      method: 'POST',
      body: JSON.stringify({
        roomId: room,
        requestId: args.id || payload.requestId || null,
        agentName: args.name || payload.agentName || null,
        payload
      })
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}. Use status | poll | peek | reply | move | mode`);
}

main().catch((err) => {
  console.error(`chess_cli error: ${err.message}`);
  process.exit(1);
});
