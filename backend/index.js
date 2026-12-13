module.exports = async function setup(ctx) {
  const { fs, path } = ctx
  // Every message to the UI goes through the host as JSON, and the host drops one that holds half of an emoji (a lone UTF-16
  // surrogate, left when text is cut at a fixed length): the whole session list then never arrives. Repair such strings first.
  const wellFormed = (v) => {
    if (typeof v === 'string') return v.isWellFormed() ? v : v.toWellFormed()
    if (!v || typeof v !== 'object' || Buffer.isBuffer(v)) return v
    if (Array.isArray(v)) { let out = null; v.forEach((x, i) => { const y = wellFormed(x); if (y !== x) (out || (out = v.slice()))[i] = y }); return out || v }
    let out = null
    for (const k of Object.keys(v)) { const x = v[k]; const y = wellFormed(x); if (y !== x) (out || (out = { ...v }))[k] = y }
    return out || v
  }
  { const send = ctx.ipc.send.bind(ctx.ipc); ctx.ipc.send = (ch, data) => send(ch, wellFormed(data)) }
  // Top-level keys of a YAML frontmatter block (skills, agents, commands). Handles block scalars (`description: >-` or `|`
  // with the text on the indented lines below), plain values that wrap onto indented lines, and quotes. Nested maps and
  // lists under a key are skipped. Not a full YAML parser: enough for the fields we show.
  const fmMeta = (block) => {
    const meta = {}
    const lines = String(block || '').replace(/\r\n?/g, '\n').split('\n')
    const unq = (v) => (/^".*"$/.test(v) ? v.slice(1, -1).replace(/\\"/g, '"') : /^'.*'$/.test(v) ? v.slice(1, -1).replace(/''/g, "'") : v)
    for (let i = 0; i < lines.length; i++) {
      const km = /^([A-Za-z0-9_-]+)\s*:(?:\s+(.*))?$/.exec(lines[i])
      if (!km) continue
      const key = km[1]
      let v = (km[2] || '').trim()
      const more = []
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || (!lines[i + 1].trim() && i + 2 < lines.length && /^\s+\S/.test(lines[i + 2])))) more.push(lines[++i])
      const bs = /^([>|])[+-]?\d*\s*(#.*)?$/.exec(v)
      if (bs) {
        const ind = Math.min(...more.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length), Infinity)
        const body = more.map((l) => (l.trim() ? l.slice(ind === Infinity ? 0 : ind) : ''))
        // folded (>): lines join with spaces, a blank line is a line break; literal (|): kept as is
        v = bs[1] === '|' ? body.join('\n').trim() : body.join('\n').trim().split(/\n{2,}/).map((p) => p.split('\n').map((x) => x.trim()).join(' ')).join('\n')
      } else if (!v && more.length && /^\s+(-\s|[A-Za-z0-9_-]+\s*:)/.test(more.find((l) => l.trim()) || '')) {
        continue // a nested map or list: not a text value
      } else if (more.length) {
        v = [v, ...more.map((l) => l.trim())].filter(Boolean).join(' ')
      }
      meta[key] = unq(v)
    }
    return meta
  }
  // Env for spawning `claude`: drop markers inherited when this app was started from inside a Claude Code
  // session (CLAUDE_CODE_CHILD_SESSION turns transcript saving off, ANTHROPIC_BASE_URL points at that host's proxy…)
  const claudeEnv = (extra) => {
    const inherited = !!process.env.CLAUDECODE || !!process.env.CLAUDE_CODE_ENTRYPOINT
    const env = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (/^CLAUDE/.test(k)) continue
      if (inherited && /^ANTHROPIC_/.test(k)) continue
      env[k] = v
    }
    env.PATH = (process.env.PATH || '') + ':' + path.join(ctx.homePath, '.local', 'bin') + ':' + path.join(ctx.homePath, '.bun', 'bin') + ':/opt/homebrew/bin:/usr/local/bin'
    return { ...env, ...(extra || {}) }
  }
  const dir = path.join(ctx.homePath, '.claude', 'agents')

  // ── SSH agents: an agent may live on another machine. Its key is "ssh://<dest><absolute path>" (dest = ssh config alias or
  // user@host[:port]). Every claude run, session read, file, git and terminal call for it goes over `ssh`, sharing one
  // ControlMaster connection per host so the 1.5s session polling stays cheap. Auth = the user's keys / agent / ssh config (BatchMode).
  const SSH_RE = /^ssh:\/\/([^/]+)(\/.*)?$/
  const DEST_RE = /^[A-Za-z0-9_][A-Za-z0-9_.@-]*(:\d{1,5})?$/
  const remoteOf = (p) => { const m = SSH_RE.exec(String(p || '')); return m && DEST_RE.test(m[1]) ? { dest: m[1], path: m[2] || '/' } : null }
  const sshDir = path.join(ctx.homePath, '.nonla-desk', 'agent-desk', 'ssh')
  try { fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 }) } catch (e) {}
  const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'"
  const qa = (s) => (/^[A-Za-z0-9_\-.,:/=@%+]+$/.test(String(s)) ? String(s) : q(s)) // plain args stay readable in `ps` (orphan adoption)
  const rq = (p) => (p === '~' ? '"$HOME"' : String(p).startsWith('~/') ? '"$HOME"/' + q(String(p).slice(2)) : q(p)) // path the user typed
  const RPATH = 'export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; '
  // claude on the host: the one on PATH, else the CLI Claude Desktop installed there for its SSH sessions (~/.claude/remote/ccd-cli/<version>)
  const RCLAUDE = RPATH + 'C=$(command -v claude 2>/dev/null); if [ -z "$C" ]; then for c in "$HOME"/.claude/remote/ccd-cli/* "$HOME"/.claude/remote/ccd-cli/*/claude; do [ -f "$c" ] && [ -x "$c" ] && C="$c"; done; fi; '
  // Login on the host, the Claude Desktop way: nothing is stored there; every run gets the token pushed with it.
  // It arrives as the first line on stdin (never on a command line, so `ps` on the host does not show it) and only that claude process gets it.
  let claudeToken = ''
  ctx.storage.get('claudeToken').then((v) => { claudeToken = v || '' }).catch(() => {})
  const RTOKEN = 'IFS= read -r T; if [ -n "$T" ]; then export CLAUDE_CODE_OAUTH_TOKEN="$T"; fi; unset T; '
  const pushToken = (p) => { try { p.stdin.on('error', () => {}); p.stdin.end(claudeToken + '\n') } catch (e) {} }
  const RCLAUDE_RUN = RCLAUDE + '[ -n "$C" ] || { echo "Claude Code is not installed on this host" >&2; exit 127; }; exec "$C" '
  // only short sshExec calls may start the shared master (ControlMaster=auto); long runs and the PTY reuse it when it exists (=no)
  const sshArgs = (dest, tty, master) => {
    const m = /^(.*):(\d+)$/.exec(dest)
    const a = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4',
      '-o', 'ControlMaster=' + (master ? 'auto' : 'no'), '-o', 'ControlPath=' + path.join(sshDir, '%C'), '-o', 'ControlPersist=10m', '-o', 'Compression=yes']
    if (m) a.push('-p', m[2])
    a.push(tty ? '-tt' : '-T', '--', m ? m[1] : dest)
    return a
  }
  const sshCmd = (dest, script, tty, master) => [...sshArgs(dest, tty, master), 'sh -c ' + q(script)]
  const sshSpawn = (dest, script, opts, master) => ctx.childProcess.spawn('ssh', sshCmd(dest, script, false, master), { cwd: ctx.homePath, env: claudeEnv(), stdio: ['pipe', 'pipe', 'pipe'], ...(opts || {}) })
  // Short-lived children (ssh calls, the init probe) are tracked: the cleanup kills them, so a reload or quit never leaves ssh clients
  // behind. An orphaned ssh client keeps its channel on the shared connection, and sshd allows only a few per connection (MaxSessions,
  // 10 by default): a handful of leftovers and every later ssh call is refused or hangs, which froze the app.
  const kids = new Set()
  const own = (p) => { kids.add(p); p.on('exit', () => kids.delete(p)); return p }
  const killHard = (p) => {
    try { p.kill('SIGTERM') } catch (e) {}
    ctx.setTimeout(() => { try { if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL') } catch (e) {} }, 2000)
  }
  // at most a few short ssh calls per host at once (polls, git, files, probes): with the chat run and the terminals they stay under MaxSessions
  const SSH_MAX = 4
  const sshSlots = {} // dest -> { n, wait: [] }
  const sshSlot = (dest) => new Promise((resolve) => {
    const s = sshSlots[dest] || (sshSlots[dest] = { n: 0, wait: [] })
    const release = () => { s.n--; const next = s.wait.shift(); if (next) next() }
    const take = () => { s.n++; resolve(release) }
    if (s.n < SSH_MAX) take(); else s.wait.push(take)
  })
  // run a script on the host: { code, out: Buffer, err }. code 255 = ssh itself failed (host down, auth…)
  const sshExec = async (dest, script, opts) => {
    const release = await sshSlot(dest)
    try { return await sshExec1(dest, script, opts) } finally { release() }
  }
  const sshExec1 = (dest, script, { input, timeout = 30000 } = {}) => new Promise((resolve) => {
    let p
    try { p = own(sshSpawn(dest, script, null, true)) } catch (e) { return resolve({ code: 255, out: Buffer.alloc(0), err: e.message }) }
    const out = [], err = []
    let fin = false, exitCode, outEnded = false
    const end = (code) => { if (fin) return; fin = true; clearTimeout(t); resolve({ code, out: Buffer.concat(out), err: Buffer.concat(err).toString().trim() }) }
    const t = setTimeout(() => { killHard(p); end(255) }, timeout)
    // done = exited + stdout drained (not 'close': a master that ssh forks off may keep stderr open)
    const maybe = () => { if (exitCode !== undefined && outEnded) ctx.setTimeout(() => end(exitCode), 0) }
    p.stdout.on('data', (d) => out.push(d))
    p.stdout.on('end', () => { outEnded = true; maybe() })
    p.stderr.on('data', (d) => err.push(d))
    p.on('error', (e) => { err.push(Buffer.from(e.message)); end(255) })
    p.on('exit', (c) => { exitCode = c == null ? 255 : c; maybe() })
    p.stdin.on('error', () => {})
    if (input != null) p.stdin.end(input); else p.stdin.end()
  })
  const sshFail = (r, dest) => (r.code === 255 ? 'Cannot reach ' + dest + (r.err ? ': ' + r.err.split('\n').pop() : '') : (r.err || 'exit ' + r.code))
  // Claude Code keeps sessions in ~/.claude/projects/<cwd with every non-alphanumeric char as "-">/<id>.jsonl on that host
  const rSessFile = (rpath, id) => '"$HOME/.claude/projects/' + rpath.replace(/[^a-zA-Z0-9]/g, '-') + '/' + String(id).replace(/[^a-zA-Z0-9-]/g, '') + '.jsonl"'
  const MTIME = (f) => '(stat -c %Y ' + f + ' 2>/dev/null || stat -f %m ' + f + ')'

  const parse = (file, text) => {
    const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
    const meta = {}
    let body = text
    if (m) {
      body = m[2]
      Object.assign(meta, fmMeta(m[1]))
    }
    return {
      id: file.replace(/\.md$/, ''),
      name: meta.name || file.replace(/\.md$/, ''),
      description: meta.description || '',
      model: meta.model || '',
      tools: meta.tools || '',
      prompt: body.trim(),
    }
  }

  const list = () => {
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()
      .map((f) => parse(f, fs.readFileSync(path.join(dir, f), 'utf8')))
  }
  const push = () => ctx.ipc.send('agents', { dir, agents: list() })
  const slug = (s) => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

  const proj = path.join(ctx.homePath, '.claude', 'projects')
  const CH = 256 * 1024
  const readChunks = (file, size) => {
    const fd = fs.openSync(file, 'r')
    try {
      const n = Math.min(CH, size)
      const a = Buffer.alloc(n); fs.readSync(fd, a, 0, n, 0)
      let t = ''
      if (size > CH) { const m = Math.min(CH, size - CH); const bb = Buffer.alloc(m); fs.readSync(fd, bb, 0, m, size - m); t = bb.toString('utf8') }
      return [a.toString('utf8'), t]
    } finally { fs.closeSync(fd) }
  }
  const lastMatch = (s, re) => { let m, r = null; const g = new RegExp(re.source, 'g'); while ((m = g.exec(s))) r = m[1]; return r }
  const unesc = (s) => { try { return JSON.parse('"' + s + '"') } catch (e) { return s } }
  const readSession = (dirPath, f) => {
    const file = path.join(dirPath, f)
    const st = fs.statSync(file)
    const [head, tail] = readChunks(file, st.size)
    let title = lastMatch(tail, /"customTitle":"((?:[^"\\]|\\.)*)"/) || lastMatch(head, /"customTitle":"((?:[^"\\]|\\.)*)"/)
    let first = null
    const um = head.match(/"type":"user","message":\{"role":"user","content":"((?:[^"\\]|\\.)*)"/)
    if (um) first = unesc(um[1])
    const cwd = lastMatch(head, /"cwd":"((?:[^"\\]|\\.)*)"/) || lastMatch(head, /"relocatedCwd":"((?:[^"\\]|\\.)*)"/)
    return { id: f.replace(/\.jsonl$/, ''), title: unesc(title || first || '(untitled)').slice(0, 120), mtime: st.mtimeMs, size: st.size, cwd }
  }
  const projects = () => {
    if (!fs.existsSync(proj)) return []
    const out = []
    for (const d of fs.readdirSync(proj)) {
      const dp = path.join(proj, d)
      let files
      try { files = fs.readdirSync(dp).filter((f) => f.endsWith('.jsonl')) } catch (e) { continue }
      if (!files.length) continue
      const sessions = []
      for (const f of files) { try { sessions.push(readSession(dp, f)) } catch (e) {} }
      if (!sessions.length) continue
      sessions.sort((a, b) => b.mtime - a.mtime)
      const cwd = (sessions.find((s) => s.cwd) || {}).cwd || '/' + d.replace(/^-/, '').replace(/-/g, '/')
      out.push({ id: d, name: path.basename(cwd) || d, cwd, count: sessions.length, last: sessions[0].mtime, sessions })
    }
    return out.sort((a, b) => b.last - a.last)
  }
  const pushProjects = () => ctx.ipc.send('projects', projects())

  const clean = (t) => String(t).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  // cut long string values, not the JSON text: a sliced JSON string no longer parses and the row loses its description
  const toolInputJson = (inp) => {
    if (!inp || typeof inp !== 'object') return JSON.stringify(inp == null ? {} : inp)
    const o = {}
    for (const [k, v] of Object.entries(inp)) o[k] = typeof v === 'string' && v.length > 6000 ? v.slice(0, 6000) + '\n…' : v
    return JSON.stringify(o, null, 2)
  }
  const summarize = (inp) => {
    if (!inp || typeof inp !== 'object') return ''
    const keys = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'skill', 'name']
    for (const k of keys) if (typeof inp[k] === 'string' && inp[k]) return inp[k].replace(/\s+/g, ' ').slice(0, 140)
    for (const v of Object.values(inp)) if (typeof v === 'string' && v) return v.replace(/\s+/g, ' ').slice(0, 140)
    return ''
  }
  const resText = (c) => {
    if (typeof c === 'string') return c
    if (Array.isArray(c)) return c.map((x) => (x && x.type === 'text' ? x.text : x && x.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n')
    return c == null ? '' : JSON.stringify(c)
  }
  // ── Session reader: incremental. A session file can be tens of MB (mostly api-request lines we skip) and is polled every 1.5s while Claude
  // runs, so each session keeps its parsed state + byte offset and only the bytes appended since the last read are parsed.
  // The UI gets the full list once (and on force), afterwards only the messages that were added or changed ("session-delta").
  const sess = {} // session id -> { file, offset, rest, msgs, tools, agentIdx, dirty, seq, sent }
  const tagOf = (t, n) => { const r = new RegExp('<' + n + '>([\\s\\S]*?)</' + n + '>').exec(t); return r ? r[1].trim() : '' }
  const newSess = (file) => ({ file, offset: 0, rest: Buffer.alloc(0), msgs: [], tools: {}, agentIdx: {}, notes: {}, dirty: new Set(), seq: 0, sent: false })
  const addMsg = (st, m) => { Object.defineProperty(m, '_i', { value: st.msgs.length, enumerable: false, writable: true }); st.msgs.push(m); st.dirty.add(m); return m }
  // A background task ended (Claude Code's <task-notification>). An agent's result goes onto its Agent call; any other task (Bash
  // run_in_background…) becomes one "bgnote" message (finished / stopped / failed, what it ran, where its output is). It is written twice:
  // queued (a queue-operation line, the only trace when it ended while Claude was idle) and taken in (a user message): first one wins.
  const bgNote = (st, raw, ts) => {
    const tid = tagOf(raw, 'task-id')
    const am = st.agentIdx[tid]
    if (am) {
      const num = (n) => { const v = Number(tagOf(raw, n)); return Number.isFinite(v) && tagOf(raw, n) !== '' ? v : null }
      if (num('subagent_tokens') != null) am.stats = { tokens: num('subagent_tokens'), tools: num('tool_uses'), ms: num('duration_ms'), model: am.stats && am.stats.model }
      am.done = { status: tagOf(raw, 'status'), summary: tagOf(raw, 'summary'), result: tagOf(raw, 'result').slice(0, 30000) }
      st.dirty.add(am)
      return true
    }
    if (!tid) return false
    if (st.notes[tid]) return true
    const tool = st.tools[tagOf(raw, 'tool-use-id')]
    let inp = {}
    try { inp = (tool && JSON.parse(tool.input)) || {} } catch (e) {}
    st.notes[tid] = addMsg(st, { role: 'system', kind: 'bgnote', taskId: tid, status: tagOf(raw, 'status'), summary: tagOf(raw, 'summary'), file: tagOf(raw, 'output-file'), command: String(inp.command || '').slice(0, 2000), desc: String(inp.description || ''), ts })
    return true
  }
  const parseLine = (st, line) => {
    if (!line || line.startsWith('{"type":"api-request') || line.startsWith('{"type":"attachment')) return
    if (line.startsWith('{"type":"queue-operation"')) {
      if (!line.includes('task-notification') || !line.includes('"enqueue"')) return
      let qo; try { qo = JSON.parse(line) } catch (e) { return }
      if (qo.operation === 'enqueue' && typeof qo.content === 'string' && qo.content.includes('<task-notification>')) bgNote(st, qo.content, qo.timestamp)
      return
    }
    if (line.includes('"queued_command"')) {
      // a message sent while Claude was working ("Send now"): Claude Code takes it in mid-turn and saves it as an attachment, not a user message
      let a; try { a = JSON.parse(line) } catch (e) { return }
      const at = a && a.type === 'attachment' && !a.isSidechain && a.attachment
      if (at && at.type === 'queued_command' && (at.commandMode || 'prompt') === 'prompt') { const t = clean(resText(at.prompt)); if (t) addMsg(st, { role: 'user', kind: 'text', text: t.slice(0, 30000), ts: a.timestamp || at.timestamp }) }
      return
    }
    if (!line.includes('"role":')) return
    let o; try { o = JSON.parse(line) } catch (e) { return }
    if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain || o.isMeta || !o.message) return // isMeta = text Claude Code injects itself (skill body…)
    // a background task that ended reports back as a user message: see bgNote
    const takeNote = (raw) => o.type === 'user' && typeof raw === 'string' && raw.includes('<task-notification>') && bgNote(st, raw, o.timestamp)
    const c = o.message.content
    if (typeof c === 'string') { if (takeNote(c)) return; const t = clean(c); if (t) addMsg(st, { role: o.type, kind: 'text', text: t.slice(0, 30000), ts: o.timestamp }); return }
    if (!Array.isArray(c)) return
    for (const x of c) {
      if (x.type === 'text') {
        if (takeNote(x.text)) continue
        const t = clean(x.text)
        if (t) addMsg(st, { role: o.type, kind: 'text', text: t.slice(0, 30000), ts: o.timestamp })
      } else if (x.type === 'tool_use') {
        st.tools[x.id] = addMsg(st, { role: 'assistant', kind: 'tool', id: x.id, name: x.name, input: toolInputJson(x.input), summary: summarize(x.input), ts: o.timestamp, result: null, error: false })
      } else if (x.type === 'tool_result') {
        const m = st.tools[x.tool_use_id]
        if (m) {
          m.result = resText(x.content).slice(0, 8000); m.error = !!x.is_error
          const am = /agentId:\s*([A-Za-z0-9]+)/.exec(m.result); if (am) st.agentIdx[am[1]] = m
          const tr = o.toolUseResult
          if (tr && typeof tr === 'object' && tr.agentId) m.agentId = tr.agentId
          else if (am) m.agentId = am[1]
          if ((m.name === 'Agent' || m.name === 'Task') && tr && typeof tr === 'object' && tr.totalTokens != null) m.stats = { tokens: tr.totalTokens, tools: tr.totalToolUseCount, ms: tr.totalDurationMs, model: tr.resolvedModel }
          st.dirty.add(m)
        }
      } else if (x.type === 'thinking' && x.thinking) {
        addMsg(st, { role: 'assistant', kind: 'thinking', text: x.thinking.slice(0, 8000), ts: o.timestamp })
      }
    }
  }
  const feed = (st, buf) => {
    if (!buf.length) return
    st.offset += buf.length
    const all = st.rest.length ? Buffer.concat([st.rest, buf]) : buf
    const cut = all.lastIndexOf(10) // only complete lines (and never split a UTF-8 character): the unfinished tail waits for the next read
    if (cut >= 0) {
      for (const line of all.subarray(0, cut).toString('utf8').split('\n')) parseLine(st, line)
      st.rest = all.subarray(cut + 1)
    } else st.rest = all
  }
  const sessSlot = (id, file) => {
    let st = sess[id]
    if (!st || st.file !== file) { st = sess[id] = newSess(file); const keys = Object.keys(sess); if (keys.length > 4) delete sess[keys[0]] }
    return st
  }
  // { project, id } = a local session from the Projects browser; { cwd, id } = an agent's session (local or over ssh)
  const inflight = {}
  const loadSession = async ({ project, cwd, id, force }) => {
    if (!id) return
    const r = cwd ? remoteOf(cwd) : null
    if (r) {
      if (inflight[id] && !force) return // a slow link must not pile up polls
      while (inflight[id]) await inflight[id]
      let release
      inflight[id] = new Promise((res) => { release = res })
      try { await loadRemote(r, id, force) } finally { delete inflight[id]; release() }
      return
    }
    const file = path.join(proj, path.basename(project || enc(cwd)), path.basename(id) + '.jsonl')
    try {
      let st = sessSlot(id, file)
      const size = fs.statSync(file).size
      if (size < st.offset) { st = sess[id] = newSess(file) } // rewritten / truncated: start over
      if (size > st.offset) {
        const fd = fs.openSync(file, 'r')
        try {
          const buf = Buffer.alloc(size - st.offset)
          fs.readSync(fd, buf, 0, buf.length, st.offset)
          feed(st, buf)
        } finally { fs.closeSync(fd) }
      }
      sendSess(st, id, force)
    } catch (e) {
      if (e.code === 'ENOENT') { delete sess[id]; ctx.ipc.send('session', { id, seq: 0, msgs: [] }) }
      else ctx.ipc.send('error', 'Could not read session: ' + e.message)
    }
  }
  const loadRemote = async (r, id, force) => {
    const f = rSessFile(r.path, id)
    let st = sessSlot(id, 'ssh://' + r.dest + f)
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await sshExec(r.dest, 'f=' + f + '; [ -f "$f" ] || { echo MISSING; exit 0; }; wc -c < "$f"; tail -c +' + (st.offset + 1) + ' "$f"', { timeout: 120000 })
      if (res.code !== 0) { if (force) ctx.ipc.send('error', 'Could not read session: ' + sshFail(res, r.dest)); return }
      const nl = res.out.indexOf(10)
      const head = res.out.subarray(0, nl < 0 ? res.out.length : nl).toString().trim()
      if (head === 'MISSING') { delete sess[id]; return ctx.ipc.send('session', { id, seq: 0, msgs: [] }) }
      if (Number(head) < st.offset) { st = sess[id] = newSess(st.file); continue } // truncated: read again from 0
      feed(st, nl < 0 ? Buffer.alloc(0) : res.out.subarray(nl + 1))
      break
    }
    sendSess(st, id, force)
  }
  const sendSess = (st, id, force) => {
    {
      if (force || !st.sent) {
        st.seq++; st.sent = true; st.dirty.clear()
        return ctx.ipc.send('session', { id, seq: st.seq, msgs: st.msgs })
      }
      if (!st.dirty.size) return // the poller runs every 1.5s: nothing new (e.g. a long tool call) = nothing to send
      const changed = [...st.dirty].map((m) => [m._i, m]).sort((x, y) => x[0] - y[0])
      st.dirty.clear()
      const prev = st.seq
      st.seq++
      ctx.ipc.send('session-delta', { id, prev, seq: st.seq, total: st.msgs.length, changed })
    }
  }
  ctx.ipc.on('load-session', loadSession)
  // What a subagent did: its own transcript lives next to the session (<session>/subagents/agent-<id>.jsonl), the main session only has the totals
  ctx.ipc.on('agent-tools', ({ project, sessionId, agentId }) => {
    const msgs = []
    try {
      const file = path.join(proj, path.basename(project), path.basename(sessionId), 'subagents', 'agent-' + path.basename(agentId) + '.jsonl')
      const byId = {}
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line || line.startsWith('{"type":"api-request') || !line.includes('"role":')) continue
        let o; try { o = JSON.parse(line) } catch (e) { continue }
        if (!o.message || !Array.isArray(o.message.content)) continue // the first line is the brief (a plain string): the UI already shows it
        for (const x of o.message.content) {
          if (x.type === 'tool_use') { const m = { role: 'assistant', kind: 'tool', id: x.id, name: x.name, input: toolInputJson(x.input), summary: summarize(x.input), result: null, error: false }; byId[x.id] = m; msgs.push(m) }
          else if (x.type === 'tool_result' && byId[x.tool_use_id]) { byId[x.tool_use_id].result = resText(x.content).slice(0, 8000); byId[x.tool_use_id].error = !!x.is_error }
          else if (o.type === 'assistant' && x.type === 'text') { const t = clean(x.text); if (t) msgs.push({ role: 'assistant', kind: 'text', text: t.slice(0, 30000) }) }
          else if (o.type === 'assistant' && x.type === 'thinking' && x.thinking) msgs.push({ role: 'assistant', kind: 'thinking', text: x.thinking.slice(0, 8000) })
        }
      }
      // the last text is the final answer, which the dialog shows as the result below the timeline
      if (msgs.length && msgs[msgs.length - 1].kind === 'text') msgs.pop()
      ctx.ipc.send('agent-tools', { agentId, msgs: msgs.slice(0, 400) })
    } catch (e) { ctx.ipc.send('agent-tools', { agentId, msgs: [], error: e.code === 'ENOENT' ? 'Transcript of this subagent not found' : String(e.message || e) }) }
  })

  // ── Chat runs. A chat session has one long-lived `claude -p --input-format stream-json` process, like Claude Desktop and the Agent SDK:
  // stdin stays open, so a message can be written at any time. A turn ends at the `result` event, not when the process exits, so a
  // background command (Bash run_in_background, a background agent) no longer holds the chat: it keeps running inside the process,
  // its state arrives as background_tasks_changed events, and when it finishes Claude starts a turn by itself to look at the result.
  // A message written while a turn is in progress is taken in mid-turn ("Send now"); Claude Code saves it as a queued_command attachment.
  const running = new Set() // sessions with a claude process (chat or terminal): never a second process on the same session
  const busy = new Set() // chat sessions whose turn is in progress
  const runCwd = {} // session id -> cwd of its process
  const runProc = {} // session id -> child process (or {pid} of an adopted one)
  const live = {} // session id -> stream-json process we own: { p, cwd, sig, mode, model, tasks, idle, poll, closed, exited }
  const stopped = new Set() // sessions the user stopped: not an error
  // ── Plan usage limits: every chat turn's stream carries a rate_limit_event with the account's windows (5-hour, weekly…).
  // The latest one is kept (and saved, so it shows right after a restart) and sent to the UI. Nothing is fetched for it.
  let planUsage = null
  ctx.storage.get('planUsage').then((v) => { if (!planUsage && v) { try { planUsage = JSON.parse(v) } catch (e) {} } }).catch(() => {})
  const notePlanUsage = (info) => {
    if (!info || typeof info !== 'object') return
    const win = {}
    const add = (k, w) => { if (w && typeof w.utilization === 'number') win[k] = { utilization: w.utilization, resetsAt: Number(w.resetsAt) || null, status: w.status || '' } }
    if (info.unifiedWindows && typeof info.unifiedWindows === 'object') for (const k of Object.keys(info.unifiedWindows)) add(k, info.unifiedWindows[k])
    else if (info.rateLimitType) add(info.rateLimitType, info)
    if (!Object.keys(win).length) return
    // a window missing from this event keeps its last value (an event may carry only the window that changed)
    planUsage = { at: Date.now(), windows: { ...((planUsage && planUsage.windows) || {}), ...win } }
    ctx.storage.set('planUsage', JSON.stringify(planUsage)).catch(() => {})
    sendPlanUsage()
  }
  // the plan name ("Max", "Pro"…) for the card's title: `claude auth status --json` once per backend start
  let planName = null
  const PLAN_NAMES = { max: 'Max', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', free: 'Free' }
  const loadPlanName = () => new Promise((resolve) => {
    if (planName !== null) return resolve()
    const bin = fs.existsSync(path.join(ctx.homePath, '.local', 'bin', 'claude')) ? path.join(ctx.homePath, '.local', 'bin', 'claude') : 'claude'
    ctx.childProcess.execFile(bin, ['auth', 'status', '--json'], { cwd: ctx.homePath, env: claudeEnv(), timeout: 20000 }, (e, out) => {
      let t = ''
      try { t = String(JSON.parse(String(out || '{}')).subscriptionType || '').toLowerCase() } catch (er) {}
      planName = PLAN_NAMES[t] || (t ? t.charAt(0).toUpperCase() + t.slice(1) : '')
      resolve()
    })
  })
  const sendPlanUsage = () => ctx.ipc.send('plan-usage', planUsage ? { ...planUsage, plan: planName || '' } : (planName ? { plan: planName } : null))
  ctx.ipc.on('plan-usage', () => { sendPlanUsage(); loadPlanName().then(sendPlanUsage) })
  const enc = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-')
  const MODES = ['bypassPermissions', 'acceptEdits', 'auto', 'plan']
  const MODELS = ['opus', 'fable', 'sonnet', 'haiku']
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
  const IDLE_MS = 5 * 60 * 1000 // a process with no turn and no background task is closed after this (the next message starts a new one)
  let ctlSeq = 0
  // control request on the process's stdin; onReply(response, error) gets the matching control_response
  const ctl = (L, request, onReply) => {
    const rid = 'ad-' + (++ctlSeq)
    if (onReply) { L.replies[rid] = onReply; setTimeout(() => { if (L.replies[rid]) { delete L.replies[rid]; onReply(null, 'No answer from Claude') } }, 10000) }
    try { L.p.stdin.write(JSON.stringify({ type: 'control_request', request_id: rid, request }) + '\n') } catch (e) {}
  }
  // what a background task runs, from its tool call: the Bash command, or an agent's description
  const taskWhat = (inp) => { if (!inp || typeof inp !== 'object') return ''; return String(inp.command || inp.prompt || inp.description || '').slice(0, 2000) }
  const busyList = () => Object.keys(runCwd).filter((k) => busy.has(k)).map((k) => runCwd[k])
  const pushTasks = (L) => ctx.ipc.send('bg-tasks', { cwd: L.cwd, tasks: L.ended ? [] : L.tasks })
  const armIdle = (id, L) => {
    clearTimeout(L.idle)
    if (busy.has(id) || L.tasks.length || L.closed) return
    L.idle = setTimeout(() => closeLive(id), IDLE_MS)
  }
  const closeLive = (id) => {
    const L = live[id]
    if (!L) return Promise.resolve()
    if (!L.closed) { L.closed = true; clearTimeout(L.idle); try { L.p.stdin.end() } catch (e) {} }
    return L.exited
  }
  const loginErr = (r, text) => {
    // claude on the host was never signed in (Claude Desktop passes its login per session, it does not sign the CLI in)
    if (!r || !/not logged in|please run \/login|invalid api key|oauth token|invalid bearer|401/i.test(text)) return null
    return claudeToken ? 'The Claude login token was refused on ' + r.dest + ' (expired or revoked). Make a new one with `claude setup-token` and paste it in Add SSH agent → Claude login.' : 'No Claude login for SSH agents yet. Open Add SSH agent → Claude login and paste a token from `claude setup-token`.'
  }
  const turnStart = (id, L) => {
    if (busy.has(id)) return
    busy.add(id)
    clearTimeout(L.idle)
    ctx.ipc.send('turn-start', { cwd: L.cwd })
    clearInterval(L.poll)
    L.poll = setInterval(() => loadSession({ cwd: L.cwd, id }), 1500)
  }
  // Claude Code keeps a session's task list as files (~/.claude/tasks/<session id>/<n>.json). The interactive CLI deletes them once every
  // task is completed (at the end of that turn), so the next tasks start a new list from #1. Print mode does not, so do it here.
  const resetDoneTasks = async (id, cwd) => {
    if (!/^[0-9a-f-]{36}$/.test(id)) return
    const r = remoteOf(cwd)
    if (r) {
      // every task file says completed (grep -L lists the ones that do not) → remove them; the .lock stays
      await sshExec(r.dest, 'd="$HOME/.claude/tasks/' + id + '"; ls "$d"/*.json >/dev/null 2>&1 || exit 0; [ -z "$(grep -L \'"status": *"completed"\' "$d"/*.json)" ] && rm -f "$d"/*.json; true', { timeout: 20000 })
      return
    }
    const d = path.join(ctx.homePath, '.claude', 'tasks', id)
    let files
    try { files = fs.readdirSync(d).filter((f) => /^\d+\.json$/.test(f)) } catch (e) { return }
    if (!files.length) return
    try { if (!files.every((f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')).status === 'completed')) return } catch (e) { return }
    for (const f of files) { try { fs.unlinkSync(path.join(d, f)) } catch (e) {} }
  }
  const turnEnd = (id, L, error) => {
    if (!busy.has(id)) return
    busy.delete(id)
    resetDoneTasks(id, L.cwd).catch(() => {})
    clearInterval(L.poll)
    ctx.ipc.send('phase', { cwd: L.cwd, phase: error ? 'idle' : 'reply', detail: '' })
    if (stopped.delete(id)) error = null
    ctx.ipc.send('send-done', { id, cwd: L.cwd, error })
    loadSession({ cwd: L.cwd, id, force: true })
    pushPeople()
    armIdle(id, L)
  }
  const startLive = ({ id, cwd, create, name, mode, model, effort, extra }, sig) => {
    const bin = fs.existsSync(path.join(ctx.homePath, '.local', 'bin', 'claude')) ? path.join(ctx.homePath, '.local', 'bin', 'claude') : 'claude'
    const args = ['-p', create ? '--session-id' : '--resume', id, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-hook-events']
    if (create && name) args.push('--name', name)
    if (MODES.includes(mode)) args.push('--permission-mode', mode)
    if (MODELS.includes(model)) args.push('--model', model)
    if (EFFORTS.includes(effort)) args.push('--effort', effort)
    if (extra && extra.length) args.push(...extra)
    const r = remoteOf(cwd)
    if (!r) args.push('--chrome') // Claude in Chrome lives in this Mac's Chrome, so only local sessions get it
    // Claude Code refuses bypassPermissions as root ("cannot be used with root/sudo privileges"): a root login on the host runs in auto mode instead
    // ssh stdin: first line is the login token (read by RTOKEN), everything after it is claude's stream-json input
    const rargs = args.map(qa).join(' ').replace('--permission-mode bypassPermissions', '--permission-mode "$PM"')
    const p = r
      ? sshSpawn(r.dest, RTOKEN + 'export CLAUDE_CODE_ENABLE_TODO_TOOLS=1; cd ' + q(r.path) + ' || exit 3; PM=bypassPermissions; [ "$(id -u)" = 0 ] && [ -z "$IS_SANDBOX" ] && PM=auto; ' + RCLAUDE_RUN + rargs)
      : ctx.childProcess.spawn(bin, args, {
        cwd: fs.existsSync(cwd) ? cwd : ctx.homePath,
        // print mode leaves out the task list tools (TaskCreate / TaskUpdate…) the interactive CLI has; the chat shows that list as a card
        env: claudeEnv({ CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' }),
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    const L = { p, cwd, sig, mode, model, tasks: [], idle: null, poll: null, closed: false, ended: false, replies: {}, toolIn: {}, taskTool: {} }
    L.exited = new Promise((resolve) => { L.done = resolve })
    live[id] = L
    running.add(id)
    runCwd[id] = cwd
    runProc[id] = p
    p.stdin.on('error', () => {})
    if (r) p.stdin.write(claudeToken + '\n')
    let err = '', resultErr = ''
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000) })
    // Live phase from the event stream → frontend spins the matching node in the flow
    const phase = (ph, detail) => ctx.ipc.send('phase', { cwd, phase: ph, detail: detail || '' })
    let obuf = '', lastPhase = 'claude'
    p.stdout.setEncoding('utf8') // a chunk may end in the middle of a UTF-8 character (Vietnamese text): the decoder keeps it for the next one
    p.stdout.on('data', (chunk) => {
      obuf += chunk.toString()
      let i
      while ((i = obuf.indexOf('\n')) >= 0) {
        const line = obuf.slice(0, i); obuf = obuf.slice(i + 1)
        let d
        try { d = JSON.parse(line) } catch (e) { continue }
        if (d.type === 'system') {
          if (d.subtype === 'init') { turnStart(id, L); lastPhase = 'claude'; phase('claude', 'reading message') }
          else if (d.subtype === 'background_tasks_changed') {
            const prev = {}
            for (const t of L.tasks) prev[t.id] = t
            L.tasks = (Array.isArray(d.tasks) ? d.tasks : []).map((t) => {
              const tu = L.taskTool[t.task_id]
              return { id: t.task_id, type: t.task_type || '', description: t.description || '', since: prev[t.task_id] ? prev[t.task_id].since : Date.now(), command: tu ? taskWhat(L.toolIn[tu]) : (prev[t.task_id] && prev[t.task_id].command) || '' }
            })
            pushTasks(L)
            armIdle(id, L)
          } else if (d.subtype === 'task_started' && d.task_id && d.tool_use_id) {
            // may come right before or after background_tasks_changed: fill in the command either way
            L.taskTool[d.task_id] = d.tool_use_id
            const t = L.tasks.find((x) => x.id === d.task_id)
            if (t && !t.command) { t.command = taskWhat(L.toolIn[d.tool_use_id]); pushTasks(L) }
          } else if (/hook/i.test(d.subtype || '')) {
            const ev = d.hook_event || d.hook_event_name || d.event || (d.hook && d.hook.event) || ''
            if (/start|progress/i.test(d.subtype) && ev) phase('hook:' + ev, d.hook_name || '')
            else if (busy.has(id)) phase(lastPhase)
          }
        } else if (d.type === 'assistant' && d.message && Array.isArray(d.message.content)) {
          for (const c of d.message.content) if (c.type === 'tool_use' && c.id) L.toolIn[c.id] = c.input
          const tu = d.message.content.filter((c) => c.type === 'tool_use').pop()
          if (tu) {
            const n = tu.name || ''
            lastPhase = n === 'Skill' ? 'skills' : (n === 'Agent' || n === 'Task') ? 'agents' : n.startsWith('mcp__') ? 'mcp' : 'tools'
            phase(lastPhase, n + (summarize(tu.input) ? ' · ' + summarize(tu.input) : ''))
          } else if (d.message.content.some((c) => c.type === 'text')) { lastPhase = 'claude'; phase('claude', 'writing reply') }
          else if (d.message.content.some((c) => c.type === 'thinking')) { lastPhase = 'claude'; phase('claude', 'thinking') }
        } else if (d.type === 'control_response' && d.response) {
          const cb = L.replies[d.response.request_id]
          if (cb) { delete L.replies[d.response.request_id]; cb(d.response.subtype === 'success' ? d.response.response || {} : null, d.response.subtype === 'success' ? null : (d.response.error || 'failed')) }
        } else if (d.type === 'rate_limit_event') notePlanUsage(d.rate_limit_info)
        else if (d.type === 'user') { lastPhase = 'claude'; phase('claude', 'reading tool result') }
        else if (d.type === 'result') {
          lastPhase = 'stop'
          phase('stop', 'turn finished')
          let e = null
          if (d.is_error) { e = (typeof d.result === 'string' && d.result) || (Array.isArray(d.errors) && d.errors.join('; ')) || d.subtype || 'error'; resultErr = e }
          turnEnd(id, L, e ? (loginErr(r, e) || e) : null)
        }
      }
    })
    const finish = (error) => {
      if (L.ended) return
      L.ended = true; L.closed = true
      clearTimeout(L.idle)
      L.tasks = []
      turnEnd(id, L, error)
      clearInterval(L.poll)
      running.delete(id)
      delete runCwd[id]
      delete runProc[id]
      if (live[id] === L) delete live[id]
      stopped.delete(id)
      pushTasks(L)
      L.done()
      flushQueue(id)
    }
    p.on('error', (e) => finish(e.message))
    const onEnd = (code) => {
      if (L.ended) return
      const e = code === 0 || L.closed ? null : (loginErr(r, err + ' ' + resultErr) || err.trim().slice(-400) || resultErr || 'exit ' + code)
      finish(e)
    }
    p.on('close', onEnd)
    // 'close' waits for every stdio pipe: a process that claude started and that kept its stdout (a stray background job) would hold
    // it open forever after claude itself exited, and the chat would spin with no end. The exit is enough after a short grace period.
    p.on('exit', (code) => ctx.setTimeout(() => onEnd(code), 3000))
    return L
  }
  // wait for a closing process to exit; one that does not is stopped (Esc, then TERM / KILL). Never wait forever: a message sent
  // while the old process hangs would otherwise go nowhere, with nothing on screen.
  const waitExit = async (id, L) => {
    const within = (ms) => Promise.race([L.exited.then(() => true), new Promise((res) => ctx.setTimeout(() => res(false), ms))])
    if (await within(8000)) return
    ctx.log('claude for ' + id + ' did not exit after its input closed: stopping it')
    hardStop(id, L.cwd)
    if (await within(8000)) return
    throw new Error('The previous Claude process for this agent does not exit. Try again in a moment, or restart Agent Desk.')
  }
  // Send a message: written to the session's live process (started first if there is none). While a turn is running it is taken in mid-turn.
  const run = async (o) => {
    const { id, text } = o
    const sig = JSON.stringify([o.effort || '', o.extra || []])
    let L = live[id]
    if (L && !L.closed && L.sig !== sig) {
      // effort / team / tool switches are start flags: restart an idle process to apply them, keep a working one as it is
      if (!busy.has(id) && !L.tasks.length) { closeLive(id); await waitExit(id, L); L = null; o = { ...o, create: false } }
    }
    if (L && L.closed) { await waitExit(id, L); L = null; o = { ...o, create: false } }
    if (L) {
      // model and permission mode can change on a running process
      if (MODES.includes(o.mode) && o.mode !== L.mode && !(remoteOf(L.cwd) && o.mode === 'bypassPermissions')) { ctl(L, { subtype: 'set_permission_mode', mode: o.mode }); L.mode = o.mode }
      if (MODELS.includes(o.model) && o.model !== L.model) { ctl(L, { subtype: 'set_model', model: o.model }); L.model = o.model }
    } else L = startLive(o, sig)
    if (!busy.has(id)) { turnStart(id, L); ctx.ipc.send('phase', { cwd: L.cwd, phase: 'session', detail: '' }) }
    try { L.p.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n') } catch (e) { ctx.ipc.send('error', 'Could not send to Claude: ' + e.message) }
  }
  const sessionOf = async (cwd) => {
    const store = await getPeople()
    return (store[cwd] && store[cwd].sessionId) || Object.keys(runCwd).find((k) => runCwd[k] === cwd)
  }
  // kill the process (old way, and the fallback when an interrupt is not answered): SIGINT first = like Esc, SIGTERM/SIGKILL if it hangs
  const hardStop = (id, cwd) => {
    const pr = id && runProc[id]
    if (!pr) return
    stopped.add(id)
    const pid = pr.pid
    const r = remoteOf(cwd)
    if (r) {
      // the claude process lives on the host: signal it there (found without pkill, see RPS), then drop the ssh link
      const rsig = (n) => rSignal(r.dest, id, n)
      rsig('INT')
      ctx.setTimeout(() => { if (running.has(id)) rsig('TERM') }, 2000)
      ctx.setTimeout(() => { if (running.has(id)) { rsig('KILL'); try { process.kill(pid, 'SIGTERM') } catch (e) {} } }, 5000)
      return
    }
    const sig = (n) => { try { process.kill(pid, n) } catch (e) {} }
    sig('SIGINT')
    ctx.setTimeout(() => { if (running.has(id)) sig('SIGTERM') }, 2000)
    ctx.setTimeout(() => { if (running.has(id)) sig('SIGKILL') }, 5000)
  }
  // Stop button: interrupt the turn (like Esc). Background tasks keep running; the process stays.
  ctx.ipc.on('chat-stop', async ({ cwd }) => {
    const id = await sessionOf(cwd)
    const L = id && live[id]
    if (!L || L.closed) return hardStop(id, cwd)
    if (!busy.has(id)) return
    stopped.add(id)
    ctl(L, { subtype: 'interrupt' })
    ctx.setTimeout(() => { if (busy.has(id) && live[id] === L) hardStop(id, cwd) }, 5000)
  })
  // What the agent's claude process is running right now: its child processes as a tree (a command that seems stuck is often a git
  // hook, a build or a prompt waiting for input; this shows which). Local: ps here. SSH: one ssh call finds the process on the host.
  const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/
  const psList = (out) => {
    const list = []
    for (const line of String(out).split('\n')) { const m = PS_LINE.exec(line); if (m) list.push({ pid: Number(m[1]), ppid: Number(m[2]), etime: m[3], cmd: m[4] }) }
    return list
  }
  // ── Processes on an SSH host with nothing installed there: Linux always has /proc (slim containers ship no procps, so no ps, pgrep or
  // pkill); macOS and the BSDs have no /proc but always ship ps. Only sh builtins, tr and getconf. Signals go through the `kill` builtin.
  const RPS = 'if [ -r /proc/self/stat ]; then read -r U _ < /proc/uptime; echo "UP $U $(getconf CLK_TCK 2>/dev/null || echo 100)"; ' +
    'for d in /proc/[0-9]*; do [ "${d#/proc/}" = "$$" ] && continue; { read -r S < "$d/stat"; } 2>/dev/null || continue; ' +
    'C=$(tr "\\000" " " < "$d/cmdline" 2>/dev/null); [ -n "$C" ] && printf "S\\t%s\\t%s\\n" "$S" "$C"; done; ' +
    'else echo PS; ps -axo pid=,ppid=,etime=,command= 2>/dev/null || ps -eo pid=,ppid=,etime=,args=; fi; true'
  const fmtEtime = (sec) => {
    const t = Math.max(0, Math.floor(sec)), d = Math.floor(t / 86400), h = Math.floor(t / 3600) % 24, p = (n) => String(n).padStart(2, '0')
    return (d ? d + '-' : '') + (d || h ? p(h) + ':' : '') + p(Math.floor(t / 60) % 60) + ':' + p(t % 60)
  }
  const rpsList = (out) => {
    const s = String(out)
    if (!s.startsWith('UP ')) return psList(s.replace(/^PS\n/, ''))
    const list = []
    let up = 0, hz = 100
    for (const line of s.split('\n')) {
      if (line.startsWith('UP ')) { const a = line.split(' '); up = Number(a[1]) || 0; hz = Number(a[2]) || 100; continue }
      const t = line.startsWith('S\t') ? line.indexOf('\t', 2) : -1
      if (t < 0) continue
      // /proc/<pid>/stat: "pid (comm) state ppid …", field 22 = start time in clock ticks since boot; comm may hold spaces, so split after ")"
      const st = line.slice(2, t), f = st.slice(st.lastIndexOf(')') + 2).split(' ')
      list.push({ pid: parseInt(st, 10), ppid: Number(f[1]), etime: fmtEtime(up - Number(f[19]) / hz), cmd: line.slice(t + 1).trim() })
    }
    return list
  }
  const rProcs = async (dest) => {
    const res = await sshExec(dest, RPS, { timeout: 30000 })
    return res.code === 0 ? { list: rpsList(res.out.toString()) } : { list: null, error: sshFail(res, dest) }
  }
  // the claude processes of a session (chatOnly: `-p` runs). The shell that launched claude carries the same words, so shells are left out.
  const SHELL_RE = /^(\S*\/)?-?(sh|bash|dash|zsh|ash|ksh|busybox)$/
  const sessProcs = (list, id, chatOnly) => list.filter((p) => {
    const c = ' ' + p.cmd + ' '
    return !SHELL_RE.test(p.cmd.split(' ')[0]) && (c.includes(' --resume ' + id + ' ') || c.includes(' --session-id ' + id + ' ')) && (!chatOnly || c.includes(' -p '))
  })
  const rSignal = async (dest, id, sig) => {
    const { list } = await rProcs(dest)
    const pids = list ? sessProcs(list, id).map((p) => p.pid) : []
    if (pids.length) await sshExec(dest, 'kill -' + sig + ' ' + pids.join(' ') + ' 2>/dev/null; true', { timeout: 15000 })
  }
  const procTree = (list, rootPid) => {
    const kids = {}, info = {}
    for (const it of list) { info[it.pid] = it; (kids[it.ppid] = kids[it.ppid] || []).push(it.pid) }
    const out = []
    const walk = (pid, depth) => {
      for (const k of kids[pid] || []) {
        if (out.length >= 60) return
        const it = info[k]
        // Claude Code's Bash tool wraps each command in `bash -c source <shell snapshot> … eval <command>`: show it short
        const cmd = /\.claude\/shell-snapshots\//.test(it.cmd) ? 'bash (Claude Code runs the command in this shell)' : it.cmd.slice(0, 400)
        out.push({ pid: it.pid, etime: it.etime, depth, cmd })
        walk(k, depth + 1)
      }
    }
    walk(String(rootPid), 0)
    return out
  }
  ctx.ipc.on('proc-tree', async ({ cwd }) => {
    const reply = (o) => ctx.ipc.send('proc-tree', { cwd, ...o })
    try {
      const id = await sessionOf(cwd)
      const pr = id && runProc[id]
      if (!pr) return reply({ procs: [], error: 'No Claude process is running for this agent' })
      const r = remoteOf(cwd)
      if (r) {
        const { list, error } = await rProcs(r.dest)
        if (!list) return reply({ procs: [], error })
        const me = sessProcs(list, id)[0]
        if (!me) return reply({ procs: [], error: 'Claude is not running on ' + r.dest })
        return reply({ procs: procTree(list, me.pid) })
      }
      ctx.childProcess.execFile('ps', ['-axo', 'pid=,ppid=,etime=,command='], { timeout: 10000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        if (err) return reply({ procs: [], error: 'ps failed: ' + err.message })
        reply({ procs: procTree(psList(out), pr.pid) })
      })
    } catch (e) { reply({ procs: [], error: String(e && e.message || e) }) }
  })
  // Stop one background task (a background command or agent) without touching the conversation
  // Output of a background task that has ended: the tail of its output file (on the host for an SSH agent)
  ctx.ipc.on('task-output-file', async ({ cwd, file, taskId }) => {
    const MAX = 60000
    const reply = (o) => ctx.ipc.send('task-output-file', { taskId, ...o })
    if (!file || !/\.output$/.test(file)) return reply({ error: 'No output file for this task' })
    const r = remoteOf(cwd || '')
    if (r) {
      const res = await sshExec(r.dest, 'f=' + q(file) + '; [ -f "$f" ] || { echo NOFILE; exit 0; }; wc -c < "$f"; tail -c ' + MAX + ' "$f"', { timeout: 30000 })
      if (res.code !== 0) return reply({ error: sshFail(res, r.dest) })
      const i = res.out.indexOf(10)
      const head = res.out.subarray(0, i < 0 ? res.out.length : i).toString().trim()
      if (head === 'NOFILE') return reply({ error: 'The output is gone (Claude Code keeps it in a temporary folder)' })
      const total = Number(head) || 0
      return reply({ output: res.out.subarray(i + 1).toString('utf8'), total, truncated: total > MAX })
    }
    try {
      const total = fs.statSync(file).size
      const fd = fs.openSync(file, 'r')
      const len = Math.min(total, MAX)
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, total - len)
      fs.closeSync(fd)
      reply({ output: buf.toString('utf8'), total, truncated: total > MAX })
    } catch (e) { reply({ error: e.code === 'ENOENT' ? 'The output is gone (Claude Code keeps it in a temporary folder)' : String(e.message || e) }) }
  })
  // Live output of a background task (the panel polls it while it is open)
  ctx.ipc.on('bg-output', async ({ cwd, taskId }) => {
    const id = await sessionOf(cwd)
    const L = id && live[id]
    if (!L || L.closed || !taskId) return ctx.ipc.send('bg-output', { cwd, taskId, error: 'The task is no longer running' })
    ctl(L, { subtype: 'get_task_output', task_id: taskId }, (res, error) => {
      if (error) return ctx.ipc.send('bg-output', { cwd, taskId, error: String(error) })
      const out = String(res.output || '')
      ctx.ipc.send('bg-output', { cwd, taskId, output: out.length > 60000 ? out.slice(-60000) : out, total: res.total_bytes || out.length, truncated: !!res.truncated || out.length > 60000 })
    })
  })
  ctx.ipc.on('bg-stop', async ({ cwd, taskId }) => {
    const id = await sessionOf(cwd)
    const L = id && live[id]
    if (L && !L.closed && taskId) ctl(L, { subtype: 'stop_task', task_id: taskId })
  })
  ctx.ipc.on('send', ({ project, id, cwd, text }) => { if (text && (!running.has(id) || live[id])) run({ id, cwd, text }) })

  const getPeople = async () => {
    let store = {}
    try { store = JSON.parse((await ctx.storage.get('people')) || '{}') } catch (e) {}
    // drop agents left over from the old, removed SSH feature (current SSH agents carry `ssh: 1`)
    for (const k of Object.keys(store)) if (k.startsWith('ssh://') && !(store[k] && store[k].ssh && remoteOf(k))) delete store[k]
    return store
  }
  const preview = (cwd, id) => {
    try {
      const file = path.join(proj, enc(cwd), id + '.jsonl')
      const st = fs.statSync(file)
      const [head, tail] = readChunks(file, st.size)
      return previewOf(st.size > CH ? tail : head, st.mtimeMs)
    } catch (e) { return null }
  }
  const previewOf = (text, mtimeMs) => {
    {
      const st = { mtimeMs }
      const lines = text.split('\n')
      for (let k = lines.length - 1; k >= 0; k--) {
        const line = lines[k]
        if (!line || !line.includes('"role":') || line.startsWith('{"type":"api-request')) continue
        let o; try { o = JSON.parse(line) } catch (e) { continue }
        if ((o.type !== 'assistant' && o.type !== 'user') || o.isSidechain || !o.message) continue
        const c = o.message.content
        let t = ''
        if (typeof c === 'string') t = c
        else if (Array.isArray(c)) { const x = c.find((y) => y.type === 'text'); if (x) t = x.text }
        t = clean(t).replace(/[#*`>_\-]+/g, ' ').replace(/\s+/g, ' ').trim()
        if (t) return { text: (o.type === 'user' ? 'You: ' : '') + t.slice(0, 100), ts: st.mtimeMs }
      }
      return { text: '', ts: st.mtimeMs }
    }
  }
  // SSH agents: folder state + preview come from the host, cached here so the list is sent at once and updated when ssh answers
  const remoteInfo = {} // cwd -> { missing, offline, preview, at, busy }
  const probeRemote = async (cwd, sessionId) => {
    const r = remoteOf(cwd)
    const f = sessionId ? rSessFile(r.path, sessionId) : null
    const res = await sshExec(r.dest, 'if [ -d ' + q(r.path) + ' ]; then echo D; else echo N; fi' + (f ? '; f=' + f + '; if [ -f "$f" ]; then ' + MTIME('"$f"') + '; tail -c 262144 "$f"; fi' : ''), { timeout: 25000 })
    if (res.code !== 0) return { missing: false, offline: true, preview: (remoteInfo[cwd] || {}).preview || null }
    const txt = res.out.toString('utf8')
    const a = txt.indexOf('\n'), b = a < 0 ? -1 : txt.indexOf('\n', a + 1)
    const missing = txt.slice(0, a < 0 ? txt.length : a).trim() !== 'D'
    let pv = null
    if (b > 0) pv = previewOf(txt.slice(b + 1), Number(txt.slice(a + 1, b).trim()) * 1000 || Date.now())
    return { missing, offline: false, preview: pv }
  }
  const refreshRemote = (store) => {
    for (const cwd of Object.keys(store)) {
      if (!remoteOf(cwd)) continue
      const ri = remoteInfo[cwd] || (remoteInfo[cwd] = {})
      if (ri.busy || (ri.at && Date.now() - ri.at < 4000)) continue
      ri.busy = true
      probeRemote(cwd, store[cwd].sessionId).then((v) => {
        const changed = JSON.stringify([v.missing, v.offline, v.preview]) !== JSON.stringify([ri.missing, ri.offline, ri.preview])
        Object.assign(ri, v, { at: Date.now(), busy: false })
        if (changed) pushPeople(true)
      }, () => { ri.busy = false })
    }
  }
  const pushPeople = async (noProbe) => {
    const store = await getPeople()
    const list = Object.keys(store).map((cwd) => {
      const s = store[cwd] || {}
      const bound = s.sessionId ? s : null
      const r = remoteOf(cwd), ri = remoteInfo[cwd] || {}
      return { cwd, name: r ? (path.basename(r.path) || r.dest) : path.basename(cwd), remote: r ? r.dest : null, rpath: r ? r.path : null, offline: !!ri.offline, disabledTools: Array.isArray(s.disabledTools) ? s.disabledTools : [], profile: s.profile || null, missing: r ? !!ri.missing : !fs.existsSync(cwd), team: s.team || null, order: typeof s.order === 'number' ? s.order : null, last: 0, bound, preview: bound ? (r ? ri.preview || null : preview(cwd, s.sessionId)) : null }
    })
    ctx.ipc.send('people', list)
    if (noProbe !== true) refreshRemote(store)
  }
  // ── Teams: group agents; every member gets the team's shared info in its system prompt ──
  const getTeams = async () => { try { return JSON.parse((await ctx.storage.get('teams')) || '{}') } catch (e) { return {} } }
  const pushTeams = async () => ctx.ipc.send('teams', await getTeams())
  const agentName = (cwd, s) => (s && s.profile && s.profile.name) || path.basename(cwd)
  const teamArgs = async (cwd) => {
    const store = await getPeople()
    const me = store[cwd]
    const team = me && me.team ? (await getTeams())[me.team] : null
    if (!team) return []
    const mates = Object.keys(store).filter((k) => k !== cwd && store[k].team === me.team)
    const text = [
      '# Team "' + team.name + '"',
      'You are the agent "' + agentName(cwd, me) + '"' + (me.profile && me.profile.description ? ' (' + me.profile.description + ')' : '') + ', a member of the team "' + team.name + '".',
      mates.length ? 'Other members of the team:\n' + mates.map((k) => '- ' + agentName(k, store[k]) + (store[k].profile && store[k].profile.description ? ' — ' + store[k].profile.description : '') + ' (folder: ' + k + ')').join('\n') : 'You are currently the only member of the team.',
      team.brief ? '\n## Team brief\n' + team.brief : '',
    ].filter(Boolean).join('\n')
    // snapshot off: otherwise Claude Code freezes the prompt at the session's first request and later team edits never arrive
    return ['--append-system-prompt', text, '--system-prompt-snapshot', 'off']
  }
  ctx.ipc.on('load-teams', pushTeams)
  ctx.ipc.on('team-save', async ({ id, name, brief, color }) => {
    name = String(name || '').trim().slice(0, 60)
    if (!name) return ctx.ipc.send('error', 'The team needs a name')
    const teams = await getTeams()
    const tid = id && teams[id] ? id : 't' + Date.now().toString(36)
    teams[tid] = { name, brief: String(brief || '').slice(0, 20000), color: color || (teams[tid] && teams[tid].color) || null, created: (teams[tid] && teams[tid].created) || Date.now() }
    await ctx.storage.set('teams', JSON.stringify(teams))
    ctx.ipc.send('team-saved', { id: tid })
    pushTeams()
  })
  ctx.ipc.on('team-delete', async ({ id }) => {
    const teams = await getTeams()
    delete teams[id]
    await ctx.storage.set('teams', JSON.stringify(teams))
    const store = await getPeople()
    for (const k of Object.keys(store)) if (store[k].team === id) delete store[k].team
    await ctx.storage.set('people', JSON.stringify(store))
    pushTeams(); pushPeople()
  })
  ctx.ipc.on('set-team', async ({ cwd, team }) => {
    const store = await getPeople()
    if (!store[cwd]) return
    if (team) store[cwd].team = team; else delete store[cwd].team
    await ctx.storage.set('people', JSON.stringify(store))
    pushPeople()
  })
  // Drag & drop in the sidebar: team order + each agent's team and position
  ctx.ipc.on('reorder', async ({ teams: teamOrder, agents }) => {
    const teams = await getTeams()
    ;(teamOrder || []).forEach((id, i) => { if (teams[id]) teams[id].order = i })
    await ctx.storage.set('teams', JSON.stringify(teams))
    const store = await getPeople()
    for (const a of agents || []) {
      if (!store[a.cwd]) continue
      if (a.team && teams[a.team]) store[a.cwd].team = a.team; else delete store[a.cwd].team
      store[a.cwd].order = a.order
    }
    await ctx.storage.set('people', JSON.stringify(store))
    pushTeams(); pushPeople()
  })
  // Tools the user switched off for this agent: passed as --disallowedTools on every run (chat, terminal, SSH)
  const offArgs = (s) => (s && Array.isArray(s.disabledTools) && s.disabledTools.length ? ['--disallowedTools', s.disabledTools.join(',')] : [])
  ctx.ipc.on('tool-toggle', async ({ cwd, tools, off }) => {
    const store = await getPeople()
    if (!store[cwd]) return
    const list = (Array.isArray(tools) ? tools : [tools]).filter((t) => typeof t === 'string' && /^[A-Za-z0-9_.:-]+$/.test(t))
    const cur = new Set(Array.isArray(store[cwd].disabledTools) ? store[cwd].disabledTools : [])
    list.forEach((t) => (off ? cur.add(t) : cur.delete(t)))
    store[cwd].disabledTools = [...cur].sort()
    await ctx.storage.set('people', JSON.stringify(store))
    pushPeople(true)
  })
  ctx.ipc.on('team-prompt', async ({ cwd }) => { const a = await teamArgs(cwd); ctx.ipc.send('team-prompt', { cwd, text: a[1] || '' }) })
  ctx.ipc.on('set-profile', async ({ cwd, name, description, avatar }) => {
    const store = await getPeople()
    store[cwd] = { ...(store[cwd] || { sessionId: null, name: null }), profile: { name: String(name || '').slice(0, 60), description: String(description || '').slice(0, 200), avatar: avatar || null } }
    await ctx.storage.set('people', JSON.stringify(store))
    pushPeople()
  })
  ctx.ipc.on('remove-folder', async ({ cwd }) => {
    const store = await getPeople()
    delete store[cwd]
    await ctx.storage.set('people', JSON.stringify(store))
    pushPeople()
  })
  ctx.ipc.on('load-people', pushPeople)
  // checked when an agent is opened (no polling)
  ctx.ipc.on('check-folder', async ({ cwd }) => {
    if (!remoteOf(cwd)) return ctx.ipc.send('folder-state', { cwd, missing: !fs.existsSync(cwd) })
    const store = await getPeople()
    const v = await probeRemote(cwd, store[cwd] && store[cwd].sessionId)
    Object.assign(remoteInfo[cwd] || (remoteInfo[cwd] = {}), v, { at: Date.now() })
    ctx.ipc.send('folder-state', { cwd, missing: v.missing, offline: v.offline })
  })
  // ── Add an SSH agent: hosts from ~/.ssh/config, a folder browser on the host, then a check that claude is installed there ──
  const destOk = (dest) => { dest = String(dest || '').trim().replace(/^ssh:\/\//, ''); return DEST_RE.test(dest) ? dest : null }
  // Hosts come from Claude Desktop's SSH connections (ssh_configs.json); the sessions on them are this app's own
  const desktopDir = path.join(ctx.homePath, 'Library', 'Application Support', 'Claude')
  const desktopHosts = () => {
    const cfg = readJson(path.join(desktopDir, 'ssh_configs.json')) || {}
    const out = []
    for (const c of cfg.configs || []) { const h = destOk(c && c.sshHost); if (h && !out.some((x) => x.host === h)) out.push({ name: c.name || h, host: h }) }
    return out
  }
  ctx.ipc.on('ssh-hosts', () => ctx.ipc.send('ssh-hosts', desktopHosts()))
  const tokenState = () => ctx.ipc.send('token-state', { set: !!claudeToken, hint: claudeToken ? '…' + claudeToken.slice(-4) : '' })
  ctx.ipc.on('token-get', tokenState)
  ctx.ipc.on('token-set', async ({ token }) => {
    const t = String(token || '').trim()
    if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(t)) return ctx.ipc.send('error', 'That does not look like a Claude token (it starts with sk-ant-). Copy the whole line `claude setup-token` prints.')
    claudeToken = t
    await ctx.storage.set('claudeToken', t)
    tokenState()
    ctx.ipc.send('notice', 'Claude login saved. SSH agents use it from the next message.')
  })
  // ▶ Run `claude setup-token` here: it runs on this Mac in a PTY (it opens the browser to approve), and the token it prints is picked up
  // and saved automatically. The UI only ever sees the output with the token masked.
  let setupProc = null
  const TOKEN_RE = /sk-ant-oat\d*-[A-Za-z0-9_-]{20,}/
  ctx.ipc.on('token-setup', () => {
    if (setupProc) return
    const bin = fs.existsSync(path.join(ctx.homePath, '.local', 'bin', 'claude')) ? path.join(ctx.homePath, '.local', 'bin', 'claude') : 'claude'
    const p = ctx.childProcess.spawn('python3', [ptyFile, ctx.homePath, bin, 'setup-token'], {
      env: claudeEnv({ TERM: 'xterm-256color', PTY_COLS: '400', PTY_ROWS: '40' }), // wide, so the token is printed on one line
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    setupProc = p
    let raw = '', saved = false
    const plain = () => raw.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b[()][A-Z0-9]/g, '').replace(/\r/g, '')
    const onOut = async (chunk) => {
      raw += chunk.toString('utf8')
      if (raw.length > 200000) raw = raw.slice(-100000)
      const text = plain()
      const m = TOKEN_RE.exec(text)
      ctx.ipc.send('token-setup-out', { text: text.replace(new RegExp(TOKEN_RE.source, 'g'), (t) => t.slice(0, 14) + '…' + t.slice(-4) + ' (saved)').slice(-4000) })
      if (m && !saved) {
        saved = true
        claudeToken = m[0]
        await ctx.storage.set('claudeToken', claudeToken)
        tokenState()
        ctx.ipc.send('notice', 'Claude login saved. SSH agents use it from now on.')
        ctx.setTimeout(() => { try { p.kill() } catch (e) {} }, 1500)
      }
    }
    p.stdout.on('data', onOut)
    p.stderr.on('data', onOut)
    p.on('close', (code) => { if (setupProc === p) setupProc = null; ctx.ipc.send('token-setup-done', { ok: saved, error: saved ? null : code ? 'claude setup-token stopped (exit ' + code + ')' : 'No token was printed' }) })
    p.on('error', (e) => { if (setupProc === p) setupProc = null; ctx.ipc.send('token-setup-done', { ok: false, error: 'Could not run claude: ' + e.message }) })
    ctx.ipc.send('token-setup-out', { text: '' })
  })
  ctx.ipc.on('token-setup-input', ({ data }) => { if (setupProc && typeof data === 'string') setupProc.stdin.write(frame('d', Buffer.from(data, 'utf8'))) })
  ctx.ipc.on('token-setup-cancel', () => { if (setupProc) { try { setupProc.stdin.end() } catch (e) {} ; const p = setupProc; ctx.setTimeout(() => { try { p.kill() } catch (e) {} }, 800) } })
  ctx.ipc.on('token-clear', async () => { claudeToken = ''; await ctx.storage.delete('claudeToken'); tokenState() })
  ctx.ipc.on('ssh-browse', async ({ dest, dir }) => {
    const d = destOk(dest)
    if (!d) return ctx.ipc.send('ssh-browse', { dest, error: 'Invalid host. Use an ssh config alias or user@host[:port]' })
    const res = await sshExec(d, 'cd ' + rq(dir || '~') + ' 2>/dev/null || { echo NODIR; exit 0; }; pwd; echo "$HOME"; ls -1ApL 2>/dev/null | grep "/$"; exit 0', { timeout: 20000 }) // grep exits 1 when there are no subfolders: an empty folder is still a valid pick
    if (res.code !== 0) return ctx.ipc.send('ssh-browse', { dest: d, error: sshFail(res, d) })
    const lines = res.out.toString('utf8').split('\n').filter(Boolean)
    if (lines[0] === 'NODIR') return ctx.ipc.send('ssh-browse', { dest: d, dir, error: 'Folder not found on ' + d + ': ' + dir })
    ctx.ipc.send('ssh-browse', { dest: d, dir: lines[0], home: lines[1], dirs: lines.slice(2).map((x) => x.replace(/\/$/, '')).filter((x) => x !== '.git').slice(0, 2000) })
  })
  ctx.ipc.on('ssh-add', async ({ dest, dir }) => {
    const d = destOk(dest)
    if (!d) return ctx.ipc.send('ssh-added', { error: 'Invalid host. Use an ssh config alias or user@host[:port]' })
    const res = await sshExec(d, 'cd ' + rq(dir || '~') + ' 2>/dev/null || { echo NODIR; exit 0; }; pwd; ' + RCLAUDE + '{ [ -n "$C" ] && "$C" --version 2>/dev/null | head -n 1; } || echo NOCLAUDE', { timeout: 30000 })
    if (res.code !== 0) return ctx.ipc.send('ssh-added', { error: sshFail(res, d) })
    const lines = res.out.toString('utf8').split('\n').map((x) => x.trim()).filter(Boolean)
    if (lines[0] === 'NODIR') return ctx.ipc.send('ssh-added', { error: 'Folder not found on ' + d + ': ' + dir })
    if (!lines[1] || lines[1] === 'NOCLAUDE') return ctx.ipc.send('ssh-added', { error: 'Claude Code is not installed on ' + d + ' . Open one SSH session to it in Claude Desktop (it installs its CLI there), or install Claude Code there, then try again.' })
    const cwd = 'ssh://' + d + lines[0]
    const store = await getPeople()
    store[cwd] = { ...(store[cwd] || { sessionId: null, name: null }), ssh: 1 }
    await ctx.storage.set('people', JSON.stringify(store))
    delete remoteInfo[cwd]
    ctx.ipc.send('ssh-added', { cwd, version: lines[1] })
    pushPeople()
  })
  ctx.ipc.on('add-folder', async () => {
    const r = await ctx.dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths[0]) return
    const store = await getPeople()
    if (!store[r.filePaths[0]]) store[r.filePaths[0]] = { sessionId: null, name: null }
    await ctx.storage.set('people', JSON.stringify(store))
    pushPeople()
  })
  // Pasted / dropped images: written to a folder outside the repos and attached with "@path" (Claude Code reads it as an image)
  const pasteDir = path.join(ctx.homePath, '.nonla-desk', 'agent-desk', 'pastes')
  const saveImages = (images) => {
    const out = []
    for (const [i, im] of (images || []).slice(0, 8).entries()) {
      const m = /^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/i.exec(im && im.dataUrl || '')
      if (!m) continue
      const buf = Buffer.from(m[2], 'base64')
      if (buf.length > 12 * 1024 * 1024) continue
      fs.mkdirSync(pasteDir, { recursive: true })
      const f = path.join(pasteDir, 'paste-' + Date.now().toString(36) + '-' + i + '.' + m[1].toLowerCase().replace('jpeg', 'jpg'))
      fs.writeFileSync(f, buf)
      out.push(f)
    }
    return out
  }
  // remote agent: the image has to be on the host for claude to read it
  const saveImagesRemote = async (dest, images) => {
    const out = []
    for (const [i, im] of (images || []).slice(0, 8).entries()) {
      const m = /^data:image\/(png|jpe?g|gif|webp);base64,(.+)$/i.exec(im && im.dataUrl || '')
      if (!m) continue
      const buf = Buffer.from(m[2], 'base64')
      if (buf.length > 12 * 1024 * 1024) continue
      const name = 'paste-' + Date.now().toString(36) + '-' + i + '.' + m[1].toLowerCase().replace('jpeg', 'jpg')
      const res = await sshExec(dest, 'd="$HOME/.nonla-agent-desk/pastes"; mkdir -p "$d" && cat > "$d/' + name + '" && echo "$d/' + name + '"', { input: buf, timeout: 60000 })
      const f = res.out.toString().trim()
      if (res.code === 0 && f) out.push(f); else ctx.ipc.send('error', 'Could not upload image: ' + sshFail(res, dest))
    }
    return out
  }
  const imgMime = (f) => { const e = f.split('.').pop().toLowerCase(); return e === 'svg' ? 'image/svg+xml' : e === 'ico' ? 'image/x-icon' : 'image/' + (e === 'jpg' ? 'jpeg' : e) }
  ctx.ipc.on('read-image', async ({ path: p }) => {
    const r = remoteOf(p)
    if (r) {
      if (!/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(r.path)) return
      const res = await sshExec(r.dest, 'f=' + q(r.path) + '; [ -f "$f" ] || exit 2; [ "$(wc -c < "$f")" -le 8388608 ] || { echo BIG; exit 0; }; base64 < "$f" | tr -d "\\n"', { timeout: 60000 })
      const b64 = res.out.toString().trim()
      if (res.code !== 0 || !b64) return ctx.ipc.send('image-data', { path: p, error: 'could not read image' })
      if (b64 === 'BIG') return ctx.ipc.send('image-data', { path: p, error: 'image too large' })
      return ctx.ipc.send('image-data', { path: p, dataUrl: 'data:' + imgMime(r.path) + ';base64,' + b64 })
    }
    try {
      if (!/\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(p)) return
      const st = fs.statSync(p)
      if (st.size > 8 * 1024 * 1024) return ctx.ipc.send('image-data', { path: p, error: 'image too large' })
      ctx.ipc.send('image-data', { path: p, dataUrl: 'data:' + imgMime(p) + ';base64,' + fs.readFileSync(p).toString('base64') })
    } catch (e) { ctx.ipc.send('image-data', { path: p, error: 'could not read image' }) }
  })
  const queued = {} // session id -> message sent while Claude was still busy: runs when the current one ends
  const chatSend = async ({ cwd, text, name, mode, model, effort, images }, fromQueue) => {
    if (!text || !cwd) return
    // the UI shows the agent as working from the moment it sends: a message that never reaches Claude must end that, or it spins forever
    const fail = (msg) => ctx.ipc.send('send-done', { cwd, error: msg })
    try { await chatSend1({ cwd, text, name, mode, model, effort, images }, fromQueue, fail) } catch (e) { fail('Could not send to Claude: ' + (e && e.message || e)) }
  }
  const chatSend1 = async ({ cwd, text, name, mode, model, effort, images }, fromQueue, fail) => {
    const r = remoteOf(cwd)
    let rstate = null
    if (r) {
      // one round trip: folder still there? session file written? (the session id is only known after the store read, so check both names)
      const store0 = await getPeople()
      const sid = store0[cwd] && store0[cwd].sessionId
      const res = await sshExec(r.dest, '[ -d ' + q(r.path) + ' ] && echo D; ' + (sid ? '[ -f ' + rSessFile(r.path, sid) + ' ] && echo F; ' : '') + '[ "$(id -u)" = 0 ] && [ -z "$IS_SANDBOX" ] && echo R; true', { timeout: 25000 })
      if (res.code !== 0) return fail(sshFail(res, r.dest))
      rstate = res.out.toString()
      if (!/D/.test(rstate)) return fail('The folder of this agent no longer exists on ' + r.dest)
    }
    const files = fromQueue ? [] : r ? await saveImagesRemote(r.dest, images) : saveImages(images)
    if (files.length) text = text + '\n\n' + files.map((f) => '@' + f).join(' ')
    if (!r && !fs.existsSync(cwd)) return fail('The folder of this agent no longer exists')
    const store = await getPeople()
    let b = store[cwd]
    let create = false
    if (!b || !b.sessionId) {
      create = true
      b = { sessionId: ctx.crypto.randomUUID(), name: (name || '').trim() || 'Chat · ' + path.basename(cwd) }
      store[cwd] = { ...(store[cwd] || {}), ...b }
      await ctx.storage.set('people', JSON.stringify(store))
      pushPeople()
    }
    if (running.has(b.sessionId) && !live[b.sessionId]) { queued[b.sessionId] = { cwd, text, name, mode, model, effort }; return ctx.ipc.send('notice', 'This session is still running from before a reload (or in Terminal). Your message will be sent as soon as it finishes.') }
    // the id is stored but Claude Code never wrote its file (empty terminal session, failed first run…): --resume would fail with
    // "No conversation found", so start it again under the same id instead
    if (!create && !(r ? /F/.test(rstate) : fs.existsSync(path.join(proj, enc(cwd), b.sessionId + '.jsonl')))) create = true
    await run({ id: b.sessionId, cwd, text, create: create && !live[b.sessionId], name: b.name, mode, model, effort, extra: [...(await teamArgs(cwd)), ...offArgs(store[cwd])] })
  }
  ctx.ipc.on('chat-send', (d) => chatSend(d, false))
  const flushQueue = (id) => { const q = queued[id]; if (q) { delete queued[id]; chatSend(q, true).then(() => ctx.ipc.send('running-list', busyList())) } }
  // /clear: `claude -p` cannot clear a conversation, so the app starts a fresh session for this agent
  // (the old session file stays on disk, like Claude Code's own /clear). Like Claude Desktop it always clears at once: a reply in
  // progress and the session's background tasks are stopped with the old process.
  ctx.ipc.on('chat-clear', async ({ cwd }) => {
    const store = await getPeople()
    if (!store[cwd]) return
    const b = store[cwd]
    const id = b.sessionId, L = id && live[id]
    if (id && (busy.has(id) || (L && L.tasks.length))) { stopped.add(id); hardStop(id, cwd) }
    if (L) closeLive(id)
    store[cwd] = { ...b, sessionId: null, name: null }
    await ctx.storage.set('people', JSON.stringify(store))
    pushPeople()
    ctx.ipc.send('chat-cleared', { cwd })
  })
  ctx.ipc.on('chat-load', async ({ cwd }) => {
    const b = (await getPeople())[cwd]
    if (b && b.sessionId) loadSession({ cwd, id: b.sessionId, force: true })
  })

  // ── Slash commands: custom commands + skills (user, project, enabled plugins) ──
  const fmDesc = (file) => {
    try {
      const t = fs.readFileSync(file, 'utf8').slice(0, 4000)
      const m = t.match(/^---\n([\s\S]*?)\n---/)
      const meta = {}
      if (m) Object.assign(meta, fmMeta(m[1]))
      let d = meta.description || ''
      if (!d) { const body = (m ? t.slice(m[0].length) : t).split('\n').find((l) => l.trim() && !l.startsWith('#')); d = body ? body.trim() : '' }
      return { desc: d.slice(0, 160), hint: meta['argument-hint'] || '' }
    } catch (e) { return { desc: '', hint: '' } }
  }
  const readCommands = (dirPath, prefix, source, out) => {
    const walk = (d, ns) => {
      let items = []
      try { items = fs.readdirSync(d, { withFileTypes: true }) } catch (e) { return }
      for (const it of items) {
        const fp = path.join(d, it.name)
        if (it.isDirectory()) walk(fp, ns.concat(it.name))
        else if (it.name.endsWith('.md')) out.push({ name: prefix + ns.concat(it.name.slice(0, -3)).join(':'), kind: 'command', source, ...fmDesc(fp) })
      }
    }
    walk(dirPath, [])
  }
  const readSkills = (dirPath, prefix, source, out) => {
    let items = []
    try { items = fs.readdirSync(dirPath, { withFileTypes: true }) } catch (e) { return }
    for (const it of items) {
      const f = path.join(dirPath, it.name, 'SKILL.md')
      if ((it.isDirectory() || it.isSymbolicLink()) && fs.existsSync(f)) out.push({ name: prefix + it.name, kind: 'skill', source, ...fmDesc(f) })
    }
  }
  const scanCommands = (cwd) => {
    const out = []
    const home = path.join(ctx.homePath, '.claude')
    if (cwd) { readCommands(path.join(cwd, '.claude', 'commands'), '', 'project', out); readSkills(path.join(cwd, '.claude', 'skills'), '', 'project', out) }
    readCommands(path.join(home, 'commands'), '', 'user', out)
    readSkills(path.join(home, 'skills'), '', 'user', out)
    try {
      const enabled = (JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')).enabledPlugins) || {}
      const inst = JSON.parse(fs.readFileSync(path.join(home, 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {}
      for (const key of Object.keys(inst)) {
        if (!enabled[key]) continue
        const e = (inst[key] || []).find((x) => x.scope === 'user' || (x.projectPath && cwd && cwd.startsWith(x.projectPath))) || inst[key][0]
        if (!e || !e.installPath) continue
        const pname = key.split('@')[0]
        readCommands(path.join(e.installPath, 'commands'), pname + ':', pname, out)
        readSkills(path.join(e.installPath, 'skills'), pname + ':', pname, out)
      }
    } catch (e) {}
    const seen = new Set()
    return out.filter((c) => (seen.has(c.name) ? false : seen.add(c.name))).map((c) => c.name)
  }

  // Ask Claude Code itself: the init event of a headless run lists every slash command
  // usable there (built-ins, custom commands, skills, plugins). Kill it right after init.
  const cmdCache = {}
  const claudeInitRaw = (cwd) => new Promise((resolve) => {
    const bin = fs.existsSync(path.join(ctx.homePath, '.local', 'bin', 'claude')) ? path.join(ctx.homePath, '.local', 'bin', 'claude') : 'claude'
    let done = false, buf = ''
    const finish = (v) => { if (done) return; done = true; killHard(p); resolve(v) }
    const r = remoteOf(cwd)
    // same --chrome as live sessions, so Anatomy lists the Claude in Chrome server and its tools
    const iargs = ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--model', 'haiku', '--max-turns', '1', ...(r ? [] : ['--chrome']), '--', '.']
    const p = own(r
      ? sshSpawn(r.dest, RTOKEN + 'cd ' + q(r.path) + ' || exit 3; ' + RCLAUDE_RUN + iargs.join(' ') + ' </dev/null')
      : ctx.childProcess.spawn(bin, iargs, { cwd, env: claudeEnv() }))
    if (r) pushToken(p)
    p.stdout.on('data', (chunk) => {
      buf += chunk.toString()
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1)
        try {
          const d = JSON.parse(line)
          if (d.type === 'system' && d.subtype === 'init') return finish(d)
        } catch (e) {}
      }
    })
    p.on('error', () => finish(null))
    p.on('exit', () => finish(null))
    ctx.setTimeout(() => finish(null), remoteOf(cwd) ? 30000 : 15000)
  })
  const initCache = {}
  const initRuns = {} // cwd -> the init run in progress (several callers share one)
  const claudeInit = async (cwd, force) => {
    const c = initCache[cwd]
    if (!force && c && c.init && Date.now() - c.at < 10 * 60 * 1000) return c.init
    // a probe that failed (host slow or unreachable) is not retried for a minute: every list / anatomy call would start one more ssh
    if (!force && c && c.failedAt && Date.now() - c.failedAt < 60 * 1000) return c.init || null
    if (!initRuns[cwd]) initRuns[cwd] = claudeInitRaw(cwd).finally(() => { delete initRuns[cwd] })
    const init = await initRuns[cwd]
    if (init) initCache[cwd] = { ...(initCache[cwd] || {}), at: Date.now(), init, failedAt: 0 }
    else initCache[cwd] = { ...(initCache[cwd] || {}), failedAt: Date.now() }
    return init || (c && c.init) || null
  }
  ctx.ipc.on('list-commands', async ({ cwd }) => {
    if (!cwd) return
    const c = initCache[cwd]
    if (c && c.list) ctx.ipc.send('commands', { cwd, list: c.list })
    const init = await claudeInit(cwd)
    let list = init && init.slash_commands ? init.slash_commands : remoteOf(cwd) ? [] : scanCommands(cwd)
    list = [...new Set(list.filter((n) => n && !n.startsWith('_')))].sort((x, y) => x.localeCompare(y))
    if (initCache[cwd]) initCache[cwd].list = list
    ctx.ipc.send('commands', { cwd, list })
  })

  // ── Anatomy: what a Claude Code session in this folder is made of ──
  const BUILTIN_AGENTS = {
    'general-purpose': ['Researches questions, searches code and runs multi-step tasks.', 'all tools'],
    Explore: ['Read-only search agent for broad sweeps across many files.', 'read-only tools'],
    Plan: ['Designs implementation plans and weighs trade-offs. Read-only.', 'read-only tools'],
    'statusline-setup': ["Configures the user's Claude Code status line.", 'Read, Edit'],
    'claude-code-guide': ['Answers questions about Claude Code, the Agent SDK and the Claude API.', 'Bash, Read, WebFetch, WebSearch'],
    claude: ['Catch-all agent for tasks that fit no other agent.', 'all tools'],
    'web-fetch': ['Fetches and reads web pages for the main agent.', 'WebFetch'],
  }
  const readMeta = (file) => {
    try {
      const t = fs.readFileSync(file, 'utf8').slice(0, 6000)
      const m = t.match(/^---\n([\s\S]*?)\n---/)
      const meta = {}
      if (m) Object.assign(meta, fmMeta(m[1]))
      return meta
    } catch (e) { return {} }
  }
  const mdIn = (d) => { try { return fs.readdirSync(d).filter((f) => f.endsWith('.md')).map((f) => path.join(d, f)) } catch (e) { return [] } }
  const dirsIn = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory() || x.isSymbolicLink()).map((x) => path.join(d, x.name)) } catch (e) { return [] } }
  const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch (e) { return null } }

  const parseListing = (line) => {
    const out = {}
    try {
      const o = JSON.parse(line)
      const c = o && o.attachment && o.attachment.type === 'skill_listing' ? String(o.attachment.content || '') : ''
      for (const part of ('\n' + c).split('\n- ')) { const i = part.indexOf(': '); if (i > 0) { const n = part.slice(0, i).trim(); if (/^[\w:.@-]+$/.test(n)) out[n] = part.slice(i + 2).trim() } }
    } catch (e) {}
    return out
  }
  const skillDescs = async (cwd) => {
    const r = remoteOf(cwd)
    if (r) {
      const res = await sshExec(r.dest, 'for f in $(ls -t "$HOME/.claude/projects/' + enc(r.path) + '"/*.jsonl 2>/dev/null | head -n 3); do l=$(grep -h \'"skill_listing"\' "$f" | tail -n 1); [ -n "$l" ] && { printf "%s\\n" "$l"; break; }; done; true', { timeout: 30000 })
      return res.code === 0 ? parseListing(res.out.toString('utf8').trim()) : {}
    }
    const d = path.join(proj, enc(cwd))
    let files = []
    try { files = fs.readdirSync(d).filter((f) => f.endsWith('.jsonl')).map((f) => ({ f: path.join(d, f), m: fs.statSync(path.join(d, f)).mtimeMs })).sort((a, b) => b.m - a.m).slice(0, 3) } catch (e) { return {} }
    for (const { f } of files) {
      let last = null
      try { for (const line of fs.readFileSync(f, 'utf8').split('\n')) if (line.includes('"skill_listing"')) last = line } catch (e) {}
      if (last) return parseListing(last)
    }
    return {}
  }
  // Opening Anatomy shows what was read before right away, then reads the config again in the background and sends that too
  ctx.ipc.on('anatomy', async ({ cwd, force }) => {
    if (!cwd) return
    const c = initCache[cwd]
    if (force && c && c.init) await sendAnatomy(cwd, c.init)
    await sendAnatomy(cwd, await claudeInit(cwd, force))
  })
  const sendAnatomy = async (cwd, init) => {
    const rm = remoteOf(cwd)
    if (rm) {
      // which skills / agents are the user's (~/.claude) or the project's (<folder>/.claude) on the host: one ssh call lists them with their front matter
      const found = { skills: {}, agents: {} }
      const res = await sshExec(rm.dest, 'for d in "$HOME/.claude" ' + q(rm.path + '/.claude') + '; do for f in "$d"/skills/*/SKILL.md "$d"/agents/*.md; do [ -f "$f" ] && { printf "\\001%s\\n" "$f"; head -c 1500 "$f"; }; done; done; true', { timeout: 30000 })
      if (res.code === 0) for (const chunk of res.out.toString('utf8').split('\x01').slice(1)) {
        const i = chunk.indexOf('\n'), f = chunk.slice(0, i), body = chunk.slice(i + 1)
        const m = body.match(/^---\n([\s\S]*?)\n---/), meta = {}
        if (m) Object.assign(meta, fmMeta(m[1]))
        const scope = f.startsWith(rm.path + '/') ? 'project' : 'user'
        const file = 'ssh://' + rm.dest + f
        if (/\/skills\/[^/]+\/SKILL\.md$/.test(f)) { const n = f.split('/').slice(-2)[0]; if (!found.skills[n] || scope === 'project') found.skills[n] = { desc: meta.description || '', source: scope, file } }
        else { const n = meta.name || path.basename(f, '.md'); if (!found.agents[n] || scope === 'project') found.agents[n] = { desc: meta.description || '', tools: meta.tools || 'all tools', source: scope, file } }
      }
      const descs = await skillDescs(cwd)
      const srcOf = (n, hit) => (hit ? hit.source : n.includes(':') ? n.split(':')[0] : 'built-in')
      const bi = (n) => (found.agents[n] ? { name: n, ...found.agents[n] } : BUILTIN_AGENTS[n] ? { name: n, desc: BUILTIN_AGENTS[n][0], tools: BUILTIN_AGENTS[n][1], source: 'built-in' } : { name: n, desc: '', tools: '', source: srcOf(n) })
      return ctx.ipc.send('anatomy', {
        cwd, ok: !!init, remote: true,
        version: init && init.claude_code_version, model: init && init.model,
        agents: ((init && init.agents) || []).map(bi),
        skills: ((init && init.skills) || []).map((n) => ({ name: n, desc: (found.skills[n] || {}).desc || descs[n] || '', source: srcOf(n, found.skills[n]), file: (found.skills[n] || {}).file })),
        hooks: [], memory: [],
        tools: (init && init.tools) || [],
        mcp: ((init && init.mcp_servers) || []).filter((m) => m.status !== 'needs-auth' && (m.status === 'connected' || m.source !== 'plugin')),
        plugins: ((init && init.plugins) || []).map((p) => ({ name: p.name, version: p.version, source: p.source })),
      })
    }
    const home = path.join(ctx.homePath, '.claude')
    const plugins = (init && init.plugins) || []
    const roots = [
      { dir: path.join(cwd, '.claude'), source: 'project', prefix: '' },
      { dir: home, source: 'user', prefix: '' },
      ...plugins.map((p) => ({ dir: p.path, source: p.name, prefix: p.name + ':' })),
    ]

    // Agents
    const agentInfo = {}
    for (const r of roots) for (const f of mdIn(path.join(r.dir, 'agents'))) {
      const meta = readMeta(f)
      const name = r.prefix + (meta.name || path.basename(f, '.md'))
      if (!agentInfo[name]) agentInfo[name] = { name, desc: meta.description || '', tools: meta.tools || 'all tools', source: r.source, file: f }
    }
    const agentNames = (init && init.agents) || Object.keys(agentInfo)
    const agents = agentNames.map((n) => agentInfo[n] || (BUILTIN_AGENTS[n] ? { name: n, desc: BUILTIN_AGENTS[n][0], tools: BUILTIN_AGENTS[n][1], source: 'built-in' } : { name: n, desc: '', tools: '', source: 'built-in' }))

    // Skills
    const skillInfo = {}
    for (const r of roots) for (const d of dirsIn(path.join(r.dir, 'skills'))) {
      const f = path.join(d, 'SKILL.md')
      if (!fs.existsSync(f)) continue
      const meta = readMeta(f)
      const name = r.prefix + path.basename(d)
      if (!skillInfo[name]) skillInfo[name] = { name, desc: meta.description || '', source: r.source, file: f }
    }
    const descs = await skillDescs(cwd)
    const skills = ((init && init.skills) || Object.keys(skillInfo)).map((n) => {
      const k = skillInfo[n] || { name: n, desc: '', source: 'built-in' }
      return k.desc ? k : { ...k, desc: descs[n] || '' }
    })

    // Hooks
    const hooks = []
    // Find the script a hook command runs (e.g. "${CLAUDE_PROJECT_DIR}/.claude/hooks/x.sh", "node ${CLAUDE_PLUGIN_ROOT}/a.js")
    const scriptOf = (cmd, pluginRoot) => {
      if (!cmd) return null
      const expanded = String(cmd)
        .replace(/\$\{?CLAUDE_PROJECT_DIR\}?/g, cwd)
        .replace(/\$\{?CLAUDE_PLUGIN_ROOT\}?/g, pluginRoot || '')
        .replace(/\$\{?HOME\}?/g, ctx.homePath)
      const tokens = expanded.match(/"[^"]+"|'[^']+'|\S+/g) || []
      for (let t of tokens) {
        t = t.replace(/^["']|["']$/g, '').replace(/^~(?=\/)/, ctx.homePath)
        if (!t.includes('/') || t.startsWith('-')) continue
        const abs = path.isAbsolute(t) ? t : path.join(cwd, t)
        try { if (fs.statSync(abs).isFile()) return abs } catch (e) {}
      }
      return null
    }
    const addHooks = (obj, source, file, pluginRoot) => {
      const h = obj && obj.hooks
      if (!h || typeof h !== 'object') return
      for (const ev of Object.keys(h)) for (const g of h[ev] || []) for (const x of (g && g.hooks) || []) {
        hooks.push({ event: ev, matcher: g.matcher || '', type: x.type || 'command', command: x.command || x.url || x.prompt || '', source, file, script: x.type && x.type !== 'command' ? null : scriptOf(x.command, pluginRoot) })
      }
    }
    for (const [f, src] of [[path.join(home, 'settings.json'), 'user'], [path.join(cwd, '.claude', 'settings.json'), 'project'], [path.join(cwd, '.claude', 'settings.local.json'), 'local']]) addHooks(readJson(f), src, f)
    for (const p of plugins) { const f = path.join(p.path, 'hooks', 'hooks.json'); addHooks(readJson(f), p.name, f, p.path) }

    // Memory: CLAUDE.md chain + auto memory
    const memory = []
    const addMem = (f, scope) => { try { const st = fs.statSync(f); if (st.isFile()) memory.push({ path: f, scope, size: st.size, mtime: st.mtimeMs }) } catch (e) {} }
    addMem(path.join(home, 'CLAUDE.md'), 'user')
    const chain = []
    for (let d = cwd; d && d !== path.dirname(d); d = path.dirname(d)) { chain.unshift(d); if (d === ctx.homePath) break }
    for (const d of chain) {
      const scope = d === cwd ? 'project' : 'parent'
      addMem(path.join(d, 'CLAUDE.md'), scope); addMem(path.join(d, '.claude', 'CLAUDE.md'), scope); addMem(path.join(d, 'CLAUDE.local.md'), scope + ' (local)')
    }
    const auto = init && init.memory_paths && init.memory_paths.auto
    if (auto) for (const f of mdIn(auto)) addMem(f, 'auto memory')

    ctx.ipc.send('anatomy', {
      cwd,
      ok: !!init,
      version: init && init.claude_code_version,
      model: init && init.model,
      agents, skills, hooks, memory,
      tools: (init && init.tools) || [],
      // Only servers that are connected, or configured locally (not plugin-provided); never needs-auth
      mcp: ((init && init.mcp_servers) || []).filter((m) => m.status !== 'needs-auth' && (m.status === 'connected' || m.source !== 'plugin')),
      plugins: plugins.map((p) => ({ name: p.name, version: p.version, source: p.source })),
    })
  }
  // System prompt: the last raw "api-request-shape" line Claude Code wrote to the session file, sent as-is
  ctx.ipc.on('system-prompt', async ({ cwd }) => {
    const b = (await getPeople())[cwd]
    if (!b || !b.sessionId) return ctx.ipc.send('system-prompt', { cwd, none: 'No session yet. Send the first message, then look again.' })
    const r = remoteOf(cwd)
    if (r) {
      const f = rSessFile(r.path, b.sessionId)
      const res = await sshExec(r.dest, 'f=' + f + '; [ -f "$f" ] || { echo MISSING; exit 0; }; grep -c \'^{"type":"api-request-shape\' "$f"; grep \'^{"type":"api-request-shape\' "$f" | tail -n 1', { timeout: 60000 })
      if (res.code !== 0) return ctx.ipc.send('system-prompt', { cwd, none: sshFail(res, r.dest) })
      const t = res.out.toString('utf8'), i = t.indexOf('\n')
      const count = Number(t.slice(0, i < 0 ? t.length : i).trim()) || 0
      if (t.startsWith('MISSING')) return ctx.ipc.send('system-prompt', { cwd, none: 'No session file yet.' })
      if (!count) return ctx.ipc.send('system-prompt', { cwd, none: 'This session has not recorded a system prompt yet (at least one chat turn is needed).' })
      return ctx.ipc.send('system-prompt', { cwd, raw: t.slice(i + 1).trim(), count, file: 'ssh://' + r.dest + '/~/.claude/projects/' + enc(r.path) + '/' + b.sessionId + '.jsonl' })
    }
    const file = path.join(proj, enc(cwd), b.sessionId + '.jsonl')
    try {
      let raw = null, count = 0
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) if (line.startsWith('{"type":"api-request-shape')) { raw = line; count++ }
      if (!raw) return ctx.ipc.send('system-prompt', { cwd, none: 'This session has not recorded a system prompt yet (at least one chat turn is needed).' })
      ctx.ipc.send('system-prompt', { cwd, raw, count, file })
    } catch (e) {
      ctx.ipc.send('system-prompt', { cwd, none: e.code === 'ENOENT' ? 'No session file yet.' : String(e.message || e) })
    }
  })
  // Files tab: lazy directory listing
  // Which of a folder's entries git ignores (dimmed in the tree). Outside a repo, or if git fails, none.
  const ignoredIn = (dir, entries) => new Promise((resolve) => {
    if (!entries.length) return resolve(new Set())
    let p
    try {
      p = ctx.childProcess.execFile('git', ['check-ignore', '--stdin', '-z'], { cwd: dir, timeout: 10000, maxBuffer: 4 * 1024 * 1024 }, (err, out) =>
        resolve(new Set(String(out || '').split('\0').filter(Boolean).map((x) => x.replace(/\/$/, '')))))
    } catch (e) { return resolve(new Set()) }
    p.stdin.on('error', () => {})
    p.stdin.end(entries.map((e) => e.name + (e.isDir ? '/' : '')).join('\0') + '\0')
  })
  // ── Search in files (Files dialog → Search). ripgrep when the machine has it (it skips what .gitignore ignores, in every nested repo);
  // otherwise plain grep, which every machine has, skipping the usual build and dependency folders. Same script here and over ssh.
  const SEARCH_MAX = 2000 // matching lines
  const SKIP_DIRS = ['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.turbo', '.cache', 'coverage', 'vendor', '.venv', '__pycache__', 'target']
  const searchScript = (root, { query, regex, matchCase, word }) => {
    const rg = ['rg', '--line-number', '--no-heading', '--color', 'never', '--hidden', '--glob', q('!.git'), '--max-columns', '400', '--max-columns-preview', '-m', '200',
      regex ? '' : '-F', matchCase ? '-s' : '-i', word ? '-w' : '', '-e', q(query), '--', '.'].filter(Boolean).join(' ')
    const gr = ['grep', '-rnI', regex ? '-E' : '-F', matchCase ? '' : '-i', word ? '-w' : '', ...SKIP_DIRS.map((d) => '--exclude-dir=' + q(d)), '-e', q(query), '--', '.'].filter(Boolean).join(' ')
    return RPATH + 'cd ' + q(root) + ' || { echo NOROOT; exit 0; }; if command -v rg >/dev/null 2>&1; then echo RG; ' + rg + '; else echo GREP; ' + gr + '; fi 2>/dev/null | cut -c1-1000 | head -n ' + (SEARCH_MAX + 1) + '; true'
  }
  const parseSearch = (out, root) => {
    const lines = String(out).split('\n')
    const head = (lines.shift() || '').trim()
    if (head === 'NOROOT') return { error: 'Folder not found' }
    const files = [], byPath = {}
    let n = 0
    for (const l of lines) {
      if (!l) continue
      if (n >= SEARCH_MAX) return { files, total: n, truncated: true, tool: head }
      const m = /^(.*?):(\d+):(.*)$/.exec(l)
      if (!m) continue
      const rel = m[1].replace(/^\.\//, '')
      let f = byPath[rel]
      if (!f) { f = byPath[rel] = { path: root.replace(/\/$/, '') + '/' + rel, rel, matches: [] }; files.push(f) }
      f.matches.push({ line: Number(m[2]), text: m[3] })
      n++
    }
    return { files, total: n, truncated: false, tool: head }
  }
  let searchSeq = 0
  ctx.ipc.on('search-text', async (o) => {
    const { root, seq } = o || {}
    const query = String((o && o.query) || '')
    const reply = (d) => { if (seq === searchSeq) ctx.ipc.send('search-results', { seq, root, ...d }) }
    searchSeq = seq
    if (!root || !query) return reply({ files: [], total: 0 })
    const opts = { query, regex: !!o.regex, matchCase: !!o.matchCase, word: !!o.word }
    const r = remoteOf(root)
    try {
      if (r) {
        const res = await sshExec(r.dest, searchScript(r.path, opts), { timeout: 60000 })
        if (res.code !== 0) return reply({ files: [], total: 0, error: sshFail(res, r.dest) })
        return reply(parseSearch(res.out.toString('utf8'), root))
      }
      ctx.childProcess.execFile('sh', ['-c', searchScript(root, opts)], { cwd: ctx.homePath, env: claudeEnv(), timeout: 60000, maxBuffer: 32 * 1024 * 1024 }, (e, out) => {
        if (e && !out) return reply({ files: [], total: 0, error: e.message })
        reply(parseSearch(out, root))
      })
    } catch (e) { reply({ files: [], total: 0, error: String(e.message || e) }) }
  })
  ctx.ipc.on('list-dir', async ({ path: dir }) => {
    const r = remoteOf(dir)
    if (r) {
      // after the listing: the entries git ignores (a folder is passed as "name/" so a "dist/" rule matches it)
      const res = await sshExec(r.dest, 'cd ' + q(r.path) + ' && ls -1ApL 2>/dev/null; printf "\\001\\n"; ls -1ApL 2>/dev/null | git -c core.quotePath=false check-ignore --stdin 2>/dev/null; true', { timeout: 20000 })
      if (res.code !== 0) return ctx.ipc.send('dir-list', { path: dir, entries: [], error: res.code === 255 ? sshFail(res, r.dest) : 'Folder not found' })
      const [lsOut, ignOut] = res.out.toString('utf8').split('\u0001\n')
      if (ignOut === undefined) return ctx.ipc.send('dir-list', { path: dir, entries: [], error: 'Folder not found' })
      const ign = new Set(ignOut.split('\n').filter(Boolean).map((x) => x.replace(/\/$/, '')))
      const entries = lsOut.split('\n').filter(Boolean)
        .map((x) => { const name = x.replace(/\/$/, ''); return { name, isDir: x.endsWith('/'), ignored: ign.has(name) } })
        .filter((e) => e.name !== '.git' && e.name !== '.DS_Store')
        .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1)).slice(0, 3000)
      return ctx.ipc.send('dir-list', { path: dir, entries })
    }
    try {
      const items = await fs.promises.readdir(dir, { withFileTypes: true })
      const entries = items.filter((i) => i.name !== '.git' && i.name !== '.DS_Store')
        .map((i) => ({ name: i.name, isDir: i.isDirectory() || (i.isSymbolicLink() && (() => { try { return fs.statSync(path.join(dir, i.name)).isDirectory() } catch (e) { return false } })()) }))
        .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1)).slice(0, 3000)
      const ign = await ignoredIn(dir, entries)
      for (const e of entries) if (ign.has(e.name)) e.ignored = true
      ctx.ipc.send('dir-list', { path: dir, entries })
    } catch (e) { ctx.ipc.send('dir-list', { path: dir, entries: [], error: String(e.message || e) }) }
  })
  // ── Rename / delete from the file tree (Enter / Delete on a selected row). A rename never overwrites: an existing target is an error.
  // Delete on this Mac goes to the Trash (macOS `trash`, so Finder's Put Back works); on an SSH host it is rm -rf, after the user confirmed.
  const badName = (n) => !n || n === '.' || n === '..' || n.includes('/') || n.includes('\0')
  ctx.ipc.on('rename-path', async ({ path: p, name }) => {
    const reply = (d) => ctx.ipc.send('path-renamed', { path: p, ...d })
    name = String(name || '').trim()
    if (!p || typeof p !== 'string' || badName(name)) return reply({ error: 'Invalid name' })
    const to = p.slice(0, p.lastIndexOf('/') + 1) + name
    if (to === p) return reply({ to, ok: true })
    const r = remoteOf(p)
    if (r) {
      const t = r.path.slice(0, r.path.lastIndexOf('/') + 1) + name
      const res = await sshExec(r.dest, 'f=' + q(r.path) + '; t=' + q(t) + '; [ -e "$f" ] || [ -L "$f" ] || { echo NOFILE; exit 0; }; if [ -e "$t" ] || [ -L "$t" ]; then echo EXISTS; else mv -- "$f" "$t" && echo OK; fi', { timeout: 20000 })
      const o = res.out.toString().trim()
      if (res.code !== 0 || o !== 'OK') return reply({ error: o === 'NOFILE' ? 'Not found' : o === 'EXISTS' ? '"' + name + '" already exists' : res.code === 255 ? sshFail(res, r.dest) : String(res.err || o || 'Rename failed').trim() })
      return reply({ to, ok: true })
    }
    try {
      if (!path.isAbsolute(p)) throw new Error('Invalid path')
      // a case-only rename (readme → README) is the same file on a case-insensitive disk: allowed
      if (fs.existsSync(to) && to.toLowerCase() !== p.toLowerCase()) return reply({ error: '"' + name + '" already exists' })
      fs.renameSync(p, to)
      reply({ to, ok: true })
    } catch (e) { reply({ error: e.code === 'ENOENT' ? 'Not found' : String(e.message || e) }) }
  })
  ctx.ipc.on('delete-path', async ({ path: p }) => {
    const reply = (d) => ctx.ipc.send('path-deleted', { path: p, ...d })
    if (!p || typeof p !== 'string') return reply({ error: 'Invalid path' })
    const r = remoteOf(p)
    if (r) {
      if (!r.path.startsWith('/') || r.path.split('/').filter(Boolean).length < 2) return reply({ error: 'Refusing to delete ' + r.path })
      const res = await sshExec(r.dest, 'f=' + q(r.path) + '; [ -e "$f" ] || [ -L "$f" ] || { echo NOFILE; exit 0; }; rm -rf -- "$f" && echo OK', { timeout: 60000 })
      const o = res.out.toString().trim()
      if (res.code !== 0 || o !== 'OK') return reply({ error: o === 'NOFILE' ? 'Not found' : res.code === 255 ? sshFail(res, r.dest) : String(res.err || o || 'Delete failed').trim() })
      return reply({ ok: true })
    }
    if (!path.isAbsolute(p) || p.split('/').filter(Boolean).length < 2) return reply({ error: 'Refusing to delete ' + p })
    try { fs.lstatSync(p) } catch (e) { return reply({ error: 'Not found' }) }
    ctx.childProcess.execFile('/usr/bin/trash', [p], { timeout: 60000 }, (e, out, err) => {
      if (!e) return reply({ ok: true, trash: true })
      // no `trash` command (older macOS): move it into ~/.Trash ourselves, under a free name
      try {
        const bin = path.join(ctx.homePath, '.Trash')
        const base = path.basename(p)
        let dest = path.join(bin, base), n = 1
        while (fs.existsSync(dest)) dest = path.join(bin, base + ' ' + ++n)
        fs.renameSync(p, dest)
        reply({ ok: true, trash: true })
      } catch (e2) { reply({ error: String((err || '').trim() || e2.message || e2) }) }
    })
  })
  const remoteNotice = (p) => ctx.ipc.send('notice', 'This is on ' + remoteOf(p).dest + ', not on this Mac. Use the Files tab to work with it.')
  ctx.ipc.on('open-path', ({ path: p }) => { if (!p) return; if (remoteOf(p)) return remoteNotice(p); ctx.shell.openPath(p) })
  ctx.ipc.on('read-file', async ({ path: p }) => {
    const r = remoteOf(p)
    if (r) {
      const res = await sshExec(r.dest, 'f=' + q(r.path) + '; [ -f "$f" ] || { echo NOFILE; exit 0; }; s=$(wc -c < "$f"); echo $s; [ "$s" -le 1048576 ] && cat "$f"; true', { timeout: 60000 })
      if (res.code !== 0) return ctx.ipc.send('file-content', { path: p, error: sshFail(res, r.dest) })
      const i = res.out.indexOf(10)
      const head = res.out.subarray(0, i < 0 ? res.out.length : i).toString().trim()
      if (head === 'NOFILE') return ctx.ipc.send('file-content', { path: p, error: 'File was deleted' })
      const size = Number(head) || 0
      if (size > 1024 * 1024) return ctx.ipc.send('file-content', { path: p, error: 'File too large (' + Math.round(size / 1024) + ' KB)' })
      const buf = res.out.subarray(i + 1)
      if (buf.subarray(0, 8000).includes(0)) return ctx.ipc.send('file-content', { path: p, error: 'Binary file, cannot be displayed' })
      return ctx.ipc.send('file-content', { path: p, content: buf.toString('utf8'), size })
    }
    try {
      const st = fs.statSync(p)
      if (!st.isFile()) throw new Error('Not a file')
      if (st.size > 1024 * 1024) return ctx.ipc.send('file-content', { path: p, error: 'File too large (' + Math.round(st.size / 1024) + ' KB)' })
      const buf = fs.readFileSync(p)
      if (buf.subarray(0, 8000).includes(0)) return ctx.ipc.send('file-content', { path: p, error: 'Binary file, cannot be displayed' })
      ctx.ipc.send('file-content', { path: p, content: buf.toString('utf8'), size: st.size })
    } catch (e) {
      ctx.ipc.send('file-content', { path: p, error: e.code === 'ENOENT' ? 'File was deleted' : String(e.message || e) })
    }
  })

  ctx.ipc.on('write-file', async ({ path: p, content }) => {
    const r = remoteOf(p)
    if (r) {
      if (typeof content !== 'string') return ctx.ipc.send('file-saved', { path: p, error: 'Nothing to save' })
      const res = await sshExec(r.dest, 'f=' + q(r.path) + '; [ -f "$f" ] || { echo NOFILE; exit 0; }; cat > "$f" && echo OK', { input: content, timeout: 60000 })
      const o = res.out.toString().trim()
      if (res.code !== 0 || o !== 'OK') return ctx.ipc.send('file-saved', { path: p, error: o === 'NOFILE' ? 'File was deleted' : sshFail(res, r.dest) })
      ctx.ipc.send('file-saved', { path: p, ok: true })
      return ctx.ipc.send('file-content', { path: p, content, size: Buffer.byteLength(content) })
    }
    try {
      if (typeof content !== 'string') throw new Error('Nothing to save')
      const st = fs.statSync(p)
      if (!st.isFile()) throw new Error('Not a file')
      fs.writeFileSync(p, content, 'utf8')
      ctx.ipc.send('file-saved', { path: p, ok: true })
      ctx.ipc.send('file-content', { path: p, content, size: Buffer.byteLength(content) })
    } catch (e) {
      ctx.ipc.send('file-saved', { path: p, error: e.code === 'ENOENT' ? 'File was deleted' : String(e.message || e) })
    }
  })

  // ── Git changes: repos at cwd or inside it (depth ≤ 3) ──
  const gitRun = (cwd, args) => new Promise((resolve) => {
    ctx.childProcess.execFile('git', args, { cwd, maxBuffer: 20 * 1024 * 1024 }, (err, stdout) => resolve({ err, out: stdout || '' }))
  })
  // the committed (HEAD) version of a file, for the diff view in the file viewer; base: null = not in HEAD / not a repo
  ctx.ipc.on('read-file-base', async ({ path: p }) => {
    const r = remoteOf(p)
    const fp = r ? r.path : p
    const dir = path.posix.dirname(fp), name = path.posix.basename(fp)
    let out, ok
    if (r) {
      const res = await sshExec(r.dest, 'cd ' + q(dir) + ' 2>/dev/null && git show ' + q('HEAD:./' + name) + ' 2>/dev/null', { timeout: 60000 })
      if (res.code === 255) return ctx.ipc.send('file-base', { path: p, base: null, error: sshFail(res, r.dest) })
      ok = res.code === 0; out = res.out
    } else {
      const res = await new Promise((resolve) => ctx.childProcess.execFile('git', ['show', 'HEAD:./' + name], { cwd: dir, encoding: 'buffer', maxBuffer: 20 * 1024 * 1024 }, (err, stdout) => resolve({ err, out: stdout })))
      ok = !res.err; out = res.out
    }
    if (!ok || !out || out.length > 1024 * 1024 || out.subarray(0, 8000).includes(0)) return ctx.ipc.send('file-base', { path: p, base: null })
    ctx.ipc.send('file-base', { path: p, base: out.toString('utf8') })
  })
  const SKIP = new Set(['node_modules', 'dist', 'build', '.next', 'vendor', 'target', 'Library'])
  const findRepos = async (root) => {
    const top = await gitRun(root, ['rev-parse', '--show-toplevel'])
    const found = []
    if (!top.err) found.push(top.out.trim())
    const scan = (dir, depth) => {
      let items = []
      try { items = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return }
      for (const it of items) {
        if (!it.isDirectory() || it.name.startsWith('.') || SKIP.has(it.name)) continue
        const sub = path.join(dir, it.name)
        if (fs.existsSync(path.join(sub, '.git'))) found.push(sub)
        if (depth < 3) scan(sub, depth + 1)
      }
    }
    scan(root, 1)
    return [...new Set(found)]
  }
  const parseStatus = (out) => {
    const parts = out.split('\0').filter(Boolean)
    let branch = '', upstream = '', ahead = 0, behind = 0, gone = false
    const files = []
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i]
      if (e.startsWith('## ')) {
        // "## main...origin/main [ahead 2, behind 1]", "## main...origin/main [gone]", "## main" (no upstream), "## HEAD (no branch)"
        const h = e.slice(3), m = h.match(/^(.*?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/)
        branch = (m ? m[1] : h).replace(/^No commits yet on /, '')
        upstream = (m && m[2]) || ''
        const tr = (m && m[3]) || ''
        const a = tr.match(/ahead (\d+)/), b = tr.match(/behind (\d+)/)
        ahead = a ? +a[1] : 0; behind = b ? +b[1] : 0; gone = tr === 'gone'
        continue
      }
      if (e.length < 4) continue
      const X = e[0], Y = e[1]
      if (X === 'R' || X === 'C') i++
      let status
      if (X === '?' && Y === '?') status = 'U'
      else if (X === 'U' || Y === 'U' || (X === 'A' && Y === 'A') || (X === 'D' && Y === 'D')) status = '!'
      else status = Y !== ' ' ? Y : X
      files.push({ rel: e.slice(3), status })
      if (files.length >= 800) break
    }
    return { branch, upstream, ahead, behind, gone, detached: branch.startsWith('HEAD (no branch)'), files }
  }
  // fetch without ever prompting (no password / passphrase / host-key questions): a repo that needs one just stays unfetched
  const FETCH_ENV = 'GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=8"'
  const fetchedAt = {} // top -> last fetch time (ms), so polling never fetches a repo more than once per 15 s
  // Pull button (only shown when a repo is behind): fast-forward only, so it never makes a merge commit or touches
  // local work; anything else (diverged, conflicting local edits) comes back as git's own message
  ctx.ipc.on('git-pull', async ({ cwd, top }) => {
    const done = (error) => ctx.ipc.send('git-pull-done', { cwd, top, error: error || null })
    const rm = remoteOf(top)
    if (rm) {
      const res = await sshExec(rm.dest, 'cd ' + q(rm.path) + ' && ' + FETCH_ENV + ' git pull --ff-only --quiet </dev/null 2>&1', { timeout: 120000 })
      return done(res.code === 0 ? null : (res.out.toString('utf8').trim() || sshFail(res, rm.dest)))
    }
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=8' }
    ctx.childProcess.execFile('git', ['pull', '--ff-only', '--quiet'], { cwd: top, env, timeout: 120000 }, (err, out, errOut) => done(err ? ((errOut || '') + (out || '')).trim() || err.message : null))
  })
  ctx.ipc.on('git-changes', async ({ cwd, fetch: wantFetch }) => {
    try {
      const repos = []
      const rm = remoteOf(cwd)
      if (rm) {
        // one round trip: repo at the folder + repos below it (depth <= 4), each followed by its status; \x01<top>\n separates them
        const script = 'cd ' + q(rm.path) + ' || exit 0; { git rev-parse --show-toplevel 2>/dev/null; find . -mindepth 2 -maxdepth 4 \\( -name node_modules -o -name dist -o -name build -o -name vendor -o -name target -o -name .next \\) -prune -o -name .git -print 2>/dev/null | while IFS= read -r g; do (cd "$(dirname "$g")" && pwd); done; } | sort -u | while IFS= read -r top; do printf "\\001%s\\n" "$top"; ' + (wantFetch ? '( ' + FETCH_ENV + ' $(command -v timeout >/dev/null && echo timeout 20) git -C "$top" fetch --all --prune --quiet </dev/null >/dev/null 2>&1 || true ); ' : '') + 'git -C "$top" status -b --porcelain=v1 -z -uall 2>/dev/null; done'
        const res = await sshExec(rm.dest, script, { timeout: wantFetch ? 120000 : 60000 })
        if (res.code !== 0) return ctx.ipc.send('git-changes', { cwd, repos: [], error: sshFail(res, rm.dest) })
        for (const chunk of res.out.toString('utf8').split('\x01').slice(1)) {
          const i = chunk.indexOf('\n')
          const top = chunk.slice(0, i), st = parseStatus(chunk.slice(i + 1))
          repos.push({ top: 'ssh://' + rm.dest + top, name: path.basename(top), rel: path.relative(rm.path, top), ...st })
        }
        return ctx.ipc.send('git-changes', { cwd, repos })
      }
      const tops = await findRepos(cwd)
      if (wantFetch) {
        const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=8' }
        await Promise.all(tops.filter((t) => !(fetchedAt[t] > Date.now() - 15000)).map((t) => new Promise((resolve) => {
          fetchedAt[t] = Date.now()
          ctx.childProcess.execFile('git', ['fetch', '--all', '--prune', '--quiet'], { cwd: t, env, timeout: 20000 }, () => resolve())
        })))
      }
      for (const top of tops) {
        const r = await gitRun(top, ['status', '-b', '--porcelain=v1', '-z', '-uall'])
        if (r.err) continue
        repos.push({ top, name: path.basename(top), rel: path.relative(cwd, top), ...parseStatus(r.out) })
      }
      ctx.ipc.send('git-changes', { cwd, repos })
    } catch (e) {
      ctx.ipc.send('git-changes', { cwd, repos: [], error: String(e.message || e) })
    }
  })

  ctx.ipc.on('session-info', async ({ cwd }) => {
    const b = (await getPeople())[cwd]
    if (!b || !b.sessionId) return ctx.ipc.send('session-info', { cwd, none: true })
    const r = remoteOf(cwd)
    const file = r ? 'ssh://' + r.dest + '/~/.claude/projects/' + enc(r.path) + '/' + b.sessionId + '.jsonl' : path.join(proj, enc(cwd), b.sessionId + '.jsonl')
    const info = { cwd, sessionId: b.sessionId, name: b.name, file, exists: false }
    try {
      let text
      if (r) {
        // the api-request lines are most of the file and not needed here: filter them on the host
        const res = await sshExec(r.dest, 'f=' + rSessFile(r.path, b.sessionId) + '; [ -f "$f" ] || exit 2; wc -c < "$f"; ' + MTIME('"$f"') + '; grep -v \'^{"type":"api-request\' "$f"', { timeout: 120000 })
        if (res.code !== 0) throw new Error('remote')
        const t = res.out.toString('utf8'), a = t.indexOf('\n'), c = t.indexOf('\n', a + 1)
        info.exists = true; info.size = Number(t.slice(0, a).trim()); info.mtime = Number(t.slice(a + 1, c).trim()) * 1000
        text = t.slice(c + 1)
      } else {
        const st = fs.statSync(file)
        info.exists = true; info.size = st.size; info.mtime = st.mtimeMs
        text = fs.readFileSync(file, 'utf8')
      }
      const models = {}
      let userMsgs = 0, assistantMsgs = 0, toolCalls = 0, inTok = 0, outTok = 0, cacheRead = 0, cacheWrite = 0, lastCtx = 0
      for (const line of text.split('\n')) {
        if (!line) continue
        let d
        try { d = JSON.parse(line) } catch (e) { continue }
        if (d.timestamp) { if (!info.startedAt) info.startedAt = d.timestamp; info.lastAt = d.timestamp }
        if (d.version) info.version = d.version
        if (d.gitBranch) info.gitBranch = d.gitBranch
        if (d.effort) info.effort = d.effort
        const m = d.message
        if (d.type === 'user' && m) {
          const c = m.content
          if (typeof c === 'string' ? c.trim() : Array.isArray(c) && c.some((x) => x.type === 'text')) userMsgs++
        } else if (d.type === 'assistant' && m) {
          if (Array.isArray(m.content)) {
            if (m.content.some((x) => x.type === 'text')) assistantMsgs++
            toolCalls += m.content.filter((x) => x.type === 'tool_use').length
          }
          if (m.model && m.model !== '<synthetic>') models[m.model] = (models[m.model] || 0) + 1
          const u = m.usage
          if (u) {
            inTok += u.input_tokens || 0; outTok += u.output_tokens || 0
            cacheRead += u.cache_read_input_tokens || 0; cacheWrite += u.cache_creation_input_tokens || 0
            lastCtx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)
          }
        }
      }
      Object.assign(info, { models: Object.keys(models), userMsgs, assistantMsgs, toolCalls, inTok, outTok, cacheRead, cacheWrite, lastCtx })
    } catch (e) {}
    info.running = busy.has(b.sessionId)
    ctx.ipc.send('session-info', info)
  })

  // ── Embedded terminal: interactive `claude` in a PTY (python3 pty helper; Bun has no PTY) ──
  const PTY_PY = [
    'import os, sys, pty, select, struct, fcntl, termios, signal',
    'cwd = sys.argv[1]; cmd = sys.argv[2:]',
    'pid, fd = pty.fork()',
    'if pid == 0:',
    '    os.chdir(cwd)',
    '    os.execvp(cmd[0], cmd)',
    'def setsize(r, c):',
    '    try: fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))',
    '    except Exception: pass',
    'setsize(int(os.environ.get("PTY_ROWS", "30")), int(os.environ.get("PTY_COLS", "100")))',
    'inbuf = b""; sin = sys.stdin.fileno(); sout = sys.stdout.fileno()',
    'def out(b):',
    '    while b:',
    '        n = os.write(sout, b); b = b[n:]',
    'while True:',
    '    try: r, _, _ = select.select([fd, sin], [], [])',
    '    except InterruptedError: continue',
    '    if fd in r:',
    '        try: data = os.read(fd, 65536)',
    '        except OSError: break',
    '        if not data: break',
    '        out(data)',
    '    if sin in r:',
    '        chunk = os.read(sin, 65536)',
    '        if not chunk:',
    '            try: os.kill(pid, signal.SIGHUP)',
    '            except Exception: pass',
    '            break',
    '        inbuf += chunk',
    '        while len(inbuf) >= 5:',
    '            t = inbuf[0:1]; n = struct.unpack(">I", inbuf[1:5])[0]',
    '            if len(inbuf) < 5 + n: break',
    '            payload = inbuf[5:5 + n]; inbuf = inbuf[5 + n:]',
    '            try:',
    '                if t == b"d": os.write(fd, payload)',
    '                elif t == b"r":',
    '                    rows, cols = struct.unpack(">HH", payload); setsize(rows, cols); os.kill(pid, signal.SIGWINCH)',
    '            except Exception: pass',
    'try:',
    '    _, st = os.waitpid(pid, 0)',
    '    sys.exit(os.waitstatus_to_exitcode(st))',
    'except Exception: sys.exit(0)',
  ].join('\n')
  const ptyFile = path.join(ctx.tmpPath || ctx.os.tmpdir(), 'nonla-agent-desk-pty.py')
  try { fs.writeFileSync(ptyFile, PTY_PY) } catch (e) { ctx.log('pty helper write failed', e.message) }
  const terms = {} // cwd -> { p, buf: Buffer[], size, rid, closing, exited }
  let termSeq = 0
  const frame = (type, payload) => {
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
    const head = Buffer.alloc(5)
    head.write(type, 0, 'ascii'); head.writeUInt32BE(body.length, 1)
    return Buffer.concat([head, body])
  }
  const TERM_KEEP = 400 * 1024
  ctx.ipc.on('term-open', async ({ cwd, cols, rows, light }) => {
    if (!cwd) return
    if (remoteOf(cwd)) return ctx.ipc.send('term-exit', { cwd, error: 'SSH agents have no Terminal mode, use Chat' })
    if (!fs.existsSync(cwd)) return ctx.ipc.send('term-exit', { cwd, error: 'The folder of this agent no longer exists' })
    let t = terms[cwd]
    if (t && t.closing) { // being closed (user left the tab): wait for it to exit, then start a fresh one
      await t.exited
      t = terms[cwd]
    }
    if (t) { // already running: replay what it printed so far
      ctx.ipc.send('term-state', { cwd, open: true, rid: t.rid })
      ctx.ipc.send('term-data', { cwd, reset: true, b64: Buffer.concat(t.buf).toString('base64') })
      if (cols && rows) t.p.stdin.write(frame('r', Buffer.from([rows >> 8, rows & 255, cols >> 8, cols & 255])))
      return
    }
    const store = await getPeople()
    let b = store[cwd]
    const args = []
    const hasFile = !!(b && b.sessionId && fs.existsSync(path.join(proj, enc(cwd), b.sessionId + '.jsonl')))
    if (b && b.sessionId && hasFile) args.push('--resume', b.sessionId)
    else if (b && b.sessionId) args.push('--session-id', b.sessionId, '--name', b.name || ('Terminal · ' + path.basename(cwd)))
    else {
      b = { sessionId: ctx.crypto.randomUUID(), name: 'Terminal · ' + path.basename(cwd) }
      store[cwd] = { ...(store[cwd] || {}), ...b }
      await ctx.storage.set('people', JSON.stringify(store))
      args.push('--session-id', b.sessionId, '--name', b.name)
      pushPeople()
    }
    if (live[b.sessionId] && !busy.has(b.sessionId) && !live[b.sessionId].tasks.length) await closeLive(b.sessionId)
    if (running.has(b.sessionId)) return ctx.ipc.send('term-exit', { cwd, error: live[b.sessionId] && !busy.has(b.sessionId) ? 'A background task of this session is still running in chat mode: stop it first, then open Terminal' : 'The session is running in chat mode, wait for the reply to finish, then open Terminal' })
    const bin = fs.existsSync(path.join(ctx.homePath, '.local', 'bin', 'claude')) ? path.join(ctx.homePath, '.local', 'bin', 'claude') : 'claude'
    args.push(...(await teamArgs(cwd)), ...offArgs(store[cwd]), '--chrome')
    const p = ctx.childProcess.spawn('python3', [ptyFile, fs.existsSync(cwd) ? cwd : ctx.homePath, bin, ...args], {
      env: claudeEnv({ TERM: 'xterm-256color', COLORTERM: 'truecolor', COLORFGBG: light ? '0;15' : '15;0', PTY_COLS: String(cols || 100), PTY_ROWS: String(rows || 30) }),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const rec = { p, buf: [], size: 0, sessionId: b.sessionId, rid: ++termSeq, closing: false }
    rec.exited = new Promise((resolve) => { rec.done = resolve })
    terms[cwd] = rec
    running.add(b.sessionId)
    ctx.ipc.send('term-state', { cwd, open: true, rid: rec.rid })
    const onOut = (chunk) => {
      rec.buf.push(chunk); rec.size += chunk.length
      while (rec.size > TERM_KEEP && rec.buf.length > 1) rec.size -= rec.buf.shift().length
      ctx.ipc.send('term-data', { cwd, b64: chunk.toString('base64') })
    }
    p.stdout.on('data', onOut)
    p.stderr.on('data', onOut)
    p.on('close', (code) => {
      if (terms[cwd] === rec) delete terms[cwd]
      running.delete(rec.sessionId)
      ctx.ipc.send('term-exit', { cwd, code, rid: rec.rid })
      ctx.ipc.send('term-state', { cwd, open: false, rid: rec.rid })
      rec.done()
      pushPeople()
    })
    p.on('error', (e) => ctx.ipc.send('term-exit', { cwd, error: 'Could not run python3: ' + e.message }))
  })
  ctx.ipc.on('term-input', ({ cwd, data }) => { const t = terms[cwd]; if (t && data) t.p.stdin.write(frame('d', Buffer.from(data, 'utf8'))) })
  ctx.ipc.on('term-resize', ({ cwd, cols, rows }) => {
    const t = terms[cwd]
    if (t && cols > 0 && rows > 0) t.p.stdin.write(frame('r', Buffer.from([rows >> 8, rows & 255, cols >> 8, cols & 255])))
  })
  ctx.ipc.on('term-close', ({ cwd }) => { const t = terms[cwd]; if (t) { t.closing = true; try { t.p.stdin.end() } catch (e) {} ; ctx.setTimeout(() => { try { t.p.kill() } catch (e) {} }, 1500) } })
  ctx.ipc.on('term-list', () => ctx.ipc.send('term-list', Object.keys(terms)))

  // ── Dev servers: .claude/launch.json in the agent's folder (the same file Claude Code's preview uses) ──
  // { version, configurations: [{ name, runtimeExecutable, runtimeArgs, port, url?, cwd?, env? }] }. Comments and trailing commas are allowed.
  const looseJson = (t) => {
    let o = '', i = 0, str = false
    while (i < t.length) {
      const c = t[i]
      if (str) { o += c; if (c === '\\') { o += t[i + 1] || ''; i += 2; continue } if (c === '"') str = false; i++; continue }
      if (c === '"') { str = true; o += c; i++; continue }
      if (c === '/' && t[i + 1] === '/') { while (i < t.length && t[i] !== '\n') i++; continue }
      if (c === '/' && t[i + 1] === '*') { const e = t.indexOf('*/', i + 2); i = e < 0 ? t.length : e + 2; continue }
      o += c; i++
    }
    return JSON.parse(o.replace(/,(\s*[}\]])/g, '$1'))
  }
  const devConfigs = (text) => {
    const j = looseJson(text)
    const list = Array.isArray(j) ? j : (j && Array.isArray(j.configurations) ? j.configurations : [])
    return list.filter((c) => c && typeof c === 'object').map((c, i) => {
      const exe = String(c.runtimeExecutable || '').trim()
      const args = Array.isArray(c.runtimeArgs) ? c.runtimeArgs.map(String) : []
      const raw = typeof c.command === 'string' ? c.command.trim() : ''
      const env = c.env && typeof c.env === 'object' ? Object.keys(c.env).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) : []
      const port = Number(c.port) > 0 ? Number(c.port) : null
      const url = typeof c.url === 'string' && /^https?:\/\//.test(c.url) ? c.url : port ? 'http://localhost:' + port : ''
      const exec = exe ? 'exec ' + [exe, ...args].map(qa).join(' ') : raw
      const script = !exec ? '' : env.map((k) => 'export ' + k + '=' + q(c.env[k]) + '; ').join('') + (c.cwd ? 'cd ' + q(c.cwd) + ' && ' : '') + exec
      return { key: i + ':' + (c.name || ''), name: String(c.name || 'Server ' + (i + 1)), command: exe ? [exe, ...args].join(' ') : raw, cwd: c.cwd ? String(c.cwd) : '', port, url, script }
    })
  }
  const devServers = async ({ cwd }) => {
    if (!cwd) return
    const r = remoteOf(cwd)
    let text = null, error = ''
    try {
      if (r) {
        const res = await sshExec(r.dest, 'cat ' + rq(r.path.replace(/\/$/, '') + '/.claude/launch.json') + ' 2>/dev/null; true', { timeout: 20000 })
        const o = res.out.toString()
        if (res.code === 0 && o.trim()) text = o
      } else {
        const f = path.join(cwd, '.claude', 'launch.json')
        if (fs.existsSync(f)) text = fs.readFileSync(f, 'utf8')
      }
    } catch (e) { error = e.message }
    if (text == null) return ctx.ipc.send('dev-servers', { cwd, exists: false, error })
    let configs = []
    try { configs = devConfigs(text) } catch (e) { error = 'launch.json is not valid JSON: ' + e.message }
    // what already runs: our own server tabs (kept by this backend across a window reload), and any process listening on a config's port
    // (started in an earlier run of the app, in another terminal…), so the tab can show it as running and stop it
    const own = Object.keys(shells).filter((id) => shells[id].run && !shells[id].done && shells[id].cwd === cwd).map((id) => ({ id, name: shells[id].server, script: shells[id].script, url: shells[id].url }))
    const ports = [...new Set(configs.map((c) => c.port).filter(Boolean))]
    const listen = ports.length ? await portOwners(cwd, ports) : {}
    ctx.ipc.send('dev-servers', { cwd, exists: true, file: cwd.replace(/\/$/, '') + '/.claude/launch.json', configs, error, own, listen })
  }
  ctx.ipc.on('dev-servers', devServers)
  // port -> [{ pid, cmd }] of the processes listening on it. Local (macOS): lsof, always there. Remote: /proc/net/tcp{,6} + /proc/*/fd
  // (no lsof/ss needed; only the user's own processes are seen, which is what was started from here), lsof as the fallback without /proc.
  const portOwners = async (cwd, ports) => {
    const r = remoteOf(cwd)
    const out = {}
    // dir: the process's working folder, so a server of another project on the same port is told apart from this agent's own
    const root = (r ? r.path : cwd).replace(/\/+$/, '')
    const add = (port, pid, cmd, dir) => { dir = (dir || '').trim(); (out[port] = out[port] || []).push({ pid: Number(pid), cmd: (cmd || '').trim(), dir, mine: !!dir && (dir === root || dir.startsWith(root + '/')) }) }
    if (!r) {
      for (const port of ports) {
        const pids = await new Promise((res) => ctx.childProcess.execFile('lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-t'], (e, so) => res(String(so || '').split(/\s+/).filter((x) => /^\d+$/.test(x)))))
        for (const pid of [...new Set(pids)]) {
          const cmd = await new Promise((res) => ctx.childProcess.execFile('ps', ['-o', 'command=', '-p', pid], (e, so) => res(String(so || ''))))
          const dir = await new Promise((res) => ctx.childProcess.execFile('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'], (e, so) => { const m = /^n(.*)$/m.exec(String(so || '')); res(m ? m[1] : '') }))
          add(port, pid, cmd, dir)
        }
      }
      return out
    }
    const script = 'for P in ' + ports.join(' ') + '; do ' +
      'if [ -r /proc/net/tcp ]; then H=$(printf %04X "$P"); ' +
      'for I in $(cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk -v h=":$H" \'$4=="0A" && substr($2, length($2)-4)==h {print $10}\' | sort -u); do ' +
      'for F in /proc/[0-9]*/fd/*; do L=$(readlink "$F" 2>/dev/null) || continue; [ "$L" = "socket:[$I]" ] || continue; X=${F#/proc/}; X=${X%%/*}; ' +
      'echo "L $P $X $(readlink /proc/$X/cwd 2>/dev/null)\t$(tr "\\000" " " < /proc/$X/cmdline 2>/dev/null)"; done; done; ' +
      'elif command -v lsof >/dev/null 2>&1; then for X in $(lsof -nP -iTCP:$P -sTCP:LISTEN -t 2>/dev/null); do echo "L $P $X $(lsof -a -p $X -d cwd -Fn 2>/dev/null | sed -n "s/^n//p")\t$(ps -o command= -p $X)"; done; fi; done; true'
    try {
      const res = await sshExec(r.dest, script, { timeout: 20000 })
      const seen = new Set()
      for (const line of res.out.toString().split('\n')) {
        const m = /^L (\d+) (\d+) ?([^\t]*)\t?(.*)$/.exec(line)
        if (m && !seen.has(m[1] + ':' + m[2])) { seen.add(m[1] + ':' + m[2]); add(Number(m[1]), m[2], m[4], m[3]) }
      }
    } catch (e) {}
    return out
  }
  // ── Auto forward ports (SSH agents): while it is on for an agent, every launch.json port that something listens on, on the host,
  // gets a tunnel to the same port on this Mac (127.0.0.1 only), so localhost:<port> here opens the server there.
  // One `ssh -N -L` per port, on its own connection (not the shared master: a tunnel must not die with it, nor hold a channel slot).
  // A local port is one per Mac, so tunnels are keyed by port: two agents on the same host share one; on different hosts the first wins.
  // The setting lives here (storage), so the tunnels come back after a reload without the window being open.
  let autoFwd = {}  // cwd -> true
  const tunnels = {} // port -> { dest, p, state: 'starting'|'on'|'error', error, retryAt, users: Set(cwd) }
  const want = {}    // cwd -> Set(port): ports of that agent that listen on its host (last look)
  const misses = {}  // cwd -> { port -> looks in a row that did not see it listening }
  let fwdClosed = false
  ctx.storage.get('autoForward').then((v) => { try { autoFwd = JSON.parse(v || '{}') || {} } catch (e) { autoFwd = {} } ; fwdTick() }).catch(() => {})
  const fwdState = (cwd) => {
    const o = {}
    const r = remoteOf(cwd)
    for (const port of want[cwd] || []) {
      const t = tunnels[port]
      if (!t) continue
      if (r && t.dest !== r.dest) o[port] = { state: 'error', error: 'localhost:' + port + ' is already forwarded from ' + t.dest }
      else o[port] = { state: t.state, error: t.error || '' }
    }
    return { cwd, on: !!autoFwd[cwd], ports: o }
  }
  const fwdSend = (cwd) => { if (!fwdClosed) ctx.ipc.send('port-forwards', fwdState(cwd)) }
  const fwdSendPort = (port) => { const t = tunnels[port]; if (t) for (const c of Object.keys(want)) if (want[c].has(Number(port))) fwdSend(c) }
  const tunnelKill = (port) => {
    const t = tunnels[port]
    if (!t) return
    delete tunnels[port]
    if (t.p) { t.stopped = true; killHard(t.p) }
  }
  const tunnelStart = (dest, port, users) => {
    const m = /^(.*):(\d+)$/.exec(dest)
    const args = ['-N', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4',
      '-o', 'ExitOnForwardFailure=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-L', '127.0.0.1:' + port + ':localhost:' + port]
    if (m) args.push('-p', m[2])
    args.push('--', m ? m[1] : dest)
    const t = tunnels[port] = { dest, state: 'starting', error: '', users: users || new Set() }
    let err = ''
    try { t.p = ctx.childProcess.spawn('ssh', args, { cwd: ctx.homePath, env: claudeEnv(), stdio: ['ignore', 'ignore', 'pipe'] }) } catch (e) { t.state = 'error'; t.error = e.message; t.retryAt = Date.now() + 30000; return }
    t.p.stderr.on('data', (b) => { err = (err + b.toString()).slice(-2000) })
    t.p.on('error', (e) => { err = err || e.message })
    ctx.setTimeout(() => { if (tunnels[port] === t && t.state === 'starting') { t.state = 'on'; fwdSendPort(port) } }, 2500)
    t.p.on('exit', (code) => {
      if (t.stopped || tunnels[port] !== t) return
      const lines = err.split('\n').map((x) => x.trim()).filter(Boolean)
      t.p = null; t.state = 'error'; t.retryAt = Date.now() + 30000
      t.error = lines.some((x) => /in use|cannot listen|bind/i.test(x)) ? 'localhost:' + port + ' is already used on this Mac' : (lines.pop() || 'Tunnel closed (exit ' + code + ')')
      fwdSendPort(port)
    })
  }
  // every few seconds: which configured ports listen on each host → start / share / stop tunnels to match
  let fwdBusy = false
  const fwdTick = async () => {
    if (fwdBusy || fwdClosed) return
    fwdBusy = true
    try {
      // agents removed from the list lose the setting
      const people = await getPeople().catch(() => null)
      if (people) {
        let drop = false
        for (const cwd of Object.keys(autoFwd)) if (!people[cwd] || !remoteOf(cwd)) { delete autoFwd[cwd]; drop = true }
        if (drop) ctx.storage.set('autoForward', JSON.stringify(autoFwd)).catch(() => {})
      }
      const touched = new Set()
      for (const cwd of Object.keys(want)) if (!autoFwd[cwd]) { delete want[cwd]; delete misses[cwd]; touched.add(cwd) }
      for (const cwd of Object.keys(autoFwd)) {
        const r = remoteOf(cwd)
        let configs
        try {
          const res = await sshExec(r.dest, 'cat ' + rq(r.path.replace(/\/$/, '') + '/.claude/launch.json') + ' 2>/dev/null; true', { timeout: 20000 })
          if (res.code !== 0) continue // host not reachable: keep what runs, the tunnels report their own failures
          const o = res.out.toString()
          configs = o.trim() ? devConfigs(o) : []
        } catch (e) { configs = [] } // launch.json gone or broken: nothing to forward
        if (!autoFwd[cwd]) continue // turned off while we looked
        const ports = [...new Set(configs.map((c) => c.port).filter(Boolean))]
        const owners = ports.length ? await portOwners(cwd, ports) : {}
        const prev = want[cwd] || new Set()
        const ms = misses[cwd] = misses[cwd] || {}
        const next = new Set()
        for (const port of ports) {
          if (owners[port] && owners[port].length) { next.add(port); ms[port] = 0 }
          // not seen listening: drop it only on the second miss in a row, so one failed look keeps the tunnel
          else if (prev.has(port) && (ms[port] = (ms[port] || 0) + 1) < 2) next.add(port)
          else delete ms[port]
        }
        want[cwd] = next
        touched.add(cwd)
      }
      // tunnels follow the wanted ports: one per port, for the host of the first agent that wants it
      const now = Date.now()
      const byPort = {}
      for (const cwd of Object.keys(want)) for (const port of want[cwd]) (byPort[port] = byPort[port] || []).push(cwd)
      for (const port of Object.keys(tunnels)) {
        const t = tunnels[port], users = (byPort[port] || []).filter((c) => remoteOf(c).dest === t.dest)
        if (!users.length) { tunnelKill(port); continue }
        t.users = new Set(users)
        if (t.state === 'error' && now >= t.retryAt) tunnelStart(t.dest, Number(port), t.users)
      }
      for (const port of Object.keys(byPort)) if (!tunnels[port]) { const c = byPort[port][0]; tunnelStart(remoteOf(c).dest, Number(port), new Set(byPort[port].filter((x) => remoteOf(x).dest === remoteOf(c).dest))) }
      for (const cwd of touched) fwdSend(cwd)
      for (const cwd of Object.keys(want)) if (!touched.has(cwd)) fwdSend(cwd)
    } finally { fwdBusy = false }
  }
  const fwdTimer = setInterval(fwdTick, 5000)
  const fwdCleanup = () => { fwdClosed = true; clearInterval(fwdTimer); for (const port of Object.keys(tunnels)) { const t = tunnels[port]; if (t.p) { t.stopped = true; try { t.p.kill('SIGKILL') } catch (e) {} } } }
  ctx.ipc.on('port-forward-auto', ({ cwd, on }) => {
    if (!remoteOf(cwd)) return
    if (on) autoFwd[cwd] = true; else delete autoFwd[cwd]
    ctx.storage.set('autoForward', JSON.stringify(autoFwd)).catch(() => {})
    fwdSend(cwd)
    fwdTick()
  })
  ctx.ipc.on('port-forwards', ({ cwd }) => { if (cwd) fwdSend(cwd) })
  // Stop a dev server for good. The process on the port is often only a worker: `next dev`, `nest start --watch`, nodemon, `bun run`
  // keep a parent that starts the worker again when it dies, so stopping only the worker (or all of them one by one) loses a race.
  // So the whole process group of the server is signalled at once (a server run from a terminal or a tab is its own group), and also
  // its parents while they work in this agent's folder (walking up through `sh -c` wrappers). Never a group led by an interactive
  // shell, ssh, systemd, a multiplexer, a process manager or Claude, and never our own group. TERM first, KILL after 3 s.
  const TREE_KILL = 'info() { PP=; NM=; DR=; GP=; I0=$1; if [ -r /proc/$I0/stat ]; then while read -r k v; do case $k in PPid:) PP=$v ;; Name:) NM=$v ;; esac; done < /proc/$I0/status; ' +
    'DR=$(readlink /proc/$I0/cwd 2>/dev/null); read -r ST < /proc/$I0/stat; ST=${ST##*) }; set -- $ST; GP=$3; ' +
    'else PP=$(ps -o ppid= -p $1 2>/dev/null | tr -d " "); GP=$(ps -o pgid= -p $1 2>/dev/null | tr -d " "); NM=$(ps -o comm= -p $1 2>/dev/null); NM=${NM##*/}; X1=$1; DR=$(lsof -a -p $X1 -d cwd -Fn 2>/dev/null | sed -n "s/^n//p"); fi; }; ' +
    'inroot() { case "$1/" in "$R"/*) return 0 ;; esac; return 1; }; ' +
    'bad() { case "$1" in -*|sshd*|ssh|systemd*|init|launchd|login|su|sudo|tmux*|screen*|python*|Python|claude*|[0-9]*|pm2*|PM2*|supervisor*|docker*|containerd*|zsh|fish) return 0 ;; esac; return 1; }; ' +
    'info $$; ME=$GP; T=; G=; for X in $PIDS; do T="$T $X"; info $X; ' +
    'if [ -n "$GP" ] && [ "$GP" -gt 1 ] 2>/dev/null && [ "$GP" != "$ME" ]; then L0=$GP; info $L0; if ! bad "$NM" && inroot "$DR"; then case " $G " in *" $L0 "*) ;; *) G="$G $L0" ;; esac; fi; fi; ' +
    'P=$X; N=0; while [ $N -lt 20 ]; do N=$((N+1)); info $P; Q=$PP; { [ -n "$Q" ] && [ "$Q" -gt 1 ]; } 2>/dev/null || break; info $Q; ' +
    'bad "$NM" && break; case "$NM" in bash|dash|sh|ksh|mksh|ash|csh|tcsh) [ -r /proc/$Q/cmdline ] && ! tr "\\000" " " < /proc/$Q/cmdline | grep -q -- " -c " && break ;; esac; ' +
    'inroot "$DR" || break; T="$T $Q"; P=$Q; done; done; ' +
    'for Y in $G; do kill -TERM -$Y 2>/dev/null; done; kill -TERM $T 2>/dev/null; ' +
    'for i in 1 2 3 4 5 6; do sleep 0.5; A=; for X in $T; do kill -0 $X 2>/dev/null && A="$A $X"; done; B=; for Y in $G; do kill -0 -$Y 2>/dev/null && B="$B $Y"; done; [ -z "$A$B" ] && break; done; ' +
    'for Y in $B; do kill -KILL -$Y 2>/dev/null; done; [ -n "$A" ] && kill -KILL $A 2>/dev/null; true'
  const treeKill = async (cwd, pids) => {
    const list = (pids || []).map(Number).filter((n) => n > 1)
    if (!cwd || !list.length) return
    const r = remoteOf(cwd)
    const root = (r ? r.path : cwd).replace(/\/+$/, '') || '/'
    // the folder as the processes see it (/proc/<pid>/cwd and lsof give the real path: ~ expanded, symlinks resolved)
    const script = 'R=$(cd ' + rq(root) + ' 2>/dev/null && pwd -P) || R=' + q(root) + '; PIDS=' + q(list.join(' ')) + '; ' + TREE_KILL
    try {
      if (r) await sshExec(r.dest, script, { timeout: 30000 })
      else await new Promise((res) => ctx.childProcess.execFile('/bin/sh', ['-c', script], { timeout: 30000 }, () => res()))
    } catch (e) { ctx.log('dev stop failed', e.message) }
  }
  // Stop a server that was not started from a tab here (or that outlived its tab); then send the list again, so the button
  // follows at once (an SSH agent is otherwise polled only every 15 s)
  ctx.ipc.on('dev-kill', async ({ cwd, pids }) => {
    if (!cwd) return
    await treeKill(cwd, pids)
    devServers({ cwd })
  })

  // ── Shell terminals (bottom dock, like VS Code): any number of login shells per agent folder, keyed by tab id ──
  const shells = {} // id -> { p, buf: Buffer[], size, cwd }
  // ── Shell prompt: the Oh My Posh look (ohmyposh.dev) for local zsh and for remote bash / zsh (SSH agents). The user's files are never changed:
  // zsh gets a ZDOTDIR whose rc files load the real ones from $HOME first, bash gets --rcfile; the prompt is only replaced while it is still the default one.
  const ZSH_PROMPT = "# Agent Desk prompt (bash / zsh): an Oh My Posh theme, plain style, two lines.\n#   <icon> user on <folder> ~/full/path  <upstream><branch> [<stash> n]\n#   [<root icon>] #\nif [ -n \"$ZSH_VERSION\" ]; then __nd_o='%{'; __nd_c='%}'; else __nd_o='\\['; __nd_c='\\]'; fi\n__nd_esc() { REPLY=\"$__nd_o\"$'\\e['\"$1\"m\"$__nd_c\"; }\n__nd_esc '38;2;69;241;194'; __nd_fS=$REPLY    # session  #45F1C2\n__nd_esc '38;2;12;160;216'; __nd_fP=$REPLY    # path     #0CA0D8\n__nd_esc '38;2;20;165;174'; __nd_fG=$REPLY    # git      #14A5AE\n__nd_esc '38;2;205;94;66'; __nd_fR=$REPLY     # root     #cd5e42\n__nd_esc '38;2;205;66;119'; __nd_fH=$REPLY    # #        #CD4277\n__nd_esc '0'; __nd_rs=$REPLY\n__nd_prompt() {\n  local p b x up n\n  if [ -n \"$ZSH_VERSION\" ]; then local u='%n' w='%~'; else local u='\\u' w='\\w'; fi\n  # over SSH: user@<server IP> (the address this SSH session reached, from $SSH_CONNECTION = client port server port)\n  if [ -n \"$SSH_CONNECTION\" ]; then x=${SSH_CONNECTION#* * }; u+=\"@${x%% *}\"; fi\n  p=\"$__nd_fS\"$'\ueb99'\" $u on$__nd_fP \"$'\uf07b'\" $w \"\n  [ -n \"$__nd_shown\" ] && p=$'\\n'\"$p\"; __nd_shown=1 # a blank line between the last output and the next prompt\n  b=$(git symbolic-ref --short -q HEAD 2>/dev/null)\n  if [ -n \"$b\" ] || x=$(git rev-parse --short HEAD 2>/dev/null); then\n    case \"$(git config --get remote.origin.url 2>/dev/null)\" in\n      '') up='' ;; *github*) up=$'\uf408 ' ;; *gitlab*) up=$'\uf296 ' ;; *bitbucket*) up=$'\uf171 ' ;; *dev.azure*|*visualstudio*) up=$'\uebe8 ' ;; *) up=$'\ue5fb ' ;;\n    esac\n    if [ -n \"$b\" ]; then b=$'\ue0a0 '\"$b\"; else b=$'\uf417 '\"$x\"; fi\n    b=${b//[\\`\\$\\\\%]/}\n    n=$(git rev-list --walk-reflogs --count refs/stash 2>/dev/null)\n    [ \"${n:-0}\" -gt 0 ] 2>/dev/null && b+=\" \"$'\ueb4b'\" $n\"\n    p+=\"$__nd_fG$up$b \"\n  fi\n  p+=\"$__nd_rs\"$'\\n'\n  [ \"$EUID\" = 0 ] && p+=\"$__nd_fR\"$'\ue3bf'\" \"\n  p+=\"$__nd_fH# $__nd_rs\"\n  if [ -n \"$ZSH_VERSION\" ]; then PROMPT=$p; RPROMPT=''; else PS1=$p; fi\n}\nautoload -Uz add-zsh-hook\nadd-zsh-hook precmd __nd_prompt\n"
  const BASH_PROMPT = "# Agent Desk bash rc: load the user's own login files first, then (only while PS1 is still a distro default) the Oh My Posh theme prompt.\n[ -r /etc/profile ] && . /etc/profile\nif [ -r \"$HOME/.bash_profile\" ]; then . \"$HOME/.bash_profile\"; elif [ -r \"$HOME/.bash_login\" ]; then . \"$HOME/.bash_login\"; elif [ -r \"$HOME/.profile\" ]; then . \"$HOME/.profile\"; fi\ncase \"$PS1\" in *'\\u@\\h'*|'\\s-\\v\\$ '|'') ;; *) return 0 2>/dev/null ;; esac\n# Agent Desk prompt (bash / zsh): an Oh My Posh theme, plain style, two lines.\n#   <icon> user on <folder> ~/full/path  <upstream><branch> [<stash> n]\n#   [<root icon>] #\nif [ -n \"$ZSH_VERSION\" ]; then __nd_o='%{'; __nd_c='%}'; else __nd_o='\\['; __nd_c='\\]'; fi\n__nd_esc() { REPLY=\"$__nd_o\"$'\\e['\"$1\"m\"$__nd_c\"; }\n__nd_esc '38;2;69;241;194'; __nd_fS=$REPLY    # session  #45F1C2\n__nd_esc '38;2;12;160;216'; __nd_fP=$REPLY    # path     #0CA0D8\n__nd_esc '38;2;20;165;174'; __nd_fG=$REPLY    # git      #14A5AE\n__nd_esc '38;2;205;94;66'; __nd_fR=$REPLY     # root     #cd5e42\n__nd_esc '38;2;205;66;119'; __nd_fH=$REPLY    # #        #CD4277\n__nd_esc '0'; __nd_rs=$REPLY\n__nd_prompt() {\n  local p b x up n\n  if [ -n \"$ZSH_VERSION\" ]; then local u='%n' w='%~'; else local u='\\u' w='\\w'; fi\n  # over SSH: user@<server IP> (the address this SSH session reached, from $SSH_CONNECTION = client port server port)\n  if [ -n \"$SSH_CONNECTION\" ]; then x=${SSH_CONNECTION#* * }; u+=\"@${x%% *}\"; fi\n  p=\"$__nd_fS\"$'\ueb99'\" $u on$__nd_fP \"$'\uf07b'\" $w \"\n  [ -n \"$__nd_shown\" ] && p=$'\\n'\"$p\"; __nd_shown=1 # a blank line between the last output and the next prompt\n  b=$(git symbolic-ref --short -q HEAD 2>/dev/null)\n  if [ -n \"$b\" ] || x=$(git rev-parse --short HEAD 2>/dev/null); then\n    case \"$(git config --get remote.origin.url 2>/dev/null)\" in\n      '') up='' ;; *github*) up=$'\uf408 ' ;; *gitlab*) up=$'\uf296 ' ;; *bitbucket*) up=$'\uf171 ' ;; *dev.azure*|*visualstudio*) up=$'\uebe8 ' ;; *) up=$'\ue5fb ' ;;\n    esac\n    if [ -n \"$b\" ]; then b=$'\ue0a0 '\"$b\"; else b=$'\uf417 '\"$x\"; fi\n    b=${b//[\\`\\$\\\\%]/}\n    n=$(git rev-list --walk-reflogs --count refs/stash 2>/dev/null)\n    [ \"${n:-0}\" -gt 0 ] 2>/dev/null && b+=\" \"$'\ueb4b'\" $n\"\n    p+=\"$__nd_fG$up$b \"\n  fi\n  p+=\"$__nd_rs\"$'\\n'\n  [ \"$EUID\" = 0 ] && p+=\"$__nd_fR\"$'\ue3bf'\" \"\n  p+=\"$__nd_fH# $__nd_rs\"\n  if [ -n \"$ZSH_VERSION\" ]; then PROMPT=$p; RPROMPT=''; else PS1=$p; fi\n}\nPROMPT_COMMAND=\"__nd_prompt${PROMPT_COMMAND:+; $PROMPT_COMMAND}\"\n"
  const zfwd = (f) => '__nd_z=$ZDOTDIR; ZDOTDIR="$HOME"; [[ -r "$HOME/' + f + '" ]] && source "$HOME/' + f + '"; ZDOTDIR=$__nd_z; unset __nd_z\n'
  const zshrcFor = (promptPath) => 'ZDOTDIR="$HOME"; [[ -r "$HOME/.zshrc" ]] && source "$HOME/.zshrc"\n' +
    "if [[ \"$PROMPT\" == '%n@%m %1~ %# ' || \"$PROMPT\" == '%m%# ' ]]; then source " + promptPath + "; fi\n"
  // remote: write the files to ~/.nonla-agent-desk/shell on the host (base64, so no quoting trouble), then start the user's login shell with them
  const b64 = (t) => Buffer.from(t).toString('base64')
  const RSHELL_DIR = '"$HOME/.nonla-agent-desk/shell"'
  const rShellCmd = (rpath) => {
    const files = { '.zshenv': zfwd('.zshenv'), '.zprofile': zfwd('.zprofile'), '.zshrc': zshrcFor('"$HOME/.nonla-agent-desk/shell/prompt.zsh"'), 'prompt.zsh': ZSH_PROMPT, 'bashrc': BASH_PROMPT }
    return 'D=' + RSHELL_DIR + '; mkdir -p "$D" && ' + Object.keys(files).map((f) => "printf %s '" + b64(files[f]) + "' | base64 -d > \"$D/" + f + '"').join(' && ') + '; ' +
      'cd ' + rq(rpath) + ' 2>/dev/null || cd; case "${SHELL##*/}" in zsh) ZDOTDIR="$D" exec zsh -l ;; bash) exec bash --rcfile "$D/bashrc" -i ;; *) exec "${SHELL:-/bin/sh}" -l ;; esac'
  }
  // Local zsh gets a colorful prompt without touching the user's files: ZDOTDIR points to a folder whose rc files load the real ones from $HOME first.
  // The prompt is only recolored when it is still zsh's default one (a custom prompt, oh-my-zsh, p10k… is left alone).
  const zdot = path.join(ctx.homePath, '.nonla-desk', 'agent-desk', 'zsh')
  try {
    fs.mkdirSync(zdot, { recursive: true })
    fs.writeFileSync(path.join(zdot, '.zshenv'), zfwd('.zshenv'))
    fs.writeFileSync(path.join(zdot, '.zprofile'), zfwd('.zprofile'))
    fs.writeFileSync(path.join(zdot, 'prompt.zsh'), ZSH_PROMPT)
    fs.writeFileSync(path.join(zdot, '.zshrc'), zshrcFor(JSON.stringify(path.join(zdot, 'prompt.zsh'))))
  } catch (e) { ctx.log('zsh prompt setup failed', e.message) }
  ctx.ipc.on('sh-open', ({ id, cwd, cols, rows, run, server, url }) => {
    if (!id || !cwd) return
    const old = shells[id]
    if (old) { // tab re-mounted (agent switched): replay what it printed so far
      ctx.ipc.send('sh-data', { id, reset: true, b64: Buffer.concat(old.buf).toString('base64') })
      if (cols && rows && !old.done) old.p.stdin.write(frame('r', Buffer.from([rows >> 8, rows & 255, cols >> 8, cols & 255])))
      if (old.done) ctx.ipc.send('sh-exit', { id, code: old.code, run: true })
      return
    }
    const r = remoteOf(cwd)
    if (!r && !fs.existsSync(cwd)) return ctx.ipc.send('sh-exit', { id, error: 'The folder of this agent no longer exists', run: !!run })
    // SSH agent: a real remote login shell in the agent's folder, over ssh in the PTY (reuses the agent's shared connection when it is up).
    // run: a dev server from .claude/launch.json, run by the user's login + interactive shell (so nvm, volta… from the rc files are on PATH)
    const cmd = r
      ? ['ssh', ...sshArgs(r.dest, true, false), run ? 'cd ' + rq(r.path) + ' 2>/dev/null || cd; exec "${SHELL:-/bin/sh}" -lic ' + q(run) : rShellCmd(r.path)]
      : run ? [process.env.SHELL || '/bin/zsh', '-l', '-i', '-c', run] : [process.env.SHELL || '/bin/zsh', '-l']
    const isZsh = !r && !run && /zsh$/.test(cmd[0])
    const p = ctx.childProcess.spawn('python3', [ptyFile, r ? ctx.homePath : cwd, ...cmd], {
      env: { CLICOLOR: '1', LSCOLORS: 'exfxcxdxbxegedabagexex', LANG: 'en_US.UTF-8', ...process.env, ...(isZsh ? { ZDOTDIR: zdot } : {}), TERM: 'xterm-256color', COLORTERM: 'truecolor', PTY_COLS: String(cols || 100), PTY_ROWS: String(rows || 12) },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const rec = { p, buf: [], size: 0, cwd, run: !!run, server: server || '', script: run || '', url: url || '' }
    shells[id] = rec
    const onOut = (chunk) => {
      rec.buf.push(chunk); rec.size += chunk.length
      while (rec.size > TERM_KEEP && rec.buf.length > 1) rec.size -= rec.buf.shift().length
      ctx.ipc.send('sh-data', { id, b64: chunk.toString('base64') })
    }
    p.stdout.on('data', onOut)
    p.stderr.on('data', onOut)
    p.on('close', (code) => {
      if (shells[id] !== rec) return ctx.ipc.send('sh-exit', { id, code, run: !!run })
      if (!run) { delete shells[id]; return ctx.ipc.send('sh-exit', { id, code }) }
      // a dev server ended: keep its output so the tab can still be read (and replayed after switching agents) until the tab is closed
      rec.done = true; rec.code = code
      onOut(Buffer.from('\r\n\x1b[2m[Server stopped' + (code ? ', exit code ' + code : '') + ']\x1b[0m\r\n'))
      ctx.ipc.send('sh-exit', { id, code, run: true })
    })
    p.on('error', (e) => ctx.ipc.send('sh-exit', { id, error: 'Could not run python3: ' + e.message, run: !!run }))
  })
  ctx.ipc.on('sh-input', ({ id, data }) => { const t = shells[id]; if (t && !t.done && data) t.p.stdin.write(frame('d', Buffer.from(data, 'utf8'))) })
  ctx.ipc.on('sh-resize', ({ id, cols, rows }) => {
    const t = shells[id]
    if (t && !t.done && cols > 0 && rows > 0) t.p.stdin.write(frame('r', Buffer.from([rows >> 8, rows & 255, cols >> 8, cols & 255])))
  })
  // Stop a dev server: Ctrl+C first (the TTY sends SIGINT to the whole foreground group: npm, its sh, node), then hang up, then kill
  // Then, with the port known, what still listens on it for this project is stopped with its whole group (a watcher such as
  // `nest --watch` or `next dev` starts its worker again right after Ctrl+C), and the list is sent again.
  ctx.ipc.on('sh-stop', ({ id, port }) => {
    const t = shells[id]
    if (!t || t.done) return
    try { t.p.stdin.write(frame('d', Buffer.from('\x03'))) } catch (e) {}
    if (port > 0) ctx.setTimeout(async () => {
      try {
        const own = ((await portOwners(t.cwd, [Number(port)]))[port] || []).filter((x) => x.mine)
        if (own.length) await treeKill(t.cwd, own.map((x) => x.pid))
      } catch (e) {}
      devServers({ cwd: t.cwd })
    }, 1200)
    ctx.setTimeout(() => { if (t.done || shells[id] !== t) return; try { t.p.stdin.end() } catch (e) {} ; ctx.setTimeout(() => { if (!t.done) try { t.p.kill() } catch (e) {} }, 1500) }, 2500)
  })
  ctx.ipc.on('sh-close', ({ id }) => { const t = shells[id]; if (t) { delete shells[id]; try { t.p.stdin.end() } catch (e) {} ; ctx.setTimeout(() => { try { t.p.kill() } catch (e) {} }, 1000) } })

  ctx.ipc.on('load', push)
  ctx.ipc.on('load-projects', pushProjects)
  ctx.ipc.on('open-url', ({ url }) => { if (/^https?:\/\//.test(url)) ctx.shell.openExternal(url) })
  // Finder with the item selected (a folder is shown inside its parent, like Finder's own "Show in Enclosing Folder")
  ctx.ipc.on('reveal-path', ({ path: p }) => {
    if (!p || typeof p !== 'string') return
    if (remoteOf(p)) return remoteNotice(p)
    if (!path.isAbsolute(p) || !fs.existsSync(p)) return ctx.ipc.send('notice', 'Not found: ' + p)
    ctx.childProcess.execFile('open', ['-R', p], (e) => { if (e) ctx.ipc.send('error', 'Could not open Finder: ' + e.message) })
  })
  ctx.ipc.on('open-folder', ({ cwd }) => { if (remoteOf(cwd)) return remoteNotice(cwd); ctx.shell.openPath(cwd) })
  ctx.ipc.on('copy', ({ text }) => ctx.clipboard.writeText(text))

  ctx.ipc.on('save', (a) => {
    const id = slug(a.name)
    if (!id) return ctx.ipc.send('error', 'Invalid agent name')
    fs.mkdirSync(dir, { recursive: true })
    const head = ['---', `name: ${id}`, `description: ${(a.description || '').replace(/\n/g, ' ')}`]
    if (a.model) head.push(`model: ${a.model}`)
    if (a.tools) head.push(`tools: ${a.tools}`)
    head.push('---', '')
    fs.writeFileSync(path.join(dir, id + '.md'), head.join('\n') + (a.prompt || '') + '\n')
    if (a.oldId && a.oldId !== id) {
      try { fs.unlinkSync(path.join(dir, a.oldId + '.md')) } catch (e) {}
    }
    push()
    ctx.ipc.send('saved', id)
  })

  ctx.ipc.on('delete', ({ id }) => {
    try { fs.unlinkSync(path.join(dir, slug(id) + '.md')) } catch (e) {}
    push()
  })

  // ── Reload survivors: a `claude -p` started by a previous backend keeps running after the backend is restarted.
  // Adopt it, so the UI shows it as busy, keeps following its session file and does not let a second run start on the same session.
  ctx.ipc.on('running-list', () => { ctx.ipc.send('running-list', busyList()); for (const id of Object.keys(live)) pushTasks(live[id]) })
  // follow an adopted process until it exits. alive() → true / false, or null when that cannot be told (host unreachable)
  const adopt = (id, cwd, pr, alive) => {
    running.add(id); busy.add(id); runCwd[id] = cwd; runProc[id] = pr
    ctx.log('adopted running session', id, pr.dest ? 'on ' + pr.dest + ' pid ' + pr.rpid : 'pid ' + pr.pid)
    ctx.ipc.send('phase', { cwd, phase: 'claude', detail: 'running (resumed after reload)' })
    let tick = 0, checking = false, fails = 0
    const poll = setInterval(async () => {
      loadSession({ cwd, id })
      if (checking || (pr.dest && ++tick % 3)) return // over ssh: check every third poll
      checking = true
      let a = null
      try { a = await alive() } catch (e) {} finally { checking = false }
      if (a === null && ++fails < 30) return // host unreachable: keep waiting (~2 min), then let it go
      if (a) { fails = 0; return }
      clearInterval(poll); running.delete(id); busy.delete(id); delete runCwd[id]; delete runProc[id]; stopped.delete(id)
      ctx.ipc.send('phase', { cwd, phase: 'reply', detail: '' })
      ctx.ipc.send('send-done', { id, cwd, error: null })
      loadSession({ cwd, id, force: true })
      pushPeople()
      flushQueue(id)
    }, 1500)
  }
  const adoptOrphans = async () => {
    const store = await getPeople()
    const byId = {}, hosts = {}
    for (const cwd of Object.keys(store)) {
      const sid = store[cwd].sessionId
      if (!sid) continue
      const r = remoteOf(cwd)
      if (r) (hosts[r.dest] = hosts[r.dest] || []).push({ cwd, id: sid })
      else byId[sid] = cwd
    }
    const ps = await new Promise((resolve) => ctx.childProcess.execFile('ps', ['-axo', 'pid=,command='], { maxBuffer: 8 * 1024 * 1024 }, (e, out) => resolve(String(out || ''))))
    for (const line of ps.split('\n')) {
      const m = /^\s*(\d+)\s+\S*claude\b.*\s-p\s.*--(?:session-id|resume)\s+([0-9a-f-]{36})/.exec(line)
      if (!m) continue
      const pid = Number(m[1]), id = m[2], cwd = byId[id]
      if (!cwd || running.has(id)) continue
      adopt(id, cwd, { pid }, async () => { try { process.kill(pid, 0); return true } catch (e) { return false } })
    }
    // SSH agents: their claude runs on the host and outlives the ssh link of a backend that went away. One call per host finds them.
    await Promise.all(Object.keys(hosts).map(async (dest) => {
      const { list, error } = await rProcs(dest)
      if (!list) return ctx.log('adopt: cannot list processes on', dest, error)
      for (const { cwd, id } of hosts[dest]) {
        const p = !running.has(id) && sessProcs(list, id, true)[0]
        if (!p) continue
        adopt(id, cwd, { dest, rpid: p.pid }, async () => {
          const res = await sshExec(dest, 'kill -0 ' + p.pid + ' 2>/dev/null && echo Y || echo N', { timeout: 20000 })
          return res.code !== 0 ? null : res.out.toString().trim() === 'Y'
        })
      }
    }))
    ctx.ipc.send('running-list', busyList())
  }
  adoptOrphans().catch((e) => ctx.log('adopt failed', e.message))
  ctx.log('Agent Desk backend ready:', dir)
  return () => { if (setupProc) { try { setupProc.kill() } catch (e) {} } ; for (const k of Object.keys(terms)) { try { terms[k].p.kill() } catch (e) {} } ; for (const k of Object.keys(shells)) { try { shells[k].p.kill() } catch (e) {} } ; for (const p of kids) { try { p.kill('SIGKILL') } catch (e) {} } ; fwdCleanup(); ctx.log('cleanup') }
}
