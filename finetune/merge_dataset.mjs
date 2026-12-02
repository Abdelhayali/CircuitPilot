// Merge several make_dataset.mjs outputs into one set: validate every line, drop duplicates (same user turns + same tool
// calls), shuffle, 4 % validation split, stats.json.
//   node finetune/merge_dataset.mjs --out finetune/data_v3 finetune/data_v3 finetune/data_v3b
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';

const args = process.argv.slice(2), oi = args.indexOf('--out'), OUT = path.resolve(args[oi + 1]), dirs = args.filter((_, i) => i !== oi && i !== oi + 1);
const seedArg = args.indexOf('--seed'); const SEED = seedArg >= 0 ? +args[seedArg + 1] : 3;
function rng(seed) {
  let s = seed >>> 0;
  const sm = () => { s = (s + 0x9E3779B9) | 0; let z = s; z = Math.imul(z ^ (z >>> 16), 0x85ebca6b); z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35); return (z ^ (z >>> 16)) >>> 0; };
  let a = sm(), b = sm(), c = sm(), d = sm();
  return () => { a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0; let t = (a + b) | 0; a = b ^ (b >>> 9); b = (c + (c << 3)) | 0; c = (c << 21) | (c >>> 11); d = (d + 1) | 0; t = (t + d) | 0; c = (c + t) | 0; return (t >>> 0) / 4294967296; };
}
function validate(x) {
  if (!x || !Array.isArray(x.messages) || !Array.isArray(x.tools)) return 'no messages/tools';
  const names = new Set(x.tools.map(t => t.function && t.function.name)); let open = 0;
  for (const m of x.messages) {
    if (m.role === 'assistant') { if (open) return 'tool result missing'; for (const t of m.tool_calls || []) { if (!names.has(t.function.name)) return 'unknown tool ' + t.function.name; if (!t.function.arguments || typeof t.function.arguments !== 'object' || Array.isArray(t.function.arguments)) return 'arguments not an object'; } open = (m.tool_calls || []).length; }
    else if (m.role === 'tool') { if (!open) return 'tool message without a call'; open--; }
    else if (m.role === 'user') { if (open) return 'user turn before tool results'; }
  }
  const last = x.messages[x.messages.length - 1];
  return last.role !== 'assistant' || (last.tool_calls || []).length ? 'does not end with an answer' : null;
}
const seen = new Set(), all = [], rejects = {}; let read = 0, dups = 0;
for (const d of dirs) for (const f of ['train.jsonl', 'val.jsonl']) {
  const p = path.resolve(d, f); if (!fs.existsSync(p)) continue;
  // streamed: a training file can be larger than the biggest string Node allows
  for await (const l of readline.createInterface({ input: fs.createReadStream(p, 'utf8'), crlfDelay: Infinity })) {
    if (!l.trim()) continue; read++;
    let x; try { x = JSON.parse(l); } catch { rejects['not JSON'] = (rejects['not JSON'] || 0) + 1; continue; }
    const bad = validate(x); if (bad) { rejects[bad] = (rejects[bad] || 0) + 1; continue; }
    const key = crypto.createHash('sha1').update(JSON.stringify(x.messages.filter(m => m.role === 'user').map(m => m.content)) + '|' + JSON.stringify(x.messages.flatMap(m => (m.tool_calls || []).map(t => [t.function.name, t.function.arguments])))).digest('hex');
    if (seen.has(key)) { dups++; continue; } seen.add(key); all.push(l);
  }
}
const rnd = rng(SEED + 99); for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
const nVal = Math.max(20, Math.round(all.length * 0.04));
fs.mkdirSync(OUT, { recursive: true });
// line by line: the joined training set is larger than the biggest string Node allows (512 MB)
const writeLines = (f, ls) => { const fd = fs.openSync(f, 'w'); for (const l of ls) fs.writeSync(fd, l + '\n'); fs.closeSync(fd); };
writeLines(path.join(OUT, 'val.jsonl.tmp'), all.slice(0, nVal));
writeLines(path.join(OUT, 'train.jsonl.tmp'), all.slice(nVal));
fs.renameSync(path.join(OUT, 'val.jsonl.tmp'), path.join(OUT, 'val.jsonl')); fs.renameSync(path.join(OUT, 'train.jsonl.tmp'), path.join(OUT, 'train.jsonl'));
const kinds = {}, groups = {}, tools = {}, langs = {}; let turns = 0, chars = 0, users = 0;
for (const l of all) {
  const x = JSON.parse(l), k = x.meta.kind; kinds[k] = (kinds[k] || 0) + 1; const g = k.split(':')[0]; groups[g] = (groups[g] || 0) + 1;
  if (g === 'lang' || /^talk2:(fr|es|ar)$/.test(k)) { const lg = k.split(':')[1]; langs[lg] = (langs[lg] || 0) + 1; }
  turns += x.messages.length; users += x.messages.filter(m => m.role === 'user').length; chars += l.length;
  for (const m of x.messages) for (const t of m.tool_calls || []) tools[t.function.name] = (tools[t.function.name] || 0) + 1;
}
const stats = { conversations: all.length, train: all.length - nVal, val: nVal, read, duplicates_removed: dups, rejected: rejects, groups, languages: langs, kinds, tool_calls: tools,
  avg_messages: +(turns / all.length).toFixed(2), avg_user_turns: +(users / all.length).toFixed(2), avg_tokens_est: Math.round(chars / all.length / 4), total_tokens_est: Math.round(chars / 4), sources: dirs };
fs.writeFileSync(path.join(OUT, 'stats.json'), JSON.stringify(stats, null, 1));
console.log(`read ${read}, ${dups} duplicates, rejected ${JSON.stringify(rejects)} → ${all.length} (train ${all.length - nVal}, val ${nVal})`);
console.log(JSON.stringify(groups));
