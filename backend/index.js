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
    const found = findClaude()
    if (found) env.PATH += ':' + path.dirname(found) // an npm install under nvm & co also needs the `node` next to it
    return { ...env, ...(extra || {}) }
  }
  // The claude CLI on this Mac. The app's PATH is the bare one of a GUI app, so look in the usual install places;
  // shellClaude is what the user's login shell finds (nvm, a custom npm prefix…), asked only when nothing else has it.
  let shellClaude = ''
  const findClaude = () => {
    const h = (...p) => path.join(ctx.homePath, ...p)
    const list = [h('.local', 'bin', 'claude'), ...String(process.env.PATH || '').split(':').filter(Boolean).map((d) => path.join(d, 'claude')),
      '/opt/homebrew/bin/claude', '/usr/local/bin/claude', h('.bun', 'bin', 'claude'), h('.npm-global', 'bin', 'claude'), h('.volta', 'bin', 'claude'), h('.claude', 'local', 'claude'), shellClaude]
    return list.find((f) => f && fs.existsSync(f)) || ''
  }
  const claudeBin = () => findClaude() || 'claude'

  // ── Claude profiles: each one is a folder of its own, given to Claude Code as CLAUDE_CONFIG_DIR, so each has its own login
  // (Claude Code keeps it in the Keychain under a name made from that folder). The default profile is the user's own ~/.claude:
  // it is never changed, copied over or moved. What is not a login (sessions, skills, settings…) is shared with it through
  // symlinks, so everything that reads ~/.claude keeps working and a session can be continued under another account.
  const cfgRoot = path.join(ctx.homePath, '.nonla-desk', 'agent-desk', 'claude-profiles')
  const CFG_SHARED = ['projects', 'tasks', 'agents', 'skills', 'commands', 'plugins', 'hooks', 'settings.json', 'CLAUDE.md', 'file-history', 'todos', 'plans', 'history.jsonl']
  const CFG_ID = /^cp[0-9a-f]{8}$/
  let cfgProfiles = [] // [{ id, name }]
  ctx.storage.get('claudeProfiles').then((v) => { try { const o = JSON.parse(v || '{}'); if (Array.isArray(o.list)) cfgProfiles = o.list.filter((x) => x && CFG_ID.test(x.id)).map((x) => ({ id: x.id, name: String(x.name || x.id) })) } catch (e) {} }).catch(() => {})
  const saveCfgProfiles = () => ctx.storage.set('claudeProfiles', JSON.stringify({ list: cfgProfiles }))
  const cfgOk = (id) => cfgProfiles.some((p) => p.id === id)
  const cfgDirOf = (id) => path.join(cfgRoot, id)
  // The profile every local agent runs under (SSH agents have their own token). The user picks it on the Claude accounts page.
  let cfgActive = 'default'
  ctx.storage.get('claudeActive').then((v) => { if (v) cfgActive = String(v) }).catch(() => {})
  // the folder of a profile, made if it is not there; the links are checked every time, so something added to ~/.claude later joins
  const ensureCfg = (id) => {
    const dir = cfgDirOf(id), home = path.join(ctx.homePath, '.claude')
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    for (const n of ['projects', 'tasks']) fs.mkdirSync(path.join(home, n), { recursive: true })
    for (const n of CFG_SHARED) {
      const from = path.join(home, n), to = path.join(dir, n)
      let there = false
      try { fs.lstatSync(to); there = true } catch (e) {}
      if (there || !fs.existsSync(from)) continue
      try { fs.symlinkSync(from, to) } catch (e) {}
    }
    // the first start: what makes the folder feel the same (theme, trusted folders, the user's MCP servers) but not the account
    const cj = path.join(dir, '.claude.json')
    if (!fs.existsSync(cj)) {
      try {
        const src = JSON.parse(fs.readFileSync(path.join(ctx.homePath, '.claude.json'), 'utf8'))
        const keep = {}
        for (const k of ['theme', 'hasCompletedOnboarding', 'lastOnboardingVersion', 'mcpServers', 'autoUpdates', 'editorMode', 'verbose']) if (src[k] !== undefined) keep[k] = src[k]
        if (src.projects && typeof src.projects === 'object') {
          keep.projects = {}
          for (const [p, v] of Object.entries(src.projects)) {
            const o = {}
            for (const k of ['hasTrustDialogAccepted', 'hasCompletedProjectOnboarding', 'allowedTools', 'mcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers', 'ignorePatterns']) if (v && v[k] !== undefined) o[k] = v[k]
            keep.projects[p] = o
          }
        }
        fs.writeFileSync(cj, JSON.stringify(keep), { mode: 0o600 })
      } catch (e) {}
    }
    return dir
  }
  const cfgActiveId = () => (cfgOk(cfgActive) ? cfgActive : 'default')
  const cfgIdOf = (cwd) => (cwd && remoteOf(cwd) ? 'default' : cfgActiveId())
  const cfgEnvById = (id) => (id && id !== 'default' && cfgOk(id) ? { CLAUDE_CONFIG_DIR: ensureCfg(id) } : {})
  const cfgEnv = (cwd) => cfgEnvById(cfgIdOf(cwd))
  const INSTALL_CMD = 'curl -fsSL https://claude.ai/install.sh | bash'
  const NOT_INSTALLED = 'Claude Code is not installed on this Mac. Use the Install button at the top of Agent Desk.'
  const NOT_SIGNED_IN = 'Claude Code is not signed in on this Mac. Use the Sign in button at the top of Agent Desk.'
  const askShell = () => new Promise((resolve) => {
    ctx.childProcess.execFile(process.env.SHELL || '/bin/zsh', ['-l', '-i', '-c', 'command -v claude'], { cwd: ctx.homePath, env: process.env, timeout: 15000 }, (e, out) => {
      // rc files may print their own lines: take the last one that is an absolute path to claude
      shellClaude = String(out || '').split('\n').map((l) => l.trim()).filter((l) => /^\/.*\/claude$/.test(l)).pop() || ''
      resolve()
    })
  })
  const dir = path.join(ctx.homePath, '.claude', 'agents')

  // ── SSH agents: an agent may live on another machine. Its key is "ssh://<dest><absolute path>" (dest = ssh config alias or
  // user@host[:port]). Every claude run, session read, file, git and terminal call for it goes over `ssh`, sharing one
  // ControlMaster connection per host so the 1.5s session polling stays cheap. Auth = the user's keys / agent / ssh config (BatchMode).
  const SSH_RE = /^ssh:\/\/([^/]+)(\/.*)?$/
  const DEST_RE = /^[A-Za-z0-9_][A-Za-z0-9_.@-]*(:\d{1,5})?$/
  // An agent's id (called `cwd` everywhere) is its folder. More agents on the same folder have the id "<folder>//@<id>", so `cwd` must go
  // through dirOf (or remoteOf / enc, which do it) wherever a real path is needed. A path never has "//@" in it by itself.
  const AGENT_ID = /\/\/@[a-z0-9]+$/
  const dirOf = (cwd) => String(cwd || '').replace(AGENT_ID, '')
  const remoteOf = (p) => { const m = SSH_RE.exec(dirOf(p)); return m && DEST_RE.test(m[1]) ? { dest: m[1], path: m[2] || '/' } : null }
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
  const RCLAUDE_RUN = RCLAUDE + '[ -n "$C" ] || { echo "Claude Code is not installed on this host. Install it there: curl -fsSL https://claude.ai/install.sh | bash" >&2; exit 127; }; exec "$C" '
  // SSH hosts added in the app (name, address, user, port, key). A connection is still `user@host[:port]`; a chosen key is added as -i.
  let myHosts = []
  const hostsLoaded = Promise.resolve(ctx.storage.get('sshHosts')).then((v) => { myHosts = JSON.parse(v || '[]') }).catch(() => {})
  const hostDest = (h) => (h.user ? h.user + '@' : '') + h.hostname + (h.port && h.port !== 22 ? ':' + h.port : '')
  const hostOpts = (dest) => { const h = myHosts.find((x) => hostDest(x) === dest); return h && h.key ? ['-i', h.key, '-o', 'IdentitiesOnly=yes'] : [] }
  // only short sshExec calls may start the shared master (ControlMaster=auto); long runs and the PTY reuse it when it exists (=no)
  const sshArgs = (dest, tty, master) => {
    const m = /^(.*):(\d+)$/.exec(dest)
    const a = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4',
      '-o', 'ControlMaster=' + (master ? 'auto' : 'no'), '-o', 'ControlPath=' + path.join(sshDir, '%C'), '-o', 'ControlPersist=10m', '-o', 'Compression=yes']
    if (m) a.push('-p', m[2])
    a.push(...hostOpts(dest), tty ? '-tt' : '-T', '--', m ? m[1] : dest)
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
    await hostsLoaded // a host's key must be known before connecting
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
  const sshFail = (r, dest) => (r.code === 255 ? 'Cannot reach ' + dest + (r.err ? ': ' + r.err.split('\n').pop() : '') + (/Host key verification failed|Permission denied/.test(r.err || '') ? '. Open Add SSH agent and use Test connection on this host.' : '') : (r.err || 'exit ' + r.code))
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
  // Another Claude session's message (SendMessage between agents) reaches a session wrapped as
  // <cross-session-message from="…" from-name="…" from-mode="…">body</cross-session-message>: shown as a message card, not raw XML
  const unXml = (s) => String(s).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  const peerMsgs = (text) => {
    const out = [], re = /<cross-session-message\b([^>]*)>([\s\S]*?)<\/cross-session-message>/g
    let m
    while ((m = re.exec(String(text)))) {
      const at = {}
      for (const a of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) at[a[1]] = unXml(a[2])
      out.push({ from: at.from || at['from-session'] || '', name: at['from-name'] || '', mode: at['from-mode'] || '', text: m[2].trim() })
    }
    return out
  }
  const addPeers = (st, text, ts) => { const l = peerMsgs(text); for (const p of l) addPeer(st, p, ts); return l.length > 0 }
  // the sender's name is kept by address (uds:/tmp/cc-socks/….sock): a reply sent to that address then says who it went to
  const addPeer = (st, p, ts) => { if (p.from && p.name) st.peerNames[p.from] = p.name; addMsg(st, { role: 'user', kind: 'peer', ...p, cwd: peerCwd(p.from), text: String(p.text).slice(0, 30000), ts }) }
  // which agent an address belongs to: uds:/tmp/cc-socks/<pid>.sock is the socket of the claude process with that pid, so a live
  // process of ours names the agent. Otherwise the UI matches the session name (from-name) with its agents.
  const peerCwd = (addr) => {
    // agent-desk:<agent key>: sent with agent_message (see AGENT_TOOLS)
    const k = /^agent-desk:([0-9a-f]{16})$/.exec(String(addr || ''))
    if (k) return (people && Object.keys(people).find((c) => agentKeyOf(c) === k[1])) || ''
    const m = /cc-socks\/(\d+)\.sock$/.exec(String(addr || ''))
    if (!m) return ''
    const id = Object.keys(runProc).find((k) => runProc[k] && !runProc[k].dest && Number(runProc[k].pid) === Number(m[1]))
    return (id && runCwd[id]) || ''
  }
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
  const newSess = (file) => ({ file, side: file.includes('/subagents/'), offset: 0, rest: Buffer.alloc(0), msgs: [], tools: {}, agentIdx: {}, notes: {}, dirty: new Set(), seq: 0, sent: false, peerNames: {} })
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
  // ── Pictures and videos in the chat: a tool that read one (Read), made one (Write, a command, a script…) or handed one back (a browser
  // screenshot) gets `media` [{ path, how: read | made | shot, type: image | video }], drawn as small thumbnails under its row.
  const MEDIA_EXT = 'png|jpe?g|gif|webp|bmp|avif|heic|tiff?|svg|mp4|mov|m4v|webm|mkv|avi'
  const MEDIA_RE = new RegExp('\\.(' + MEDIA_EXT + ')$', 'i')
  const mediaType = (p) => /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(p) ? 'video' : MEDIA_RE.test(p) ? 'image' : ''
  const MEDIA_IN_TEXT = new RegExp('(?:~\\/|\\.{1,2}\\/|\\/)?(?:[\\w@%+,~.-]+\\/)*[\\w@%+,~-][\\w@%+,~.-]*\\.(?:' + MEDIA_EXT + ')(?![\\w\\/-]|\\.\\w)', 'gi')
  const THUMBS = path.join(ctx.homePath, '.nonla-desk', 'agent-desk', 'thumbs') // screenshots tools handed back, and thumbnails
  const hashOf = (t) => ctx.crypto.createHash('sha1').update(String(t)).digest('hex').slice(0, 20)
  const mediaOfUse = (name, input) => {
    const fp = input && input.file_path
    if (typeof fp !== 'string' || !mediaType(fp)) return null
    if (name === 'Read') return [{ path: fp, how: 'read', type: mediaType(fp) }]
    if (/^(Write|Edit|MultiEdit)$/.test(name)) return [{ path: fp, how: 'made', type: mediaType(fp) }]
    return null
  }
  const mediaOfResult = (st, m, content, cwd, ts) => {
    const out = m.media ? m.media.slice() : []
    // a picture in the result (a screenshot a tool returned, it has no file): saved once under THUMBS by tool call
    if (Array.isArray(content) && m.name !== 'Read') content.forEach((x, i) => {
      const src = x && x.type === 'image' && x.source
      if (!src || src.type !== 'base64' || typeof src.data !== 'string' || out.length >= 8) return
      const ext = /png/.test(src.media_type) ? 'png' : /gif/.test(src.media_type) ? 'gif' : /webp/.test(src.media_type) ? 'webp' : 'jpg'
      const f = path.join(THUMBS, 'tool-' + hashOf(m.id + ':' + i) + '.' + ext)
      try { if (!fs.existsSync(f)) { fs.mkdirSync(THUMBS, { recursive: true }); fs.writeFileSync(f, Buffer.from(src.data, 'base64')) } out.push({ path: f, how: 'shot', type: 'image', ts: m.ts }) } catch (e) {}
    })
    // a file a command (or any other tool) wrote: a picture or video path in its input or output whose file changed while it ran.
    // Local agents only (an SSH agent's files would need a round trip per path); listing tools never count.
    const t0 = Date.parse(m.ts) - 2000, t1 = Date.parse(ts) + 5000
    if (!out.length && !st.file.startsWith('ssh://') && cwd && t0 && t1 && !/^(Read|Write|Edit|MultiEdit|Glob|Grep|LS|NotebookRead)$/.test(m.name)) {
      const seen = new Set()
      for (const mm of ((m.input || '') + '\n' + (m.result || '')).matchAll(MEDIA_IN_TEXT)) {
        if (out.length >= 8) break
        let p = mm[0]
        p = p.startsWith('~/') ? path.join(ctx.homePath, p.slice(2)) : path.resolve(cwd, p)
        if (seen.has(p)) continue
        seen.add(p)
        try { const s = fs.statSync(p); if (s.isFile() && s.mtimeMs >= t0 && s.mtimeMs <= t1) out.push({ path: p, how: 'made', type: mediaType(p), ts: m.ts }) } catch (e) {}
      }
    }
    return out.length ? out : null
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
      const at = a && a.type === 'attachment' && (st.side || !a.isSidechain) && a.attachment
      if (at && at.type === 'queued_command' && (at.commandMode || 'prompt') === 'prompt') {
        const raw = resText(at.prompt)
        if (raw.includes('<cross-session-message') && addPeers(st, raw, a.timestamp || at.timestamp)) return // another agent's message that came in mid-turn
        const t = clean(raw); if (t) addMsg(st, { role: 'user', kind: 'text', text: t.slice(0, 30000), ts: a.timestamp || at.timestamp })
      }
      return
    }
    if (line.includes('"subtype":"compact_boundary"')) {
      // Claude Code compacted the conversation: one line in the chat. The summary it continues from follows as a user message (isCompactSummary)
      let b; try { b = JSON.parse(line) } catch (e) { return }
      if (b.type === 'system' && b.subtype === 'compact_boundary') {
        const cm = b.compactMetadata || {}
        if (st.side || !b.isSidechain) st.compact = addMsg(st, { role: 'system', kind: 'compact', auto: cm.trigger !== 'manual', pre: cm.preTokens || 0, post: cm.postTokens || 0, text: '', ts: b.timestamp })
        return
      }
    }
    if (!line.includes('"role":')) return
    let o; try { o = JSON.parse(line) } catch (e) { return }
    if (o.isCompactSummary) { // written by Claude Code, not by the user: goes into the compact line above
      if ((o.isSidechain && !st.side) || !o.message) return
      const m = st.compact || addMsg(st, { role: 'system', kind: 'compact', auto: true, pre: 0, post: 0, text: '', ts: o.timestamp })
      m.text = clean(resText(o.message.content)).slice(0, 30000)
      st.dirty.add(m)
      st.compact = null
      return
    }
    // another agent's message that started a turn: Claude Code marks it isMeta and keeps the sender in origin
    if (o.type === 'user' && o.isMeta && o.origin && o.origin.kind === 'peer' && (st.side || !o.isSidechain)) {
      if (!(o.message && addPeers(st, resText(o.message.content), o.timestamp)) && o.origin.body) addPeer(st, { from: String(o.origin.from || ''), name: String(o.origin.name || ''), mode: String(o.origin.fromMode || ''), text: String(o.origin.body) }, o.timestamp)
      return
    }
    if ((o.type !== 'user' && o.type !== 'assistant') || (o.isSidechain && !st.side) || o.isMeta || !o.message) return // isMeta = text Claude Code injects itself (skill body…)
    // a background task that ended reports back as a user message: see bgNote
    const takeNote = (raw) => o.type === 'user' && typeof raw === 'string' && raw.includes('<task-notification>') && bgNote(st, raw, o.timestamp)
    const c = o.message.content
    // Claude Code's own "[Request interrupted by user]" line after Stop: a quiet "Stopped" line, not a message from you
    const INTR = /^\s*\[Request interrupted by user[^\]]*\]\s*$/
    if (o.type === 'user' && (typeof c === 'string' ? INTR.test(c) : Array.isArray(c) && c.length === 1 && c[0].type === 'text' && INTR.test(c[0].text || ''))) { addMsg(st, { role: 'system', kind: 'interrupt', text: '', ts: o.timestamp }); return }
    if (typeof c === 'string') { if (takeNote(c)) return; if (o.type === 'user' && c.includes('<cross-session-message') && addPeers(st, c, o.timestamp)) return; const t = clean(c); if (t) addMsg(st, { role: o.type, kind: 'text', text: t.slice(0, 30000), ts: o.timestamp }); return }
    if (!Array.isArray(c)) return
    for (const x of c) {
      if (x.type === 'text') {
        if (takeNote(x.text)) continue
        const t = clean(x.text)
        if (t) addMsg(st, { role: o.type, kind: 'text', text: t.slice(0, 30000), ts: o.timestamp })
      } else if (x.type === 'tool_use') {
        st.tools[x.id] = addMsg(st, { role: 'assistant', kind: 'tool', id: x.id, name: x.name, input: toolInputJson(x.input), summary: summarize(x.input), ts: o.timestamp, result: null, error: false })
        { const md = mediaOfUse(x.name, x.input); if (md) { for (const it of md) it.ts = o.timestamp; st.tools[x.id].media = md } Object.defineProperty(st.tools[x.id], '_cwd', { value: o.cwd || '', enumerable: false, writable: true }) }
        if (x.name === 'SendMessage' && x.input) { const to = String(x.input.to || x.input.recipient || ''), t = st.tools[x.id]; if (st.peerNames[to]) t.toName = st.peerNames[to]; t.toCwd = peerCwd(to) }
      } else if (x.type === 'tool_result') {
        const m = st.tools[x.tool_use_id]
        if (m) {
          m.result = resText(x.content).slice(0, 8000); m.error = !!x.is_error
          if (!m.error) { try { const md = mediaOfResult(st, m, x.content, m._cwd || o.cwd, o.timestamp); if (md) m.media = md } catch (e) {} }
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
  // A subagent's transcript is read like a session, under the id "<session id>/subagents/agent-<agent id>" (which is also where its file is)
  const isSub = (id) => String(id).includes('/subagents/')
  const sessSlot = (id, file) => {
    let st = sess[id]
    if (!st || st.file !== file) { st = sess[id] = newSess(file); const sub = isSub(id), keys = Object.keys(sess).filter((k) => isSub(k) === sub); if (keys.length > 4) delete sess[keys[0]] } // subagents have their own four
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
    const file = path.join(proj, path.basename(project || enc(cwd)), ...(isSub(id) ? id.split('/').map((x) => path.basename(x)) : [path.basename(id)])) + '.jsonl'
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
    const f = isSub(id) ? id.split('/').map((x, i) => (i ? x.replace(/[^a-zA-Z0-9_-]/g, '') : rSessFile(r.path, x).slice(0, -7))).join('/') + '.jsonl"' : rSessFile(r.path, id)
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
  const running = new Set() // sessions with a claude process: never a second process on the same session
  const busy = new Set() // chat sessions whose turn is in progress
  const runCwd = {} // session id -> cwd of its process
  const runProc = {} // session id -> child process (or {pid} of an adopted one)
  const live = {} // session id -> stream-json process we own: { p, cwd, sig, mode, model, tasks, idle, poll, closed, exited }
  const stopped = new Set() // sessions the user stopped: not an error
  const turnEndHooks = [] // (session id, cwd, error) for every turn that ends: scheduled tasks use it
  const agentLast = {} // cwd -> { model, effort } of its last message: a task an agent makes runs with them
  // ── Plan usage limits: every chat turn's stream carries a rate_limit_event with the account's windows (5-hour, weekly…).
  // The latest one is kept (and saved, so it shows right after a restart) and sent to the UI. Nothing is fetched for it.
  // One entry per Claude profile (an account has its own limits): { default: { at, windows }, <profile id>: … }
  let planUsage = {}
  ctx.storage.get('planUsage').then((v) => {
    if (!v || Object.keys(planUsage).length) return
    try { const o = JSON.parse(v); planUsage = o && o.windows ? { default: o } : (o && typeof o === 'object' ? o : {}) } catch (e) {} // before profiles it was the default's entry alone
  }).catch(() => {})
  const notePlanUsage = (info, pid) => {
    if (!info || typeof info !== 'object') return
    const win = {}
    const add = (k, w) => { if (w && typeof w.utilization === 'number') win[k] = { utilization: w.utilization, resetsAt: Number(w.resetsAt) || null, status: w.status || '' } }
    if (info.unifiedWindows && typeof info.unifiedWindows === 'object') for (const k of Object.keys(info.unifiedWindows)) add(k, info.unifiedWindows[k])
    else if (info.rateLimitType) add(info.rateLimitType, info)
    if (!Object.keys(win).length) return
    // a window missing from this event keeps its last value (an event may carry only the window that changed)
    const k = pid || 'default'
    planUsage[k] = { at: Date.now(), windows: { ...((planUsage[k] && planUsage[k].windows) || {}), ...win } }
    ctx.storage.set('planUsage', JSON.stringify(planUsage)).catch(() => {})
    sendPlanUsage()
  }
  // the plan name ("Max", "Pro"…) for the card's title: `claude auth status --json` once per backend start, for each profile
  const planNames = {}
  const PLAN_NAMES = { max: 'Max', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', free: 'Free' }
  const planOf = (t) => { t = String(t || '').toLowerCase(); return PLAN_NAMES[t] || (t ? t.charAt(0).toUpperCase() + t.slice(1) : '') }
  const loadPlanName = (pid) => new Promise((resolve) => {
    if (planNames[pid] !== undefined) return resolve()
    const bin = claudeBin()
    ctx.childProcess.execFile(bin, ['auth', 'status', '--json'], { cwd: ctx.homePath, env: claudeEnv(cfgEnvById(pid)), timeout: 20000 }, (e, out) => {
      let t = ''
      try { t = JSON.parse(String(out || '{}')).subscriptionType } catch (er) {}
      planNames[pid] = planOf(t)
      resolve()
    })
  })
  const sendPlanUsage = () => {
    const by = {}
    for (const id of ['default', ...cfgProfiles.map((p) => p.id)]) if (planUsage[id] || planNames[id]) by[id] = { ...(planUsage[id] || {}), plan: planNames[id] || '' }
    ctx.ipc.send('plan-usage', { by })
  }
  ctx.ipc.on('plan-usage', () => { sendPlanUsage(); Promise.all(['default', ...cfgProfiles.map((p) => p.id)].map(loadPlanName)).then(sendPlanUsage) })
  const enc = (cwd) => dirOf(cwd).replace(/[^a-zA-Z0-9]/g, '-')
  const MODES = ['bypassPermissions', 'acceptEdits', 'auto', 'plan']
  // the aliases mean the newest of each family; the full ids are the older models under "More models"
  const MODELS = ['opus', 'fable', 'sonnet', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1', 'claude-haiku-4-5', 'claude-sonnet-5', 'claude-opus-5', 'claude-fable-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6']
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
  const IDLE_MS = 5 * 60 * 1000 // a process with no turn and no background task is closed after this (the next message starts a new one)
  let ctlSeq = 0
  // control request on the process's stdin; onReply(response, error) gets the matching control_response
  const ctl = (L, request, onReply, ms = 10000) => {
    const rid = 'ad-' + (++ctlSeq)
    if (onReply) { L.replies[rid] = onReply; setTimeout(() => { if (L.replies[rid]) { delete L.replies[rid]; onReply(null, 'No answer from Claude') } }, ms) }
    try { L.p.stdin.write(JSON.stringify({ type: 'control_request', request_id: rid, request }) + '\n') } catch (e) {}
  }
  // what a background task runs, from its tool call: the Bash command, or an agent's description
  const taskWhat = (inp) => { if (!inp || typeof inp !== 'object') return ''; return String(inp.command || inp.prompt || inp.description || '').slice(0, 2000) }
  const busyList = () => Object.keys(runCwd).filter((k) => busy.has(k)).map((k) => runCwd[k])
  const pushTasks = (L) => ctx.ipc.send('bg-tasks', { cwd: L.cwd, tasks: L.ended ? [] : L.tasks })
  // Subagents at work in a live process, foreground and background ones: the sidebar lists them under their agent
  const pushSubs = (L) => ctx.ipc.send('subagents', { cwd: L.cwd, list: L.ended ? [] : Object.values(L.subs) })
  const dropSubs = (L, gone) => {
    const ids = Object.keys(L.subs).filter((k) => gone(L.subs[k]))
    for (const k of ids) delete L.subs[k]
    if (ids.length) pushSubs(L)
  }
  const noteSub = (id, L, d) => {
    if (d.subtype === 'task_started' && d.task_type === 'local_agent') {
      L.subs[d.task_id] = { id: d.task_id, sid: id + '/subagents/agent-' + d.task_id, type: d.subagent_type || 'agent', description: d.description || '', bg: !!d.is_backgrounded, since: Date.now(), doing: '', tools: 0, tokens: 0 }
      return pushSubs(L)
    }
    const s = L.subs[d.task_id]
    if (!s) return
    if (d.subtype === 'task_progress') {
      const u = d.usage || {}
      Object.assign(s, { doing: d.description || s.doing, tools: u.tool_uses || s.tools, tokens: u.total_tokens || s.tokens })
      return pushSubs(L)
    }
    const pt = d.patch || {}
    if (d.subtype === 'task_updated' && pt.is_backgrounded) s.bg = true
    if (d.subtype === 'task_notification' || (d.subtype === 'task_updated' && /^(completed|failed|killed|stopped)$/.test(pt.status || ''))) dropSubs(L, (x) => x === s)
  }
  const armIdle = (id, L) => {
    clearTimeout(L.idle)
    if (busy.has(id) || L.tasks.length || L.closed || L.rc) return // Remote Control on: the phone may send a message any time, keep the process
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
    if (!r) { if (!/not logged in|please run \/login/i.test(text)) return null; sendClaudeStatus(); return NOT_SIGNED_IN }
    if (!/not logged in|please run \/login|invalid api key|oauth token|invalid bearer|401/i.test(text)) return null
    return claudeToken ? 'The Claude login token was refused on ' + r.dest + ' (expired or revoked). Make a new one with `claude setup-token` and paste it in Add SSH agent → Claude login.' : 'No Claude login for SSH agents yet. Open Add SSH agent → Claude login and paste a token from `claude setup-token`.'
  }
  const turnStart = (id, L) => {
    if (busy.has(id)) return
    busy.add(id)
    L.turnNo = (L.turnNo || 0) + 1 // Stop's fallback must hit the turn it was pressed for, never the next one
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
    dropSubs(L, (s) => !s.bg && !L.tasks.some((t) => t.id === s.id)) // a turn that was stopped leaves no notice for its foreground subagents
    ctx.ipc.send('phase', { cwd: L.cwd, phase: error ? 'idle' : 'reply', detail: '' })
    if (stopped.delete(id)) error = null
    ctx.ipc.send('send-done', { id, cwd: L.cwd, error })
    for (const h of turnEndHooks) { try { h(id, L.cwd, error) } catch (e) { ctx.log('turn end hook failed', e && e.message) } }
    loadSession({ cwd: L.cwd, id, force: true })
    pushPeople()
    armIdle(id, L)
    if (!L.closed) askContext(id, L)
  }
  const startLive = ({ id, cwd, create, name, mode, model, effort, extra }, sig) => {
    const bin = claudeBin()
    const args = ['-p', create ? '--session-id' : '--resume', id, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-hook-events']
    if (create && name) args.push('--name', name)
    if (MODES.includes(mode)) args.push('--permission-mode', mode)
    if (MODELS.includes(model)) args.push('--model', model)
    if (EFFORTS.includes(effort)) args.push('--effort', effort)
    if (extra && extra.length) args.push(...extra)
    const r = remoteOf(cwd)
    // Claude Code refuses bypassPermissions as root ("cannot be used with root/sudo privileges"): a root login on the host runs in auto mode instead
    // ssh stdin: first line is the login token (read by RTOKEN), everything after it is claude's stream-json input
    const rargs = args.map(qa).join(' ').replace('--permission-mode bypassPermissions', '--permission-mode "$PM"')
    const p = r
      ? sshSpawn(r.dest, RTOKEN + 'export CLAUDE_CODE_ENABLE_TODO_TOOLS=1; cd ' + q(r.path) + ' || exit 3; PM=bypassPermissions; [ "$(id -u)" = 0 ] && [ -z "$IS_SANDBOX" ] && PM=auto; ' + RCLAUDE_RUN + rargs)
      : ctx.childProcess.spawn(bin, args, {
        cwd: fs.existsSync(dirOf(cwd)) ? dirOf(cwd) : ctx.homePath,
        // print mode leaves out the task list tools (TaskCreate / TaskUpdate…) the interactive CLI has; the chat shows that list as a card
        env: claudeEnv({ CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', ...cfgEnv(cwd) }),
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    const L = { p, cwd, sig, mode, model, window: windowOf(extra), tasks: [], subs: {}, idle: null, poll: null, closed: false, ended: false, replies: {}, toolIn: {}, taskTool: {} }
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
          if (d.subtype === 'compact_boundary') noteCompaction(id)
          if (d.task_id) noteSub(id, L, d)
          if (d.subtype === 'status' && (d.status === 'compacting' || lastPhase === 'compact')) { lastPhase = d.status === 'compacting' ? 'compact' : 'claude'; phase(lastPhase) }
          if (d.subtype === 'init') { turnStart(id, L); lastPhase = 'claude'; phase('claude', 'reading message') }
          else if (d.subtype === 'bridge_state' && d.state === 'failed' && L.rc) {
            L.rc = null
            ctx.ipc.send('remote-control', { cwd, on: false, error: 'Remote Control disconnected' + (d.detail ? ': ' + String(d.detail).slice(0, 200) : '') })
            armIdle(id, L)
          } else if (d.subtype === 'background_tasks_changed') {
            const prev = {}
            for (const t of L.tasks) prev[t.id] = t
            L.tasks = (Array.isArray(d.tasks) ? d.tasks : []).map((t) => {
              const tu = L.taskTool[t.task_id]
              return { id: t.task_id, type: t.task_type || '', description: t.description || '', since: prev[t.task_id] ? prev[t.task_id].since : Date.now(), command: tu ? taskWhat(L.toolIn[tu]) : (prev[t.task_id] && prev[t.task_id].command) || '' }
            })
            pushTasks(L)
            for (const t of Array.isArray(d.tasks) ? d.tasks : []) {
              if (L.subs[t.task_id]) L.subs[t.task_id].bg = true // one that started in the foreground can be sent to the background
              else noteSub(id, L, { ...t, subtype: 'task_started', is_backgrounded: true }) // only does something for a subagent
            }
            dropSubs(L, (s) => s.bg && prev[s.id] && !L.tasks.some((t) => t.id === s.id))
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
        } else if (d.type === 'rate_limit_event') notePlanUsage(d.rate_limit_info, cfgIdOf(cwd))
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
      if (L.rc) { L.rc = null; ctx.ipc.send('remote-control', { cwd, on: false }) }
      L.tasks = []
      dropSubs(L, () => true)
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
    p.on('error', (e) => {
      if (r || e.code !== 'ENOENT') return finish(e.message)
      sendClaudeStatus()
      finish(NOT_INSTALLED)
    })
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
    // the account is a start setting too: a process started under another profile is replaced once it is idle
    const sig = JSON.stringify([o.effort || '', o.extra || [], cfgIdOf(o.cwd)])
    let L = live[id]
    if (L && !L.closed && L.sig !== sig) {
      // effort / team / tool switches are start flags: restart an idle process to apply them, keep a working one as it is
      if (!busy.has(id) && !L.tasks.length && !L.rc) { closeLive(id); await waitExit(id, L); L = null; o = { ...o, create: false } }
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
    // no answer to the interrupt in 5 s: stop the process. Only if it is still the same turn: after an interrupt Claude Code at once
    // starts on a message that was waiting (sent while a Stop hook ran, say), and killing that one would stop a turn nobody stopped
    const turn = L.turnNo
    ctx.setTimeout(() => { if (busy.has(id) && live[id] === L && L.turnNo === turn) hardStop(id, cwd) }, 5000)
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

  // One object for everybody: change it, then save it. With a copy per caller, two agents saving at the same time lost one of the changes.
  let people = null
  const getPeople = async () => {
    await Promise.all([hostsLoaded, windowLoaded]) // every launch of claude or ssh reads the agents first
    if (people) return people
    let store = {}, read = false
    try { store = JSON.parse((await ctx.storage.get('people')) || '{}'); read = true } catch (e) {}
    if (people) return people // another caller read them meanwhile
    // drop agents left over from the old, removed SSH feature (current SSH agents carry `ssh: 1`)
    for (const k of Object.keys(store)) if (k.startsWith('ssh://') && !(store[k] && store[k].ssh && remoteOf(k))) delete store[k]
    if (read) people = store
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
        if ((o.type !== 'assistant' && o.type !== 'user') || o.isSidechain || o.isCompactSummary || !o.message) continue
        const c = o.message.content
        let t = ''
        if (typeof c === 'string') t = c
        else if (Array.isArray(c)) { const x = c.find((y) => y.type === 'text'); if (x) t = x.text }
        if (/^\s*<(command-(name|message|args)|local-command-)/.test(t)) continue // a slash command, not something said: show the message before it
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
  // the name of an agent without one of its own: its folder, numbered from the second agent on that folder
  const folderName = (cwd, s) => { const r = remoteOf(cwd); return (r ? path.basename(r.path) || r.dest : path.basename(dirOf(cwd))) + (s && s.n ? ' ' + s.n : '') }
  // A folder can have any number of agents, each with its own session. The first one has the folder as its id.
  const newAgent = (store, dir, more) => {
    if (!store[dir]) { store[dir] = { sessionId: null, name: null, ...more }; return { cwd: dir, again: false } }
    const used = new Set(Object.keys(store).filter((k) => dirOf(k) === dir).map((k) => store[k].n || 1))
    let n = 2
    while (used.has(n)) n++
    const cwd = dir.replace(/(.)\/+$/, '$1') + '//@' + ctx.crypto.randomUUID().replace(/-/g, '').slice(0, 10)
    store[cwd] = { sessionId: null, name: null, ...more, n }
    return { cwd, again: true }
  }
  const pushPeople = async (noProbe) => {
    const store = await getPeople()
    const list = Object.keys(store).map((cwd) => {
      const s = store[cwd] || {}
      const bound = s.sessionId ? s : null
      const r = remoteOf(cwd), ri = remoteInfo[cwd] || {}
      return { cwd, dir: dirOf(cwd), name: folderName(cwd, s), remote: r ? r.dest : null, rpath: r ? r.path : null, offline: !!ri.offline, disabledTools: Array.isArray(s.disabledTools) ? s.disabledTools : [], browsers: Array.isArray(s.browsers) ? s.browsers : [], profile: s.profile || null, missing: r ? !!ri.missing : !fs.existsSync(dirOf(cwd)), team: s.team || null, order: typeof s.order === 'number' ? s.order : null, last: 0, bound, preview: bound ? (r ? ri.preview || null : preview(cwd, s.sessionId)) : null }
    })
    ctx.ipc.send('people', list)
    if (noProbe !== true) refreshRemote(store)
  }
  // ── Teams: group agents; every member gets the team's shared info in its system prompt ──
  const getTeams = async () => { try { return JSON.parse((await ctx.storage.get('teams')) || '{}') } catch (e) { return {} } }
  const pushTeams = async () => ctx.ipc.send('teams', await getTeams())
  const agentName = (cwd, s) => (s && s.profile && s.profile.name) || folderName(cwd, s)
  const teamArgs = async (cwd) => {
    const store = await getPeople()
    const me = store[cwd]
    const team = me && me.team ? (await getTeams())[me.team] : null
    if (!team) return []
    const mates = Object.keys(store).filter((k) => k !== cwd && store[k].team === me.team)
    const text = [
      '# Team "' + team.name + '"',
      'You are the agent "' + agentName(cwd, me) + '"' + (me.profile && me.profile.description ? ' (' + me.profile.description + ')' : '') + ', a member of the team "' + team.name + '".',
      mates.length ? 'Other members of the team:\n' + mates.map((k) => '- ' + agentName(k, store[k]) + (store[k].profile && store[k].profile.description ? ' — ' + store[k].profile.description : '') + ' (folder: ' + dirOf(k) + ')').join('\n') : 'You are currently the only member of the team.',
      mates.length ? 'To ask a member something or hand them work, use the agent_message tool (server agent-desk-schedules): it reaches them even when their session is closed. You can message only members of your own team. The user may move agents between teams while you work: agents_list gives the members as they are now.' : '',
      team.brief ? '\n## Team brief\n' + team.brief : '',
    ].filter(Boolean).join('\n')
    // snapshot off: otherwise Claude Code freezes the prompt at the session's first request and later team edits never arrive
    return ['--append-system-prompt', text, '--system-prompt-snapshot', 'off']
  }
  ctx.ipc.on('load-teams', pushTeams)
  // The team prompt (who the members are) is a start flag of claude. After a team change, an idle process whose prompt is out of date
  // is closed at once, so the next message to it (the user's, a scheduled task's or another agent's) starts it with the members as they
  // are now. A busy one is closed the same way when its turn ends. agent_message and agents_list read the teams at each call either way.
  const teamStale = async (id, L) => {
    if (!L || L.closed || busy.has(id) || L.tasks.length || L.rc) return false
    const want = await teamArgs(L.cwd)
    return want.length ? !L.sig.includes(JSON.stringify(want[1])) : L.sig.includes('--append-system-prompt')
  }
  const teamsChanged = async () => {
    for (const id of Object.keys(live)) { try { if (await teamStale(id, live[id])) closeLive(id) } catch (e) {} }
  }
  ctx.ipc.on('team-save', async ({ id, name, brief, color }) => {
    name = String(name || '').trim().slice(0, 60)
    if (!name) return ctx.ipc.send('error', 'The team needs a name')
    const teams = await getTeams()
    const tid = id && teams[id] ? id : 't' + Date.now().toString(36)
    teams[tid] = { name, brief: String(brief || '').slice(0, 20000), color: color || (teams[tid] && teams[tid].color) || null, created: (teams[tid] && teams[tid].created) || Date.now() }
    await ctx.storage.set('teams', JSON.stringify(teams))
    ctx.ipc.send('team-saved', { id: tid })
    pushTeams(); teamsChanged()
  })
  ctx.ipc.on('team-delete', async ({ id }) => {
    const teams = await getTeams()
    delete teams[id]
    await ctx.storage.set('teams', JSON.stringify(teams))
    const store = await getPeople()
    for (const k of Object.keys(store)) if (store[k].team === id) delete store[k].team
    await ctx.storage.set('people', JSON.stringify(store))
    pushTeams(); pushPeople(); teamsChanged()
  })
  ctx.ipc.on('set-team', async ({ cwd, team }) => {
    const store = await getPeople()
    if (!store[cwd]) return
    if (team) store[cwd].team = team; else delete store[cwd].team
    await ctx.storage.set('people', JSON.stringify(store))
    pushPeople(); teamsChanged()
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
    pushTeams(); pushPeople(); teamsChanged()
  })
  // Tools the user switched off for this agent: passed as --disallowedTools on every run (local and SSH)
  // Claude Code's own SendMessage / ListAgents are always off: they reach any running Claude session on the Mac (other teams, Claude
  // Desktop, terminals) and Agent Desk cannot limit them to a team. Agents talk through agent_message, which keeps to the team.
  const PEER_TOOLS_OFF = ['SendMessage', 'ListAgents']
  const offArgs = (s) => { const l = [...new Set([...PEER_TOOLS_OFF, ...(s && Array.isArray(s.disabledTools) ? s.disabledTools : [])])]; return ['--disallowedTools', l.join(',')] }
  // "Auto-compact at" (tokens): the default from Settings, unless the agent's current session has its own (store[cwd].compactWindow:
  // a number, or 'auto'; /clear drops it). Auto = no flag, Claude Code's own window for the model.
  // (never `await` here: a message sent before every handler is registered is lost, and the window asks as soon as it loads)
  let defaultWindow = 0
  const windowLoaded = Promise.resolve(ctx.storage.get('compactWindow')).then((v) => { defaultWindow = Number(v) || 0 }).catch(() => {})
  const windowOk = (n) => Number.isInteger(n) && n >= 100000 && n <= 1000000
  const effWindow = (s) => { const own = s && s.compactWindow; return own === 'auto' ? 0 : Number(own) || defaultWindow }
  // crossSessionInbound refuse: no other Claude session on the Mac (Claude Desktop, a terminal) can SendMessage into an agent. Agents talk
  // to each other with agent_message, which Agent Desk writes into the session itself and keeps within the team.
  const windowArgs = (s) => ['--settings', JSON.stringify({ crossSessionInbound: 'refuse', ...(effWindow(s) ? { autoCompactWindow: effWindow(s) } : {}) })]
  const windowOf = (args) => { const i = (args || []).indexOf('--settings'); return i >= 0 ? JSON.parse(args[i + 1]).autoCompactWindow || 0 : 0 }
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
    if (!remoteOf(cwd)) return ctx.ipc.send('folder-state', { cwd, missing: !fs.existsSync(dirOf(cwd)) })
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
  // ── Managing hosts: the app's own list (editable) first, then Claude Desktop's (read only) ──
  const agentsOn = (people, dest) => Object.keys(people).filter((c) => { const r = remoteOf(c); return r && r.dest === dest }).length
  const sendHosts = async () => {
    const people = await getPeople()
    const mine = myHosts.map((h) => ({ ...h, host: hostDest(h), mine: true, agents: agentsOn(people, hostDest(h)) }))
    ctx.ipc.send('ssh-hosts', [...mine, ...desktopHosts().filter((d) => !mine.some((m) => m.host === d.host))])
  }
  ctx.ipc.on('ssh-hosts', () => sendHosts())
  // a destination that was typed and connected is kept in the list (it can be renamed, given a key, or removed there)
  const remember = async (dest) => {
    await hostsLoaded
    const m = /^(?:([^@]+)@)?([^@:]+)(?::(\d+))?$/.exec(dest)
    if (!m) return
    const h = { id: 'h' + ctx.crypto.randomUUID().slice(0, 8), name: m[2], hostname: m[2], user: m[1] || '', port: Number(m[3]) || 22, key: '' }
    if (myHosts.some((x) => hostDest(x) === hostDest(h)) || desktopHosts().some((x) => x.host === dest)) return
    myHosts = [...myHosts, h]
    await ctx.storage.set('sshHosts', JSON.stringify(myHosts))
    await sendHosts()
  }
  // hosts that agents already use are added once, so they show too (a later Remove stays removed)
  ;(async () => {
    if (await ctx.storage.get('sshHostsSeeded')) return
    for (const cwd of Object.keys(await getPeople())) { const r = remoteOf(cwd); if (r) await remember(r.dest) }
    await ctx.storage.set('sshHostsSeeded', '1')
  })().catch(() => {})
  // private keys in ~/.ssh that have a .pub next to them; only the public half is ever read
  const sshHome = path.join(ctx.homePath, '.ssh')
  const sshKeys = () => {
    try {
      return fs.readdirSync(sshHome).filter((f) => f.endsWith('.pub')).map((f) => path.join(sshHome, f.slice(0, -4))).filter((k) => fs.existsSync(k))
        .map((k) => ({ path: k, name: path.basename(k), pub: fs.readFileSync(k + '.pub', 'utf8').trim().slice(0, 2000) }))
    } catch (e) { return [] }
  }
  ctx.ipc.on('ssh-keys', () => ctx.ipc.send('ssh-keys', sshKeys()))
  const HOSTNAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/
  const saveHosts = () => ctx.storage.set('sshHosts', JSON.stringify(myHosts))
  ctx.ipc.on('ssh-host-save', async ({ id, name, hostname, user, port, key }) => {
    const fail = (error) => ctx.ipc.send('ssh-host-saved', { error })
    hostname = String(hostname || '').trim()
    user = String(user || '').trim()
    port = Number(port) || 22
    if (!HOSTNAME_RE.test(hostname)) return fail('Enter a host name or IP address')
    if (user && !HOSTNAME_RE.test(user)) return fail('The user name has characters ssh does not accept')
    if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) return fail('The port is a number from 1 to 65535')
    if (key && !sshKeys().some((k) => k.path === key)) return fail('That key is not in ~/.ssh')
    const old = myHosts.find((x) => x.id === id)
    const h = { id: old ? old.id : 'h' + ctx.crypto.randomUUID().slice(0, 8), name: String(name || '').trim().slice(0, 60) || hostname, hostname, user, port, key: key || '' }
    const people = await getPeople()
    const used = old ? agentsOn(people, hostDest(old)) : 0
    // agents are stored by address: changing it under them would leave them pointing nowhere
    if (old && used && hostDest(old) !== hostDest(h)) return fail(used + (used === 1 ? ' agent uses' : ' agents use') + ' the old address. Remove them first, or add this as a new host.')
    if (myHosts.some((x) => x.id !== h.id && hostDest(x) === hostDest(h))) return fail('This address is already in the list')
    myHosts = old ? myHosts.map((x) => (x.id === h.id ? h : x)) : [...myHosts, h]
    await saveHosts()
    ctx.ipc.send('ssh-host-saved', { id: h.id, host: hostDest(h) })
    sendHosts()
  })
  ctx.ipc.on('ssh-host-remove', async ({ id }) => {
    await hostsLoaded
    myHosts = myHosts.filter((x) => x.id !== id)
    await saveHosts()
    sendHosts()
  })
  const local = (cmd, args) => new Promise((resolve) => ctx.childProcess.execFile(cmd, args, { cwd: ctx.homePath, env: claudeEnv(), timeout: 25000, maxBuffer: 1 << 20 },
    (e, out, err) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out || ''), err: String(err || (e && e.message) || '') })))
  const splitDest = (dest) => { const m = /^(.*):(\d+)$/.exec(dest); return { to: m ? m[1] : dest, port: m ? ['-p', m[2]] : [] } }
  // the server's public host keys, as known_hosts lines, with the fingerprints ssh would show. `ssh -G` resolves a config alias first
  const scanHost = async (dest) => {
    const { to, port } = splitDest(dest)
    const g = await local('ssh', ['-G', ...port, '--', to])
    const opt = (k) => (new RegExp('^' + k + ' (.+)$', 'm').exec(g.out) || [])[1] || ''
    if (!opt('hostname')) return []
    const s = await local('ssh-keyscan', ['-T', '8', '-p', opt('port') || '22', '-t', 'ed25519,ecdsa,rsa', opt('hostname')])
    return s.out.split('\n').filter((l) => l && !l.startsWith('#')).map((line) => {
      const [, type, blob] = line.split(' ')
      return { line, type, print: 'SHA256:' + ctx.crypto.createHash('sha256').update(Buffer.from(blob || '', 'base64')).digest('base64').replace(/=+$/, '') }
    })
  }
  // a fresh connection (no shared master), so the answer is about the settings as they are now
  const testHost = async (dest) => {
    const { to, port } = splitDest(dest)
    const r = await local('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', ...hostOpts(dest), ...port, '-T', '--', to,
      'sh -c ' + q(RCLAUDE + 'echo AD_OK; [ -n "$C" ] && "$C" --version 2>/dev/null | head -1; true')])
    if (/^AD_OK$/m.test(r.out)) return { dest, ok: true, claude: (/(\d+\.\d+\.\d+)/.exec(r.out) || [])[1] || '' }
    const last = r.err.trim().split('\n').pop() || 'ssh exit ' + r.code
    if (/REMOTE HOST IDENTIFICATION HAS CHANGED/.test(r.err)) return { dest, ok: false, error: 'The server key changed since the last connection. If the server was reinstalled, remove the old key in Terminal: ssh-keygen -R ' + to.replace(/^.*@/, '') }
    if (/Host key verification failed/.test(r.err)) {
      const keys = await scanHost(dest)
      return keys.length ? { dest, ok: false, unknown: keys.map((k) => ({ type: k.type, print: k.print })) } : { dest, ok: false, error: 'This server is not trusted yet and its key could not be read. Connect once in Terminal: ssh ' + to }
    }
    if (/Permission denied/.test(r.err)) return { dest, ok: false, denied: true, error: 'The server does not accept the key yet (permission denied)' }
    return { dest, ok: false, error: last }
  }
  ctx.ipc.on('ssh-host-test', async ({ dest }) => {
    await hostsLoaded
    const d = destOk(dest)
    ctx.ipc.send('ssh-host-tested', d ? await testHost(d) : { dest, ok: false, error: 'Invalid host. Use an ssh config alias or user@host[:port]' })
  })
  // "Trust this server": only the keys whose fingerprints were shown are written to known_hosts
  ctx.ipc.on('ssh-host-trust', async ({ dest, prints }) => {
    const d = destOk(dest)
    if (!d) return
    const add = (await scanHost(d)).filter((k) => (prints || []).includes(k.print))
    if (!add.length) return ctx.ipc.send('ssh-host-tested', { dest: d, ok: false, error: 'The server answered with another key than the one shown. Nothing was saved.' })
    const file = path.join(sshHome, 'known_hosts')
    fs.mkdirSync(sshHome, { recursive: true, mode: 0o700 })
    let had = ''
    try { had = fs.readFileSync(file, 'utf8') } catch (e) {}
    fs.appendFileSync(file, (had && !had.endsWith('\n') ? '\n' : '') + add.map((k) => k.line).join('\n') + '\n', { mode: 0o600 })
    ctx.ipc.send('ssh-host-tested', await testHost(d))
  })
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
    const bin = claudeBin()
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
  // ── Claude Code on this Mac: not installed / not signed in → the UI says so and offers to fix it (nothing runs without it) ──
  // Per profile ('default' is the user's own ~/.claude): signed in or not, and whose account it is
  const acct = {} // profile id → the last answer of claudeStatus, for the list of profiles
  const claudeStatus = async (pid = 'default') => {
    if (!findClaude()) await askShell()
    const bin = findClaude()
    if (!bin) return { installed: false }
    return new Promise((resolve) => {
      ctx.childProcess.execFile(bin, ['auth', 'status', '--json'], { cwd: ctx.homePath, env: claudeEnv(cfgEnvById(pid)), timeout: 20000 }, (e, out) => {
        let loggedIn = null, email = '', plan = '' // unknown (an old CLI, a timeout): say nothing
        try {
          const o = JSON.parse(String(out || ''))
          if (typeof o.loggedIn === 'boolean') loggedIn = o.loggedIn
          email = typeof o.email === 'string' ? o.email : ''
          plan = planOf(o.subscriptionType)
        } catch (er) {}
        resolve(acct[pid] = { installed: true, loggedIn, email, plan })
      })
    })
  }
  const profileId = (id) => (id && id !== 'default' && cfgOk(id) ? id : 'default')
  const sendClaudeStatus = (pid) => { pid = profileId(pid); return claudeStatus(pid).then((st) => ctx.ipc.send('claude-status', { ...st, profile: pid, cmd: INSTALL_CMD })) }
  ctx.ipc.on('claude-check', (d) => { sendClaudeStatus(d && d.profile); pushCfgProfiles(true) })
  // the profiles and who is signed in on each, for the account menu and its manager
  const pushCfgProfiles = async (fresh) => {
    const ids = ['default', ...cfgProfiles.map((p) => p.id)]
    await Promise.all(ids.map((id) => (fresh || !acct[id] ? claudeStatus(id) : null)))
    const pick = (id) => { const s = acct[id] || {}; return { loggedIn: s.loggedIn === undefined ? null : s.loggedIn, email: s.email || '', plan: s.plan || '' } }
    ctx.ipc.send('claude-profiles', { active: cfgActiveId(), dflt: pick('default'), list: cfgProfiles.map((p) => ({ id: p.id, name: p.name, ...pick(p.id) })) })
  }
  // ── Claude Code itself: which version is installed, which is the latest, and an Update button that runs `claude update`.
  // The latest version comes from the public npm registry (the same release train as the native installer); nothing about the user is sent.
  // The update itself is a script (below) that tries every way in turn, never needs sudo, and says why when nothing works.
  const UPDATE_SH = "# Installs or updates Claude Code for this user, whatever way it was installed. Never uses sudo.\n# AD_BIN: the claude in use (optional). AD_WANT: the newest version, if known. AD_MODE=latest: only print the newest version.\nsay() { printf '%s\\n' \"$*\"; }\nhave() { command -v \"$1\" >/dev/null 2>&1; }\nkids() { for k in $(pgrep -P \"$1\" 2>/dev/null); do kids \"$k\"; done; kill \"$1\" 2>/dev/null; }\n# limit <seconds> <command\u2026>: no step may hang forever\nlimit() {\n  n=$1; shift\n  if have timeout; then timeout \"$n\" \"$@\" </dev/null; return $?; fi\n  \"$@\" </dev/null & lp=$!\n  ( sleep \"$n\"; kids $lp ) >/dev/null 2>&1 & lw=$!\n  wait $lp; lr=$?\n  kids $lw >/dev/null 2>&1\n  return $lr\n}\nver() { [ -n \"$1\" ] && limit 20 \"$1\" --version 2>/dev/null | sed -n 's/^[^0-9]*\\([0-9][0-9]*\\.[0-9][0-9]*\\.[0-9][0-9]*\\).*/\\1/p' | head -n 1; }\n# is version $1 at least $2?\nge() { [ -n \"$1\" ] && printf '%s %s\\n' \"$1\" \"$2\" | awk '{ split($1,a,\".\"); split($2,b,\".\"); for (i=1;i<=3;i++) { if (a[i]+0>b[i]+0) exit 0; if (a[i]+0<b[i]+0) exit 1 } exit 0 }'; }\nget() { if have curl; then curl -fsSL --connect-timeout 10 -m 30 \"$1\" 2>/dev/null; elif have wget; then wget -q -T 15 -O - \"$1\" 2>/dev/null; else return 1; fi; }\n# the claude Agent Desk will run: the user's own install first\npick() {\n  if [ -x \"$HOME/.local/bin/claude\" ]; then say \"$HOME/.local/bin/claude\"\n  elif [ -n \"$AD_BIN\" ] && [ -x \"$AD_BIN\" ]; then say \"$AD_BIN\"\n  else\n    c=$(PATH=\"$P0\"; command -v claude 2>/dev/null)\n    [ -n \"$c\" ] || for d in \"$HOME\"/.claude/remote/ccd-cli/* \"$HOME\"/.claude/remote/ccd-cli/*/claude; do [ -f \"$d\" ] && [ -x \"$d\" ] && c=$d; done\n    say \"$c\"\n  fi\n}\nP0=\"$HOME/.local/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:/opt/homebrew/bin:/usr/local/bin:$PATH\"\n# Neither an app nor an ssh command gets the user's shell setup: take npm's folder (nvm\u2026), proxy and certificates from a login shell\nSH=$SHELL; [ -x \"$SH\" ] || SH=/bin/sh\nE=$(limit 15 \"$SH\" -l -i -c 'echo AD_ENV; env' 2>/dev/null | sed -n '/^AD_ENV/,$p')\nfor k in HTTPS_PROXY https_proxy HTTP_PROXY http_proxy ALL_PROXY all_proxy NO_PROXY no_proxy NODE_EXTRA_CA_CERTS SSL_CERT_FILE CURL_CA_BUNDLE DISABLE_UPDATES; do\n  eval \"o=\\$$k\"; [ -z \"$o\" ] || continue\n  v=$(printf '%s\\n' \"$E\" | sed -n \"s/^$k=//p\" | head -n 1)\n  [ -z \"$v\" ] || export \"$k=$v\"\ndone\nv=$(printf '%s\\n' \"$E\" | sed -n 's/^PATH=//p' | head -n 1)\nPATH=\"$P0\"; [ -z \"$v\" ] || PATH=\"$PATH:$v\"; export PATH\nif [ -z \"$HTTPS_PROXY$https_proxy$ALL_PROXY$all_proxy\" ] && have scutil; then # the proxy set in macOS System Settings\n  v=$(scutil --proxy | awk '$1==\"HTTPSEnable\"{e=$3} $1==\"HTTPSProxy\"{h=$3} $1==\"HTTPSPort\"{p=$3} END{ if (e==1 && h) print \"http://\" h \":\" (p?p:443) }')\n  [ -z \"$v\" ] || export HTTPS_PROXY=\"$v\" https_proxy=\"$v\" HTTP_PROXY=\"$v\" http_proxy=\"$v\"\nfi\n# the user's update channel (stable or latest)\nCH=$(sed -n 's/.*\"autoUpdatesChannel\"[^\"]*\"\\([a-z]*\\)\".*/\\1/p' \"$HOME/.claude/settings.json\" 2>/dev/null | head -n 1)\n[ \"$CH\" = stable ] || CH=latest\nnum() { sed -n 's/^\\([0-9][0-9]*\\.[0-9][0-9]*\\.[0-9][0-9]*\\).*/\\1/p' | head -n 1; }\nW=$(get \"https://downloads.claude.ai/claude-code-releases/$CH\" | num)\n[ -n \"$W\" ] || W=$(get \"https://registry.npmjs.org/@anthropic-ai/claude-code/$CH\" | sed -n 's/.*\"version\":\"\\([0-9.]*\\)\".*/\\1/p' | num)\nif [ \"$AD_MODE\" = latest ]; then say \"AD_LATEST $W\"; exit 0; fi\n[ -n \"$W\" ] || W=$AD_WANT\n\nC=$(pick); FROM=$(ver \"$C\"); FIRST=$C\nT=$(mktemp -d) || { say \"AD_WHY There is no room for temporary files\"; exit 1; }\ntrap 'rm -rf \"$T\"' EXIT\nfinish() { say \"AD_DONE $V $C\"; [ -z \"$FIRST\" ] || [ \"$FIRST\" = \"$C\" ] || [ ! -e \"$FIRST\" ] || say \"AD_OLD $FIRST\"; exit 0; }\n# done when the claude in use is the wanted version (or, when that is unknown, newer than before)\nok() {\n  C=$(pick); V=$(ver \"$C\"); [ -n \"$V\" ] || return 1\n  if [ -n \"$W\" ]; then ge \"$V\" \"$W\"; else [ \"$V\" != \"$FROM\" ]; fi\n}\nok && { say \"Claude Code $V is already the newest version\"; finish; }\n[ -n \"$FROM\" ] && say \"Claude Code $FROM at $C, newest is $W\" || say \"Claude Code is not installed yet, newest is $W\"\n[ -z \"$DISABLE_UPDATES\" ] || [ \"$DISABLE_UPDATES\" = 0 ] || { say \"AD_WHY Updates are turned off on this machine (DISABLE_UPDATES)\"; exit 1; }\n\n# 1. its own updater\ncase \"$C\" in ''|*/ccd-cli/*) ;; *)\n  if [ -n \"$FROM\" ]; then\n    say \"> claude update\"\n    limit 900 \"$C\" update 2>&1 | tee \"$T/u\"\n    ok && finish\n    # a policy is not a failure to work around\n    if grep -qiE 'disabled by your administrator|updates are disabled|version policy|capped at' \"$T/u\"; then say \"AD_WHY Updates are limited by a policy on this machine: $(grep -iE 'administrator|disabled|policy|capped at' \"$T/u\" | head -n 1)\"; exit 1; fi\n  fi ;;\nesac\n# the next ways all write to the user's own folders: say so at once when those are not the user's\nfor d in \"$HOME\" \"$HOME/.local\" \"$HOME/.local/bin\" \"$HOME/.local/share\" \"$HOME/.local/share/claude\" \"$HOME/.claude\"; do\n  if [ -e \"$d\" ] && [ ! -w \"$d\" ]; then say \"AD_WHY $d belongs to another user. Fix it with: sudo chown -R $(id -un) $d\"; exit 1; fi\ndone\n# 2. the official installer: goes to ~/.local, needs neither npm nor sudo\nif have bash && { have curl || have wget; }; then\n  say \"> official installer (claude.ai/install.sh)\"\n  if get https://claude.ai/install.sh > \"$T/i\" && head -n 1 \"$T/i\" | grep -q '^#!.*sh'; then limit 900 bash \"$T/i\" 2>&1; ok && finish\n  else say \"claude.ai/install.sh could not be downloaded\"; fi\nfi\n# 3. the installer inside the copy that is there (works when claude.ai is blocked but the downloads are not)\nif [ -n \"$FROM\" ]; then say \"> claude install\"; limit 900 \"$C\" install 2>&1; ok && finish; fi\n# 4. npm, into a folder of the user's own. The launcher only changes once the new copy has run.\nif have npm; then\n  N=\"$HOME/.local/share/claude-code-npm\"\n  say \"> npm install into $N\"\n  limit 900 npm install -g --prefix \"$N\" --no-fund --no-audit --fetch-timeout=60000 \"@anthropic-ai/claude-code@$CH\" 2>&1 | tail -n 15\n  v=$(ver \"$N/bin/claude\"); L=\"$HOME/.local/bin/claude\"\n  if [ -n \"$v\" ] && [ \"$v\" != \"$FROM\" ] && ge \"$v\" \"$FROM\"; then\n    if [ -e \"$L\" ] && [ ! -L \"$L\" ]; then say \"$L is a file of its own, so it was left alone\"\n    else mkdir -p \"$HOME/.local/bin\" && ln -s \"$N/bin/claude\" \"$L.new.$$\" && mv -f \"$L.new.$$\" \"$L\"; ok && finish; fi\n  fi\nfi\n# nothing worked: say why\nwhy=\nf=$(df -Pk \"$HOME\" 2>/dev/null | awk 'NR==2{print int($4/1024)}')\nif [ -n \"$f\" ] && [ \"$f\" -lt 700 ]; then why=\"The disk is almost full: $f MB free, about 700 MB is needed\"; fi\nif [ -z \"$why\" ]; then\n  if ! have curl && ! have wget && ! have npm; then why=\"curl, wget and npm are all missing. Install curl first\"\n  elif ! have bash && [ -z \"$FROM\" ] && ! have npm; then why=\"bash is missing, and the installer needs it. Install bash first\"\n  else\n    b=\n    [ -n \"$(get https://downloads.claude.ai/claude-code-releases/latest | num)\" ] || b=\"$b downloads.claude.ai\"\n    [ -n \"$(get https://registry.npmjs.org/@anthropic-ai/claude-code/latest | head -c 1)\" ] || b=\"$b registry.npmjs.org\"\n    [ -z \"$b\" ] || why=\"This machine cannot reach:$b. Check its network, DNS, proxy or firewall\"\n  fi\nfi\nsay \"AD_WHY $why\"\nexit 1\n"
  let autoUpdate = true, autoTried = { v: '', at: 0 }
  const autoLoaded = Promise.resolve(ctx.storage.get('ccAuto')).then((v) => { autoUpdate = v !== '0' }).catch(() => {})
  const ccInfo = { current: '', latest: '', checkedAt: 0, error: '', checking: false }
  let ccProc = null
  const verCmp = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d } return 0 }
  const sendClaudeUpdate = () => ctx.ipc.send('claude-update', { current: ccInfo.current, latest: ccInfo.latest, available: !!(ccInfo.current && ccInfo.latest && verCmp(ccInfo.latest, ccInfo.current) > 0), checkedAt: ccInfo.checkedAt, error: ccInfo.error, checking: ccInfo.checking, updating: !!ccProc })
  let ccPending = null
  const ccCheck = () => ccPending || (ccPending = ccLook().finally(() => { ccPending = null }))
  const ccLook = async () => {
    ccInfo.checking = true; sendClaudeUpdate()
    try {
      ccInfo.current = await new Promise((resolve) => ctx.childProcess.execFile(claudeBin(), ['--version'], { cwd: ctx.homePath, env: claudeEnv(), timeout: 15000 }, (e, out) => resolve(e ? '' : (/(\d+\.\d+\.\d+)/.exec(String(out)) || [])[1] || '')))
      // Claude's own download server first, then the npm registry: a network that blocks one often lets the other through
      const ask = async (url, json) => { const r = await fetch(url, { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error('HTTP ' + r.status); const v = json ? (await r.json()).version : (await r.text()).trim(); if (!/^\d+\.\d+\.\d+$/.test(v || '')) throw new Error('unexpected answer'); return v }
      let v = '', why = ''
      for (const f of [() => ask('https://downloads.claude.ai/claude-code-releases/latest', false), () => ask('https://registry.npmjs.org/@anthropic-ai/claude-code/latest', true)]) {
        try { v = await f(); break } catch (e) { why = e.message }
      }
      if (v) { ccInfo.latest = v; ccInfo.error = ''; ccInfo.checkedAt = Date.now() } else ccInfo.error = 'Could not look up the latest version: ' + why
      if (v) ctx.setTimeout(() => autoRun(), 0)
    } finally { ccInfo.checking = false; sendClaudeUpdate() }
  }
  ctx.ipc.on('claude-update-check', () => ccCheck())
  const runCcUpdate = () => {
    if (ccProc) return
    let raw = ''
    const from = ccInfo.current
    console.log('claude update: starting with ' + claudeBin() + ', installed ' + (from || '?') + ', latest ' + (ccInfo.latest || '?'))
    const p = ctx.childProcess.spawn('/bin/sh', ['-c', UPDATE_SH], { cwd: ctx.homePath, env: claudeEnv({ AD_BIN: findClaude(), AD_WANT: ccInfo.latest || '' }), stdio: ['ignore', 'pipe', 'pipe'] })
    ccProc = p
    const clean = () => raw.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '\n').split('\n').filter((l) => !/^AD_/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim()
    const onOut = (c) => { raw = (raw + c.toString('utf8')).slice(-12000); ctx.ipc.send('claude-update-out', { text: clean() }) }
    p.stdout.on('data', onOut); p.stderr.on('data', onOut)
    const t = setTimeout(() => killHard(p), 25 * 60000)
    let ended = false
    const end = async (error) => {
      if (ended) return
      ended = true; clearTimeout(t)
      const why = (/^AD_WHY (.+)$/m.exec(raw) || [])[1]
      if (why) error = why
      // ccProc stays set until the version is read again, so the app never offers the same update in between
      if (ccPending) await ccPending // a check that began before the update finished may hold the old version
      await ccCheck()
      ccProc = null
      // exit 0 is not proof: say so when a newer version is out and the installed one did not move
      if (!error && ccInfo.latest && ccInfo.current === from && verCmp(ccInfo.latest, ccInfo.current) > 0) error = 'The update finished, but the version is still ' + ccInfo.current
      console.log('claude update: ' + (error || 'now ' + ccInfo.current) + ' | ' + clean().slice(-600))
      sendClaudeUpdate()
      ctx.ipc.send('claude-update-done', { error: error || '', version: ccInfo.current })
      sendClaudeStatus('default')
    }
    p.on('close', (code) => end(code ? 'The update stopped (exit ' + code + ')' : ''))
    p.on('error', (e) => end(e.message))
    ctx.ipc.send('claude-update-out', { text: '' })
    sendClaudeUpdate()
  }
  ctx.ipc.on('claude-update-run', () => runCcUpdate())
  // Automatic: when a newer version is out and no agent is replying, update. A version is tried again only after 6 hours.
  const autoRun = async () => {
    await autoLoaded
    if (!autoUpdate || ccProc || !ccInfo.current || !ccInfo.latest || verCmp(ccInfo.latest, ccInfo.current) <= 0 || busy.size) return
    if (autoTried.v === ccInfo.latest && Date.now() - autoTried.at < 6 * 3600e3) return
    autoTried = { v: ccInfo.latest, at: Date.now() }
    runCcUpdate()
  }
  // look once shortly after start and then every 6 hours, so the Claude Code row can show that an update is waiting
  setTimeout(() => ccCheck().catch(() => {}), 8000)
  ctx.setInterval(() => { ccCheck().catch(() => {}) }, 6 * 3600e3)
  ctx.ipc.on('claude-profiles', (d) => pushCfgProfiles(!!(d && d.fresh)))
  ctx.ipc.on('claude-profile-add', async ({ name }) => {
    const id = 'cp' + ctx.crypto.randomBytes(4).toString('hex')
    cfgProfiles.push({ id, name: String(name || '').trim().slice(0, 40) || 'Profile ' + (cfgProfiles.length + 1) })
    ensureCfg(id)
    await saveCfgProfiles()
    ctx.ipc.send('claude-profile-added', { id })
    pushCfgProfiles(false)
  })
  ctx.ipc.on('claude-profile-rename', async ({ id, name }) => {
    const p = cfgProfiles.find((x) => x.id === id), n = String(name || '').trim().slice(0, 40)
    if (!p || !n) return
    p.name = n
    await saveCfgProfiles()
    pushCfgProfiles(false)
  })
  // the profile's login is removed from the Keychain, then its folder; agents that used it go back to the default profile
  ctx.ipc.on('claude-profile-delete', async ({ id }) => {
    if (!CFG_ID.test(String(id)) || !cfgOk(id)) return
    if (id === cfgActiveId() && busy.size) return ctx.ipc.send('error', 'An agent is replying under this Claude profile: wait for it to finish, then delete it')
    const dir = cfgDirOf(id)
    await new Promise((resolve) => ctx.childProcess.execFile(claudeBin(), ['auth', 'logout'], { cwd: ctx.homePath, env: claudeEnv({ CLAUDE_CONFIG_DIR: dir }), timeout: 20000 }, () => resolve()))
    // links first: what they point at belongs to the default profile and must stay
    try { for (const n of fs.readdirSync(dir)) { const f = path.join(dir, n); try { if (fs.lstatSync(f).isSymbolicLink()) fs.unlinkSync(f) } catch (e) {} } } catch (e) {}
    if (path.dirname(dir) === cfgRoot) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e) { ctx.log('could not remove Claude profile folder', e.message) } }
    cfgProfiles = cfgProfiles.filter((x) => x.id !== id)
    delete acct[id]; delete planNames[id]; delete planUsage[id]
    if (cfgActive === id) { cfgActive = 'default'; await ctx.storage.set('claudeActive', 'default') }
    await saveCfgProfiles()
    pushCfgProfiles(false); sendPlanUsage(); sendClaudeStatus('default')
  })
  // Makes a profile the active one: every local agent runs under it from its next message (an idle process is replaced, a working one
  // finishes its turn first)
  ctx.ipc.on('claude-profile-use', async ({ id }) => {
    const pid = profileId(id)
    cfgActive = pid
    await ctx.storage.set('claudeActive', pid)
    pushCfgProfiles(false); sendClaudeStatus(pid)
    sendPlanUsage()
  })
  let fixProc = null // { p, pty, kind }
  const fixOut = (raw) => raw.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b[()][A-Z0-9]/g, '').replace(/\r+\n/g, '\n').replace(/[^\n]*\r/g, '').slice(-4000)
  ctx.ipc.on('claude-fix', ({ kind, profile }) => {
    if (fixProc || (kind !== 'install' && kind !== 'login')) return
    const pid = kind === 'login' ? profileId(profile) : 'default'
    // install: Anthropic's own installer, plain pipes (a Mac without the command line tools has no python3 yet)
    // sign in: `claude auth login` in a PTY, it opens the browser and may ask for the code
    const pty = kind === 'login'
    const p = pty
      ? ctx.childProcess.spawn('python3', [ptyFile, ctx.homePath, claudeBin(), 'auth', 'login'], { env: claudeEnv({ ...cfgEnvById(pid), TERM: 'xterm-256color', PTY_COLS: '400', PTY_ROWS: '40' }), stdio: ['pipe', 'pipe', 'pipe'] })
      : ctx.childProcess.spawn('/bin/bash', ['-c', 'set -o pipefail; ' + INSTALL_CMD], { cwd: ctx.homePath, env: claudeEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
    const rec = { p, pty, kind }
    fixProc = rec
    let raw = ''
    const onOut = (chunk) => { raw = (raw + chunk.toString('utf8')).slice(-20000); ctx.ipc.send('claude-fix-out', { kind, profile: pid, text: fixOut(raw) }) }
    p.stdout.on('data', onOut)
    p.stderr.on('data', onOut)
    const end = (error) => { if (fixProc !== rec) return; fixProc = null; ctx.ipc.send('claude-fix-done', { kind, profile: pid, error, cancelled: !!rec.cancelled }); delete planNames[pid]; sendClaudeStatus(pid); pushCfgProfiles(true) }
    p.on('close', (code) => end(code && !rec.cancelled ? (kind === 'install' ? 'The installer' : 'Sign in') + ' stopped (exit ' + code + ')' : null))
    p.on('error', (e) => end(e.message))
    ctx.ipc.send('claude-fix-out', { kind, profile: pid, text: '' })
  })
  ctx.ipc.on('claude-fix-input', ({ data }) => { if (fixProc && fixProc.pty && typeof data === 'string') fixProc.p.stdin.write(frame('d', Buffer.from(data, 'utf8'))) })
  ctx.ipc.on('claude-fix-cancel', () => {
    if (!fixProc) return
    fixProc.cancelled = true
    const p = fixProc.p
    if (fixProc.pty) { try { p.stdin.end() } catch (e) {} ; ctx.setTimeout(() => { try { p.kill() } catch (e) {} }, 800) } else killHard(p)
  })
  ctx.ipc.on('token-clear', async () => { claudeToken = ''; await ctx.storage.delete('claudeToken'); tokenState() })
  ctx.ipc.on('ssh-browse', async ({ dest, dir }) => {
    const d = destOk(dest)
    if (!d) return ctx.ipc.send('ssh-browse', { dest, error: 'Invalid host. Use an ssh config alias or user@host[:port]' })
    const res = await sshExec(d, 'cd ' + rq(dir || '~') + ' 2>/dev/null || { echo NODIR; exit 0; }; pwd; echo "$HOME"; ls -1ApL 2>/dev/null | grep "/$"; exit 0', { timeout: 20000 }) // grep exits 1 when there are no subfolders: an empty folder is still a valid pick
    if (res.code !== 0) return ctx.ipc.send('ssh-browse', { dest: d, error: sshFail(res, d) })
    const lines = res.out.toString('utf8').split('\n').filter(Boolean)
    remember(d).catch(() => {})
    if (lines[0] === 'NODIR') return ctx.ipc.send('ssh-browse', { dest: d, dir, error: 'Folder not found on ' + d + ': ' + dir })
    ctx.ipc.send('ssh-browse', { dest: d, dir: lines[0], home: lines[1], dirs: lines.slice(2).map((x) => x.replace(/\/$/, '')).filter((x) => x !== '.git').slice(0, 2000) })
  })
  // Like Claude Desktop, a host without Claude Code gets it installed: the official installer, run on the host over SSH
  const installing = {} // dest -> the running install
  const installClaude = (dest) => installing[dest] || (installing[dest] = new Promise((resolve) => {
    const script = 'command -v curl >/dev/null || { echo "curl is not installed on this host"; exit 9; }; curl -fsSL https://claude.ai/install.sh | bash 2>&1; ' +
      RCLAUDE + 'echo AD_VERSION; [ -n "$C" ] && "$C" --version 2>/dev/null | head -n 1'
    let raw = '', over = false, p
    const clean = () => raw.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '\n').split('AD_VERSION')[0].replace(/\n{2,}/g, '\n').trim()
    const end = (version, error) => {
      if (over) return
      over = true; clearTimeout(t)
      ctx.ipc.send('ssh-install-done', { dest, version, error })
      resolve({ version, error })
    }
    const t = setTimeout(() => { if (p) killHard(p); end('', 'The installation on ' + dest + ' took more than 6 minutes') }, 6 * 60000)
    try { p = own(sshSpawn(dest, script)) } catch (e) { return end('', e.message) }
    const onOut = (c) => { raw = (raw + c.toString('utf8')).slice(-6000); ctx.ipc.send('ssh-install-out', { dest, text: clean().slice(-2000) }) }
    p.stdout.on('data', onOut); p.stderr.on('data', onOut)
    p.stdin.on('error', () => {}); p.stdin.end()
    p.on('error', (e) => end('', e.message))
    p.on('close', () => {
      const version = (/AD_VERSION\s+(\d+\.\d+\.\d+)/.exec(raw) || [])[1] || ''
      end(version, version ? '' : 'Claude Code could not be installed on ' + dest + (clean() ? ': ' + clean().split('\n').pop() : ''))
    })
    ctx.ipc.send('ssh-install-out', { dest, text: '' })
  }).finally(() => { delete installing[dest] }))
  ctx.ipc.on('ssh-install', ({ dest }) => { const d = destOk(dest); if (d) installClaude(d) })

  ctx.ipc.on('ssh-add', async ({ dest, dir }) => {
    const d = destOk(dest)
    if (!d) return ctx.ipc.send('ssh-added', { error: 'Invalid host. Use an ssh config alias or user@host[:port]' })
    const res = await sshExec(d, 'cd ' + rq(dir || '~') + ' 2>/dev/null || { echo NODIR; exit 0; }; pwd; ' + RCLAUDE + '{ [ -n "$C" ] && "$C" --version 2>/dev/null | head -n 1; } || echo NOCLAUDE', { timeout: 30000 })
    if (res.code !== 0) return ctx.ipc.send('ssh-added', { error: sshFail(res, d) })
    const lines = res.out.toString('utf8').split('\n').map((x) => x.trim()).filter(Boolean)
    if (lines[0] === 'NODIR') return ctx.ipc.send('ssh-added', { error: 'Folder not found on ' + d + ': ' + dir })
    if (!lines[1] || lines[1] === 'NOCLAUDE') {
      const got = await installClaude(d)
      if (got.error) return ctx.ipc.send('ssh-added', { error: got.error })
      lines[1] = got.version
    }
    const dir_ = 'ssh://' + d + lines[0]
    const store = await getPeople()
    const { cwd, again } = newAgent(store, dir_, { ssh: 1 })
    await ctx.storage.set('people', JSON.stringify(store))
    delete remoteInfo[cwd]
    ctx.ipc.send('ssh-added', { cwd, again, version: lines[1] })
    remember(d).catch(() => {})
    pushPeople()
  })
  ctx.ipc.on('add-folder', async () => {
    const r = await ctx.dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths[0]) return
    const store = await getPeople()
    const added = newAgent(store, r.filePaths[0])
    await ctx.storage.set('people', JSON.stringify(store))
    ctx.ipc.send('agent-added', added)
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
  // Thumbnails for the chat's media strip: 240 px PNGs made with sips (pictures) and Quick Look (a video's frame), cached under THUMBS
  // by path + mtime. At most two at a time: a chat that opens with forty screenshots must not start forty processes.
  const thumbQ = []
  const thumbDoing = {} // output file -> its job's promise
  let thumbBusy = 0
  const thumbPump = () => { while (thumbBusy < 2 && thumbQ.length) { thumbBusy++; const j = thumbQ.shift(); j().finally(() => { thumbBusy--; thumbPump() }) } }
  const thumbJob = (fn) => new Promise((res) => { thumbQ.push(() => Promise.resolve().then(fn).then(res, () => res(false))); thumbPump() })
  const execQuiet = (bin, args, ms) => new Promise((res) => {
    let p
    try { p = ctx.childProcess.spawn(bin, args, { stdio: 'ignore' }) } catch (e) { return res(1) }
    const t = ctx.setTimeout(() => { try { p.kill('SIGKILL') } catch (e) {} }, ms)
    p.on('error', () => { clearTimeout(t); res(1) })
    p.on('close', (c) => { clearTimeout(t); res(c) })
  })
  ctx.ipc.on('media-thumb', async ({ path: p, wait }) => {
    const send = (o) => ctx.ipc.send('media-thumb', { path: p, ...o })
    if (!p || typeof p !== 'string' || !mediaType(p)) return
    if (remoteOf(p)) return send({ error: 'remote' })
    try {
      // a file that does not exist yet (a Read sent alongside the command that makes the picture) or is still being written: wait for
      // it, up to 3 minutes, and for its size to settle, instead of answering "no file" for good
      let s = null
      // (only for a recent tool: in an old chat a missing file was deleted, and the UI hides it at once)
      for (let k = 0; k < (wait ? 180 : 1) && !s; k++) { try { s = fs.statSync(p) } catch (e) { if (e.code !== 'ENOENT') throw e; if (wait) await sleep(1000) } }
      if (!s) return send({ error: 'gone' })
      for (let k = 0; k < 10 && Date.now() - s.mtimeMs < 1500; k++) { await sleep(1500); s = fs.statSync(p) }
      if (/\.svg$/i.test(p)) return s.size <= 1048576 ? send({ url: 'data:image/svg+xml;base64,' + fs.readFileSync(p).toString('base64') }) : send({ error: 'too large' })
      const out = path.join(THUMBS, hashOf(p + ':' + s.mtimeMs + ':' + s.size) + '.png')
      if (!fs.existsSync(out)) {
        fs.mkdirSync(THUMBS, { recursive: true })
        // one job per thumbnail: the same file asked twice at once (Created and Read rows of one picture) must not run two sips on one
        // output, and each job writes a temp file that is renamed when complete, so a half-written PNG is never served
        if (!thumbDoing[out]) thumbDoing[out] = thumbJob(async () => {
          const tmp = out + '.' + ctx.crypto.randomBytes(4).toString('hex') + '.png'
          try {
            let src = p
            if (mediaType(p) === 'video') {
              const dir = fs.mkdtempSync(path.join(THUMBS, 'ql-'))
              try {
                await execQuiet('/usr/bin/qlmanage', ['-t', '-s', '480', '-o', dir, p], 20000)
                const f = fs.readdirSync(dir).find((x) => x.endsWith('.png'))
                if (!f) return false
                const code = await execQuiet('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '240', path.join(dir, f), '--out', tmp], 15000)
                if (code !== 0) return false
              } finally { fs.rmSync(dir, { recursive: true, force: true }) }
            } else if ((await execQuiet('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '240', src, '--out', tmp], 15000)) !== 0) {
              await sleep(2000) // caught while it was still being written: once more
              if ((await execQuiet('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '240', src, '--out', tmp], 15000)) !== 0) return false
            }
            fs.renameSync(tmp, out)
            return true
          } finally { try { fs.rmSync(tmp, { force: true }) } catch (e) {} }
        }).finally(() => { delete thumbDoing[out] })
        const ok = await thumbDoing[out]
        if (!ok || !fs.existsSync(out)) { ctx.log('no thumbnail for ' + p); return send({ error: 'no thumbnail' }) }
      }
      send({ url: 'data:image/png;base64,' + fs.readFileSync(out).toString('base64') })
    } catch (e) { ctx.log('thumbnail failed for ' + p + ': ' + (e && e.message || e)); send({ error: e && e.code === 'ENOENT' ? 'gone' : 'no thumbnail' }) }
  })
  // thumbnails and saved screenshots older than 30 days go (a chat that old shows a placeholder, the file itself is untouched)
  ctx.setTimeout(() => { try { for (const f of fs.readdirSync(THUMBS)) { const fp = path.join(THUMBS, f); try { if (Date.now() - fs.statSync(fp).mtimeMs > 30 * 86400000) fs.rmSync(fp, { recursive: true, force: true }) } catch (e) {} } } catch (e) {} }, 60000)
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
    if (model) agentLast[cwd] = { model, effort }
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
    if (!r && !fs.existsSync(dirOf(cwd))) return fail('The folder of this agent no longer exists')
    const store = await getPeople()
    let b = store[cwd]
    let create = false
    if (!b || !b.sessionId) {
      create = true
      b = { sessionId: ctx.crypto.randomUUID(), name: (name || '').trim() || 'Chat · ' + folderName(cwd, store[cwd]) }
      store[cwd] = { ...(store[cwd] || {}), ...b }
      await ctx.storage.set('people', JSON.stringify(store))
      pushPeople()
    }
    if (running.has(b.sessionId) && !live[b.sessionId]) { queued[b.sessionId] = { cwd, text, name, mode, model, effort }; return ctx.ipc.send('notice', 'This session is still running from before a reload. Your message will be sent as soon as it finishes.') }
    // the id is stored but Claude Code never wrote its file (failed first run…): --resume would fail with
    // "No conversation found", so start it again under the same id instead
    if (!create && !(r ? /F/.test(rstate) : fs.existsSync(path.join(proj, enc(cwd), b.sessionId + '.jsonl')))) create = true
    await run({ id: b.sessionId, cwd, text, create: create && !live[b.sessionId], name: b.name, mode, model, effort, extra: [...(await teamArgs(cwd)), ...offArgs(store[cwd]), ...windowArgs(store[cwd]), ...(await browsers.mcpArgs(cwd, store))] })
  }
  ctx.ipc.on('chat-send', (d) => chatSend(d, false))
  // Remote Control (control the session from the Claude app on a phone, or claude.ai/code): a control request on the session's live process, like Claude Desktop's toggle
  // rcSet turns it on or off and answers { on, url, error }; quiet: send the UI only a success (the start-up restore retries on its own)
  const rcSet = async (cwd, { enabled, mode, model, effort }, quiet) => {
    const done = (o) => { if (!quiet || o.on) ctx.ipc.send('remote-control', { cwd, ...o }); return o }
    try {
      const store = await getPeople()
      const b = store[cwd]
      if (!b || !b.sessionId) return done({ on: false, error: 'Send the first message first: Remote Control needs a started session.' })
      const id = b.sessionId
      let L = live[id]
      if (L && L.closed) { await waitExit(id, L); L = null }
      if (!enabled) {
        if (L && L.rc) { await new Promise((res) => ctl(L, { subtype: 'remote_control', enabled: false }, () => res(), 15000)); L.rc = null; armIdle(id, L) }
        return done({ on: false })
      }
      if (L && L.rc) return done({ on: true, url: L.rc.url })
      let started = false
      if (!L) {
        if (running.has(id)) return done({ on: false, busy: true, error: 'This session is still running from before a reload. Try again when it has finished.' })
        const r = remoteOf(cwd)
        if (!r && !fs.existsSync(path.join(proj, enc(cwd), id + '.jsonl'))) return done({ on: false, error: 'Send the first message first: Remote Control needs a started session.' })
        const extra = [...(await teamArgs(cwd)), ...offArgs(store[cwd]), ...windowArgs(store[cwd]), ...(await browsers.mcpArgs(cwd, store))]
        L = startLive({ id, cwd, create: false, mode, model, effort, extra }, JSON.stringify([effort || '', extra]))
        started = true
      }
      const P = L
      return await new Promise((res) => ctl(P, { subtype: 'remote_control', enabled: true, name: b.name }, (resp, err) => {
        if (err || !resp || !resp.session_url) {
          if (started) closeLive(id)
          return res(done({ on: false, error: String(err || 'Remote Control did not start (it needs a full Claude login; SSH agents signed in with a setup-token cannot use it).').slice(0, 300) }))
        }
        if (P.closed) return res(done({ on: false }))
        P.rc = { url: resp.session_url }
        clearTimeout(P.idle)
        res(done({ on: true, url: resp.session_url }))
      }, 40000))
    } catch (e) { return done({ on: false, error: 'Remote Control failed: ' + (e && e.message || e) }) }
  }
  // Remote Control that is on outlives a restart of Agent Desk (an update, a reload): the sessions that have it are kept in
  // storage and turned on again at start. Only the user's own Off forgets one, or a session that is no longer the agent's (/clear, removed agent).
  let rcWanted = {} // cwd -> { sessionId, mode, model, effort }
  const rcLoaded = Promise.resolve(ctx.storage.get('rcWanted')).then((v) => { try { const o = JSON.parse(v || '{}'); if (o && typeof o === 'object' && !Array.isArray(o)) rcWanted = o } catch (e) {} }).catch(() => {})
  const rcRemember = async (cwd, o) => {
    await rcLoaded
    if (o) rcWanted[cwd] = o; else if (rcWanted[cwd]) delete rcWanted[cwd]; else return
    ctx.storage.set('rcWanted', JSON.stringify(rcWanted)).catch(() => {})
  }
  ctx.ipc.on('remote-control', async (d) => {
    const { cwd, enabled, mode, model, effort } = d || {}
    if (!cwd) return
    const r = await rcSet(cwd, { enabled, mode, model, effort })
    if (!enabled) rcRemember(cwd, null)
    else if (r.on) { const b = (await getPeople())[cwd]; if (b && b.sessionId) rcRemember(cwd, { sessionId: b.sessionId, mode: mode || '', model: model || '', effort: effort || '' }) }
  })
  // at start: turn it on again for every remembered session. A session still busy from before the restart, or no network yet,
  // is tried again every 30 s for 10 minutes; after that the toggle shows the error and stays off (the session is still remembered)
  const RC_RETRY_MS = 30 * 1000, RC_TRIES = 20
  const rcRestore = async (n) => {
    await rcLoaded
    const store = await getPeople()
    let again = false
    for (const [cwd, w] of Object.entries(rcWanted)) {
      const b = store[cwd]
      if (!b || !w || b.sessionId !== w.sessionId) { rcRemember(cwd, null); continue }
      const L = live[b.sessionId]
      if (L && L.rc) continue
      const last = n >= RC_TRIES
      const r = await rcSet(cwd, { enabled: true, mode: w.mode || 'bypassPermissions', model: w.model || undefined, effort: w.effort || undefined }, !last)
      if (r.on) ctx.log('Remote Control turned on again after the restart', cwd)
      else if (!last) again = true
      else ctx.log('Remote Control could not be turned on again', cwd, r.error || '')
    }
    if (again) setTimeout(() => rcRestore(n + 1), RC_RETRY_MS)
  }
  setTimeout(() => rcRestore(1), 5000)
  const flushQueue = (id) => { const q = queued[id]; if (q) { delete queued[id]; chatSend(q, true).then(() => ctx.ipc.send('running-list', busyList())) } }
  // /clear: `claude -p` cannot clear a conversation, so the app starts a fresh session for this agent
  // (the old session file stays on disk, like Claude Code's own /clear). Like Claude Desktop it always clears at once: a reply in
  // progress and the session's background tasks are stopped with the old process.
  const clearChat = async (cwd) => {
    const store = await getPeople()
    if (!store[cwd]) return
    const b = store[cwd]
    const id = b.sessionId, L = id && live[id]
    if (id && (busy.has(id) || (L && L.tasks.length))) { stopped.add(id); hardStop(id, cwd) }
    if (L) closeLive(id)
    store[cwd] = { ...b, sessionId: null, name: null }
    delete store[cwd].compactWindow // it was for that session: the new one follows Settings
    await ctx.storage.set('people', JSON.stringify(store))
    pushPeople()
    ctx.ipc.send('chat-cleared', { cwd })
    sendContext(cwd, { reset: true }) // a fresh session: drop the old session's numbers
  }
  ctx.ipc.on('chat-clear', ({ cwd }) => clearChat(cwd))
  // ── Cron for scheduled tasks. A task has one or more cron lines (local time); it runs at every minute any of them matches.
  // 5 fields: minute hour day-of-month month day-of-week. Lists, ranges, steps, names (mon, jan) and @daily / @hourly… are read.
  // Like Vixie cron, when day-of-month and day-of-week are both restricted, a day matches either of them.
  const CRON = (() => {
    const DOW = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }
    const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
    const ALIAS = { '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *' }
    const field = (src, lo, hi, names, what) => {
      const set = new Set()
      for (const part of String(src).toLowerCase().split(',')) {
        const m = /^([^/]+)(?:\/(\d+))?$/.exec(part)
        if (!m) throw new Error('Cannot read "' + part + '" in the ' + what + ' field')
        const step = m[2] === undefined ? 1 : Number(m[2])
        if (step < 1) throw new Error('A step must be 1 or more (' + what + ')')
        const val = (t) => {
          if (names && names[t] !== undefined) return names[t]
          if (!/^\d+$/.test(t)) throw new Error('Cannot read "' + t + '" in the ' + what + ' field')
          const n = Number(t)
          if (n < lo || n > hi) throw new Error('The ' + what + ' must be ' + lo + '–' + hi + ', not ' + n)
          return n
        }
        let a, b
        if (m[1] === '*') { a = lo; b = hi }
        else if (m[1].includes('-')) { const [x, y] = m[1].split('-'); a = val(x); b = val(y); if (a > b) throw new Error('The range ' + m[1] + ' goes backwards (' + what + ')') }
        else { a = val(m[1]); b = m[2] === undefined ? a : hi }
        for (let v = a; v <= b; v += step) set.add(v)
      }
      return set
    }
    const parse = (expr) => {
      const raw = String(expr || '').trim()
      const f = (ALIAS[raw.toLowerCase()] || raw).split(/\s+/)
      if (f.length !== 5 || !f[0]) throw new Error('A cron line has 5 fields: minute hour day-of-month month day-of-week')
      const dow = field(f[4], 0, 7, DOW, 'day of week')
      if (dow.has(7)) { dow.delete(7); dow.add(0) }
      return { min: field(f[0], 0, 59, null, 'minute'), hour: field(f[1], 0, 23, null, 'hour'), dom: field(f[2], 1, 31, null, 'day of month'), mon: field(f[3], 1, 12, MON, 'month'), dow, domAny: f[2].startsWith('*'), dowAny: f[4].startsWith('*') }
    }
    // the problem with one line in words, or ''
    const check = (expr) => { try { parse(expr); return '' } catch (e) { return e.message } }
    const lines = (crons) => (Array.isArray(crons) ? crons : []).map((c) => String(c || '').trim()).filter(Boolean)
    const compile = (crons) => lines(crons).filter((c) => !check(c)).map(parse)
    const dayOk = (s, d) => {
      const a = s.dom.has(d.getDate()), b = s.dow.has(d.getDay())
      return s.domAny || s.dowAny ? a && b : a || b // a field starting with * (even */2) means AND, like Vixie cron
    }
    // the first whole minute after `after` (ms) that a line matches, or null if none within ~13 months
    const nextOf = (specs, after) => {
      if (!specs.length) return null
      const d = new Date(after)
      d.setSeconds(0, 0)
      d.setMinutes(d.getMinutes() + 1)
      const end = after + 400 * 86400000
      while (d.getTime() <= end) {
        const mo = specs.filter((s) => s.mon.has(d.getMonth() + 1))
        if (!mo.length) { d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); continue }
        const dy = mo.filter((s) => dayOk(s, d))
        if (!dy.length) { d.setDate(d.getDate() + 1); d.setHours(0, 0, 0, 0); continue }
        const hr = dy.filter((s) => s.hour.has(d.getHours()))
        if (!hr.length) { d.setHours(d.getHours() + 1, 0, 0, 0); continue }
        if (hr.some((s) => s.min.has(d.getMinutes()))) return d.getTime()
        d.setMinutes(d.getMinutes() + 1)
      }
      return null
    }
    const next = (crons, after) => nextOf(compile(crons), after)
    const nextN = (crons, after, n) => {
      const specs = compile(crons), out = []
      let t = after
      while (out.length < n) { const x = nextOf(specs, t); if (x === null) break; out.push(x); t = x }
      return out
    }
    // a cron line in words: "Weekdays at 08:00 and 17:00", "Every day, every 30 min from 09:00 to 17:30"; '' when it is too unusual to say
    const DN = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'], MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const p2 = (n) => String(n).padStart(2, '0')
    const and = (a) => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]
    const describe = (expr) => {
      let s
      try { s = parse(expr) } catch (e) { return '' }
      const dows = [...s.dow].sort((a, b) => a - b), doms = [...s.dom].sort((a, b) => a - b), mons = [...s.mon].sort((a, b) => a - b)
      const hs = [...s.hour].sort((a, b) => a - b), ms = [...s.min].sort((a, b) => a - b)
      const dowT = dows.join() === '1,2,3,4,5' ? 'weekdays' : dows.join() === '0,6' ? 'weekends' : and([...dows.filter((x) => x), ...dows.filter((x) => !x)].map((x) => DN[x]))
      const domT = 'day ' + and(doms.map(String)) + ' of the month'
      const dowR = dows.length < 7, domR = doms.length < 31
      if (domR && doms.length > 6) return ''
      let days = !dowR && !domR ? 'every day' : !domR ? dowT : !dowR ? 'on ' + domT : 'on ' + domT + (s.domAny || s.dowAny ? ' if it is ' : ' and on ') + dowT
      let times
      if (hs.length * ms.length <= 6) times = 'at ' + and(hs.flatMap((h) => ms.map((m) => p2(h) + ':' + p2(m))))
      else {
        const range = hs.length === 24 ? '' : hs.every((h, i) => !i || h === hs[i - 1] + 1) ? ' from ' + p2(hs[0]) + ':' + p2(ms[0]) + ' to ' + p2(hs[hs.length - 1]) + ':' + p2(ms[ms.length - 1]) : ' in hours ' + and(hs.map(String))
        const d = ms.length > 1 ? ms[1] - ms[0] : 60
        const even = ms.every((m, i) => !i || m - ms[i - 1] === d) && 60 - ms[ms.length - 1] + ms[0] === d
        if (ms.length === 60) times = 'every minute' + range
        else if (even) times = (d === 60 ? 'every hour' : 'every ' + d + ' min') + range
        else return ''
      }
      const mon = mons.length < 12 ? ', in ' + and(mons.map((m) => MN[m - 1])) : ''
      const out = (days === 'every day' && !times.startsWith('at') ? times : days + (times.startsWith('at') ? ' ' : ', ') + times) + mon
      return out.charAt(0).toUpperCase() + out.slice(1)
    }
    const describeAll = (crons) => lines(crons).map((c) => describe(c) || c).join('; ')
    return { parse, check, lines, next, nextN, describe, describeAll }
  })()

  // ── Scheduled tasks: a prompt sent to an agent at the times its cron lines give, as if you typed it (same session, same chat).
  // The timer lives here, so a task runs only while Agent Desk is open. nextRun is saved BEFORE a run starts: any write to the app
  // restarts this backend, and a restart must never run a task twice. Up to ON_TIME_MS late still counts as on time (the Mac waking at
  // 08:06 runs the 08:00 task). Later than that, the task's "if missed" choice decides: 'run' catches up once (only the latest missed
  // time, never once per missed time, not when the next run is under SOON_MS away, not past CATCH_UP_MS), 'ask' leaves it for Run now,
  // 'skip' drops it. A missed time is never silent: the UI gets schedule-missed and notifies. A task whose agent is replying waits for the turn to end.
  const TICK_MS = 20000, ON_TIME_MS = 15 * 60000, CATCH_UP_MS = 12 * 3600000, SOON_MS = 3600000, WAIT_MAX_MS = 2 * 3600000, KEEP_RUNS = 30
  const MISSED = ['run', 'ask', 'skip']
  const missedOf = (t) => (MISSED.includes(t.missed) ? t.missed : t.catchUp === false ? 'ask' : 'run')
  const hhmm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') }
  let schedTasks = null
  const schedLoaded = Promise.resolve(ctx.storage.get('schedules')).then((v) => {
    let l = []
    try { l = JSON.parse(v || '[]') } catch (e) {}
    schedTasks = Array.isArray(l) ? l.filter((t) => t && t.id && t.cwd) : []
    for (const t of schedTasks) delete t.fresh // runs always continue the agent's current conversation (the per-task "new conversation" mode is gone)
    for (const t of schedTasks) { t.missed = missedOf(t); delete t.catchUp } // 1.23.4 and before: a catch-up switch (off became "ask")
    // a run that was going when the backend stopped: its turn may have finished, but nothing saw it end
    for (const t of schedTasks) for (const r of t.runs || []) if (r.status === 'running') Object.assign(r, { status: 'error', error: 'Agent Desk restarted during this run', end: r.end || Date.now() })
  }).catch(() => { schedTasks = [] })
  const schedSave = () => ctx.storage.set('schedules', JSON.stringify(schedTasks || [])).catch(() => {})
  const schedPush = () => ctx.ipc.send('schedules', { list: (schedTasks || []).map((t) => ({ ...t, when: CRON.describeAll(t.crons) })), now: Date.now() })
  const schedPlan = (t, from) => { t.nextRun = t.enabled ? CRON.next(t.crons, from || Date.now()) : null }
  const schedRun = (t, run) => { t.runs = [run, ...(t.runs || [])].slice(0, KEEP_RUNS); return run }
  const schedFire = (t, due, how) => {
    const run = schedRun(t, { id: ctx.crypto.randomUUID(), at: Date.now(), due, how, status: 'waiting' })
    t.lastRun = run.at
    return schedStart(t, run)
  }
  // send the prompt now if the agent is free, else leave the run waiting (the next tick tries again)
  const schedStarting = new Set() // run ids being started: a tick and Run now must not send the same run twice
  const schedStart = async (t, run) => {
    if (run.status !== 'waiting' || schedStarting.has(run.id)) return
    schedStarting.add(run.id)
    try { await schedStart1(t, run) } finally { schedStarting.delete(run.id) }
  }
  const schedStart1 = async (t, run) => {
    const store = await getPeople()
    const a = store[t.cwd]
    const finish = (status, error) => { Object.assign(run, { status, error: error || '', end: Date.now() }); schedSave(); schedPush() }
    if (!a) return finish('error', 'The agent was removed')
    const sid = a.sessionId, L = sid && live[sid]
    if (sid && (busy.has(sid) || (running.has(sid) && !L))) {
      if (Date.now() - run.at > WAIT_MAX_MS) return finish('skipped', 'The agent was busy for 2 hours')
      if (!run.busy) { run.busy = true; schedSave(); schedPush() }
      return
    }
    run.status = 'running'
    schedSave(); schedPush()
    ctx.ipc.send('schedule-start', { cwd: t.cwd, name: t.name })
    let failed = false
    const fail = (msg) => { failed = true; ctx.ipc.send('send-done', { cwd: t.cwd, error: msg }); finish('error', msg); ctx.ipc.send('schedule-done', { cwd: t.cwd, name: t.name, error: msg }) }
    try {
      await chatSend1({ cwd: t.cwd, text: t.prompt, name: 'Scheduled · ' + t.name, mode: 'bypassPermissions', model: t.model || (agentLast[t.cwd] || {}).model, effort: t.effort || (agentLast[t.cwd] || {}).effort }, false, fail)
    } catch (e) { fail('Could not send to Claude: ' + (e && e.message || e)) }
    if (failed) return
    const after = (await getPeople())[t.cwd]
    run.sessionId = after && after.sessionId
    schedSave(); schedPush()
  }
  // a busy agent missed a team change: close it a moment after its turn ends (askContext runs first), like teamsChanged does for idle ones
  turnEndHooks.push((id) => { ctx.setTimeout(async () => { try { if (await teamStale(id, live[id])) closeLive(id) } catch (e) {} }, 5000) })
  // the turn a scheduled run started has ended
  turnEndHooks.push((id, cwd, error) => {
    for (const t of schedTasks || []) {
      const run = (t.runs || []).find((r) => r.status === 'running' && t.cwd === cwd && (!r.sessionId || r.sessionId === id))
      if (!run) continue
      Object.assign(run, { status: error ? 'error' : 'done', error: error || '', end: Date.now(), sessionId: run.sessionId || id })
      schedSave(); schedPush()
      ctx.ipc.send('schedule-done', { cwd: t.cwd, name: t.name, error: error || '' })
    }
  })
  const schedTick = async () => {
    await schedLoaded
    const now = Date.now()
    let changed = false
    for (const t of schedTasks) {
      if (!t.enabled) continue
      if (!t.nextRun) { schedPlan(t, now); changed = true; continue }
      if (now < t.nextRun) continue
      const late = now - t.nextRun, due = t.nextRun
      schedPlan(t, now) // saved below, before the run starts
      changed = true
      if (late <= ON_TIME_MS) { schedFire(t, due, 'on time'); continue }
      const mode = missedOf(t)
      const miss = (did, error) => { schedRun(t, { id: ctx.crypto.randomUUID(), at: now, due, status: 'missed', did, error }); ctx.ipc.send('schedule-missed', { cwd: t.cwd, name: t.name, due, did, error }) }
      if (late > CATCH_UP_MS) miss('late', 'Agent Desk was closed or the Mac was asleep for more than 12 hours')
      else if (mode === 'ask') miss('ask', 'Agent Desk was closed or the Mac was asleep at ' + hhmm(due) + '. Run now to do it')
      else if (mode === 'skip') miss('skip', 'Agent Desk was closed or the Mac was asleep at ' + hhmm(due) + ', and this task skips missed times')
      else if (t.nextRun && t.nextRun - now < SOON_MS) miss('soon', 'Not caught up: the next run, at ' + hhmm(t.nextRun) + ', is less than an hour away')
      else { schedFire(t, due, 'caught up'); ctx.ipc.send('schedule-missed', { cwd: t.cwd, name: t.name, due, did: 'ran' }) }
    }
    if (changed) { await schedSave(); schedPush() }
    for (const t of schedTasks) for (const r of t.runs || []) if (r.status === 'waiting') schedStart(t, r).catch(() => {})
  }
  schedLoaded.then(() => Promise.all([hostsLoaded, windowLoaded])).then(() => { schedTick(); ctx.setInterval(() => { schedTick().catch((e) => ctx.log('schedule tick failed', e && e.message)) }, TICK_MS) })

  // no name given: the prompt's first line, cut at a word
  const autoName = (prompt) => { const l = String(prompt || '').trim().split('\n')[0].replace(/\s+/g, ' '); return l.length <= 48 ? l || 'Scheduled task' : l.slice(0, 48).replace(/\s+\S*$/, '') + '…' }
  const schedClean = (o, old) => {
    const crons = CRON.lines(o.crons)
    if (!crons.length) return { error: 'Add at least one cron line' }
    for (const c of crons) { const e = CRON.check(c); if (e) return { error: c + ': ' + e } }
    if (!String(o.prompt || '').trim()) return { error: 'Write what the agent should do' }
    if (!o.cwd) return { error: 'Pick an agent' }
    return { task: {
      ...(old || { id: ctx.crypto.randomUUID(), createdAt: Date.now(), runs: [] }),
      cwd: String(o.cwd), name: String(o.name || '').trim().slice(0, 80) || autoName(o.prompt), prompt: String(o.prompt).slice(0, 20000), crons,
      enabled: o.enabled !== false, missed: MISSED.includes(o.missed) ? o.missed : old ? missedOf(old) : 'run',
      model: typeof o.model === 'string' ? o.model : (old && old.model), effort: typeof o.effort === 'string' ? o.effort : (old && old.effort),
    } }
  }
  ctx.ipc.on('schedules-load', async () => { await schedLoaded; schedPush() })
  ctx.ipc.on('schedule-save', async (o) => {
    await schedLoaded
    const store = await getPeople()
    if (!o || !store[o.cwd]) return ctx.ipc.send('schedule-saved', { rid: o && o.rid, error: 'That agent is no longer in the list' })
    const i = o.id ? schedTasks.findIndex((t) => t.id === o.id) : -1
    const { task, error } = schedClean(o, i >= 0 ? schedTasks[i] : null)
    if (error) return ctx.ipc.send('schedule-saved', { rid: o.rid, error })
    schedPlan(task)
    if (i >= 0) schedTasks[i] = task; else schedTasks.push(task)
    await schedSave(); schedPush()
    ctx.ipc.send('schedule-saved', { rid: o.rid, id: task.id })
  })
  ctx.ipc.on('schedule-toggle', async ({ id, enabled }) => {
    await schedLoaded
    const t = schedTasks.find((x) => x.id === id)
    if (!t) return
    t.enabled = !!enabled
    schedPlan(t)
    if (!t.enabled) for (const r of t.runs || []) if (r.status === 'waiting') Object.assign(r, { status: 'skipped', error: 'The task was turned off', end: Date.now() })
    await schedSave(); schedPush()
  })
  ctx.ipc.on('schedule-delete', async ({ id }) => { await schedLoaded; schedTasks = schedTasks.filter((t) => t.id !== id); await schedSave(); schedPush() })
  ctx.ipc.on('schedule-run-now', async ({ id }) => {
    await schedLoaded
    const t = schedTasks.find((x) => x.id === id)
    if (!t) return
    if ((t.runs || []).some((r) => r.status === 'waiting' || r.status === 'running')) return ctx.ipc.send('notice', '"' + t.name + '" is already running or waiting for its agent')
    schedFire(t, Date.now(), 'by hand')
    await schedSave(); schedPush()
  })
  ctx.ipc.on('schedule-preview', ({ rid, crons }) => {
    const ls = CRON.lines(crons)
    ctx.ipc.send('schedule-preview', { rid, errors: ls.map((c) => CRON.check(c)), texts: ls.map((c) => CRON.describe(c)), next: CRON.nextN(ls, Date.now(), 6) })
  })
  // "8am and 5pm on weekdays" → cron lines, written by Claude (Haiku, one turn, no session kept)
  ctx.ipc.on('schedule-write-cron', ({ rid, text }) => {
    const reply = (o) => ctx.ipc.send('schedule-write-cron', { rid, ...o })
    const want = String(text || '').trim().slice(0, 500)
    if (!want) return reply({ error: 'Describe when it should run' })
    const prompt = 'Turn this schedule into cron lines with 5 fields: minute hour day-of-month month day-of-week (local time, day of week 0 = Sunday). ' +
      'Use one line when one line can say it; use more lines only when it cannot (for example 08:30 and 17:00). ' +
      'Reply with only the cron lines, one per line, no other text, no code fences.\n\nSchedule: ' + want
    let out = '', done = false
    const p = own(ctx.childProcess.spawn(claudeBin(), ['-p', prompt, '--model', 'haiku', '--output-format', 'json', '--no-session-persistence', '--max-turns', '1'], { cwd: ctx.homePath, env: claudeEnv(cfgEnvById(cfgActiveId())), stdio: ['ignore', 'pipe', 'pipe'] }))
    const end = (o) => { if (done) return; done = true; killHard(p); reply(o) }
    p.stdout.on('data', (d) => { out += d })
    p.on('error', (e) => end({ error: e.code === 'ENOENT' ? NOT_INSTALLED : e.message }))
    p.on('close', () => {
      let res = ''
      try { const j = JSON.parse(out); res = typeof j.result === 'string' ? j.result : ''; if (j.is_error) return end({ error: loginErr(null, res) || res || 'Claude could not answer' }) } catch (e) { return end({ error: 'Claude could not answer' }) }
      const crons = res.split('\n').map((l) => l.replace(/`/g, '').trim()).filter((l) => l && !CRON.check(l))
      end(crons.length ? { crons } : { error: 'Claude did not write a cron line for that. Try other words.' })
    })
    ctx.setTimeout(() => end({ error: 'Claude took too long to answer' }), 60000)
  })

  // ── Scheduled tasks as MCP tools: every agent gets the server "agent-desk-schedules" (served by the browser MCP's HTTP server,
  // path /sched/<agent key>), so you can say "check the CI every weekday at 9" in its chat and it makes the task itself.
  // An agent sees and changes only its own tasks; a request's agent comes from its URL and is checked against its token's host.
  const SCHED_MAX_PER_AGENT = 50, SCHED_MIN_GAP_MS = 5 * 60000
  const agentKeyOf = (cwd) => ctx.crypto.createHash('sha256').update(String(cwd)).digest('hex').slice(0, 16)
  const localTime = (t) => { const d = new Date(t), p = (n) => String(n).padStart(2, '0'); return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] + ' ' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) }
  const tzName = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local' } catch (e) { return 'local' } }
  const CRONS_DOC = 'Cron lines, 5 fields each: minute hour day-of-month month day-of-week, in the Mac\'s local time (day of week 0 or 7 = Sunday, 1-5 = Monday to Friday; names like mon, jan and @daily work). ' +
    'A task runs at every time any of its lines gives. Examples: ["0 8,17 * * *"] = 08:00 and 17:00 every day; ["30 8 * * 1-5", "0 17 * * 1-5"] = 08:30 and 17:00 on weekdays; ["0 9 1 * *"] = 09:00 on the 1st of each month. At most one run every 5 minutes.'
  const SCHED_TOOLS = [
    { name: 'schedule_list', description: 'List this agent\'s scheduled tasks in Agent Desk, with their next run times and recent runs.', inputSchema: { type: 'object', properties: {} } },
    { name: 'schedule_create', description: 'Create a scheduled task for this agent: at each time its cron lines give, Agent Desk sends the prompt to this agent as a new message in its current conversation, as if the user typed it. Use it when the user asks for something on a schedule, regularly, or later. Then tell the user the name and the next run times from the result.', inputSchema: { type: 'object', properties: {
      name: { type: 'string', description: 'A short name the user will recognize, e.g. "Morning CI check".' },
      prompt: { type: 'string', description: 'What this agent is told at each run. Write it so it makes sense on its own, without this conversation: say what to do, where, and how to report.' },
      crons: { type: 'array', items: { type: 'string' }, description: CRONS_DOC },
      if_missed: { type: 'string', enum: MISSED, description: 'When a time is missed because the Mac slept or Agent Desk was closed (more than 15 minutes late): "run" (default) runs once when it is back, only for the latest missed time, not when the next run is under an hour away, not past 12 hours late; "ask" only notifies the user, who can run it by hand; "skip" drops it. The user is notified of every missed time either way.' },
      enabled: { type: 'boolean', description: 'Default true.' },
    }, required: ['name', 'prompt', 'crons'] } },
    { name: 'schedule_update', description: 'Change a scheduled task of this agent. Pass its id and only the fields to change (enabled: false pauses it).', inputSchema: { type: 'object', properties: {
      id: { type: 'string' }, name: { type: 'string' }, prompt: { type: 'string' }, crons: { type: 'array', items: { type: 'string' }, description: CRONS_DOC }, if_missed: { type: 'string', enum: MISSED }, enabled: { type: 'boolean' },
    }, required: ['id'] } },
    { name: 'schedule_delete', description: 'Delete a scheduled task of this agent, with its run history.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
    { name: 'schedule_preview', description: 'Check cron lines without saving: says what is wrong with a line, or gives the next run times. Use it when unsure a cron says what the user wants.', inputSchema: { type: 'object', properties: { crons: { type: 'array', items: { type: 'string' }, description: CRONS_DOC } }, required: ['crons'] } },
  ]
  // ── Agents messaging each other, on the same server. Claude Code's own SendMessage only reaches a session whose claude process is
  // running, and Agent Desk closes an idle process after IDLE_MS: a message to an agent that is idle for a while had nowhere to go.
  // agent_message goes through Agent Desk instead: it starts the other agent's session when it is closed (--resume, its current
  // conversation) and writes the message into it, like a scheduled task does. The text is wrapped as a <cross-session-message>,
  // so both chats show it as a message card, and the receiver is told to answer with agent_message too.
  const AGENT_MSG_MAX = 20000, AGENT_MSG_WINDOW_MS = 10 * 60000, AGENT_MSG_PER_SENDER = 20, AGENT_MSG_PER_PAIR = 8
  const agentMsgLog = [] // { at, from, to } of recent messages: a guard against two agents answering each other forever
  const AGENT_TOOLS = [
    { name: 'agents_list', description: 'List the other members of your team in Agent Desk, the agents you can message with agent_message: name, what they do, folder, and whether each is working, idle, or closed right now (a closed one is started when you message it). The user may move agents between teams at any time: this is the list as it is now.', inputSchema: { type: 'object', properties: {} } },
    { name: 'agent_message', description: 'Send a message to another member of your team in Agent Desk, by its name (see agents_list). Agents outside your team cannot be messaged. It reaches the agent even when its session is closed or busy: Agent Desk starts it and the message arrives in its current conversation, from you. ' +
      'Use this rather than SendMessage to talk to another Agent Desk agent. It does not wait for an answer: the other agent answers, if it needs to, by messaging you back the same way, and that arrives as a new message in your chat. ' +
      'Write the message so it makes sense on its own: what you need, where (files, branches, URLs), and what to send back.', inputSchema: { type: 'object', properties: {
      to: { type: 'string', description: 'The agent\'s name, as agents_list gives it (or its folder path).' },
      message: { type: 'string', description: 'The message. Markdown is fine.' },
    }, required: ['to', 'message'] } },
  ]
  const agentState = (cwd, a) => {
    const sid = a && a.sessionId, L = sid && live[sid]
    if (!sid) return 'new'
    if (busy.has(sid) || (running.has(sid) && !L)) return 'working'
    return L && !L.closed ? 'idle' : 'closed'
  }
  const agentMcp = async (name, a, cwd, host, store, text, fail) => {
    const r = remoteOf(cwd)
    // Only within a team, read from the store at each call: an agent dragged into or out of a team can (or can no longer) be
    // messaged at once, even by a session that started before the move. A host's token only reaches that host's agents.
    const teams = await getTeams()
    const myTeam = store[cwd].team && teams[store[cwd].team] ? store[cwd].team : ''
    const reachable = (k) => k !== cwd && !!myTeam && store[k].team === myTeam && (!host || (remoteOf(k) && remoteOf(k).dest === host))
    const others = Object.keys(store).filter(reachable)
    const noTeam = 'You are not in a team in Agent Desk, so you cannot message other agents: agents message only members of their own team. The user puts agents in teams in the sidebar.'
    if (name === 'agents_list') {
      if (!myTeam) return text(noTeam)
      return text({ you: agentName(cwd, store[cwd]), team: teams[myTeam].name, note: 'Your team as it is now: the user may move agents between teams, so call this again rather than rely on an older list.', agents: others.map((k) => {
        const s = store[k], rk = remoteOf(k)
        return { name: agentName(k, s), ...(s.profile && s.profile.description ? { description: s.profile.description } : {}), folder: rk ? rk.path : dirOf(k), ...(rk ? { host: rk.dest } : {}), state: agentState(k, s) }
      }) })
    }
    if (!myTeam) return fail(noTeam)
    // name === 'agent_message'
    const to = String(a.to || '').trim(), body = String(a.message || '').trim()
    if (!to) return fail('to is empty: give the agent\'s name (agents_list).')
    if (!body) return fail('message is empty.')
    if (body.length > AGENT_MSG_MAX) return fail('The message is longer than ' + AGENT_MSG_MAX + ' characters. Shorten it, or write the details to a file and send its path.')
    const low = to.toLowerCase()
    const pick = (f) => { const hit = others.filter(f); return hit.length === 1 ? hit[0] : hit.length > 1 ? hit : null }
    let target = pick((k) => agentName(k, store[k]).toLowerCase() === low) || pick((k) => dirOf(k) === to || (remoteOf(k) && remoteOf(k).path === to)) ||
      pick((k) => path.basename(remoteOf(k) ? remoteOf(k).path : dirOf(k)).toLowerCase() === low)
    if (Array.isArray(target)) return fail('Several agents match "' + to.slice(0, 80) + '": ' + target.map((k) => agentName(k, store[k]) + ' (' + dirOf(k) + ')').join(', ') + '. Use the folder path.')
    if (!target) {
      if (agentName(cwd, store[cwd]).toLowerCase() === low) return fail('That is you.')
      const outside = Object.keys(store).some((k) => k !== cwd && agentName(k, store[k]).toLowerCase() === low)
      return fail((outside ? '"' + to.slice(0, 80) + '" is not in your team "' + teams[myTeam].name + '" (now): agents message only members of their own team.' : 'No agent named "' + to.slice(0, 80) + '" in your team "' + teams[myTeam].name + '"' + (host ? ' on ' + host : '') + '.') +
        ' Your team: ' + (others.map((k) => agentName(k, store[k])).join(', ') || 'no one else'))
    }
    const now = Date.now()
    while (agentMsgLog.length && now - agentMsgLog[0].at > AGENT_MSG_WINDOW_MS) agentMsgLog.shift()
    if (agentMsgLog.filter((x) => x.from === cwd).length >= AGENT_MSG_PER_SENDER) return fail('You sent ' + AGENT_MSG_PER_SENDER + ' messages to agents in the last 10 minutes. Wait, or ask the user.')
    if (agentMsgLog.filter((x) => (x.from === cwd && x.to === target) || (x.from === target && x.to === cwd)).length >= AGENT_MSG_PER_PAIR) return fail('You and ' + agentName(target, store[target]) + ' sent each other ' + AGENT_MSG_PER_PAIR + ' messages in the last 10 minutes: stop here and tell the user where things stand.')
    const me = agentName(cwd, store[cwd]), them = agentName(target, store[target])
    const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const msg = '<cross-session-message from="agent-desk:' + agentKeyOf(cwd) + '" from-name="' + attr(me) + '">\n' + body.replace(/<\/?cross-session-message\b[^>]*>/gi, '') + '\n</cross-session-message>\n\n' +
      '(A message from the agent "' + me + '", sent through Agent Desk. If it needs an answer, send it with the agent_message tool, to: "' + me + '". Not SendMessage: its session may be closed by then.)'
    const ts = store[target]
    const was = agentState(target, ts)
    let error = ''
    const failSend = (m) => { error = m; ctx.ipc.send('send-done', { cwd: target, error: m }) }
    ctx.ipc.send('agent-message', { from: cwd, to: target, text: body.slice(0, 300) })
    try {
      const l = agentLast[target] || {}
      await chatSend1({ cwd: target, text: msg, mode: 'bypassPermissions', model: l.model, effort: l.effort }, false, failSend)
    } catch (e) { failSend('Could not send to Claude: ' + (e && e.message || e)) }
    if (error) return fail('Could not deliver to ' + them + ': ' + error)
    agentMsgLog.push({ at: now, from: cwd, to: target })
    return text('Delivered to ' + them + (was === 'working' ? ' (it is busy: it reads this during its current turn)' : was === 'closed' || was === 'new' ? ' (its session was closed: Agent Desk started it)' : '') + '. It answers with agent_message if needed; that arrives as a new message here.')
  }
  const schedView = (t) => ({
    id: t.id, name: t.name, prompt: t.prompt, crons: t.crons, when: CRON.describeAll(t.crons), enabled: !!t.enabled, if_missed: missedOf(t), made_by: t.by === 'agent' ? 'agent' : 'user',
    next_runs: t.enabled ? CRON.nextN(t.crons, Date.now(), 5).map(localTime) : [],
    recent_runs: (t.runs || []).slice(0, 5).map((r) => ({ at: localTime(r.at), status: r.status, ...(r.error ? { error: r.error } : {}) })),
  })
  // cron lines an agent may save: valid, and never two runs closer than SCHED_MIN_GAP_MS (a typo like "* 9 * * *" would send 60 prompts an hour)
  const agentCronProblem = (crons) => {
    const ls = CRON.lines(crons)
    if (!ls.length) return 'crons is empty: give at least one cron line.'
    for (const c of ls) { const e = CRON.check(c); if (e) return '"' + c + '": ' + e }
    const next = CRON.nextN(ls, Date.now(), 40)
    if (!next.length) return 'These cron lines never run (within the next year).'
    for (let i = 1; i < next.length; i++) if (next[i] - next[i - 1] < SCHED_MIN_GAP_MS) return 'These cron lines run more often than every 5 minutes (' + localTime(next[i - 1]) + ' and ' + localTime(next[i]) + '). Use a minute list or a step such as */15.'
    return ''
  }
  const schedMcp = async (key, host, msg) => {
    const { id, method, params } = msg || {}
    if (!method || id === undefined || id === null) return null
    const ok = (result) => ({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return ok({ protocolVersion: (params && params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'agent-desk-schedules', version: '1.0.0' },
      instructions: 'Scheduled tasks of this agent in Agent Desk (the app on the user\'s Mac that runs you). At each time a task\'s cron lines give, Agent Desk sends its prompt to you as a new message, and the run shows in your chat. ' +
        'Use these tools when the user asks you to do something on a schedule, regularly, or at a later time ("every morning", "each weekday at 5pm", "every 30 minutes during work hours"). Times are the Mac\'s local time (' + tzName() + '). ' +
        'Tasks run only while Agent Desk is open. The user sees every task on the Scheduled page and can change or delete it there. ' +
        'It also lets you talk to the other agents in Agent Desk: agents_list shows them, agent_message sends one a message even when its session is closed (Agent Desk starts it). Use agent_message, not SendMessage, for those agents.' })
    if (method === 'ping') return ok({})
    if (method === 'tools/list') return ok({ tools: SCHED_TOOLS.concat(AGENT_TOOLS) })
    if (method !== 'tools/call') return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } }
    const text = (o) => ok({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o, null, 1) }] })
    const fail = (m) => ok({ content: [{ type: 'text', text: m }], isError: true })
    const name = params && params.name, a = (params && params.arguments) || {}
    await schedLoaded
    const store = await getPeople()
    const cwd = Object.keys(store).find((c) => agentKeyOf(c) === key)
    const r = cwd && remoteOf(cwd)
    // a local token only reaches local agents; a host's token only reaches that host's agents
    if (!cwd || (host ? !r || r.dest !== host : !!r)) return fail('This agent is not in Agent Desk.')
    if (name === 'agents_list' || name === 'agent_message') return agentMcp(name, a, cwd, host, store, text, fail)
    const mine = schedTasks.filter((t) => t.cwd === cwd)
    const find = () => mine.find((t) => t.id === a.id) || null
    const told = (what, t) => ctx.ipc.send('schedule-by-agent', { cwd, what, name: t.name })
    const now = { now: localTime(Date.now()), timezone: tzName() }
    if (name === 'schedule_list') return text({ ...now, tasks: mine.map(schedView) })
    if (name === 'schedule_preview') {
      const ls = CRON.lines(a.crons), errors = ls.map((c) => CRON.check(c)).filter(Boolean)
      return errors.length ? fail(errors.join('\n')) : text({ ...now, next_runs: CRON.nextN(ls, Date.now(), 8).map(localTime), ...(agentCronProblem(ls) ? { problem: agentCronProblem(ls) } : {}) })
    }
    if (name === 'schedule_delete') {
      const t = find()
      if (!t) return fail('No scheduled task of this agent has id "' + String(a.id || '').slice(0, 80) + '". Call schedule_list for the ids.')
      schedTasks = schedTasks.filter((x) => x.id !== t.id)
      await schedSave(); schedPush(); told('deleted', t)
      return text('Deleted "' + t.name + '".')
    }
    if (name === 'schedule_create' || name === 'schedule_update') {
      const old = name === 'schedule_update' ? find() : null
      if (name === 'schedule_update' && !old) return fail('No scheduled task of this agent has id "' + String(a.id || '').slice(0, 80) + '". Call schedule_list for the ids.')
      if (!old && mine.length >= SCHED_MAX_PER_AGENT) return fail('This agent already has ' + SCHED_MAX_PER_AGENT + ' scheduled tasks. Delete some first.')
      const o = {
        cwd, name: a.name !== undefined ? a.name : old && old.name, prompt: a.prompt !== undefined ? a.prompt : old && old.prompt,
        crons: a.crons !== undefined ? (Array.isArray(a.crons) ? a.crons : [a.crons]) : old && old.crons,
        missed: MISSED.includes(a.if_missed) ? a.if_missed : typeof a.catch_up === 'boolean' ? (a.catch_up ? 'run' : 'ask') : old ? missedOf(old) : 'run', // catch_up: the tool's field before 1.23.5
        enabled: a.enabled !== undefined ? a.enabled : old ? old.enabled : true,
      }
      if (a.crons !== undefined || !old) { const p = agentCronProblem(o.crons); if (p) return fail(p) }
      const { task, error } = schedClean(o, old)
      if (error) return fail(error)
      if (!old) { task.by = 'agent'; const l = agentLast[cwd]; if (l) { task.model = l.model; task.effort = l.effort } }
      schedPlan(task)
      if (old) schedTasks[schedTasks.indexOf(old)] = task; else schedTasks.push(task)
      if (old && !task.enabled) for (const x of task.runs || []) if (x.status === 'waiting') Object.assign(x, { status: 'skipped', error: 'The task was turned off', end: Date.now() })
      await schedSave(); schedPush(); told(old ? 'changed' : 'created', task)
      return text({ ...now, [old ? 'updated' : 'created']: schedView(task) })
    }
    return fail('Unknown tool: ' + name)
  }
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
  const claudeInitRaw = (cwd, extra) => new Promise((resolve) => {
    const bin = claudeBin()
    let done = false, buf = ''
    const finish = (v) => { if (done) return; done = true; killHard(p); resolve(v) }
    const r = remoteOf(cwd)
    // extra: the agent's browser --mcp-config, so Anatomy lists that server and its tools like a live session has them
    const iargs = ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--model', 'haiku', '--max-turns', '1', ...(extra || []), '--', '.']
    const p = own(r
      ? sshSpawn(r.dest, RTOKEN + 'cd ' + q(r.path) + ' || exit 3; ' + RCLAUDE_RUN + iargs.map(qa).join(' ') + ' </dev/null')
      : ctx.childProcess.spawn(bin, iargs, { cwd: dirOf(cwd), env: claudeEnv(cfgEnv(cwd)) }))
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
    if (!initRuns[cwd]) initRuns[cwd] = browsers.mcpArgs(cwd).catch(() => []).then((x) => claudeInitRaw(cwd, x)).finally(() => { delete initRuns[cwd] })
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
    let list = init && init.slash_commands ? init.slash_commands : remoteOf(cwd) ? [] : scanCommands(dirOf(cwd))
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
    const dir = dirOf(cwd)
    const home = path.join(ctx.homePath, '.claude')
    const plugins = (init && init.plugins) || []
    const roots = [
      { dir: path.join(dir, '.claude'), source: 'project', prefix: '' },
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
        .replace(/\$\{?CLAUDE_PROJECT_DIR\}?/g, dir)
        .replace(/\$\{?CLAUDE_PLUGIN_ROOT\}?/g, pluginRoot || '')
        .replace(/\$\{?HOME\}?/g, ctx.homePath)
      const tokens = expanded.match(/"[^"]+"|'[^']+'|\S+/g) || []
      for (let t of tokens) {
        t = t.replace(/^["']|["']$/g, '').replace(/^~(?=\/)/, ctx.homePath)
        if (!t.includes('/') || t.startsWith('-')) continue
        const abs = path.isAbsolute(t) ? t : path.join(dir, t)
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
    for (const [f, src] of [[path.join(home, 'settings.json'), 'user'], [path.join(dir, '.claude', 'settings.json'), 'project'], [path.join(dir, '.claude', 'settings.local.json'), 'local']]) addHooks(readJson(f), src, f)
    for (const p of plugins) { const f = path.join(p.path, 'hooks', 'hooks.json'); addHooks(readJson(f), p.name, f, p.path) }

    // Memory: CLAUDE.md chain + auto memory
    const memory = []
    const addMem = (f, scope) => { try { const st = fs.statSync(f); if (st.isFile()) memory.push({ path: f, scope, size: st.size, mtime: st.mtimeMs }) } catch (e) {} }
    addMem(path.join(home, 'CLAUDE.md'), 'user')
    const chain = []
    for (let d = dir; d && d !== path.dirname(d); d = path.dirname(d)) { chain.unshift(d); if (d === ctx.homePath) break }
    for (const d of chain) {
      const scope = d === dir ? 'project' : 'parent'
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
  // a new empty file in a folder (this Mac or an SSH host); never overwrites: a name that exists is an error
  ctx.ipc.on('create-file', async ({ dir, name }) => {
    const reply = (d) => ctx.ipc.send('file-created', { dir, name, ...d })
    name = String(name || '').trim()
    if (!dir || typeof dir !== 'string' || badName(name)) return reply({ error: 'Invalid name' })
    const to = dir.replace(/\/$/, '') + '/' + name
    const r = remoteOf(dir)
    if (r) {
      const t = r.path.replace(/\/$/, '') + '/' + name
      const res = await sshExec(r.dest, 'd=' + q(r.path) + '; t=' + q(t) + '; [ -d "$d" ] || { echo NODIR; exit 0; }; if [ -e "$t" ] || [ -L "$t" ]; then echo EXISTS; else : > "$t" && echo OK; fi', { timeout: 30000 })
      const o = res.out.toString().trim()
      if (res.code !== 0 || o !== 'OK') return reply({ error: o === 'NODIR' ? 'Folder not found' : o === 'EXISTS' ? '"' + name + '" already exists' : res.code === 255 ? sshFail(res, r.dest) : String(res.err || o || 'Could not create the file').trim() })
      return reply({ path: to, ok: true })
    }
    try {
      if (!path.isAbsolute(dir)) throw new Error('Invalid path')
      if (!fs.statSync(dir).isDirectory()) throw new Error('Not a folder')
      fs.writeFileSync(to, '', { flag: 'wx' }) // wx: fails if it exists, also under another letter case on this disk
      reply({ path: to, ok: true })
    } catch (e) { reply({ error: e.code === 'EEXIST' ? '"' + name + '" already exists' : e.code === 'ENOENT' ? 'Folder not found' : String(e.message || e) }) }
  })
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
      const tops = await findRepos(dirOf(cwd))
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
        repos.push({ top, name: path.basename(top), rel: path.relative(dirOf(cwd), top), ...parseStatus(r.out) })
      }
      ctx.ipc.send('git-changes', { cwd, repos })
    } catch (e) {
      ctx.ipc.send('git-changes', { cwd, repos: [], error: String(e.message || e) })
    }
  })

  // ── Context window, like Claude Desktop's Context card. The numbers are Claude Code's own (the get_context_usage control request,
  // which costs no model call). Kept per session so the meter shows at once; a session with no running process is asked through a
  // short-lived one that resumes it without writing anything (--no-session-persistence).
  const ctxCache = {} // session id (or 'new:' + cwd before the first message) -> { at, window, model, compactedAt, data }
  const ctxKey = (cwd, s) => (s && s.sessionId) || 'new:' + cwd
  const ctxLoaded = Promise.resolve(ctx.storage.get('contextUsage')).then((v) => { try { const o = JSON.parse(v || '{}'); for (const k of Object.keys(o)) ctxCache[k] = { ...o[k], ...ctxCache[k] } } catch (e) {} }).catch(() => {})
  const saveContextCache = async () => {
    await ctxLoaded
    const keep = Object.entries(ctxCache).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 40)
    await ctx.storage.set('contextUsage', JSON.stringify(Object.fromEntries(keep)))
  }
  const slimContext = (d) => ({
    totalTokens: d.totalTokens, maxTokens: d.maxTokens, percentage: d.percentage, model: d.model,
    autoCompactThreshold: d.autoCompactThreshold, isAutoCompactEnabled: d.isAutoCompactEnabled,
    categories: (d.categories || []).map((c) => ({ id: c.id || c.name, name: c.name, tokens: c.tokens, kind: c.kind || (c.isDeferred ? 'deferred' : 'used') })),
    mcpTools: (d.mcpTools || []).map((t) => ({ name: t.name, tokens: t.tokens, loaded: t.isLoaded !== false })),
    memoryFiles: (d.memoryFiles || []).map((f) => ({ name: f.path, tokens: f.tokens })),
    skills: ((d.skills && d.skills.skillFrontmatter) || []).map((k) => ({ name: k.name, tokens: k.tokens })),
    agents: (d.agents || []).map((x) => ({ name: x.agentType || x.name, tokens: x.tokens })),
  })
  const sendContext = async (cwd, more) => {
    const s = (await getPeople())[cwd] || {}
    const c = ctxCache[ctxKey(cwd, s)]
    ctx.ipc.send('context-usage', { cwd, window: s.compactWindow || 'default', defaultWindow, started: !!s.sessionId, data: c ? c.data : null, compactedAt: (c && c.compactedAt) || 0, ...more })
  }
  const keepContext = (key, cwd, resp, model, window) => {
    ctxCache[key] = { ...ctxCache[key], at: Date.now(), window, model: model || '', data: slimContext(resp) }
    saveContextCache().catch(() => {})
    sendContext(cwd)
  }
  const askContext = (id, L, done) => ctl(L, { subtype: 'get_context_usage' }, (resp, err) => {
    if (resp && resp.categories) keepContext(id, L.cwd, resp, L.model, L.window)
    else if (done) sendContext(L.cwd, { error: String(err || 'Claude Code did not report the context') })
  }, 30000)
  const noteCompaction = (id) => { ctxCache[id] = { ...ctxCache[id], compactedAt: Date.now() }; saveContextCache().catch(() => {}) }
  const probing = {}
  const probeContext = (cwd, model) => probing[cwd] || (probing[cwd] = (async () => {
    const store = await getPeople()
    const s = store[cwd] || {}
    const id = s.sessionId
    const r = remoteOf(cwd)
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence']
    if (id && (r || fs.existsSync(path.join(proj, enc(cwd), id + '.jsonl')))) args.push('--resume', id)
    if (MODELS.includes(model)) args.push('--model', model)
    args.push(...(await teamArgs(cwd)), ...offArgs(s), ...windowArgs(s), ...(await browsers.mcpArgs(cwd, store)))
    const p = own(r
      ? sshSpawn(r.dest, RTOKEN + 'cd ' + q(r.path) + ' || exit 3; ' + RCLAUDE_RUN + args.map(qa).join(' '))
      : ctx.childProcess.spawn(claudeBin(), args, { cwd: fs.existsSync(dirOf(cwd)) ? dirOf(cwd) : ctx.homePath, env: claudeEnv({ CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', ...cfgEnv(cwd) }), stdio: ['pipe', 'pipe', 'pipe'] }))
    const resp = await new Promise((resolve) => {
      let buf = '', err = '', over = false
      const end = (v, e) => { if (over) return; over = true; clearTimeout(t); resolve(v ? { v } : { e: e || err.trim().split('\n').pop() || 'Claude Code did not report the context' }) }
      const t = setTimeout(() => end(null, 'No answer from Claude Code'), 60000)
      p.stdout.on('data', (d) => {
        buf += d.toString('utf8')
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1)
          try { const m = JSON.parse(line); if (m.type === 'control_response' && m.response) return end(m.response.subtype === 'success' ? m.response.response : null, m.response.error) } catch (e) {}
        }
      })
      p.stderr.on('data', (d) => { err = (err + d).slice(-2000) })
      p.stdin.on('error', () => {})
      p.on('error', (e) => end(null, e.message))
      p.on('close', () => end(null))
      if (r) p.stdin.write(claudeToken + '\n')
      p.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'ctx', request: { subtype: 'get_context_usage' } }) + '\n')
    })
    killHard(p)
    if (!(resp.v && resp.v.categories)) sendContext(cwd, { error: resp.e || 'Claude Code did not report the context' })
    else keepContext(ctxKey(cwd, s), cwd, resp.v, model, effWindow(s))
  })().catch((e) => sendContext(cwd, { error: String((e && e.message) || e) })).finally(() => { delete probing[cwd] }))
  // the kept numbers still hold unless the model or the window changed, or the session was written to since (another app)
  const contextStale = (cwd, s, model) => {
    const c = ctxCache[ctxKey(cwd, s)]
    if (!c || !c.data || c.window !== effWindow(s) || c.model !== (model || '')) return true
    if (!s.sessionId || remoteOf(cwd)) return Date.now() - c.at > 10 * 60 * 1000
    try { return fs.statSync(path.join(proj, enc(cwd), s.sessionId + '.jsonl')).mtimeMs > c.at + 5000 } catch (e) { return false }
  }
  // open = the card is opened: bring the numbers up to date. Otherwise (the meter) the kept ones are enough.
  ctx.ipc.on('context-usage', async ({ cwd, model, open }) => {
    await ctxLoaded
    const store = await getPeople()
    if (!store[cwd]) return
    const id = store[cwd].sessionId
    const L = id && live[id]
    await sendContext(cwd)
    if (L && !L.closed) return askContext(id, L, open)
    if (open && contextStale(cwd, store[cwd], model)) probeContext(cwd, model)
  })
  const sendSettings = () => ctx.ipc.send('settings', { compactWindow: defaultWindow, autoUpdate })
  ctx.ipc.on('settings-get', () => Promise.all([windowLoaded, autoLoaded]).then(sendSettings))
  ctx.ipc.on('settings-set', async ({ compactWindow, autoUpdate: au }) => {
    await Promise.all([windowLoaded, autoLoaded])
    if (typeof au === 'boolean') { autoUpdate = au; autoTried = { v: '', at: 0 }; await ctx.storage.set('ccAuto', au ? '1' : '0'); sendSettings(); if (au) autoRun(); return }
    if (compactWindow !== 0 && !windowOk(compactWindow)) return sendSettings()
    defaultWindow = compactWindow
    await ctx.storage.set('compactWindow', String(compactWindow))
    // idle processes started with another window are closed, so the next message (and the card) use the new one
    const store = await getPeople()
    for (const [id, L] of Object.entries(live)) if (!L.closed && !busy.has(id) && !L.tasks.length && !L.rc && L.window !== effWindow(store[L.cwd])) closeLive(id)
    sendSettings()
  })
  ctx.ipc.on('context-window', async ({ cwd, value, model }) => {
    const store = await getPeople()
    if (!store[cwd]) return
    if (value !== 'default' && value !== 'auto' && !windowOk(value)) return
    const next = { ...store[cwd] }
    if (value === 'default') delete next.compactWindow
    else next.compactWindow = value
    store[cwd] = next
    await ctx.storage.set('people', JSON.stringify(store))
    const id = next.sessionId
    const L = id && live[id]
    // a start flag: an idle process is closed (the next message starts one with it), a working one gets it once it is idle
    if (L && !busy.has(id) && !L.tasks.length && !L.rc) { closeLive(id); await waitExit(id, L) }
    await sendContext(cwd)
    probeContext(cwd, model)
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
    info.rc = live[b.sessionId] && live[b.sessionId].rc ? live[b.sessionId].rc.url : null
    ctx.ipc.send('session-info', info)
  })

  // ── PTY helper (python3; Bun has no PTY): the shell dock, dev servers, and signing in to Claude ──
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
  const frame = (type, payload) => {
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
    const head = Buffer.alloc(5)
    head.write(type, 0, 'ascii'); head.writeUInt32BE(body.length, 1)
    return Buffer.concat([head, body])
  }
  const TERM_KEEP = 400 * 1024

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
        const f = path.join(dirOf(cwd), '.claude', 'launch.json')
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
    ctx.ipc.send('dev-servers', { cwd, exists: true, file: dirOf(cwd).replace(/\/$/, '') + '/.claude/launch.json', configs, error, own, listen })
  }
  ctx.ipc.on('dev-servers', devServers)
  // port -> [{ pid, cmd }] of the processes listening on it. Local (macOS): lsof, always there. Remote: /proc/net/tcp{,6} + /proc/*/fd
  // (no lsof/ss needed; only the user's own processes are seen, which is what was started from here), lsof as the fallback without /proc.
  const portOwners = async (cwd, ports) => {
    const r = remoteOf(cwd)
    const out = {}
    // dir: the process's working folder, so a server of another project on the same port is told apart from this agent's own
    const root = (r ? r.path : dirOf(cwd)).replace(/\/+$/, '')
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
    args.push(...hostOpts(dest), '--', m ? m[1] : dest)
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
    const root = (r ? r.path : dirOf(cwd)).replace(/\/+$/, '') || '/'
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
    if (!r && !fs.existsSync(dirOf(cwd))) return ctx.ipc.send('sh-exit', { id, error: 'The folder of this agent no longer exists', run: !!run })
    // SSH agent: a real remote login shell in the agent's folder, over ssh in the PTY (reuses the agent's shared connection when it is up).
    // run: a dev server from .claude/launch.json, run by the user's login + interactive shell (so nvm, volta… from the rc files are on PATH)
    const cmd = r
      ? ['ssh', ...sshArgs(r.dest, true, false), run ? 'cd ' + rq(r.path) + ' 2>/dev/null || cd; exec "${SHELL:-/bin/sh}" -lic ' + q(run) : rShellCmd(r.path)]
      : run ? [process.env.SHELL || '/bin/zsh', '-l', '-i', '-c', run] : [process.env.SHELL || '/bin/zsh', '-l']
    const isZsh = !r && !run && /zsh$/.test(cmd[0])
    const p = ctx.childProcess.spawn('python3', [ptyFile, r ? ctx.homePath : dirOf(cwd), ...cmd], {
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
  ctx.ipc.on('open-folder', ({ cwd }) => { if (remoteOf(cwd)) return remoteNotice(cwd); ctx.shell.openPath(dirOf(cwd)) })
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
  ctx.ipc.on('running-list', () => { ctx.ipc.send('running-list', busyList()); for (const id of Object.keys(live)) { pushTasks(live[id]); pushSubs(live[id]) } })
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
  const browsers = setupBrowsers(ctx, { fs, path, sshDir, getPeople, pushPeople, remoteOf, claudeEnv, killHard, sshExec })
  // an agent's browsers changed: its claude that is running now (busy, Remote Control on, background tasks: it is not restarted)
  // gets the browser tools or loses them at once. mcp_set_servers adds, replaces or removes servers it added itself; a server from
  // --mcp-config is left alone unless one of the same name is set, so taking one away sets it first, then sets nothing.
  browsers.setOnAgentBrowsers(async (cwd) => {
    try {
      const store = await getPeople()
      const b = store[cwd], L = b && b.sessionId && live[b.sessionId]
      if (!L || L.closed) return
      const s = await browsers.browserServer(cwd, store)
      const set = (servers) => new Promise((res) => ctl(L, { subtype: 'mcp_set_servers', servers }, (r, err) => res(err), 30000))
      const err = s.on ? await set({ [s.name]: s.config }) : (await set({ [s.name]: s.config })) || (await set({}))
      ctx.log('browser tools ' + (s.on ? 'added to' : 'removed from') + ' the running session of', cwd, err ? '(failed: ' + err + ')' : '')
    } catch (e) { ctx.log('could not update the browser tools of', cwd, e && e.message || e) }
  })
  browsers.setSchedMcp(schedMcp)
  adoptOrphans().catch((e) => ctx.log('adopt failed', e.message))
  ctx.log('Agent Desk backend ready:', dir)
  return () => { browsers.close(); if (setupProc) { try { setupProc.kill() } catch (e) {} } ; for (const k of Object.keys(shells)) { try { shells[k].p.kill() } catch (e) {} } ; for (const p of kids) { try { p.kill('SIGKILL') } catch (e) {} } ; fwdCleanup(); ctx.log('cleanup') }
}

// ── Browsers: Chrome profiles that agents drive through Agent Desk's own MCP server ──
// Each profile is a Chrome started with its own --user-data-dir (cookies, logins, extensions stay apart). No DevTools port:
// a small helper process (BRIDGE_HOST) starts Chrome, loads Agent Desk's extension (BRIDGE_EXTENSION) into it over
// --remote-debugging-pipe and passes messages between this backend and the extension, which drives the tabs.
// Agent Desk serves an MCP endpoint (Streamable HTTP, 127.0.0.1 only, bearer token) per profile with browser tools shaped
// like Claude in Chrome's, and passes it to each agent with --mcp-config. SSH agents reach it through a reverse tunnel.

// Runs detached, one per open profile, so a browser survives a restart of this backend. It ends when its Chrome ends.
// Arguments: chrome, profile folder, extension folder, state file.
const BRIDGE_HOST = String.raw`const fs = require('fs'), path = require('path'), crypto = require('crypto'), childProcess = require('child_process')
const [bin, profile, extension, stateFile, mode, frontArg] = process.argv.slice(2)
// mode 'bg': started for an agent, not by you. No startup window, and if Chrome still takes the focus while starting,
// it goes back to the app that had it (frontArg: that app's pid, 0 when nobody is at the Mac)
const bg = mode === 'bg', prevFront = Number(frontArg) || 0
const token = crypto.randomBytes(24).toString('hex')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let ext = null, product = '', seq = 0, pipeSeq = 0
const clients = new Set(), pending = new Map(), piped = new Map()

const chrome = childProcess.spawn(bin, ['--user-data-dir=' + profile,
  '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  '--disable-blink-features=AutomationControlled', // the pipe would otherwise set navigator.webdriver
  '--disable-features=DestroyProfileOnBrowserClose', // closing the last window would otherwise unload the profile, extension and all
  '--test-type', // without it Chrome puts an "unsupported command-line flag" bar over the first tab
  '--silent-debugger-extension-api', // no "started debugging this browser" bar moving the page
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', // a covered window still takes input
  '--no-first-run', '--no-default-browser-check', ...(bg ? ['--no-startup-window'] : ['about:blank'])], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })

// for 10 s after a background start: whenever Chrome is the app in front, hand the focus back (at most 3 times)
if (bg && prevFront && prevFront !== process.pid) (async () => {
  const frontPid = () => new Promise((r) => childProcess.execFile('/usr/bin/lsappinfo', ['info', '-only', 'pid', 'front'], { timeout: 2000 }, (e, out) => { const m = /pid = (\d+)/.exec(String(out || '')); r(m ? Number(m[1]) : 0) }))
  let gave = 0
  for (let i = 0; i < 40 && gave < 3; i++) {
    await sleep(250)
    if (chrome.pid && (await frontPid()) === chrome.pid) {
      gave++
      childProcess.execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(' + prevFront + '); a && a.activateWithOptions(2)'], { timeout: 3000 }, () => {})
    }
  }
})()

const pipe = (method, params, sessionId) => new Promise((resolve, reject) => {
  piped.set(++pipeSeq, { resolve, reject })
  chrome.stdio[3].write(JSON.stringify({ id: pipeSeq, method, params: params || {}, sessionId }) + '\0')
})
let buffer = ''
chrome.stdio[4].setEncoding('utf8')
chrome.stdio[4].on('data', (chunk) => {
  buffer += chunk
  for (let end = buffer.indexOf('\0'); end >= 0; end = buffer.indexOf('\0')) {
    const m = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1)
    const p = piped.get(m.id)
    if (!p) continue
    piped.delete(m.id)
    if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result || {})
  }
})

const ask = async (method, params, sessionId) => {
  for (let i = 0; i < 100 && !ext; i++) await sleep(100)
  if (!ext) throw new Error('The browser extension is not connected')
  return new Promise((resolve, reject) => {
    pending.set(++seq, { resolve, reject })
    ext.send(JSON.stringify({ id: seq, method, params: params || {}, sessionId }))
  })
}

// Agents work behind the app you are in, but Chrome can still come to the front by itself while one drives it: a link that opens
// a new tab or window, window.open, a file dialog. So for 3 s after each command that acts on a page, whenever Chrome becomes the
// app in front while another app had the focus, the focus goes back to that app. If you were in Chrome already, nothing happens.
// Open in Agent Desk (Target.activateTarget) brings Chrome forward on purpose and is left alone.
const ACTS = /^(Input\.|Runtime\.(evaluate|callFunctionOn)|Page\.(navigate|reload)|Target\.createTarget|DOM\.setFileInputFiles)/
const lsFront = () => new Promise((r) => childProcess.execFile('/usr/bin/lsappinfo', ['info', '-only', 'pid', 'front'], { timeout: 2000 }, (e, out) => { const m = /pid = (\d+)/.exec(String(out || '')); r(m ? Number(m[1]) : 0) }))
const giveBack = (pid) => childProcess.execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); const a = $.NSRunningApplication.runningApplicationWithProcessIdentifier(' + pid + '); a && a.activateWithOptions(2)'], { timeout: 3000 }, () => {})
let front = { at: 0, pid: 0 }, watchUntil = 0, watching = false, openedUntil = 0
const sampleFront = async () => {
  const was = front.pid, pid = await lsFront()
  front = { at: Date.now(), pid }
  if (pid && pid === chrome.pid && was && was !== chrome.pid && Date.now() > openedUntil) giveBack(was)
}
const watchFront = async () => {
  watching = true
  try { while (Date.now() < watchUntil) { await sleep(200); await sampleFront() } } finally { watching = false }
}
const guardFront = async (method) => {
  if (method === 'Target.activateTarget') { openedUntil = Date.now() + 4000; return }
  if (!ACTS.test(method) || !chrome.pid) return
  if (Date.now() - front.at > 400) front = { at: Date.now(), pid: await lsFront() } // who has the focus before the command
  watchUntil = Date.now() + 3000
  if (!watching) watchFront()
}

const run = async (m) => {
  if (m.method === 'Browser.close') { pipe('Browser.close').catch(() => {}); return {} }
  await guardFront(m.method).catch(() => {})
  return ask(m.method, m.params, m.sessionId)
}

const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(req, srv) {
    const url = new URL(req.url), origin = req.headers.get('origin'), role = url.pathname.slice(1)
    if (url.searchParams.get('token') !== token) return new Response('', { status: 401 })
    // only the extension may come from a browser; web pages get nothing
    if (role === 'ext' ? !String(origin).startsWith('chrome-extension://') : origin !== null) return new Response('', { status: 403 })
    if (role === 'ext' || role === 'ctl') return srv.upgrade(req, { data: { role } }) ? undefined : new Response('', { status: 400 })
    if (role === 'version') return Response.json({ Browser: product })
    if (role === 'list') {
      const { targetInfos } = await ask('Target.getTargets')
      return Response.json(targetInfos.map((t) => ({ id: t.targetId, type: t.type, title: t.title, url: t.url, faviconUrl: t.faviconUrl })))
    }
    return new Response('', { status: 404 })
  },
  websocket: {
    maxPayloadLength: 256 * 1024 * 1024,
    backpressureLimit: 256 * 1024 * 1024,
    idleTimeout: 0,
    open(ws) { if (ws.data.role === 'ext') ext = ws; else clients.add(ws) },
    close(ws) {
      if (ext === ws) { ext = null; for (const p of pending.values()) p.reject(new Error('The browser extension disconnected')); pending.clear() }
      clients.delete(ws)
    },
    message(ws, data) {
      const m = JSON.parse(String(data))
      if (ws.data.role === 'ctl') {
        run(m).then((result) => ws.send(JSON.stringify({ id: m.id, result })), (e) => ws.send(JSON.stringify({ id: m.id, error: { message: e.message } })))
      } else if (m.id) {
        const p = pending.get(m.id)
        if (!p) return
        pending.delete(m.id)
        if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result)
      } else if (m.method) for (const c of clients) c.send(String(data))
    },
  },
})

const writeState = (o) => {
  fs.writeFileSync(stateFile + '.tmp', JSON.stringify(o), { mode: 0o600 })
  fs.renameSync(stateFile + '.tmp', stateFile)
}
const end = () => {
  try { if (JSON.parse(fs.readFileSync(stateFile, 'utf8')).token === token) fs.unlinkSync(stateFile) } catch (e) {}
  process.exit(0)
}
chrome.on('error', (e) => { writeState({ error: e.message }); process.exit(1) })
chrome.on('exit', end)
// SIGINT lets Chrome save its cookies
const quit = async () => { pipe('Browser.close').catch(() => {}); await sleep(8000); chrome.kill('SIGINT'); await sleep(2000); end() }
process.on('SIGINT', quit)
process.on('SIGTERM', quit)

;(async () => {
  fs.writeFileSync(path.join(extension, 'config.json'), JSON.stringify({ port: server.port, token }), { mode: 0o600 })
  const timer = setTimeout(() => fail('Chrome did not answer'), 20000)
  await pipe('Extensions.loadUnpacked', { path: extension })
  for (let i = 0; i < 150 && !ext; i++) await sleep(100)
  if (!ext) throw new Error('the extension did not connect')
  // ready only once the startup window is there: a tab asked for before it would make a window of its own
  if (!bg) for (let i = 0; i < 50 && !(await ask('Target.getTargets')).targetInfos.length; i++) await sleep(100)
  product = (await pipe('Browser.getVersion')).product
  clearTimeout(timer)
  writeState({ port: server.port, token, pid: process.pid })
})().catch((e) => fail(e.message))
function fail(message) {
  writeState({ error: message })
  chrome.kill('SIGKILL')
  process.exit(1)
}
`

// Agent Desk's icon.svg as PNG: an extension cannot use SVG
const BRIDGE_ICONS = { 16: 'icon16.png', 32: 'icon32.png', 48: 'icon48.png', 128: 'icon128.png' }

// The extension: speaks the same messages as Chrome's DevTools protocol, so the tools below do not care that it is in between.
// A session id is the tab's target id. Target.* and Browser.* are done with the extension API, the rest goes to chrome.debugger.
const BRIDGE_EXTENSION = {
  // base64
  'icon16.png': 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAERlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAEKADAAQAAAABAAAAEAAAAAA0VXHyAAACjElEQVQ4EaWTzUtVQRjGnzPnnns8917RVLQPMCKouygrgyBIRaKFYJALiSToL6gWbYoK3LpoHQRtQuzDKDDCkkCSqI2flNpCsyxDvJoevR8d58xM78zpFm5rYIZh3uf38M77zgD/OawiPzjYGavf29Ye95KNQggHjgcEeQpLwE0BvADbtvlmITc0Ovu0t7m5MyyymJx8FN9YmOpRMqeU4jRp+HNq/e4F5d85r9TqTHSmY6TRWs38McjMDncosaHk5roSYV7xsScqc/OwWrxYrRYv1ajMjTq1OfJQCZ43Gq3VjDZgenG9ZBNYHDLk4C9vwe++DGQz8BIJJDy6Sm4FGz1XwF90QfKAqHjEEBvTBrCsGAIfvPca/OFnsOMuOGyoUJmw3ut81wZuo2z5M+yzXcTYhi0aqK/3ruNjfzcCp5TKFkASG+HGAzaVm1HE7XuA/QHDtjNXTTgyEAJsXwPsL9+hluYh8uuQUlAG3NBWzIGybDiJUrDqY6RtAojRwxhIybGrsQ3V9adAfcKPoX7k5qZR3txKEoW1wedI7kmjoqEFjpuAk0rBX/j018DkGhQgRQgrFEhu343g/SjC8ZFIlC2YM0tIowFpi/czGSipLMpZFxOFmSn4b19Bp539MGwMnMoarL0ZQBlpkgeO0tuSMAxFIwNL0asid2qRlz4Ip2YHVvp6wJKlxoCVlKDydAdiFVVRGx1GNdHM73cggsJrUzBFhWUMuelxxHfWIpGuM1Pvc9MTJgbSaK1mtIHJYIl/e8yWndbyyqpzjAzcEyfBXA/ZsXdag9SR45DBT7AYNZLZWF1euq8ZHdvymQ7VtrTbMaeR3oAj6Z7aTI/inlngIuRDE/P9Wz+TUf3j8gtWUE9z9h8dKAAAAABJRU5ErkJggg==',
  'icon32.png': 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAERlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAIKADAAQAAAABAAAAIAAAAACshmLzAAAHk0lEQVRYCe1X649cZRn/nducM7M7M3uZDsvGtrBNDW6NpmCE9JMVby0KIoSESxuJmJAYA18MfJIE/aLWD4SoIcaUAoYgqVgSKLShhgQil4TSYFfMYrtA053O7szs7OzMnJk5F37Pey4ztco/oE/mzHt73uf5PZf3Oe8B/tdJ+28OWD559AorV7wBhn4tQs0JEA5Zpcudeiar5oJ+F2p5RJouDFrowg/eHHSaL1y+c8/SUMCwN7Ilmjx9+k+ZsjH7gJOfvG98qjyNjENN+nCHUm5wbAKLryL0PWhXfZVjnyD4jEoMAqDvYqNerbmtxiNV//wvduy4rT8UdjE7Fl980S5sKx4sf2budth5IKC2MKRxQ+s10wY6a9g4/ijOHT9EHh+zu+9AYc/9CMfLgOeOyoemEZEY0Guheu7M0+v/at69fe/eXsI0YhqQn8v/RCm3xhB6HkIKD0NaQRDqoXL/o3fR/sPdqL70GMYzGgo5ExdOPI7W77+P4OybdAwBCl6xngaEPmVQFihTZIuORLm0qcPOL7yyNTs2fWri8rliwE2RlJhVp8s1A/7bz8B96QAa9TrEEwLAoAlrbgjd76NYyMP55v0wrtsXbQyoOCUNumFgbflMs9uufXF2/voPZSn1gK5ZN05smikKYpoeWSyWGxbCXhuDIw/Bfe6nqDWayGUdhTxjaDB1CqYZuayNtY0Oukd+jsHhBxEyTDAyQzmUKbJFh+hKcKUADN36srgvEEaJu7hRxpV/on/oh+j/7SnUejoKWUvtzZga48su+RwC8Yi56JhoeiZ6bx/mnnsQnDtF1zsqh0SmyBaZSleMIAUQamFkltLMVSsDb+E4+o//AN7SO6h7GRQcHVkqdgehaoVVcDoW57yQgpkT5FkPbPQ/eg+DJ++F9+4ReoJ5IWgFgDSiKyaepZRiszmm273XD8E/9msMBgO0fAuTWR02U6FD5SZbS06iaCeJbBqPnh8iRzA6Jxquifx6HbaEo3kBxq795KO9kYHxTnWYIyHRv8Cjq44dQPj6QQrUsEa3j9sa+rRQlG/0QxX/nucrt4tyRkD1fVpYsHWONQLR0Rooa5F7+ZcIGh/D2PMg1UQhTLSOeoCm6Oid+C0uvPA71P0Mat2AgkPQMHj8k1ZINfyLhwqQ/PGnSABJcprsSIxLOR2TrzyBy/QMxm4UEENKAeh0+6B6Fq89+xgaLcbKYIUjnxIaS46bdC4ZD8VFPTpLAQY7AnKtR3k0ZOLwQXzlS7dCN3k6YkqTMGDR0fMlTFzzHSYqc4T1PRy4zBv6kUVFS5Iz2fkpreLlHtkrMkSWYVoo7NwLs1hm8RzWh9QDUseNjI2r73kY275xJ1YW3kD9g1PYqCzBXVuB1+sSB6sjN4ceBSdHQIDQFVJyNSrRDJOV16AROdjFEsZntmJq7gvYtOM6FLd+jvnN7JV3RkxDADJB1AGFFzZ/FhNXzNMC5kCvA6+7ge7qeVSPPsN0zyL3+avhD3q0jt6hkzW6VMB3//4Owm4X5T23wSnNwsrmYTo5ppahgAc++SVBRuhiALRKFSGCECDCqtMie2ITsL4Oq9akhW2Mbelj6uvfhUalQmG/h/rxv8CrrCpFWb7I7Mmy8pQAvYj+LZRDAMwTdUZHGFSWy5hut2a3oLDra1h/4wQar70Mt/IxSjfdqWSvPv9HdBcXoFmM867rFa8KFT14CYm8kekhAMUpWUsG0Rx7ipFFv7oMv9NCbvs8/PUG2gsn0T3zD1Se+o1i668sU7mJ3PxO8uyA++EijFwe1jS9kBiUej46GQmwFIDojBJLejIgBsauv1JB5clHEXTbUSXjG01KnyTcoFZVjNIX6rx/Cp3TzAMWJD07hpn9P0amNMNckhecYhkCioZyrRkhQctHeAWwJKGesWBNluCZZgog6LRVfLWRm5KA0HNjDFd0hzDzE9AZEpEhhg0dECOJ1Y4C0JTy2GWKTY5mvojyHfeqRJMYd88uonH0WR4YX3lI5IiFum5jcve34Vy5naejrxJU4wtNWS88sULRQUrxpIWILK66/ShWYYoesUDOtlGYQP/CeTSOPQe/3WJBmWIY6BU+0pe5OteExyhMqj1yrBM5SRvrYHWKKAXArH1LnVPqVUdRQhE/UtB755aw+ucn4K3VYG+ew9S3bpEkUY/0ZU7WhEd45ZaS7E9asUl0iK5LAASa/3yzUW+qsMp7W1yVPPSYCJcT4FBR6eZ9tHpSFS6xUvqlm+9Sa8IjvMrLyX7VMp+It9moNUVXAiDNAbmjVd5/9YAeej/zaZmgjtzGfxYlZ9tVKO/7EcypTSovxNUqPOQKGPMM56e/tx9efQWZ2c3Dch1rkoSlbHieeyC5D8pSCkAGrTPtXyGszk+VyrcLCD95/4rvePTsLXNKqVRJfXwcmctmuYsX0vG8qpxyCmz21U1YvBjnmsGbq8Hq01itPt06Sx0jlGZjMicfJiVj5gHbyd6XGytMSy1IBCU8qpUYswQLqZIs3xCXEPOIJ6TTXq/13O4jq37l0z9MRvcvn/wrP83MG2jftYyGw3vS6HLcT3L40jW5itBprgb5NPP4abZ76T8I+P8UPgEH2boBMAOG0AAAAABJRU5ErkJggg==',
  'icon48.png': 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAAXNSR0IArs4c6QAAAERlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAMKADAAQAAAABAAAAMAAAAADbN2wMAAANBElEQVRoBe1ZWYwcxRn+unuOndmZnT289q4dbK8PfAHhChhsWIfESriCFCRQIvKQSIjwkoTwYCQUFKEQsASWorwkCkqUgAI4ErchiQ34AOP4wEAwtmOwMca7613vObM7M33m+6unZ3uO9Tpx8uaye7q6uuqv7/uvqq4FzpfzGjgnDWhnN9rTBj7dfQUca43rYKXrOinPc89u6Fn20ohE16M53cAuGNGt7Quv2gdo3nTDpyXQd+idG3R464xIbE26uTVmxBLQIxHKnWaoEWWfEklNB2xrOixw2ccx88iODJmObW51oa3vWLrqzTMNnBKF5x2I9R8eejgSid2faZ8d0eMpaLoAn6aIKiMN8PoOYeDlxwm8iLZb7oMx93LWC4A3rVLhuTbcYg6jAz22bZtPzFzS+pCmrTDrzVyXwLFjxxqSxZO/a8o03xXLdFDjcc5LbVbPHR4t7wyDSnfh7P0Lel/9FQb7TiJC5Sdb2jH3pnthXPM9kouDrsjOocGhagBSo9VckjdH+zA2OvL0RHzO3V1dXdRAZakzFDj18Y7H0i0t6+LNs6l1gjoLrQkwL9sP+9VfYHDPK+ifAFoaY4jqGvqyRbQ3eGi/uBvR238JrXmOskwllDpPtKbHoCuO9CA7PLx+1vLrHqjuVUNg4MjObkM3Njd1LIjq9GPvTOA5WgNVHGuAc/BN2K89ivEvDmPU4Ti+aUvqMAiif9yBSzlNhoPMrDmI3PwgjIu/CVimb9kaFJMwNcpxabGxvqOW4zpr2xdfu23yLQM//LBx40bDsawH022dJfDTZBpax+M/a8uvYT37E4yfPIIhO4Z0nFZjiRmaciFxo1RMR86NIHe6B+bGn8Lc9BjBO3Q7xpUoSVywziUKFEUKJsEmGJXw0k8F9+EjOy9zNWNX8+yFMfqOLzDcO1yP0mVGemG9vh7uPzeh4OropdvMSRnImh7Bg0R8GXnbw1jRRXvSwClao5lhkNAdaAtXIXbbQ9DaF9Ea+bD0qjphkuxIz1FT9+yVLYuv3R90qLAAc9fXU5mWmKb5fi/arf3HoQTvHtuL4h/vhvvByygiilME39loUOMaBHAyyuRbUmwiosGhMW2XccA+g8Sa9+hmR3ag+Kcfwvl4sx/cEthqkAwMX0yoxJTKNMcEYwBe7hUEXFdbaYhmS/98E5TsKgJpFQlq+92nOfHdjPbDMI0G9OYczKB2k1ENOdNVd3GbciGuxhjfWbQM22eldJJwkddoitOfwXz2Ptg7nqSSmZ1KyiuPVRUfkWATjOF34WlI2m3U6/okwcvCZE7AfPFnsJhpNKugtNibdTCLWk0RoMNuWRJoJBHhGxSpSwzkSYD/EWVszGrUMVwgCS8CzbVgbXoUFmV75ji8UvIQ//cvSmJdsAnGQK7cKwgwZ5XeyeyhS1Lk4HGYz/wYzp6NXPIJxtGUFjvo84kS4CIZCLg4XUZGh4tYROIix1iQwJP0OpMkRkhi3GIuk0z2/iso/uEHcE9+VHKpSQxiA1XKGP3HSgLSxn6isYC95Hf3+Hswn7oH7pG31UQ5WnqYLiBaVGBFNlGNEkwjfT+Yy5/C/xWZmQYdEzQBQ0F1iTDFzqT1hMQQ5WnRGLwTH8B67j64n+0hidjkYIUpLNGv1xAQLGUEFOAcfIOa/xEt8LkCLxONFByI5gW8aJNKV0EqwNJxapPP0ha+pE2CWe4mLWVwZtl1CN/OtIECA39wgiRoCY8Ll/nUvbB3/Rkety+yppQxCbxQqbO5KVHlQGf3c3D/+hgMx6Y2ohjgBOImbQxYmbBY9FRmEd8vULMmGRwZdJV2RePyzLBXrsNHBcOml46zrwS8EJSsJSRk0csWPAwwzbYnI9DtCTivPUIheRirvs8tCjHUMW0NAXEdSZN4/yVuCx7hZC5G6aODE6ZyG9GaRWCSFh25s3sAThQj9TMV0aWUYIyQYEiRjIYGlW65YnP9ENdqYmJo3LxBWV676jsM0aI/OPRbQ0DjhsztPYTPn38cn56YQM42FGCZkPP4pYRCbuIS51JErljFJiWxqojLmg5OMrtJ4DdFPcx7YQPmX3ApjJldNVOVMQVvZNnuObgXew58gmFTh02LCEjRlGhfXezM6v+siCy5ZB6RL3e5aGAMFTXsO9KDz/czgUiKryo1BFzbRNOFV6N54aXMyXl4/MhQblU18P/+SMXJB47Ltadp7lK0rFitnqvnraHkMWDTHfOw+oHf4/j259Gz+2/I9hzlGjZGx6WJS6uxqEjlIGrqv7cHVaz+yw8zvePwJmsRAzuZQtMFizH7irWY1307km2d8CzuV6pKDQF5L8xjjRksufUeLFx7F3J9xzFy7COMHD+IbO9R5GVHmRvh518BDgmrSblvFwCVRbFjEwGGisSZvy3R+bEUZYKLI5bKIDljNlIdXWietwzNXSuQ6uxCNJFW22nBVOMulFmHQEkb8mXl5tXeRzQhQsVRHbPIL8MJ2PksCtkhjH92GCP7dkDLZBDp/BKc/DicYp6TkhhlCHiNaUZjbEXiCWo2DavnBNzRYWQuvw6p+UsQT7ewvYlfokkYXAekiDJcpk75RpbirziVipD2GgK0JDweBqilW/VnjWnChVV2mUgiqUycaO2AuXMHUlwfdLeAzLL5aL7tRtVPvqTCRUiIuJFtr2P0wL/4zcuNXW8/WtZ8m+hk70SynNwpyldjLVCPyhNs1aWGQHWH8HOZlPgrSbqFPMyhU9QU3YdaH9zyAszhfrR+7TboJBm4lErN4xMY2vIisu/tpDW4ulLD5lC/spjWkKiPLjR54IyhJlWtdStlAlKd7k73MAiy5YZbCTah3EWjP2f3vYNTz/wW1uAANB6/yCV1aVPg2UdcSyfolq/eoojKQcC08wV4qhjUsYDYKbiqepcfqQ8ViBpSl1wFozGN05uegz3YT8BRFE58SsC/QdvNd9I7NL57FtbpU+qdgI3OmIUZN92JxKJlzCzcGarTDLqcgDxjqX1fh8CkMmplSRqlvzIjFI9/ou4S2AI6feV1GH3n73DHc+rZGhpA/8YnVeC7hYIPngB1kk1fuZpWsDF+4D01hexC47Pnqj7KTWsnVjqthT9FEPsnevW6+7YZeuNl5SoSmOUidVlG5WIRv/d46hDU/QpPGBgrw1teUudHqo0/4lLpK1ah9RsM6KmsIGLrQKpjAfaawt8EnMsskT96iF3kw8QHq4CorDNJQLWVyKh68KPWikokIktkimw9xo3kVCTqMKhLQMxYz5Ry1KrHG5C+7BqM7XorgDR5pxUkM00JgIQkO6mgnRylFiiRKbKr3wXdfDyVxOVdLYGgT3APJPCuhFDT6au7kVz6ZaZC2aOzEJh87I/t2Y4cs1DgRv7L0C9dJbnsUjR95Xq6TRC0jCtZ5DItpbZQ/4pqyNqh9hoC6lNSnWrXYSADpZkmNjLNvguJXH78ZP+xFbn970qPSQsELhRyCekTbW6jEtbInqVkLKpGUqkSLgLql3qbylAUcpCuj4tmFFdOqshMcecmSGlM+Iy9+waGGdhBPteTjYi0tZfHS13aFFoClb4yhrrnGFpCvo6EpFIOBda5CyZlNWJktVwqCNARdsk5ZD2m5RGliswhrpLdvR0jb23yWwlC/Lj1xjsQ77yAwOhivKTeetMdvo8LUBYZk929TcmY9O86yEtsBJNgE4z+ZP5vBQEjGtkykePBILWihCqtUGidu2yrZXGSvY0UlZUEPBev5JKLJuND3tk2khdehNZbuLCxj9r3sF3GqgWOsmS+M/4jJsEmGGW+oFQQ2Lr/iw9t29rG88fS+zNohNPxE4mLT4QfHUVqN0HwdyAh4CX/y9BQkRU3ISTYR/rKGFkARQZ1W1dJZcVRju5ZEGyCMSTWd/dwQ+/B7d2xSHRzPN0c9c9Iw28n64JPFrLCscPIf3KQWekSxOct8t2GoIZeeaa80iaXX4a2b33X93du5GQVnzj0odpKNHRdSJwqGiaFV9XkFLuYHbFM21rbuex6+t1kqclC0qH3420bGqzCOi/CXSLNW6PO0nhxtYYFS9GwaLkCJ1sMKepcTrld0NG3pIot9onPXYD4/MX+GLWwTTUDQ1cWTP5pyrTMDZ3LuyvAi/QKFypNh0LC/Xk2m30aPJuhMwcoWCeQ8CVeK0FvFUs+7wOVAQ0LlvCkLapO2xILl1bIkJjw6EJyV/KUvwVj5R5059zEIFgEU9AcvpNi/eId4B/5tNMPG5Ho/cl0U4SbZ5UxRL+ctf6gcKsE+amTqiXKv8qIJqcvonGfiA4GbXbMdmzriZnejIe0Ff/BH/nCE/Ud2HaDbhjreKC7JtHYGNO5aKmVN1ikwp2r64wFVehq0xUfN7/8uLjlx8dN13W3uo6zvmNF95tnGjulBaoHDRx6+0rXc9ZQjyvpVSk6cHWXc3zm39MM5Chkl64ZW9uXrt57jgLPDz+vgbPRwL8B5snN7fu1HFoAAAAASUVORK5CYII=',
  'icon128.png': 'iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAQAElEQVR4nOxdaZAcxZV+VdV3z9mjGV3oGB0gI1ksAnEshzhsFgXrAzALjlhiHQaZ6w+O/eWf6z/8hIgNsAHjAESEHWgD1l4wDliQkDkEwrIRQgjdt0YjTWuuPquryvmyKmuqS91dmTVd3Y2mv4ie7Jzqrsp635cvX76s6pKhjRkNGdqY0WgLYIajLYAZjrYAZjjaApjhaAtghqMtgBmOEDQJYyd332+UtDs0TV1taKW5ulZKGroW0nVNggsYsqwYkqyUZCWUkZTQKUUJ75RCypvd8y7dCE1AQ409emLXE7pavEfN5wZ1TW17HwdkJayHY/FDcjiyqWf+ql9AgxC4ACaG9q8qFTJPq/nJ67SSqlT6DOkVQE4cSG/ACmnUheoEDNB1HYj4QVOLQDxexU8pobAWjnV8GIomH+ucs2wXBIjALD08fGhOKDv2eiEzeo17WygSh2iiE8Jx8orFyQlHHM0xoLx5F26ddAhQ8xlQc5NQyE5AqZgDN+IdvR8X4113DQwMDkEACEQAo8e+eKGQGf+J082TMQ/inX0Q6+yFUDQBpiGkdukoS4U85CdGIDeRJl6iBFO2C+vRZNeLPQu+/QDUGXUVwOjQ3iVadnxzMTe5kP1PDoUh2TObvAZonZ0uQ7Pq6pZfQXHzr+j/Ijc/AuGbHqnr/qdbz4wOk9dp0ImXYIjEO44qia6be+ZcfBDqhLoJYOzE7kcLk6NPaaVimP0v2UuIT80FSWqdMV0//BmohPj9f99G68mw2bZkRIae2x4lQngYWgWGYUAmfQoy507b/yPDpRrt6Hm8e/6lz0AdUBdmxo7ufDI7kX6c1cPExXf2XwSRWAdRtOFwdFJT66Utv6a9/tBoCTJFnbYViWfvB3vDVAQRIoJWaC+rl0icMH7mOKiFrG3zRGfqqe6Fq38O08S0BTB6bOdzufH0BlaPd6aga2ARtNLYqh/+K3X5Gun9wxmNvhADSYUK4NA5083i+8EeMzWCnsAcFlrnPMaHj5H4YARsW3elnu9ZsPpnMA1MSwDunp9MzYGO3rmtYi9aqpt/TclHOMlHoADw5fYItggwNlj3cEudz+QIDglTE4LpegLfAhg7uvvR7MTw06ze0TfPDvRaAXSsJy4fez2Cke90+asGIhW3MWEwmN6gdWIDDBAnR07a9UTPwGN+YwJf2TiM9gu50adYPdk7p+XIz7/4oE1+RjXsns+CPifBSLzzvdtToJDw1SpAW6PNGTD4Rk7AB3wJQMuMb2bRfoyM+ej6MWJFYGlYZTPqSBSS7wQjE4M8hjIBEFE4ez8TAQqHgYmg2efH6jjDwniL8kG4QE7AB4SHAEzy5MZHforvw9E4pC66BFoBbpfPwHozc+u7hovnuXgEko3BoDswRNEwr8HQSkNC+vhee3YQ7+r7rWiySEgAw8O75hjp0RMkS0U9R++8ZSSVm4Rmo/T+sxVdtJt8Vq9EKgKDQQQGgUwQzqDQCRRAaN1D0GxgKvncyf30Pcm26lKqZ/7AwCrutLHQEBDKqq8x8nEcisSTVEGY52lWyUs++x8SWol8BH4OhwEkHz/D6kwYTuAxiy9taPr5R0gHZPEXcqNkiq+DALgFgKt6hczYtfRLZNUOxyAclnBEMsclw1F3l/XfrtFAb0NN8pFsJ/mIauQ7tznzBLVEgG3I/tflZmzQ4PN3lsgFcoIoZsevQa6AE9wCUAsT9pQv0dNP5Of8qgTnjyZSYNux1xdI79Nd4z3CSb7TdbOAzj32u8GCQefnmQicMwMn1C3PkjY9B7ztr/t2wgXlhLXHwZUXuAVA0pHX0S+QVb1E9yyg8gPDTFDQsjH10pZnq07JnNM3N/kswveC22Ow/zljiErANqEoG20PVk90zaLcIBhXPOASwOixXU9opRK1DC7nUjABNqjUj/yVGPhnoJLeXwll5Dumewhnls8LzimhEzwiQI+U++Ua6qEabR8sGTfIFXIGHOASgF4q3MPeR5PdVH2GOQBZZbB1NGw1l49wJnoqRfhewZ8bzAs48wDs/14iQKjUSz3bMPuweizZA5U4qwUuAaiF3CCWoUgMwpE4oNzoZVsSE2BwdY2Mrdjzq4FN1xDVyEfwku/8bCWSnYmiWiJAL1Da+mzg9nHWQyQvgxwhGGde8BTAueNf3M+mfpF4hznkmDGoqbwA69jrq7l8hBf57DMInvHfCXcw6ATGFzwiQC+Q++UVZPj6rCH2wnqYcIRAzpA78ICnAAxNv4O9x6RPI4Y0HO/zaDiyjFsNPOTTdC5n8OdGpWDQCV4RINCDadYsIWj7RRyJOSd31eB5X4ChqavtD4djdk46KJS2PldhSlUOJ/nUJXu4dz8CqBYMOoEiwPyAM29QDejJsJeGbpzW8r0nkCMGJ3fV4OkBdE2bi6UkK6CEzeVTyUpFsUu96lUvbnxImPxaRmeZQL+oFgw6IeIJ8NyKLz8ExtEdgdgPS7wGE7lC6LrJXS14DwG6Rn2KQnbsXJGyI9A61DGjVnzpoZouH+F2+17kTxe1gkEnRETAprMohqDsiVzR/2ua50KN5xBAVEQ/Q5MMaA9HZ0DhlY0IPrar73u7fIR7nu/l9nncMg/YtI+tD1SDyHCAwHPGvSnOIaFO9mUJIcZdLfB4AMk8mGwejWWgwMpRO+qi21udfARLHvF4FBQBT56AYer8/dmv2nbJStMbHPdZ8t8cKll/JAOmpEhmn64673YcC9EdesG9sCMyn6+LABzBoJcXcB6T2xOQoBftEFq3AeRFV9bHvgKX4fMvBxvmH1NwVumjrpFx3g/5dJzlJH+6wZ8bXlPCSp9nnqDSKqIbaIviyw9TMUzXvqzOC0EPMCUue/4pUMcTVTfyXUnjJp8XduYvInSpQ03wTAndcIoGRcBzDmw4DN24wZd97Tq/AxAQgCPK9ANt6/NE4c9zfdYv+ey7okMFD+jl45zDgPM7rE1CIiB2Vm7cAL4hQJNQN5EcmWeRUtv6G27yWSSNxvNDflDgnRK64byeAK9HrJVTYEBbYYfxa28RCAnAzDdbJWdd3fgIHdt4wG7Q8ErwVEM9o/9KqLU+UAvO88E8Bo+IUARFMlzqh3cI2RvEmibqAcw/EmcdyecJ9tCgtHe0MPnOffvxNNSjWdcp8E4Tacz0ysNgHNlB67z2F4GYB7DmmV4lRvoY7PGSz5va5UGQAvATDLq/j3cj8WYNGdAT4JDAa38RiA2yLPVUo6Q3Yr7yCNfuRBM8XvsKknwGP8GgGxjbuG9S9QKLoZQbHvTmQQBiAmA7r1L6Id9PgochnZvqifM6zVPZn1Y9vzeSO78H98X5nSEeq1Ay6AuRiotPOZ3DCYqJa4bgFAGiGh8CqNvPxGl/EYv00Y26p3lOQtM5s3eMVPhfEBDbd22RpeJTPdopLPZ/JhinCDAG4vGC54lgmuAWgHVlup1xdJa4vMlDPir9MCE/X9IhJEu2FwiS2GbAeT7l51YuHBQECkQzzAtX95wtwoKuEEf62IwHlBsfrMyHwFSAWwBmgsmRi7ZK/Si6/Ucrfof16H2WW77QiJ4u0B5lNimY3qAnJkN/gnkLpeIQgx5XXnQFeV0O4OJFJB8g4AGcmcCpEhsCZSeltwmfJkbzOn2ZMG25PGVOIZelpi55x3gr/O/PgLRwjfUfRz6AE2IewBFs4jG0D35Dpno7bNLbhAcH1qmwdIoBOyCKgA0BlB+B/fryAFhof3mBHhyj7n0ckXcb9YPT3stgB823UC/AJgPAD8H5S1nOCT45UWiT30Sg7d/an4Xht1kAHuRagLXezMq/ffl12+W3CL48ctrFDz+ErwdgZWHiHLTRGjDwZ2Vd/PBCzAM48s0rfsCX8WsjeFy8/gFw3zPIC+EYgAmsb/nlsOre/4Q2movF6+6GBdd/3/cVAYKp4PIZ5tLb7odE/wLYvelJmDx9BNpoHORwFFbe8zgM3vpjmxNJKANgQngtwK2wuZffRF8H3/09HHrvdzA51BZCkMBnLAzeeh8sIcRHu1LnbQ/QAxg1rwkcvOVe+jr9xQdwcvvbcPKzd0Ar5qGN+mD2ZTfC/Ctvg/lX327f+lWdD34/4CmYU19uoXvDW8M7++ZOLTuDOeIY9EYEx1qEY/vwFx/BxPF9cGzbmzBOyjb4kZg1D+atuRV6l14G/SuvhhCxv9u+1ew/mT4Fxdwk3c/clTfV5FhIAB0pz3sNq6JIpo3pA5/D6JGvYPLkQTi7ZzsUM2PQBj5UI0JJ7pgzCN0LV0Bq6WoigPngFyICEIoB7AtOrLUAkXqks5fGCnP+6SZ7e/7cEIwd20/ihoMwceowZIYOk2DyKBTGR+BCRDjRCcmBhYToRdB10XLyfgF0zlsKHXMXC9uzZl0AQgIwrDtQqKQMOzXgux7rnQ3Rntkwe/V1ZYsZWjELxfFzJNmUJgLZS4QyDPnRM5AfOwOFsREikDTxKOXP1WkuJIgSgWNQFu3uI69ZEOvuh3hqgBB9CUQ6usn2FOkEPWWLaex8wTDqYk9WF4H4LMCVcQqijg+VCvUnyBRzPvQu+XbZ8Q21CJNffAaFoePkhHVQ5swDpX82lLKT9GdT8ekaWiEHJfLCIFRXC/QRbXqpSDNmKBpD1/HWWXvSZF5NK9PgSlIUenct3mdPH2VHpltKJAaRZI/5GzyxBB2P8VU8dgj0s2fJ9giE+2ZDchVZn49Eodn2E4GwAJjiDGAux7wAYaoe3PbiySMw/NpLoE06YofPAeKLL4He7/wAIv2zG9K+0tnTkP7/P0Du8Ndlthn98B3ov/M/IDZ/cVPs42cIEL6akd17Zt+TZv86RfDbz/xhYzn5FpCIoVf+G7L7dwfevtyB3XCKHMtNPkKbHIezf3ylafaxtwtAOAZoFvIH90BprPoClJ7PwfCmFyD1nR9C55XXQxCY+OwD0vP/t+ZnsI2Zr/4OiRWXwTcB4ncGWaXU4HruCF8eAQka3fKnuh8f9+lFPoN6Zqjh9nHWRSDmAay/RtmhGlOXZP6mjm17D3QSBPbcdAfI0ei0jo/7Sb/9OmS+3AG8MGiA6e949aiLQCwPQHcvWWVj65F5C0AEE3/7GErpM9Bzy/cgOnu+r+Orp09A+r3/g/yR/SCCqNXWZtlLBALXA3jfkxZkmVi2EjpWXgEiyBHihl55GjJf7xQ+XpZ85xT5rij52MY4aWsz7SUyFRCbBUjNLVPr74bOy68FEWDe4MzrL8P4p+9zH2d8+/v0O/hdESRXrYHU7Xc33U4iTkBMAIb1p0mlpIQhddud0H3NLSCKc5vfgNHNb3oeZ3TLG3DuvTdAFNimWXf8GKRQqOl2An4H4OfewObLu2fdelA6uyH9jtDjcWDsky10mtb73TtBSSTL9qtns3R/mT2fgyhSZH+da/65bH/fiO4PgvcF4F9jKtqo3+KFj3oHGQpCPSk4+8bvQM9leU+DElwYPkl66300WMP9FYeO0V5fOH4IRCDHE9BH9hNfugLsZdkWgFxfWQAACH9JREFUsI+AA/CWi70cjE+n6m2dp4MyqCTSP/fuHyF38Guh70myDH3/eh99P/LG7831AQHEllwCqVu/D+FUP7QaMmTxrEjWRBB1ux4gbD+ezCG5FimRvFEyXZvY8RE0Aslvr6WxiER/krX17JEhK6cqpwCE7w0EQ7KOE1yZO/AVccsniDvTuM9bJit1sYsGIS/oxkURu2gxhDq7YPyjd7l5wRXGCMlFxJd9qyH28+zVDvi7O9iAQMrSuTTtybio06rIHz9MX36QWHYpTUxh7EIRkB1FYoD6/ZxmHXCOLLG2MvnTBZ4bnmMrQUAATF7BlLl9X5JAbg9c6MBzzKHIjWDtyQsBAVgjixRMWTx1DGYKiiePBmZH0QsChO4LoPlmCCp2nVkwr+QJyo781hReC5Cm3ta1Hp0rttr3TUaEnGu97eeu80J4LcCwNWbUtR4jU6Q4Sa5c6MBzjJPZQL3t567zQvyaQEtjQZR4YSdOlS5U4LnhOSKCtKMIGva8AB4oXb3Q98P7IXlgDxRPnxBOzyJwCRcv3CyNpqGewLl7fOmlIFmPzhMBpp0xERQjawa0jQHbUcQJCP1CCFtsoCVYQUcA9fiyFWRIWCH8fT2bgZE/vVp38hG4TzU9DH3r/w2UZDLQ859uXcQJCP1CiClca0XQMFqqrmcmKfn5Q3shKOC+R956FbRMpuXO31kX8QA+rgiS7IrkqjdrO+35b20KlHwGJgK8fqBVzr/ydj54CkCSZFNXhm66AFNuYCrPsMYz69WE7Rr2/LdebQj5DFOeYLLp519pO+UKprirBW8ByDK9A9PQrZ+EcwnsvMRTA7djz0//eVNDyWcwRbAJjFymfEML2IdxJVvc1QKHB5DoGeqauVP3c2qbVTd7vhj59ircND/DwESgk5ig2fZw1hlXYHFXCxweQDll7ljHZ9FCUE8OF6nrOez5/yNEfmzwYjKN+5bn5/Az+FleUBH8GT1BNrDzFakjT/YQYHFXC54CkCV5J3uvFQv2uNOsl5+eH1t8MaRu/xHXHB4/g58VFgFpE4sJmmofwlEl7qrBWwBy6E32XlPNnTvizoaWRtZHzyfk963/EcgJzyep28Arhv2IANuGcUmz7INlSXUIwMFdNXgKoHfJmo2yrFCfouLOUWksCsV/NqhuEGWP+CAfb9SQEgkA3smxdTyZfIeKYLGgCN4iIqC9sLH2YfWS5QGQM+TOq81ceQA5FDqEpV5SQdNUMPPNkj3tbER9fNsWfz2fZO3Y/rjgOD71BOvvFvMEh/fStjbaPvgX+dE189fbGWde4BKAJIc3sfdqPmtFnkZ5BBpknawJTGzfCrywe348UbY/MDi8gOv4cpyI4F/uFvIEtK14h3Cj7GPV2aXgbs5qgUsAs5Ze+QtZUejcQi1kGz64lSZGgReUfNJr6Zhfbb9ecH0evQgKSsQTlMZHG24nyg22l3CFnAEHuFPBshL5EEvsjcXsBJjSA6s0Aq0rsThXG82efxe9Y6f6/jhQoT00JqCeYDnXLpR4vGH2ob0/N2GvnjKueMAtACUae4y9L7izX+d1LfeYO73tUiRG78SpBSTG7vme+/dC5e/LLCbwGA5iS1bQNru/77V//9vLOXFy5QVuAaQWXrZLicS24XtMNeYz42Z0bkCV0qjr9q7rbwO5iidA8nutMb/W/nlRq31SLAm96++q6gmwjV03fLfu519rO+XCSv+Go/GPkSvghNhqYEi+U7KmhPhTpLpaBCsRFXgZmTUA/fc+eJ4n6Fx7A/R97z4asXvthxde+1FIYIjHxGM7gW3DNkb6BhpmF/z9Q/azsMiNrkh3gQAEzGJi5MD2F0i0+VN8r4TCkOieBY0G5gQ0knoNdfUIMTvx0bsw/sn7NT/TufZ66m34G2PQgE8h3kfy+JHIIJAdOwtayZz6RWLJ3/YtXfuAyPeFrwnEA8jhyFF8jwfOT47RPLSpSpOMoOtyNAbh7l56qZXI93n1LtQe8gqTBST8hdBGnT+r5zNjNvnIiSj59HvgAwaEbyaZJnpknHqY8YA1H7XKVqzzTgNatf3Oep7MxDAng0AukBPwAV8CmHPx2oPhSPRxVscxiI1DrQweF90MNy4Kt72RC+QEfMD3zaGppVc9E4oknmL1AlEkvqbmqK1XRhct9Tyv2KJlLdt+LG07W0AOkAvwiWndHdy//Kqfh6Ix+7nxqMo8fQiEFaK2WBnunwuJlWuqng9uC8+e13LtZmV+crys50eI7ZEDmAYkqAPO7Pv0yVIxaw8JODuIJLogREo6dwbr16wBWqI++clWGP/4vbJz6Lz2Fui6el1LtlcvlciYP04Xexiw50+XfIA6CQCRPvDpo2qx8JSua/bzzfF3haKJjnoepm7QJsZAHT5lRvGk1yvJTmg9oMufLFvkwYAPx/zpuH0n6srM0N7tSyQobtZVdaF9ALwrhgghHEtYii4/eLteuY4RPhLvvDtKDoePGhC52W/AVwmBdM2RA5+8QLzBT0jj7RhDkmRMU5JXjCxWoJOYcnLt0izxaSZqIU9eOWDX9VHbybJOev2LfUuvFp7neyEw3zx86NM5ckl/TS3mz/ttV3wki4KPYwmRF3nPnoNnghnkwq9j/h4vsMFkDn2sTYVnICnh6DYIK3cODF41BAEg8ME5ffTzVVoh9zTJWV+nk0x1pc/QzBYRgUwzexIIJe6/UbAWcfBiEUK+UWWFithBk0ORD5Vo/DGRhR0/aKilz+7b9gRxbfdoWmnQOTy0Ybp54g0PkaFy06zl13BdzFGX40KTcPbg9vtJL7iDCGE16Q5zDd1Ikh4RIgK5ULs/Bd6uRTxeSZKlDHl/inT3ncT7vTlryVrPCzgDaQ+0MaPRdsMzHG0BzHC0BTDD0RbADEdbADMcbQHMcLQFMMPxDwAAAP//vhUeggAAAAZJREFUAwD0lgjDjEw33gAAAABJRU5ErkJggg==',
  'manifest.json': JSON.stringify({
    manifest_version: 3, name: 'Agent Desk', description: 'Lets the agents of Agent Desk use this browser.', version: '1.0.0', minimum_chrome_version: '125',
    icons: BRIDGE_ICONS, action: { default_icon: BRIDGE_ICONS, default_title: 'Agent Desk' },
    background: { service_worker: 'background.js' }, permissions: ['alarms', 'debugger', 'tabs'], host_permissions: ['<all_urls>'],
  }),
  'background.js': String.raw`let socket = null
const send = (m) => { if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m)) }

async function connect() {
  if (socket && socket.readyState <= WebSocket.OPEN) return
  const config = await (await fetch(chrome.runtime.getURL('config.json'), { cache: 'no-store' })).json()
  if (socket && socket.readyState <= WebSocket.OPEN) return
  const ws = socket = new WebSocket('ws://127.0.0.1:' + config.port + '/ext?token=' + config.token)
  ws.onclose = () => setTimeout(connect, 1000)
  ws.onmessage = async ({ data }) => {
    const m = JSON.parse(data)
    try { send({ id: m.id, result: await handle(m.method, m.params, m.sessionId) }) }
    catch (e) {
      let message = String((e && e.message) || e)
      try { message = JSON.parse(message).message || message } catch (x) {} // chrome.debugger wraps CDP errors in JSON
      send({ id: m.id, error: { message } })
    }
  }
}
// traffic keeps the service worker alive; the alarm brings it back if it was stopped anyway
setInterval(() => send({ type: 'ping' }), 20000)
chrome.alarms.create('connect', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener(connect)
chrome.runtime.onStartup.addListener(connect)
chrome.runtime.onInstalled.addListener(connect)
connect()

const tabById = new Map(), idByTab = new Map()
async function targets() {
  const list = (await chrome.debugger.getTargets()).filter((t) => t.type === 'page' && t.tabId !== undefined)
  for (const t of list) { tabById.set(t.id, t.tabId); idByTab.set(t.tabId, t.id) }
  return list
}
async function tabOf(targetId) {
  if (!tabById.has(targetId)) await targets()
  if (!tabById.has(targetId)) throw new Error('No tab with id ' + targetId)
  return tabById.get(targetId)
}
async function idOf(tabId) {
  if (!idByTab.has(tabId)) await targets()
  return idByTab.get(tabId)
}

chrome.debugger.onEvent.addListener(async (source, method, params) => send({ method, params, sessionId: await idOf(source.tabId) }))
chrome.debugger.onDetach.addListener(async (source) => send({ method: 'Target.detachedFromTarget', params: { sessionId: idByTab.get(source.tabId) } }))

// one window per profile: every new tab joins it, and only a profile with no window at all gets one.
// One at a time, or two first tabs would each make a window.
let opening = Promise.resolve()
function openTab(url, active) {
  const next = opening.then(async () => {
    const windows = await chrome.windows.getAll({ windowTypes: ['normal'] })
    const win = windows.find((w) => w.focused) || windows[0]
    // a new window never takes the focus: agents work behind the app you are in (Open in Agent Desk brings it forward)
    return win ? chrome.tabs.create({ windowId: win.id, url, active }) : (await chrome.windows.create({ url, focused: false })).tabs[0]
  })
  opening = next.catch(() => {})
  return next
}

// A screenshot of part of the view at a given size. Page.captureScreenshot with a clip resizes the page on screen to
// make it, which the user sees as flicker, so the view is captured as it is and cut and scaled here.
async function capture(tabId, p) {
  const shot = await chrome.debugger.sendCommand({ tabId }, 'Page.captureScreenshot', { format: 'png' })
  const full = await createImageBitmap(new Blob([Uint8Array.from(atob(shot.data), (c) => c.charCodeAt(0))], { type: 'image/png' }))
  const k = full.width / p.viewWidth // captured pixels per CSS pixel
  const canvas = new OffscreenCanvas(p.width, p.height)
  const g = canvas.getContext('2d')
  g.imageSmoothingQuality = 'high'
  g.drawImage(full, p.clip.x * k, p.clip.y * k, p.clip.width * k, p.clip.height * k, 0, 0, p.width, p.height)
  full.close()
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/' + p.format, quality: 0.8 })).arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192))
  return { data: btoa(bin) }
}

async function handle(method, params, sessionId) {
  if (sessionId && method === 'AgentDesk.capture') return capture(await tabOf(sessionId), params)
  // DevTools' Page.bringToFront also raises the window and makes Chrome the app in front, taking the focus from what you are doing.
  // Making it the tab its window shows is enough: a covered window still draws and takes input (see the flags Chrome starts with)
  if (sessionId && method === 'Page.bringToFront') { await chrome.tabs.update(await tabOf(sessionId), { active: true }); return {} }
  if (sessionId) return (await chrome.debugger.sendCommand({ tabId: await tabOf(sessionId) }, method, params)) || {}
  if (method === 'Target.getTargets') {
    const [list, tabs, win] = await Promise.all([targets(), chrome.tabs.query({}), chrome.windows.getLastFocused().catch(() => null)])
    const byId = new Map(tabs.map((t) => [t.id, t]))
    const front = (t) => (t.active && win && t.windowId === win.id ? 2 : t.active ? 1 : 0)
    return { targetInfos: list.filter((t) => byId.has(t.tabId)).sort((a, b) => front(byId.get(b.tabId)) - front(byId.get(a.tabId))).map((t) => {
      const tab = byId.get(t.tabId)
      return { targetId: t.id, type: 'page', title: tab.title || '', url: tab.url || tab.pendingUrl || t.url, faviconUrl: tab.favIconUrl || '', attached: t.attached }
    }) }
  }
  if (method === 'Target.createTarget') {
    const tab = await openTab(params.url, !params.background)
    for (let i = 0; i < 50; i++) {
      const id = await idOf(tab.id)
      if (id) return { targetId: id }
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('The new tab did not appear')
  }
  const tabId = params.targetId !== undefined ? await tabOf(params.targetId) : undefined
  if (method === 'Target.attachToTarget') {
    const tab = await chrome.tabs.get(tabId)
    // extensions may not attach to Chrome's own pages; an empty New Tab can simply become a blank one
    if (/^chrome:\/\/(newtab|new-tab-page)/.test(tab.url || tab.pendingUrl || '')) {
      await chrome.tabs.update(tabId, { url: 'about:blank' })
      for (let i = 0; i < 50 && (await chrome.tabs.get(tabId)).url !== 'about:blank'; i++) await new Promise((r) => setTimeout(r, 100))
    }
    try { await chrome.debugger.attach({ tabId }, '1.3') } catch (e) { if (!/already attached/i.test(e.message)) throw e }
    return { sessionId: params.targetId }
  }
  if (method === 'Target.closeTarget') { await chrome.tabs.remove(tabId); return { success: true } }
  if (method === 'Target.activateTarget') {
    const tab = await chrome.tabs.update(tabId, { active: true })
    await chrome.windows.update(tab.windowId, { focused: true })
    return {}
  }
  if (method === 'Browser.getWindowForTarget') return { windowId: (await chrome.tabs.get(tabId)).windowId }
  if (method === 'Browser.setWindowBounds') {
    const b = params.bounds
    await chrome.windows.update(params.windowId, b.windowState ? { state: b.windowState } : { width: b.width, height: b.height })
    return {}
  }
  throw new Error(method + ' is not supported')
}
`,
}

function setupBrowsers(ctx, { fs, path, sshDir, getPeople, pushPeople, remoteOf, claudeEnv, killHard, sshExec }) {
  const http = require('http')
  const baseDir = path.join(ctx.homePath, '.nonla-desk', 'agent-desk', 'browsers')
  try { fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 }) } catch (e) {}
  const sleep = (ms) => new Promise((r) => ctx.setTimeout(r, ms))
  const SERVER = 'agent-desk-browser', SCHED_SERVER = 'agent-desk-schedules'
  let schedMcp = null // (agent key, SSH host or null, JSON-RPC message) → answer: the scheduled-task tools, set by setup
  let onAgentBrowsers = null // (cwd) → called when an agent's browsers change, so its running claude gets the browser tools or loses them
  const CHROMES = [
    ['Google Chrome', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    ['Chromium', 'Applications/Chromium.app/Contents/MacOS/Chromium'],
    ['Microsoft Edge', 'Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    ['Brave', 'Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
  ]
  const findChrome = () => {
    for (const [name, rel] of CHROMES) for (const root of ['/', ctx.homePath]) { const bin = path.join(root, rel); if (fs.existsSync(bin)) return { name, bin } }
    return null
  }

  // ── profiles ──
  const getProfiles = async () => {
    try { const o = JSON.parse((await ctx.storage.get('browsers')) || '{}'); return { list: Array.isArray(o.list) ? o.list : [], idleMin: o.idleMin === undefined ? 15 : o.idleMin } } catch (e) { return { list: [], idleMin: 15 } }
  }
  const saveProfiles = (o) => ctx.storage.set('browsers', JSON.stringify(o))
  const profDir = (id) => path.join(baseDir, id)
  // whether a process was started on this profile's folder
  const runsIn = (cmd, id) => { const a = '--user-data-dir=' + profDir(id); return cmd.includes(a + ' --') || cmd.endsWith(a) }
  // an agent uses only the profiles added to it (Info tab), and its MCP URL says which agent it is
  const agentKey = (cwd) => ctx.crypto.createHash('sha256').update(String(cwd)).digest('hex').slice(0, 16)
  const profilesOf = async (entry) => {
    const ids = entry && Array.isArray(entry.browsers) ? entry.browsers : []
    return (await getProfiles()).list.filter((x) => ids.includes(x.id))
  }
  const profilesByKey = async (key) => {
    const store = await getPeople()
    const cwd = Object.keys(store).find((k) => agentKey(k) === key)
    return cwd ? profilesOf(store[cwd]) : []
  }

  // ── Chrome processes ──
  const bridgeDir = path.join(ctx.homePath, '.nonla-desk', 'agent-desk', 'bridge')
  const stateFile = (id) => path.join(profDir(id), 'AgentDeskBridge.json')
  const readState = (id) => { try { return JSON.parse(fs.readFileSync(stateFile(id), 'utf8')) } catch (e) { return null } }
  const bridgeUrl = (b, what) => 'http://127.0.0.1:' + b.port + '/' + what + '?token=' + b.token
  // the helper of a running profile, null when there is none
  const bridge = async (id) => {
    const st = readState(id)
    if (!st || !st.port) return null
    try { const r = await fetch(bridgeUrl(st, 'version'), { signal: AbortSignal.timeout(1500) }); if (r.ok) return st } catch (e) {}
    return null
  }
  // the helper and the extension are written out again at every start, so an update of the app reaches them
  const writeBridge = () => {
    const extension = path.join(bridgeDir, 'extension')
    fs.rmSync(extension, { recursive: true, force: true })
    fs.mkdirSync(extension, { recursive: true, mode: 0o700 })
    // Chrome keeps running its cached copy of the worker until the file has another name, so the name follows the code
    const worker = 'background-' + ctx.crypto.createHash('sha256').update(BRIDGE_EXTENSION['background.js']).digest('hex').slice(0, 8) + '.js'
    for (const [name, text] of Object.entries(BRIDGE_EXTENSION)) {
      const data = name.endsWith('.png') ? Buffer.from(text, 'base64') : name === 'manifest.json' ? text.replace('background.js', worker) : text
      fs.writeFileSync(path.join(extension, name === 'background.js' ? worker : name), data)
    }
    fs.writeFileSync(path.join(bridgeDir, 'host.js'), BRIDGE_HOST)
    return extension
  }
  const mains = (ps, id) => ps.filter((x) => runsIn(x.cmd, id) && !/\s--type=/.test(x.cmd))
  // a Chrome on this profile that no helper owns (left from an earlier version): quit it, keeping its cookies
  const quitLeftover = async (id) => {
    for (const x of mains(await psList(), id)) { try { process.kill(x.pid, 'SIGINT') } catch (e) {} }
    for (let i = 0; i < 40 && mains(await psList(), id).length; i++) await sleep(250)
    if (mains(await psList(), id).length) throw new Error('This browser is still closing; try again in a moment')
  }
  const launching = {}
  const lastUse = {} // id → last activity: a tool call, Open, or a tab that changed (the user browsing by hand)
  const tabSig = {} // id → tabs' ids, urls and titles at the last idle check
  const emptyAt = {} // id → since when the running browser has had no tab at all
  const busy = {} // id → tool calls running now
  const launch = (id, bg) => launching[id] || (launching[id] = (async () => {
    try {
      const up = await bridge(id)
      if (up) return up
      const c = findChrome()
      if (!c) throw new Error('No Chrome found on this Mac: install Google Chrome (or Chromium, Edge, Brave)')
      fs.mkdirSync(profDir(id), { recursive: true, mode: 0o700 })
      await quitLeftover(id)
      // one extension folder per profile: its config.json names that profile's helper
      const extension = path.join(profDir(id), 'AgentDeskExtension')
      fs.rmSync(extension, { recursive: true, force: true })
      fs.cpSync(writeBridge(), extension, { recursive: true })
      try { fs.unlinkSync(stateFile(id)) } catch (e) {}
      const p = ctx.childProcess.spawn(process.execPath, [path.join(bridgeDir, 'host.js'), c.bin, profDir(id), extension, stateFile(id), bg ? 'bg' : '', String(bg ? await frontPid() : 0)], { detached: true, stdio: 'ignore' })
      p.on('error', () => {})
      p.unref()
      for (let i = 0; i < 100; i++) {
        await sleep(250)
        const st = readState(id)
        if (st && st.error) throw new Error('The browser did not start: ' + st.error + ' (update ' + c.name + ' if it is old)')
        const b = await bridge(id)
        if (b) { pushStatus(); return b }
      }
      throw new Error('Chrome did not start for this profile')
    } finally { delete launching[id] }
  })())

  // ── CDP: one browser-level WebSocket per profile, tabs attached as flat sessions ──
  const conns = {}, connecting = {}
  const connect = (id, start) => {
    const have = conns[id]
    if (have && !have.closed) return Promise.resolve(have)
    if (connecting[id]) return connecting[id].then((B) => B || (start ? connect(id, start) : null))
    return (connecting[id] = openConn(id, start).finally(() => { delete connecting[id] }))
  }
  const openConn = async (id, start) => {
    let b = await bridge(id)
    if (!b) { if (!start) return null; b = await launch(id, start === 'bg') } // start 'bg': for an agent, out of your way
    const B = { id, closed: false, seq: 0, pending: new Map(), sess: new Map(), tidOf: new Map(), logs: new Map(), net: new Map(), origin: new Map(), dialogWait: new Map(), agentUntil: new Map(), userDialog: new Map(), dismissed: new Map() }
    await new Promise((resolve, reject) => {
      const ws = new WebSocket('ws://127.0.0.1:' + b.port + '/ctl?token=' + b.token)
      B.ws = ws
      const t = ctx.setTimeout(() => { reject(new Error('Could not connect to the browser: timed out')); try { ws.close() } catch (e) {} }, 10000)
      ws.onopen = () => { ctx.clearTimeout(t); resolve() }
      ws.onerror = () => { ctx.clearTimeout(t); reject(new Error('Could not connect to the browser')) }
      ws.onclose = () => {
        B.closed = true
        for (const p of B.pending.values()) p.reject(new Error('The browser was closed'))
        B.pending.clear()
        if (conns[id] === B) delete conns[id]
        pushStatus()
      }
      ws.onmessage = (ev) => {
        let m
        try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')) } catch (e) { return }
        if (m.id && B.pending.has(m.id)) {
          const p = B.pending.get(m.id); B.pending.delete(m.id)
          if (m.error) p.reject(new Error(m.error.message || 'CDP error')); else p.resolve(m.result || {})
        } else if (m.method) onEvent(B, m)
      }
    })
    B.send = (method, params, sessionId, ms) => new Promise((resolve, reject) => {
      if (B.closed) return reject(new Error('The browser was closed'))
      const mid = ++B.seq
      const t = ctx.setTimeout(() => { if (B.pending.has(mid)) { B.pending.delete(mid); reject(new Error(method + ' timed out')) } }, ms || 30000)
      B.pending.set(mid, { resolve: (v) => { ctx.clearTimeout(t); resolve(v) }, reject: (e) => { ctx.clearTimeout(t); reject(e) } })
      try { B.ws.send(JSON.stringify({ id: mid, method, params: params || {}, ...(sessionId ? { sessionId } : {}) })) } catch (e) { B.pending.delete(mid); reject(e) }
    })
    conns[id] = B
    return B
  }
  const clip = (t) => (t.length > 4000 ? t.slice(0, 4000) + '… [' + (t.length - 4000) + ' more characters]' : t)
  const pushCap = (arr, v, max) => { arr.push(v); if (arr.length > max) arr.splice(0, arr.length - max) }
  const argText = (a) => (a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : a.description || a.type)
  // events of attached tabs: console, network, dialogs; console and network reset when the tab moves to another site
  const originOf = (u) => { try { return new URL(u).origin } catch (e) { return u } }
  const onEvent = (B, m) => {
    if (m.method === 'Target.detachedFromTarget') {
      const tid = B.tidOf.get(m.params.sessionId); B.tidOf.delete(m.params.sessionId)
      if (tid) { B.sess.delete(tid); B.logs.delete(tid); B.net.delete(tid); B.origin.delete(tid); forgetTab(tid) }
      return
    }
    const tid = m.sessionId && B.tidOf.get(m.sessionId)
    if (!tid) return
    const logs = B.logs.get(tid) || B.logs.set(tid, []).get(tid)
    const net = B.net.get(tid) || B.net.set(tid, new Map()).get(tid)
    const p = m.params || {}
    if (m.method === 'Runtime.consoleAPICalled') pushCap(logs, { level: p.type, text: clip((p.args || []).map(argText).join(' ')), at: Date.now() }, 1000)
    else if (m.method === 'Runtime.exceptionThrown') pushCap(logs, { level: 'exception', text: clip((p.exceptionDetails && ((p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text)) || 'Uncaught exception'), at: Date.now() }, 1000)
    else if (m.method === 'Network.requestWillBeSent') {
      net.set(p.requestId, { requestId: p.requestId, method: p.request.method, url: p.request.url.startsWith('data:') ? p.request.url.slice(0, 100) : clip(p.request.url), type: p.type || '', at: Date.now() })
      if (net.size > 1000) net.delete(net.keys().next().value)
    } else if (m.method === 'Network.responseReceived') { const e = net.get(p.requestId); if (e) Object.assign(e, { status: p.response.status, mimeType: p.response.mimeType }) }
    else if (m.method === 'Network.loadingFailed') { const e = net.get(p.requestId); if (e) e.error = p.errorText }
    else if (m.method === 'Page.frameNavigated' && p.frame && !p.frame.parentId) {
      const o = originOf(p.frame.url), was = B.origin.get(tid)
      if (was && was !== o) { logs.length = 0; net.clear() }
      B.origin.set(tid, o)
    } else if (m.method === 'Page.javascriptDialogOpening') {
      const w = B.dialogWait.get(tid)
      if (w) w(p)
      else if (Date.now() < (B.agentUntil.get(tid) || 0)) {
        // the agent caused it: answer it so it is not stuck, and tell it
        B.dismissed.set(tid, p)
        B.send('Page.handleJavaScriptDialog', { accept: p.type === 'alert' }, m.sessionId).catch(() => {})
      } else B.userDialog.set(tid, p) // the person's own click: the dialog stays for them to answer
    } else if (m.method === 'Page.javascriptDialogClosed') B.userDialog.delete(tid)
  }
  const pages = async (B) => {
    const { targetInfos } = await B.send('Target.getTargets')
    return (targetInfos || []).filter((t) => t.type === 'page' && !/^(devtools|chrome-extension):/.test(t.url))
  }
  const attach = (B, tid) => {
    if (B.sess.has(tid)) return Promise.resolve(B.sess.get(tid))
    B.attaching = B.attaching || new Map()
    if (B.attaching.has(tid)) return B.attaching.get(tid)
    const p = (async () => {
      const { sessionId } = await B.send('Target.attachToTarget', { targetId: tid, flatten: true })
      B.sess.set(tid, sessionId); B.tidOf.set(sessionId, tid)
      await B.send('Page.enable', {}, sessionId).catch(() => {})
      return sessionId
    })().finally(() => B.attaching.delete(tid))
    B.attaching.set(tid, p)
    return p
  }

  const watch = (B, s) => Promise.all(['Runtime.enable', 'Log.enable', 'Network.enable'].map((m) => B.send(m, {}, s).catch(() => {})))

  // ── code run in the page: refs, accessibility-style tree, find, form input, text ──
  // Refs are given out in the order elements are first listed and stay the same until the page reloads.
  const PAGE_LIB = String.raw`(() => {
    if (window.__adb && window.__adb.v === 6) return window.__adb
    const refs = new Map(), ids = new WeakMap(); let next = 1
    const refOf = (el) => { let id = ids.get(el); if (!id) { id = 'ref_' + next++; ids.set(el, id); refs.set(id, new WeakRef(el)) } return id }
    const get = (id) => { const w = refs.get(id); const el = w && w.deref(); if (!el || !el.isConnected) throw new Error('No element found with reference: "' + id + '". The element may have been removed from the page.'); return el }
    const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|META|LINK|BR|WBR)$/
    const TAG = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', IMG: 'img', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading',
      NAV: 'navigation', MAIN: 'main', FORM: 'form', LABEL: 'label', SUMMARY: 'button', SECTION: 'region', OPTION: 'option', DIALOG: 'dialog', TABLE: 'table', IFRAME: 'iframe', VIDEO: 'video', AUDIO: 'audio', PROGRESS: 'progressbar', METER: 'meter' }
    const INPUT = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', image: 'button', range: 'slider', search: 'searchbox', file: 'button', color: 'button' }
    const role = (el) => {
      const r = el.getAttribute('role'); if (r && r !== 'presentation' && r !== 'none') return r.split(' ')[0]
      if (el.tagName === 'INPUT') return el.type === 'hidden' ? null : INPUT[el.type] || 'textbox'
      if (el.tagName === 'A' && !el.hasAttribute('href')) return null
      if (el.isContentEditable && el.getAttribute('contenteditable') !== null) return 'textbox'
      return TAG[el.tagName] || null
    }
    const sp = (s) => String(s || '').replace(/\s+/g, ' ').trim()
    const cut = (s) => { s = sp(s); return s.length > 100 ? s.slice(0, 100) : s }
    const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('')
    const labelOf = (el) => {
      const lb = el.getAttribute('aria-labelledby')
      if (lb) { const t = lb.split(/\s+/).map((i) => document.getElementById(i)).filter(Boolean).map((e) => e.textContent).join(' '); if (sp(t)) return cut(t) }
      if (el.labels && el.labels[0]) { const l = el.labels[0]; if (l.contains(el)) { const c = l.cloneNode(true); c.querySelectorAll('input,select,textarea,button').forEach((x) => x.remove()); return cut(c.textContent) } return cut(l.textContent) }
      if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) return cut(l.textContent) }
      return ''
    }
    // name as the tree shows it: aria-label / alt / title, a field's value, else the element's own text (headings: all their text)
    const name = (el, r) => {
      const a = el.getAttribute('aria-label') || el.getAttribute('alt'); if (a) return cut(a)
      if (el.tagName === 'INPUT') return cut(/checkbox|radio/.test(el.type) ? el.value : /submit|button|reset/.test(el.type) ? el.value : el.value || el.placeholder || '')
      if (el.tagName === 'TEXTAREA') return cut(el.value || el.placeholder || '')
      if (el.tagName === 'SELECT') return cut(el.selectedOptions[0] ? el.selectedOptions[0].text || el.selectedOptions[0].value : '')
      if (r === 'heading' || el.tagName === 'OPTION') return cut(el.textContent)
      if (el.getAttribute('title')) return cut(el.getAttribute('title'))
      return cut(ownText(el))
    }
    // the fuller name find uses: also the text of children (a link whose text sits in a span)
    const fullName = (el, r) => name(el, r) || (/^(link|button|tab|menuitem|option)$/.test(r) ? cut(el.textContent) : '')
    const attrs = (el) => {
      const o = []
      if (el.tagName === 'INPUT' && el.type !== 'text' && INPUT[el.type] !== undefined || el.tagName === 'INPUT' && /^(tel|email|password|number|time|date|datetime-local|month|week|url|search)$/.test(el.type)) o.push('type="' + el.type + '"')
      if (el.tagName === 'A' && el.getAttribute('href')) o.push('href="' + el.getAttribute('href') + '"')
      return o.length ? ' ' + o.join(' ') : ''
    }
    const states = (el) => {
      const s = []
      if (el.tagName === 'OPTION' && el.selected) s.push('selected')
      if (el.tagName === 'INPUT' && /checkbox|radio/.test(el.type) && el.checked) s.push('checked')
      if (el.disabled) s.push('disabled')
      if (el.getAttribute('aria-expanded') === 'true') s.push('expanded')
      return s.length ? ' (' + s.join(', ') + ')' : ''
    }
    const interactive = (el, r) => /^(link|button|textbox|searchbox|combobox|checkbox|radio|slider|switch|tab|menuitem|option|spinbutton|listbox)$/.test(r || '') && el.tagName !== 'OPTION' ||
      el.hasAttribute('onclick') || (el.hasAttribute('tabindex') && el.tabIndex >= 0 && !r)
    const LANDMARK = /^(main|navigation)$/
    // one node per listed element: options are listed without a ref, like the native tree
    const line = (el, r, nm) => (r === 'option' ? 'option' + (nm ? ' "' + nm + '"' : '') + states(el) : r + (nm ? ' "' + nm.replace(/"/g, '\\"') + '"' : '') + ' [' + refOf(el) + ']' + attrs(el) + states(el))
    const shown = (el) => {
      if (SKIP.test(el.tagName)) return null
      const r = role(el)
      if (r) return r
      if (sp(ownText(el))) return 'generic'
      return null
    }
    const kids = (el) => [...el.children, ...(el.shadowRoot ? el.shadowRoot.children : [])]
    const tree = (rootRef, filter, maxDepth) => {
      const root = rootRef ? get(rootRef) : document.body
      const out = []
      const walk = (el, d) => {
        if (SKIP.test(el.tagName) || d > maxDepth) return
        const r = shown(el)
        let dd = d
        if (filter === 'interactive') {
          const isOpt = r === 'option' && el.parentElement && el.parentElement.tagName === 'SELECT'
          if (r && (interactive(el, r) && onScreen(el) || LANDMARK.test(r) || isOpt && onScreen(el.parentElement))) { out.push(' '.repeat(d) + line(el, r, name(el, r))); dd = d + 1 }
        } else if (r) { out.push(' '.repeat(d) + line(el, r, name(el, r))); dd = d + 1 }
        for (const c of kids(el)) walk(c, dd)
      }
      if (root === document.body) for (const c of kids(root)) walk(c, 0); else walk(root, 0)
      return out
    }
    const onScreen = (el) => { const b = el.getBoundingClientRect(); return b.bottom > 0 && b.right > 0 && b.top < innerHeight && b.left < innerWidth && (b.width > 0 || b.height > 0) }
    const STOP = new Set(['the', 'a', 'an', 'of', 'for', 'to', 'in', 'on', 'and', 'or', 'with', 'that', 'this', 'is', 'are', 'by', 'at', 'from', 'my', 'me', 'it', 'containing'])
    const words = (s) => sp(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w)).map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))
    const find = (q) => {
      tree(null, 'all', 1e9) // gives refs in tree order, so find and read_page agree
      const qw = new Set(words(q))
      const all = [...document.body.querySelectorAll('*')].filter((el) => !SKIP.test(el.tagName))
      const hit = [], ctl = []
      for (const el of all) {
        const r = shown(el)
        if (!r || r === 'option') continue
        const nm = fullName(el, r), lb = /^(textbox|searchbox|combobox|checkbox|radio|slider)$/.test(r) ? labelOf(el) : ''
        const hay = new Set(words([r, nm, lb, el.tagName === 'INPUT' ? el.type : '', el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('name'), el.id].join(' ')))
        let score = 0
        for (const w of qw) if (hay.has(w)) score++
        const row = { el, r, nm, lb, score, scr: onScreen(el) }
        if (score > 0) hit.push(row)
        else if (interactive(el, r)) ctl.push(row)
      }
      hit.sort((x, y) => y.score - x.score || (y.scr - x.scr))
      ctl.sort((x, y) => y.scr - x.scr)
      const rowText = (x) => refOf(x.el) + ' ' + x.r + (x.nm ? ' "' + x.nm + '"' : '') + (x.lb && x.lb.toLowerCase() !== x.nm.toLowerCase() ? ' label "' + x.lb + '"' : '') + (x.scr ? '' : ' (off-screen)')
      const list = hit.slice(0, 20).map(rowText)
      const fill = list.length < 20 ? ctl.slice(0, 20 - list.length).map(rowText) : []
      return { n: hit.length, list, fill, more: hit.length > 20 }
    }
    // scroll only when the element is out of view or covered (a sticky header), so the page does not jump on every click
    const center = (id) => {
      const el = get(id)
      const mid = () => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } }
      el.scrollIntoViewIfNeeded(true)
      const p = mid(), hit = el.getRootNode().elementFromPoint(p.x, p.y)
      if (hit && el.contains(hit)) return p
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
      return mid()
    }
    const fire = (el) => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })) }
    const setValue = (id, v) => {
      const el = get(id)
      el.scrollIntoViewIfNeeded(true)
      if (el.tagName === 'SELECT') {
        const prev = el.selectedOptions[0] ? el.selectedOptions[0].text.trim() : ''
        const o = [...el.options].find((x) => x.value === String(v)) || [...el.options].find((x) => x.text.trim() === String(v).trim())
        if (!o) throw new Error('Option "' + v + '" not found. Available options: ' + [...el.options].map((x) => '"' + x.text.trim() + '"').join(', '))
        el.value = o.value; fire(el); return 'Selected option "' + o.text.trim() + '" (previous: "' + prev + '")'
      }
      if (el.tagName === 'INPUT' && el.type === 'checkbox') {
        const was = el.checked, want = v === true || v === 'true' || v === 1 || v === 'on' || v === 'checked'
        if (was !== want) el.click()
        if (el.checked !== want) { el.checked = want; fire(el) }
        return 'Checkbox ' + (el.checked ? 'checked' : 'unchecked') + ' (previous: ' + (was ? 'checked' : 'unchecked') + ')'
      }
      if (el.tagName === 'INPUT' && el.type === 'radio') {
        const was = el.checked
        if (!was) el.click()
        if (!el.checked) { el.checked = true; fire(el) }
        return 'Radio button selected (previous: ' + (was ? 'selected' : 'not selected') + ')'
      }
      if (el.isContentEditable) { const prev = el.textContent; el.focus(); el.textContent = String(v); el.dispatchEvent(new InputEvent('input', { bubbles: true })); return 'Set text value to "' + String(v) + '" (previous: "' + sp(prev).slice(0, 100) + '")' }
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        const prev = el.value
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        el.focus(); Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(v)); fire(el)
        return 'Set text value to "' + String(v) + '" (previous: "' + prev + '")'
      }
      throw new Error('Element type "' + el.tagName + '" is not a supported form input')
    }
    const text = () => {
      const c = [...document.querySelectorAll('article, main, [role=main]')].find((x) => x.innerText.trim().length > 200)
      const el = c || document.body
      return { src: el.tagName.toLowerCase(), text: el.innerText.split('\n').map((l) => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim() }
    }
    return (window.__adb = { v: 6,get, tree, find, center, setValue, text, scrollTo: (id) => { get(id).scrollIntoView({ block: 'center', behavior: 'instant' }); return true } })
  })()`
  const evalPage = async (B, s, expr, byValue = true) => {
    const r = await B.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: byValue, userGesture: true, ...(byValue ? {} : { objectGroup: 'adb' }) }, s)
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text || 'Script error').replace(/^Error: /, '').split('\n')[0])
    return byValue ? r.result.value : r.result
  }
  const lib = (B, s, call) => evalPage(B, s, '(' + PAGE_LIB + ').' + call)

  // ── keyboard and mouse ──
  const MODS = { alt: 1, option: 1, opt: 1, ctrl: 2, control: 2, cmd: 4, meta: 4, command: 4, super: 4, win: 4, windows: 4, shift: 8 }
  const modBits = (s) => String(s || '').toLowerCase().split('+').reduce((n, k) => n | (MODS[k.trim()] || 0), 0)
  const K = (key, code, keyCode, text) => ({ key, code, keyCode, text })
  const KEYS = { enter: K('Enter', 'Enter', 13, '\r'), return: K('Enter', 'Enter', 13, '\r'), kp_enter: K('Enter', 'NumpadEnter', 13, '\r'), tab: K('Tab', 'Tab', 9), backspace: K('Backspace', 'Backspace', 8),
    delete: K('Delete', 'Delete', 46), escape: K('Escape', 'Escape', 27), esc: K('Escape', 'Escape', 27), space: K(' ', 'Space', 32, ' '), arrowup: K('ArrowUp', 'ArrowUp', 38), up: K('ArrowUp', 'ArrowUp', 38),
    arrowdown: K('ArrowDown', 'ArrowDown', 40), down: K('ArrowDown', 'ArrowDown', 40), arrowleft: K('ArrowLeft', 'ArrowLeft', 37), left: K('ArrowLeft', 'ArrowLeft', 37), arrowright: K('ArrowRight', 'ArrowRight', 39),
    right: K('ArrowRight', 'ArrowRight', 39), home: K('Home', 'Home', 36), end: K('End', 'End', 35), pageup: K('PageUp', 'PageUp', 33), page_up: K('PageUp', 'PageUp', 33), prior: K('PageUp', 'PageUp', 33),
    pagedown: K('PageDown', 'PageDown', 34), page_down: K('PageDown', 'PageDown', 34), next: K('PageDown', 'PageDown', 34), insert: K('Insert', 'Insert', 45) }
  for (let i = 1; i <= 12; i++) KEYS['f' + i] = K('F' + i, 'F' + i, 111 + i)
  const PUNCT = { '-': ['Minus', 189], '=': ['Equal', 187], '[': ['BracketLeft', 219], ']': ['BracketRight', 221], '\\': ['Backslash', 220], ';': ['Semicolon', 186], "'": ['Quote', 222], ',': ['Comma', 188], '.': ['Period', 190], '/': ['Slash', 191], '`': ['Backquote', 192] }
  const MAC_CMDS = { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: 'undo', y: 'redo' }
  const ZOOM_KEY = /^(cmd|meta|command|ctrl|control)\+(=|\+|-|0|plus|minus)$/i
  const pressKey = async (B, s, combo) => {
    if (ZOOM_KEY.test(combo)) throw new Error('"' + combo + '" was not pressed: page zoom keyboard shortcuts are not supported. To magnify part of the page for closer inspection, use the zoom action with a region instead.')
    const parts = combo.split('+'), k = parts.length > 1 && parts[parts.length - 1] === '' ? '+' : parts.pop(), mods = modBits(parts.join('+'))
    let d = KEYS[k.toLowerCase()]
    if (!d && k.length === 1) {
      const up = k.toUpperCase()
      if (/[a-z]/i.test(k)) d = K(mods & 8 ? up : k, 'Key' + up, up.charCodeAt(0), mods & 8 ? up : k)
      else if (/\d/.test(k)) d = K(k, 'Digit' + k, k.charCodeAt(0), k)
      else if (PUNCT[k]) d = K(k, PUNCT[k][0], PUNCT[k][1], k)
      else d = K(k, '', 0, k)
    }
    if (!d) throw new Error('Unknown key "' + k + '"')
    const text = mods & 6 ? undefined : d.text
    const cmd = mods & 4 && MAC_CMDS[k.toLowerCase()] ? [mods & 8 && k.toLowerCase() === 'z' ? 'redo' : MAC_CMDS[k.toLowerCase()]] : undefined
    await B.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: d.key, code: d.code, windowsVirtualKeyCode: d.keyCode, modifiers: mods, text, unmodifiedText: text, ...(cmd ? { commands: cmd } : {}) }, s)
    await B.send('Input.dispatchKeyEvent', { type: 'keyUp', key: d.key, code: d.code, windowsVirtualKeyCode: d.keyCode, modifiers: mods }, s)
  }
  const mouse = (B, s, type, x, y, extra) => B.send('Input.dispatchMouseEvent', { type, x, y, ...(extra || {}) }, s)
  const click = async (B, s, x, y, button, count, mods) => {
    await mouse(B, s, 'mouseMoved', x, y, { modifiers: mods })
    for (let i = 1; i <= count; i++) {
      await mouse(B, s, 'mousePressed', x, y, { button, clickCount: i, modifiers: mods, buttons: button === 'right' ? 2 : 1 })
      await mouse(B, s, 'mouseReleased', x, y, { button, clickCount: i, modifiers: mods })
    }
  }

  // ── screenshots: the coordinate frame is the viewport scaled to fit 1568 tiles of 28px, like the native extension ──
  const viewport = async (B, s) => {
    const v = await evalPage(B, s, '({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })')
    return { w: v.w, h: v.h, dpr: v.dpr || 1 }
  }
  const frameOf = (w, h) => {
    let f = 1
    const fits = (k) => Math.ceil(w * k / 28) * Math.ceil(h * k / 28) <= 1568
    if (!fits(1)) { let lo = 0.05, hi = 1; for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m } f = lo }
    return { fw: Math.round(w * f), fh: Math.round(h * f), f }
  }
  const shots = new Map() // ss_… → { data, mime, at }, for upload_image (kept a few minutes)
  const keepShot = (data, mime) => {
    const sid = 'ss_' + ctx.crypto.randomBytes(5).toString('hex').slice(0, 9)
    shots.set(sid, { data, mime, at: Date.now() })
    for (const [k, v] of shots) if (Date.now() - v.at > 10 * 60000 || shots.size > 30) shots.delete(k)
    return sid
  }
  const capture = async (B, s, clipCss, outW, outH, format) => {
    const v = await viewport(B, s)
    const r = await B.send('AgentDesk.capture', { clip: clipCss, viewWidth: v.w, width: outW, height: outH, format }, s, 20000).catch((e) => {
      // a browser opened before the app was updated runs the old extension until it is stopped
      if (!/wasn't found/.test(e.message)) throw e
      return B.send('Page.captureScreenshot', { format, ...(format === 'jpeg' ? { quality: 80 } : {}), clip: { ...clipCss, scale: outW / clipCss.width / v.dpr }, captureBeyondViewport: false }, s, 20000)
    })
    return r.data
  }
  const screenshot = async (B, s, st, tid, scale) => {
    await B.send('Page.bringToFront', {}, s).catch(() => {})
    const v = await viewport(B, s)
    const { fw, fh } = frameOf(v.w, v.h)
    st.frames.set(tid, { fw, fh, w: v.w, h: v.h })
    const k = scale > 0 && scale < 1 ? Math.max(0.1, scale) : 1
    const W = Math.round(fw * k), H = Math.round(fh * k)
    const data = await capture(B, s, { x: 0, y: 0, width: v.w, height: v.h }, W, H, 'jpeg')
    return { data, W, H, fw, fh, k }
  }
  // frame coordinates → CSS pixels of the viewport
  const toCss = async (B, s, st, tid, x, y) => {
    let fr = st.frames.get(tid)
    if (!fr) { const v = await viewport(B, s); const { fw, fh } = frameOf(v.w, v.h); fr = { fw, fh, w: v.w, h: v.h }; st.frames.set(tid, fr) }
    return { x: x * fr.w / fr.fw, y: y * fr.h / fr.fh }
  }

  // ── tab groups: each MCP session (one Claude Code session) has its own tabs, with short numeric ids ──
  let tabSeq = 1000000000 + Math.floor(Math.random() * 1e8)
  const numOf = new Map(), tidByNum = new Map()
  const forgetTab = (tid) => { const n = numOf.get(tid); numOf.delete(tid); if (n) { tidByNum.delete(n); for (const x of mcpSessions.values()) { x.group.delete(n); x.frames.delete(tid) } } }
  const tabNum = (tid) => { let n = numOf.get(tid); if (!n) { n = ++tabSeq; numOf.set(tid, n); tidByNum.set(n, tid) } return n }
  const groupTabs = async (B, st) => {
    const live = new Map((await pages(B)).map((t) => [t.targetId, t]))
    for (const n of [...st.group]) if (!live.has(tidByNum.get(n))) st.group.delete(n)
    return [...st.group].map((n) => ({ n, t: live.get(tidByNum.get(n)) }))
  }
  // as Chrome's extension API reports them: a blank tab has no url or title, and a page without a title shows its url
  const tabUrl = (t) => (t.url === 'about:blank' ? '' : t.url)
  const tabTitle = (t) => { const u = tabUrl(t); return !t.title || t.title === 'about:blank' || t.title === u.replace(/^https?:\/\//, '') ? u : t.title }
  const tabLine = ({ n, t }) => '  • tabId ' + n + ': "' + tabTitle(t) + '" ("' + tabUrl(t) + '")'
  const tabContext = async (B, st, execOn) => {
    const list = await groupTabs(B, st)
    return '\n\nTab Context:\n' + (execOn ? '- Executed on tabId: ' + execOn + '\n' : '') + '- Available tabs:\n' + list.map(tabLine).join('\n')
  }
  const newTab = async (B, st, url) => {
    const { targetId } = await B.send('Target.createTarget', { url: 'about:blank' })
    const n = tabNum(targetId)
    st.group.add(n); st.everGroup = true
    const s = await attach(B, targetId)
    if (url) await go(B, s, targetId, url)
    return n
  }
  // one creation at a time per session: parallel first calls share one tab
  // and one at a time across sessions, so two agents starting together never both take Chrome's lone New Tab
  let groupQueue = Promise.resolve()
  const createGroup = (B, st) => st.creating || (st.creating = (groupQueue = groupQueue.catch(() => {}).then(async () => { if (!(await groupTabs(B, st)).length) await makeGroup(B, st) })).finally(() => { st.creating = null }))
  const makeGroup = async (B, st) => {
    // a Chrome just started for this call shows one empty New Tab: use it instead of opening another tab
    const all = await pages(B)
    const owned = new Set([...mcpSessions.values()].flatMap((x) => [...x.group].map((n) => tidByNum.get(n))))
    const blank = all.length === 1 && /^(chrome:\/\/newtab\/|about:blank)$/.test(all[0].url) && !owned.has(all[0].targetId) ? all[0] : null
    if (blank) { st.group.add(tabNum(blank.targetId)); st.everGroup = true; return }
    await newTab(B, st, null)
  }
  const resolveTab = async (B, st, tabId) => {
    if (tabId === undefined || tabId === null || tabId === '') throw new Error('tabId is required. Use tabs_context_mcp first to get available tabs.')
    const n = Number(tabId)
    const list = await groupTabs(B, st)
    if (!list.some((x) => x.n === n)) throw new Error('Tab ' + tabId + ' is not in this session\'s tab group. Use tabs_context_mcp to get valid tab IDs.')
    const tid = tidByNum.get(n)
    const open = B.userDialog.get(tid)
    if (open) throw new Error('A ' + open.type + ' dialog is open on this tab ("' + String(open.message || '').slice(0, 120) + '"), waiting for the person at the computer. Ask them to answer it, then try again.')
    B.agentUntil.set(tid, Infinity)
    ;(st.touched || (st.touched = new Set())).add(tid)
    return { tid, n, s: await attach(B, tid) }
  }
  const waitLoad = async (B, s) => {
    await sleep(200)
    for (let i = 0; i < 80; i++) { const r = await evalPage(B, s, 'document.readyState').catch(() => null); if (r === 'complete') return; await sleep(250) }
  }
  const normUrl = (u) => (/^[a-z][a-z0-9+.-]*:/i.test(u) ? u : 'https://' + u)
  // navigate, refusing a "Leave site?" dialog unless force
  const go = async (B, s, tid, url, force) => {
    let dialog = null
    B.dialogWait.set(tid, (p) => { if (p.type === 'beforeunload') { dialog = p; B.send('Page.handleJavaScriptDialog', { accept: !!force }, s).catch(() => {}) } else B.send('Page.handleJavaScriptDialog', { accept: p.type === 'alert' }, s).catch(() => {}) })
    try {
      if (url === 'back' || url === 'forward') {
        const h = await B.send('Page.getNavigationHistory', {}, s)
        const e = h.entries[h.currentIndex + (url === 'back' ? -1 : 1)]
        if (!e) throw new Error('No ' + (url === 'back' ? 'previous' : 'next') + ' page in this tab\'s history')
        await B.send('Page.navigateToHistoryEntry', { entryId: e.id }, s)
      } else {
        const r = await B.send('Page.navigate', { url: normUrl(url) }, s, 60000)
        await sleep(150)
        if (r.errorText && !(dialog && !force)) throw new Error('Navigation failed: ' + r.errorText)
      }
      await sleep(150)
      if (dialog && !force) throw new Error('Navigation blocked: the page shows a "Leave site?" dialog because of unsaved changes. Navigate again with force: true to discard them, only if the unsaved input is your own or the user agreed to lose it.')
      await waitLoad(B, s)
    } finally { B.dialogWait.delete(tid) }
    return evalPage(B, s, 'location.href').catch(() => url)
  }

  // ── GIF recording: frames after each action of the group, encoded in a blank tab with a canvas ──
  const GIF_LIB = String.raw`async (frames, opt) => {
    const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src })
    const imgs = await Promise.all(frames.map((f) => load('data:image/jpeg;base64,' + f.data)))
    const W = imgs[0].width, H = imgs[0].height
    const c = document.createElement('canvas'); c.width = W; c.height = H
    const g = c.getContext('2d', { willReadFrequently: true })
    // fixed 6×7×6 colour cube + 4 greys: fast, no per-frame palette
    const pal = []
    for (let r = 0; r < 6; r++) for (let gg = 0; gg < 7; gg++) for (let b = 0; b < 6; b++) pal.push([Math.round(r * 51), Math.round(gg * 42.5), Math.round(b * 51)])
    pal.push([32, 32, 32], [96, 96, 96], [160, 160, 160], [224, 224, 224])
    const idx = (r, gg, b) => Math.round(r / 51) * 42 + Math.round(gg / 42.5) * 6 + Math.round(b / 51)
    const out = []
    const w8 = (v) => out.push(v & 255), w16 = (v) => { w8(v); w8(v >> 8) }
    const str = (s) => { for (const ch of s) w8(ch.charCodeAt(0)) }
    str('GIF89a'); w16(W); w16(H); w8(0xF7); w8(0); w8(0)
    for (let i = 0; i < 256; i++) { const p = pal[i] || [0, 0, 0]; w8(p[0]); w8(p[1]); w8(p[2]) }
    w8(0x21); w8(0xFF); w8(11); str('NETSCAPE2.0'); w8(3); w8(1); w16(0); w8(0)
    const lzw = (px) => {
      const minCode = 8, clear = 256, eoi = 257
      let size = minCode + 1, dict = new Map(), nextCode = 258, cur = '', bits = 0, acc = 0
      const bytes = []
      const emit = (code) => { acc |= code << bits; bits += size; while (bits >= 8) { bytes.push(acc & 255); acc >>= 8; bits -= 8 } }
      emit(clear)
      let prefix = px[0]
      for (let i = 1; i < px.length; i++) {
        const k = prefix * 256 + px[i], hit = dict.get(k)
        if (hit !== undefined) { prefix = hit; continue }
        emit(prefix)
        if (nextCode < 4096) { dict.set(k, nextCode++); if (nextCode > (1 << size) && size < 12) size++ }
        else { emit(clear); dict = new Map(); nextCode = 258; size = minCode + 1 }
        prefix = px[i]
      }
      emit(prefix); emit(eoi)
      if (bits > 0) bytes.push(acc & 255)
      w8(minCode)
      for (let i = 0; i < bytes.length; i += 255) { const n = Math.min(255, bytes.length - i); w8(n); for (let j = 0; j < n; j++) w8(bytes[i + j]) }
      w8(0)
    }
    frames.forEach((f, i) => {
      g.drawImage(imgs[i], 0, 0, W, H)
      const a = f.action || {}
      if (opt.showDragPaths !== false && a.from && a.to) {
        g.strokeStyle = '#e11d48'; g.lineWidth = 3; g.beginPath(); g.moveTo(a.from[0], a.from[1]); g.lineTo(a.to[0], a.to[1]); g.stroke()
        const ang = Math.atan2(a.to[1] - a.from[1], a.to[0] - a.from[0]); g.beginPath(); g.moveTo(a.to[0], a.to[1])
        g.lineTo(a.to[0] - 12 * Math.cos(ang - 0.5), a.to[1] - 12 * Math.sin(ang - 0.5)); g.lineTo(a.to[0] - 12 * Math.cos(ang + 0.5), a.to[1] - 12 * Math.sin(ang + 0.5)); g.closePath(); g.fillStyle = '#e11d48'; g.fill()
      }
      if (opt.showClickIndicators !== false && a.at) { g.strokeStyle = '#f97316'; g.lineWidth = 3; g.beginPath(); g.arc(a.at[0], a.at[1], 14, 0, 7); g.stroke(); g.fillStyle = 'rgba(249,115,22,.35)'; g.fill() }
      if (opt.showActionLabels !== false && a.label) {
        g.font = '600 14px -apple-system, system-ui, sans-serif'; const tw = g.measureText(a.label).width
        g.fillStyle = 'rgba(0,0,0,.78)'; g.fillRect(10, H - 44, tw + 20, 28); g.fillStyle = '#fff'; g.fillText(a.label, 20, H - 25)
      }
      if (opt.showProgressBar !== false) { g.fillStyle = '#f97316'; g.fillRect(0, H - 5, W * (i + 1) / frames.length, 5) }
      if (opt.showWatermark !== false) { g.font = '600 12px -apple-system, system-ui, sans-serif'; g.fillStyle = 'rgba(0,0,0,.45)'; g.fillText('Agent Desk', W - 80, 18) }
      const d = g.getImageData(0, 0, W, H).data, px = new Uint8Array(W * H)
      for (let p = 0, q = 0; q < px.length; p += 4, q++) px[q] = idx(d[p], d[p + 1], d[p + 2])
      w8(0x21); w8(0xF9); w8(4); w8(0); w16(i === frames.length - 1 ? 250 : 120); w8(0); w8(0)
      w8(0x2C); w16(0); w16(0); w16(W); w16(H); w8(0)
      lzw(px)
    })
    w8(0x3B)
    let bin = ''; for (let i = 0; i < out.length; i += 8192) bin += String.fromCharCode.apply(null, out.slice(i, i + 8192))
    return { b64: btoa(bin), W, H, n: frames.length }
  }`
  // A profile has one window, shared by all its sessions: only the tab on screen takes input and draws frames.
  // Whatever needs that brings its tab forward and runs one at a time.
  const onScreen = (B, s, fn) => {
    const run = (B.screen || Promise.resolve()).then(async () => { await B.send('Page.bringToFront', {}, s).catch(() => {}); return fn() })
    B.screen = run.catch(() => {})
    return run
  }
  const recordFrame = async (B, s, st, tid, action) => {
    const rec = st.rec
    if (!rec || !rec.on || rec.frames.length >= 200) return
    try {
      const v = await viewport(B, s)
      const W = Math.min(800, v.w), k = W / v.w
      const data = await capture(B, s, { x: 0, y: 0, width: v.w, height: v.h }, W, Math.round(v.h * k), 'jpeg')
      const fr = st.frames.get(tid)
      const toG = (p) => (p && fr ? [p[0] * fr.w / fr.fw * k, p[1] * fr.h / fr.fh * k] : null)
      rec.frames.push({ data, action: action ? { label: action.label, at: toG(action.at), from: toG(action.from), to: toG(action.to) } : null })
    } catch (e) {}
  }
  const uploadsDir = path.join(ctx.homePath, '.nonla-desk', 'agent-desk', 'uploads')
  const cleanUploads = () => {
    try { for (const d of fs.readdirSync(uploadsDir)) { const fp = path.join(uploadsDir, d); if (Date.now() - fs.statSync(fp).mtimeMs > 24 * 3600e3) fs.rmSync(fp, { recursive: true, force: true }) } } catch (e) {}
  }
  const writeTmp = (name, buf) => {
    cleanUploads()
    const dir = path.join(uploadsDir, ctx.crypto.randomBytes(6).toString('hex'))
    fs.mkdirSync(dir, { recursive: true })
    const base = path.basename(String(name || ''))
    const fp = path.join(dir, base && base !== '.' && base !== '..' ? base : 'file')
    fs.writeFileSync(fp, buf)
    return fp
  }
  const dropFiles = async (B, s, st, tid, coordinate, files) => {
    const p = await toCss(B, s, st, tid, coordinate[0], coordinate[1])
    const data = { items: [], files, dragOperationsMask: 1 }
    await onScreen(B, s, async () => { for (const type of ['dragEnter', 'dragOver', 'drop']) await B.send('Input.dispatchDragEvent', { type, x: p.x, y: p.y, data }, s) })
  }

  // ── temp files for base64 uploads and GIF drops (any size; Chrome streams files from disk) ──
  // files an agent may never upload: keys, tokens, keychains, Agent Desk's own data.
  // A page could talk an agent into it, and these reads skip Claude Code's own file permissions.
  const SECRET = /(^|\/)(\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.netrc|\.nonla-desk|\.password-store)(\/|$)|(^|\/)\.config\/(gcloud|gh)(\/|$)|(^|\/)\.claude\/\.credentials|\/Library\/Keychains(\/|$)|(^|\/)\.env(\.[\w-]+)?$|\.(pem|p12|pfx)$/i
  const refuseSecret = (p) => { if (SECRET.test(p)) throw new Error('Refused to upload ' + p + ': it looks like a key, token or credentials file. Ask the user to upload it themselves.') }

  // ── tools (same names, inputs and output text as Claude in Chrome) ──
  const tabIdProp = (what) => ({ tabId: { type: 'number', description: 'Tab ID to ' + what + '. Must be a tab in the current group. Use tabs_context_mcp first if you don\'t have a valid tab ID.' } })
  const COMPUTER_ACTIONS = ['left_click', 'right_click', 'type', 'screenshot', 'wait', 'scroll', 'key', 'left_click_drag', 'double_click', 'triple_click', 'zoom', 'scroll_to', 'hover']
  const SUMMARY = { type: 'string', description: 'A few words saying what this action does on the page and to what, for example \'Sends the drafted reply to pat@example.com\' or \'Opens the Filters menu\'. Set it on every left_click, right_click, double_click, triple_click, left_click_drag, key and type action. State the effect only, and accurately: no reasons, nothing about what you were asked or allowed to do, no passwords or other secrets.' }
  const TOOLS = [
    { name: 'tabs_context_mcp', description: 'Get context information about the current MCP tab group. Returns all tab IDs inside the group if it exists. CRITICAL: You must get the context at least once before using other browser automation tools so you know what tabs exist. Each new conversation should create its own new tab (using tabs_create_mcp) rather than reusing existing tabs, unless the user explicitly asks to use an existing tab. Not needed before navigate with newTab: true.',
      inputSchema: { type: 'object', properties: { createIfEmpty: { type: 'boolean', description: 'Creates a new MCP tab group if none exists, creates a new Window with a new tab group containing an empty tab (which can be used for this conversation). If a MCP tab group already exists, this parameter has no effect.' } } } },
    { name: 'tabs_create_mcp', description: 'Creates a new empty tab in the MCP tab group. CRITICAL: You must get the context using tabs_context_mcp at least once before using other browser automation tools so you know what tabs exist. Tabs you create are yours to clean up: close each one with tabs_close_mcp as soon as you no longer need it, and close any that remain before finishing your task. Leave a tab open only if the user asked to see it or wants it kept open. To open a URL in a new tab, call navigate with newTab: true instead.', inputSchema: { type: 'object', properties: {} } },
    { name: 'tabs_close_mcp', description: 'Close a tab in the MCP tab group by its ID. Use to clean up tabs you\'re done with. Only tabs in this session\'s group are closable; call tabs_context_mcp first to get valid IDs. If you close the group\'s last tab, the group is removed — the next tabs_context_mcp with createIfEmpty starts fresh.',
      inputSchema: { type: 'object', properties: { tabId: { type: 'number', description: 'The ID of the tab to close. Must be in this session\'s tab group. Get valid IDs from tabs_context_mcp.' } }, required: ['tabId'] } },
    { name: 'navigate', description: 'Navigate to a URL, or go forward/back in browser history. tabId may be omitted for URL navigation when calling navigate STANDALONE (not inside browser_batch): tabs_context_mcp{createIfEmpty:true} is called for you and the first tab in the session\'s group is navigated — its result is appended to this call\'s output so you have the tab list and ids for subsequent calls. Inside browser_batch, navigate (and other tools that act on a page) requires an explicit tabId. tabId is required for url:"back"/"forward". A tab opened for you this way is yours to clean up, the same as one from tabs_create_mcp. To open a page in a new tab, call navigate with newTab: true; tabs_context_mcp and tabs_create_mcp are not needed first. Wait for its result, which gives the tab\'s ID, before you act on that page.',
      inputSchema: { type: 'object', properties: {
        url: { type: 'string', description: 'The URL to navigate to. Can be provided with or without protocol (defaults to https://). Use "forward" to go forward in history or "back" to go back in history.' },
        tabId: { type: 'number', description: 'Tab ID to navigate. Must be a tab in the current group. If omitted for URL navigation when calling navigate standalone, tabs_context_mcp{createIfEmpty:true} is called for you. Required for url:"back"/"forward" and for navigate inside browser_batch.' },
        newTab: { type: 'boolean', description: 'Open the URL in a new tab of this session\'s group. tabId is ignored. Not for use inside browser_batch.' },
        force: { type: 'boolean', description: 'If the page shows a "Leave site?" dialog because of unsaved changes, discard those changes and navigate anyway. Defaults to false: navigation is blocked and an error is returned so you can decide first. Set it only after that error, and only if the unsaved input is your own or the user agreed to lose it.' } }, required: ['url'] } },
    { name: 'computer', description: 'Use a mouse and keyboard to interact with a web browser, and take screenshots. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs.\n* Whenever you intend to click on an element like an icon, you should consult a screenshot to determine the coordinates of the element before moving the cursor.\n* If you tried clicking on a program or link but it failed to load, even after waiting, try adjusting your click location so that the tip of the cursor visually falls on the element that you want to click.\n* Make sure to click any buttons, links, icons, etc with the cursor tip in the center of the element. Don\'t click boxes on their edges unless asked.',
      inputSchema: { type: 'object', properties: {
        action: { type: 'string', enum: COMPUTER_ACTIONS, description: 'The action to perform:\n* `left_click`: Click the left mouse button at the specified coordinates.\n* `right_click`: Click the right mouse button at the specified coordinates to open context menus.\n* `double_click`: Double-click the left mouse button at the specified coordinates.\n* `triple_click`: Triple-click the left mouse button at the specified coordinates.\n* `type`: Type a string of text.\n* `screenshot`: Take a screenshot of the screen.\n* `wait`: Wait for a specified number of seconds.\n* `scroll`: Scroll up, down, left, or right at the specified coordinates.\n* `key`: Press a specific keyboard key.\n* `left_click_drag`: Drag from start_coordinate to coordinate.\n* `zoom`: Take a screenshot of a specific region for closer inspection.\n* `scroll_to`: Scroll an element into view using its element reference ID from read_page or find tools.\n* `hover`: Move the mouse cursor to the specified coordinates or element without clicking. Useful for revealing tooltips, dropdown menus, or triggering hover states.' },
        action_summary: SUMMARY,
        coordinate: { type: 'array', items: { type: 'number' }, description: '(x, y): The x (pixels from the left edge) and y (pixels from the top edge) coordinates. Required for `left_click`, `right_click`, `double_click`, `triple_click`, and `scroll`. For `left_click_drag`, this is the end position.' },
        duration: { type: 'number', minimum: 0, maximum: 10, description: 'The number of seconds to wait. Required for `wait`. Maximum 10 seconds.' },
        modifiers: { type: 'string', description: 'Modifier keys for click actions. Supports: "ctrl", "shift", "alt", "cmd" (or "meta"), "win" (or "windows"). Can be combined with "+" (e.g., "ctrl+shift", "cmd+alt"). Optional.' },
        ref: { type: 'string', description: 'Element reference ID from read_page or find tools (e.g., "ref_38", "ref_412877"). Required for `scroll_to` action. Can be used as alternative to `coordinate` for click actions.' },
        region: { type: 'array', items: { type: 'number' }, description: '(x0, y0, x1, y1): The rectangular region to capture for `zoom`. Coordinates define a rectangle from top-left (x0, y0) to bottom-right (x1, y1) in pixels from the viewport origin. Required for `zoom` action. Useful for inspecting small UI elements like icons, buttons, or text.' },
        repeat: { type: 'number', minimum: 1, maximum: 100, description: 'Number of times to repeat the key sequence. Only applicable for `key` action. Must be a positive integer between 1 and 100. Default is 1. Useful for navigation tasks like pressing arrow keys multiple times.' },
        save_to_disk: { type: 'boolean', description: 'For screenshot/zoom actions: save the image to disk so it can be attached to a message for the user. Returns the saved path in the tool result. Only set this when you intend to share the image — screenshots you\'re just looking at don\'t need saving.' },
        scale: { type: 'number', minimum: 0.1, maximum: 1, description: 'For `screenshot` and `zoom` only. Scale factor in [0.1, 1] for the returned image; 1 (default) uses the full image token budget, 0.5 returns an image at half the width and height (~quarter of the tokens). Coordinates are ALWAYS in the full-resolution coordinate frame (reported with every scaled screenshot), never in the scaled image\'s own pixels.' },
        scroll_amount: { type: 'number', minimum: 1, maximum: 10, description: 'The number of scroll wheel ticks. Optional for `scroll`, defaults to 3.' },
        scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'The direction to scroll. Required for `scroll`.' },
        start_coordinate: { type: 'array', items: { type: 'number' }, description: '(x, y): The starting coordinates for `left_click_drag`.' },
        text: { type: 'string', description: 'The text to type (for `type` action) or the key(s) to press (for `key` action). For `key` action: Provide space-separated keys (e.g., "Backspace Backspace Delete"). Supports keyboard shortcuts using the platform\'s modifier key (use "cmd" on Mac, "ctrl" on Windows/Linux, e.g., "cmd+a" or "ctrl+a" for select all). Page zoom shortcuts (e.g. "cmd+=", "ctrl+-", "cmd+0") are not supported and will return an error - use the `zoom` action to magnify a region of the page instead.' },
        ...tabIdProp('execute the action on') }, required: ['action', 'tabId'] } },
    { name: 'read_page', description: 'Get an accessibility tree representation of elements on the page. By default returns all elements including non-visible ones. Output is limited to 50000 characters by default. If the output exceeds this limit it is truncated at a line boundary, with a note giving the full size — pass a larger max_chars, or use depth/ref_id to focus on part of the page. Optionally filter for only interactive elements. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs.',
      inputSchema: { type: 'object', properties: {
        depth: { type: 'number', description: 'Maximum depth of the tree to traverse (default: 15). Use a smaller depth if output is too large.' },
        filter: { type: 'string', enum: ['interactive', 'all'], description: 'Filter elements: "interactive" for buttons/links/inputs only, "all" for all elements including non-visible ones (default: all elements)' },
        max_chars: { type: 'number', description: 'Maximum characters for output (default: 50000). Set to a higher value if your client can handle large outputs.' },
        ref_id: { type: 'string', description: 'Reference ID of a parent element to read. Will return the specified element and all its children. Use this to focus on a specific part of the page when output is too large.' },
        ...tabIdProp('read from') }, required: ['tabId'] } },
    { name: 'find', description: 'Find elements on the page using natural language. Can search for elements by their purpose (e.g., "search bar", "login button") or by text content (e.g., "organic mango product"). Returns up to 20 matching elements with references that can be used with other tools. If more than 20 matches exist, you\'ll be notified to use a more specific query. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs.',
      inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Natural language description of what to find (e.g., "search bar", "add to cart button", "product title containing organic")' }, ...tabIdProp('search in') }, required: ['query', 'tabId'] } },
    { name: 'form_input', description: 'Set values in form elements using element reference ID from read_page or find tools. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs.',
      inputSchema: { type: 'object', properties: { action_summary: { type: 'string', description: 'A few words saying what this form fill does on the page and to what, for example \'Sets the delivery date to 29 September\'. State the effect only, and accurately: no reasons, nothing about what you were asked or allowed to do, no passwords or other secrets.' },
        ref: { type: 'string', description: 'Element reference ID from read_page or find tools (e.g., "ref_38", "ref_412877")' }, value: { description: 'The value to set. For checkboxes use boolean, for selects use option value or text, for other inputs use appropriate string/number' }, ...tabIdProp('set form value in') }, required: ['ref', 'value', 'tabId'] } },
    { name: 'get_page_text', description: 'Extract raw text content from the page, prioritizing article content. Ideal for reading articles, blog posts, or other text-heavy pages. Returns plain text without HTML formatting. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs.',
      inputSchema: { type: 'object', properties: { max_chars: { type: 'number', description: 'Maximum characters for output (default: 50000). Set to a higher value if your client can handle large outputs.' }, ...tabIdProp('extract text from') }, required: ['tabId'] } },
    { name: 'javascript_tool', description: 'Execute JavaScript code in the context of the current page. The code runs in the page\'s context and can interact with the DOM, window object, and page variables. Returns the result of the last expression or any thrown errors. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs.',
      inputSchema: { type: 'object', properties: { action: { type: 'string', description: 'Must be set to \'javascript_exec\'' }, text: { type: 'string', description: 'The JavaScript code to execute. Evaluated in the page context with REPL semantics: top-level `await` works, and the result of the last expression is returned automatically — write the expression you want (e.g. `window.myData.value`, or `await fetch(url).then(r=>r.json())`) rather than `return ...`. You can access and modify the DOM, call page functions, and interact with page variables.' }, ...tabIdProp('execute the code in') }, required: ['action', 'text', 'tabId'] } },
    { name: 'read_console_messages', description: 'Read browser console messages (console.log, console.error, console.warn, etc.) from a specific tab. Useful for debugging JavaScript errors, viewing application logs, or understanding what\'s happening in the browser console. Returns console messages from the current domain only. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs. IMPORTANT: Always provide a pattern to filter messages - without a pattern, you may get too many irrelevant messages.',
      inputSchema: { type: 'object', properties: { clear: { type: 'boolean', description: 'If true, clear the console messages after reading to avoid duplicates on subsequent calls. Default is false.' }, limit: { type: 'number', description: 'Maximum number of messages to return. Defaults to 100. Increase only if you need more results.' }, onlyErrors: { type: 'boolean', description: 'If true, only return error and exception messages. Default is false (return all message types).' }, pattern: { type: 'string', description: 'Regex pattern to filter console messages. Only messages matching this pattern will be returned (e.g., \'error|warning\' to find errors and warnings, \'MyApp\' to filter app-specific logs). You should always provide a pattern to avoid getting too many irrelevant messages.' }, ...tabIdProp('read console messages from') }, required: ['tabId'] } },
    { name: 'read_network_requests', description: 'Read HTTP network requests (XHR, Fetch, documents, images, etc.) from a specific tab. Useful for debugging API calls, monitoring network activity, or understanding what requests a page is making. Returns all network requests made by the current page, including cross-origin requests. Requests are automatically cleared when the page navigates to a different domain. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs.',
      inputSchema: { type: 'object', properties: { clear: { type: 'boolean', description: 'If true, clear the network requests after reading to avoid duplicates on subsequent calls. Default is false.' }, limit: { type: 'number', description: 'Maximum number of requests to return. Defaults to 100. Increase only if you need more results.' }, urlPattern: { type: 'string', description: 'Optional URL pattern to filter requests. Only requests whose URL contains this string will be returned (e.g., \'/api/\' to filter API calls, \'example.com\' to filter by domain).' }, ...tabIdProp('read network requests from') }, required: ['tabId'] } },
    { name: 'resize_window', description: 'Resize the current browser window to specified dimensions. Useful for testing responsive designs or setting up specific screen sizes. If you don\'t have a valid tab ID, use tabs_context_mcp first to get available tabs.',
      inputSchema: { type: 'object', properties: { height: { type: 'number', description: 'Target window height in pixels' }, width: { type: 'number', description: 'Target window width in pixels' }, ...tabIdProp('get the window for') }, required: ['width', 'height', 'tabId'] } },
    { name: 'file_upload', description: 'Upload one or multiple files to a file input element on the page. Do not click on file upload buttons or file inputs — clicking opens a native file picker dialog that you cannot see or interact with. Instead, use read_page or find to locate the file input element, then use this tool with its ref to upload files directly. Pass absolute `paths` of files on the Mac that runs the browser (not on an SSH host the agent may run on). There is no size limit.',
      inputSchema: { type: 'object', properties: { files: { type: 'array', description: 'Populated by the client from `paths` after it reads them under its own file-read permissions; do not set this yourself.', items: { type: 'object', properties: { data: { type: 'string', description: 'Base64-encoded file contents.' }, mimeType: { type: 'string', description: 'MIME type of the file.' }, name: { type: 'string', description: 'File name shown to the page.' } }, required: ['data', 'name'] } }, paths: { type: 'array', items: { type: 'string' }, description: 'Absolute paths to the files to upload.' }, ref: { type: 'string', description: 'Element reference ID of the file input from read_page or find tools (e.g., "ref_38", "ref_412877").' }, ...tabIdProp('upload in') }, required: ['ref', 'tabId'] } },
    { name: 'upload_image', description: 'Upload a screenshot you took with the computer tool\'s screenshot action to a file input or drag & drop target. Screenshot IDs expire a few minutes after capture, so take the screenshot of what you want to upload right before uploading. This tool cannot upload user-attached images or other files; use file_upload with the file\'s path for those. Supports two approaches: (1) ref - for targeting specific elements, especially hidden file inputs, (2) coordinate - for drag & drop to visible locations like Google Docs. Provide either ref or coordinate, not both.',
      inputSchema: { type: 'object', properties: { coordinate: { type: 'array', items: { type: 'number' }, description: 'Viewport coordinates [x, y] for drag & drop to a visible location. Use this for drag & drop targets like Google Docs. Provide either ref or coordinate, not both.' }, filename: { type: 'string', description: 'Optional filename for the uploaded file (default: "image.png")' }, imageId: { type: 'string', description: 'ID of a screenshot from the computer tool\'s screenshot action, taken shortly before this call.' }, ref: { type: 'string', description: 'Element reference ID from read_page or find tools (e.g., "ref_38", "ref_412877"). Use this for file inputs (especially hidden ones) or specific elements. Provide either ref or coordinate, not both.' }, tabId: { type: 'number', description: 'Tab ID where the target element is located. This is where the image will be uploaded to.' } }, required: ['imageId', 'tabId'] } },
    { name: 'gif_creator', description: 'Manage GIF recording and export for browser automation sessions. Control when to start/stop recording browser actions (clicks, scrolls, navigation), then export as an animated GIF with visual overlays (click indicators, action labels, progress bar, watermark). All operations are scoped to the tab\'s group. When starting recording, take a screenshot immediately after to capture the initial state as the first frame. When stopping recording, take a screenshot immediately before to capture the final state as the last frame. For export, either provide \'coordinate\' to drag/drop upload to a page element, or set \'download: true\' to download the GIF.',
      inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['start_recording', 'stop_recording', 'export', 'clear'], description: 'Action to perform: \'start_recording\' (begin capturing), \'stop_recording\' (stop capturing but keep frames), \'export\' (generate and export GIF), \'clear\' (discard frames)' }, coordinate: { type: 'array', items: { type: 'number' }, description: 'For export: viewport coordinates [x, y] to drag & drop the GIF onto a page element.' }, download: { type: 'boolean', description: 'Always set this to true for the \'export\' action only. This causes the gif to be downloaded in the browser.' }, filename: { type: 'string', description: 'Optional filename for exported GIF (default: \'recording-[timestamp].gif\'). For \'export\' action only.' },
        options: { type: 'object', description: 'Optional GIF enhancement options for \'export\' action. Properties: showClickIndicators (bool), showDragPaths (bool), showActionLabels (bool), showProgressBar (bool), showWatermark (bool), quality (number 1-30). All default to true except quality (default: 10).', properties: { quality: { type: 'number', description: 'GIF compression quality, 1-30 (lower = better quality, slower encoding). Default: 10' }, showActionLabels: { type: 'boolean', description: 'Show black labels describing actions (default: true)' }, showClickIndicators: { type: 'boolean', description: 'Show orange circles at click locations (default: true)' }, showDragPaths: { type: 'boolean', description: 'Show red arrows for drag actions (default: true)' }, showProgressBar: { type: 'boolean', description: 'Show orange progress bar at bottom (default: true)' }, showWatermark: { type: 'boolean', description: 'Show a small watermark (default: true)' } } },
        tabId: { type: 'number', description: 'Tab ID to identify which tab group this operation applies to' } }, required: ['action', 'tabId'] } },
  ]
  TOOLS.push({ name: 'browser_batch', description: 'Execute a sequence of browser tool calls in ONE round trip. Each item is {name, input} where input is exactly what you\'d pass to that tool standalone. Actions execute SEQUENTIALLY (not in parallel) and stop on the first error. Use this tool extensively to quickly execute work whenever you can predict two or more steps ahead — e.g. navigate, click a field, type, press Return, screenshot. Screenshots and other images are returned interleaved with outputs; coordinates you write in THIS batch refer to the screenshot taken BEFORE this call. browser_batch cannot be nested.',
    inputSchema: { type: 'object', properties: { actions: { type: 'array', description: 'List of tool calls to execute sequentially. Example: [{"name":"computer","input":{"action":"left_click","coordinate":[100,200],"tabId":123}},{"name":"computer","input":{"action":"type","text":"hello","tabId":123}},{"name":"navigate","input":{"url":"https://example.com","tabId":123}}]',
      items: { type: 'object', properties: { name: { type: 'string', description: 'Tool name (e.g. computer, navigate, find, tabs_create_mcp). browser_batch cannot be nested.' }, input: { type: 'object', additionalProperties: {}, properties: {}, description: 'That tool\'s input — same shape you\'d pass when calling it directly.' } }, required: ['name', 'input'] } } }, required: ['actions'] } })
  // there is no default profile: every call names the one it means, out of those added to the agent
  const BROWSER_ID = { type: 'string', description: 'The id of the browser profile to act on, from list_browsers. Tab ids belong to the profile they came from.' }
  for (const t of TOOLS) { t.inputSchema.properties.browser_id = BROWSER_ID; t.inputSchema.required = [...(t.inputSchema.required || []), 'browser_id'] }
  TOOLS[TOOLS.length - 1].description += ' Pass browser_id once, on the batch itself: all its actions run on that profile.'
  TOOLS.unshift({ name: 'list_browsers', description: 'List the browser profiles the user added to this agent: browser_id, name, whether it is running and how many tabs are open. Call it first, because every other browser tool needs a browser_id. Each profile has its own logins and cookies: pick the one whose name fits the task, and ask the user when that is not clear.', inputSchema: { type: 'object', properties: {} } })

  const T = (t) => ({ type: 'text', text: String(t) })
  const IMG = (data, mimeType) => ({ type: 'image', data, mimeType })
  const truncate = (s, max, hint) => {
    if (s.length <= max) return s
    let cutAt = s.lastIndexOf('\n', max); if (cutAt <= 0) cutAt = max
    return s.slice(0, cutAt) + '\n[output truncated at ' + cutAt + ' of ' + s.length + ' characters. Pass a larger max_chars (default 50000) to see more, ' + hint + ']'
  }
  const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.keys(v).sort().reduce((o, k) => { o[k] = sortKeys(v[k]); return o }, {}) : v)
  const hhmm = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })
  const LEVEL = { log: 'LOG', info: 'INFO', warning: 'WARNING', warn: 'WARNING', error: 'ERROR', debug: 'DEBUG', verbose: 'DEBUG', exception: 'EXCEPTION', assert: 'ERROR', dir: 'LOG', table: 'LOG', trace: 'LOG' }
  const saveImage = (sid, data, ext) => {
    const dir = path.join(ctx.homePath, '.nonla-desk', 'agent-desk', 'screenshots')
    fs.mkdirSync(dir, { recursive: true })
    const fp = path.join(dir, sid + '.' + ext)
    fs.writeFileSync(fp, Buffer.from(data, 'base64'))
    return fp
  }

  // one tool call → { parts: [text | image], tab: tabId the call ran on (for Tab Context), error? }
  const runTool = async (prof, st, name, a, inBatch) => {
    if (!st.rec) st.rec = { on: false, frames: [] }
    const B = await connect(prof.id, 'bg')
    if (name === 'tabs_context_mcp') {
      let list = await groupTabs(B, st)
      if (!list.length) {
        if (!a.createIfEmpty) return { parts: [T(st.everGroup ? 'This session\'s tab group no longer exists. Its tabs were closed or moved out of the group, and a moved tab may still be open. Use createIfEmpty: true to create a new group.' : 'No MCP tab group exists for this session yet. Use createIfEmpty: true to create one.')], noContext: true }
        await createGroup(B, st)
        list = await groupTabs(B, st)
      }
      st.groupId = st.groupId || Math.floor(1e9 + Math.random() * 1e9)
      return { parts: [T(JSON.stringify({ availableTabs: list.map(({ n, t }) => ({ tabId: n, title: tabTitle(t), url: tabUrl(t) })), tabGroupId: st.groupId }))] }
    }
    if (name === 'tabs_create_mcp') {
      if (!(await groupTabs(B, st)).length) { await createGroup(B, st); const l = await groupTabs(B, st); return { parts: [T('Created new tab. Tab ID: ' + l[0].n)], tab: l[0].n } }
      const n = await newTab(B, st, null)
      return { parts: [T('Created new tab. Tab ID: ' + n)], tab: n }
    }
    if (name === 'tabs_close_mcp') {
      const { tid, n } = await resolveTab(B, st, a.tabId)
      await B.send('Target.closeTarget', { targetId: tid })
      st.group.delete(n)
      await sleep(150)
      const left = (await groupTabs(B, st)).length
      return { parts: [T('Closed tab ' + n + '. ' + (left ? left + ' tab(s) remain.' : 'Group is now empty (auto-removed).'))] }
    }
    if (name === 'navigate') {
      const url = String(a.url || '').trim()
      if (a.newTab) {
        if (inBatch) throw new Error('newTab is not supported inside browser_batch')
        // the session's first tab goes where tabs_context_mcp would put it: the blank window Chrome starts with, not a second one
        let n
        const empty = !(await groupTabs(B, st)).length
        if (empty && !st.creating) { await createGroup(B, st); n = (await groupTabs(B, st))[0].n }
        else { await st.creating; n = await newTab(B, st, null) }
        const { s, tid } = await resolveTab(B, st, n)
        const final = await go(B, s, tid, url, a.force)
        if (st.rec.on) await onScreen(B, s, () => recordFrame(B, s, st, tid, { label: 'Navigate to ' + final }))
        return { parts: [T('Navigated to ' + final), T('Opened in tab ' + n + '. Close it with tabs_close_mcp when you\'re done.')], tab: n }
      }
      let tabId = a.tabId
      if ((tabId === undefined || tabId === null) && !inBatch && url !== 'back' && url !== 'forward') {
        if (!(await groupTabs(B, st)).length) await createGroup(B, st)
        tabId = (await groupTabs(B, st))[0].n
      }
      const { s, tid, n } = await resolveTab(B, st, tabId)
      const final = await go(B, s, tid, url, a.force)
      if (st.rec.on) await onScreen(B, s, () => recordFrame(B, s, st, tid, { label: 'Navigate to ' + final }))
      return { parts: [T(url === 'back' || url === 'forward' ? 'Navigated ' + url + ' to ' + final : 'Navigated to ' + final)], tab: n }
    }
    if (name === 'gif_creator') {
      await resolveTab(B, st, a.tabId)
      const rec = st.rec
      if (a.action === 'start_recording') { rec.on = true; return { parts: [T('Started recording browser actions for this tab group. Take a screenshot now to capture the initial state as the first frame.')], tab: Number(a.tabId) } }
      if (a.action === 'stop_recording') { rec.on = false; return { parts: [T('Stopped recording. ' + rec.frames.length + ' frame(s) captured.')], tab: Number(a.tabId) } }
      if (a.action === 'clear') { const n = rec.frames.length; rec.frames = []; rec.on = false; return { parts: [T('Cleared ' + n + ' frame(s).')], tab: Number(a.tabId) } }
      if (a.action === 'export') {
        if (!rec.frames.length) throw new Error('No frames recorded. Start recording, take actions, then export.')
        const { targetId } = await B.send('Target.createTarget', { url: 'about:blank', background: true })
        let res
        try {
          const s2 = await attach(B, targetId)
          const r = await B.send('Runtime.evaluate', { expression: '(' + GIF_LIB + ')(' + JSON.stringify(rec.frames) + ',' + JSON.stringify(a.options || {}) + ')', awaitPromise: true, returnByValue: true }, s2, 120000)
          if (r.exceptionDetails) throw new Error('GIF encoding failed: ' + (r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text))
          res = r.result.value
        } finally { B.send('Target.closeTarget', { targetId }).catch(() => {}) }
        const fname = path.basename(a.filename || 'recording-' + Date.now() + '.gif')
        const buf = Buffer.from(res.b64, 'base64')
        if (Array.isArray(a.coordinate)) {
          const { s, tid } = await resolveTab(B, st, a.tabId)
          await dropFiles(B, s, st, tid, a.coordinate, [writeTmp(fname, buf)])
          return { parts: [T('Exported GIF (' + res.n + ' frames, ' + res.W + 'x' + res.H + ', ' + Math.round(buf.length / 1024) + ' KB) and dropped it at (' + a.coordinate[0] + ', ' + a.coordinate[1] + ')')], tab: Number(a.tabId) }
        }
        const dl = path.join(ctx.homePath, 'Downloads')
        fs.mkdirSync(dl, { recursive: true })
        let fp = path.join(dl, fname)
        for (let i = 1; fs.existsSync(fp); i++) fp = path.join(dl, fname.replace(/(\.gif)?$/i, ' (' + i + ').gif'))
        fs.writeFileSync(fp, buf)
        return { parts: [T('Exported GIF (' + res.n + ' frames, ' + res.W + 'x' + res.H + ', ' + Math.round(buf.length / 1024) + ' KB). Downloaded to ' + fp)], tab: Number(a.tabId) }
      }
      throw new Error('Unknown gif_creator action ' + a.action)
    }
    const { s, tid, n } = await resolveTab(B, st, a.tabId)
    const done = (parts) => ({ parts, tab: n })
    if (name === 'computer') return done(a.action === 'wait' ? await computer(B, s, st, tid, a) : await onScreen(B, s, () => computer(B, s, st, tid, a)))
    if (name === 'read_page') {
      const filter = a.filter === 'interactive' ? 'interactive' : 'all'
      const lines = await lib(B, s, 'tree(' + JSON.stringify(a.ref_id || null) + ',' + JSON.stringify(filter) + ',' + (Number(a.depth) >= 0 && a.depth !== undefined ? Number(a.depth) : 15) + ')')
      const v = await viewport(B, s)
      const body = truncate(lines.join('\n'), Number(a.max_chars) || 50000, 'or use ref_id or a smaller depth to focus.')
      return done([T((body || '(no elements)') + '\n\nViewport: ' + v.w + 'x' + v.h)])
    }
    if (name === 'find') {
      const r = await lib(B, s, 'find(' + JSON.stringify(String(a.query || '')) + ')')
      const head = r.n + ' element' + (r.n === 1 ? '' : 's') + ' share' + (r.n === 1 ? 's' : '') + ' words with the query' + (r.fill.length ? ', then other controls of the kind asked for or on screen:' : ':')
      return done([T(head + '\n' + [...r.list, ...r.fill].join('\n') + (r.more ? '\n\nMore than 20 elements match. Use a more specific query.' : ''))])
    }
    if (name === 'form_input') { const out = await lib(B, s, 'setValue(' + JSON.stringify(a.ref) + ',' + JSON.stringify(a.value) + ')'); if (st.rec.on) await onScreen(B, s, () => recordFrame(B, s, st, tid, { label: a.action_summary || 'Fill ' + a.ref })); return done([T(out)]) }
    if (name === 'get_page_text') {
      const r = await lib(B, s, 'text()')
      const info = await evalPage(B, s, '({ t: document.title, u: location.href })')
      const all = 'Title: ' + info.t + '\nURL: ' + info.u + '\nSource element: <' + r.src + '>\n---\n' + r.text
      const max = Number(a.max_chars) || 50000
      return done([T(all.length > max ? all.slice(0, max) + '\n\n[output truncated at ' + max + ' of ' + all.length + ' characters. Pass a larger max_chars (default 50000) to see more, or use read_page with a ref_id to focus on a smaller section.]' : all)])
    }
    if (name === 'javascript_tool') {
      const jsErr = (d) => new Error('JavaScript execution error: ' + ((d.exception && d.exception.description) || d.text))
      const r = await B.send('Runtime.evaluate', { expression: String(a.text || ''), awaitPromise: true, returnByValue: false, replMode: true, userGesture: true, objectGroup: 'adb-js' }, s, 60000)
      if (r.exceptionDetails) throw jsErr(r.exceptionDetails)
      let v = r.result
      if (v.objectId) { // a returned promise is awaited too; objects come back by value
        const r2 = v.subtype === 'promise' ? await B.send('Runtime.awaitPromise', { promiseObjectId: v.objectId, returnByValue: true }, s, 60000)
          : await B.send('Runtime.callFunctionOn', { objectId: v.objectId, functionDeclaration: 'function () { return this }', returnByValue: true }, s)
        B.send('Runtime.releaseObjectGroup', { objectGroup: 'adb-js' }, s).catch(() => {})
        if (r2.exceptionDetails) throw jsErr(r2.exceptionDetails)
        v = r2.result
      }
      return done([T(v.type === 'undefined' ? 'undefined' : v.value !== undefined ? (typeof v.value === 'string' ? v.value : JSON.stringify(sortKeys(v.value), null, 2)) : v.description || v.type)])
    }
    if (name === 'read_console_messages') {
      await watch(B, s)
      await sleep(100)
      const all = B.logs.get(tid) || []
      let re = null
      if (a.pattern && String(a.pattern).length > 500) throw new Error('Pattern is too long (500 characters at most)')
      if (a.pattern) { try { re = new RegExp(a.pattern) } catch (e) { throw new Error('Invalid regex pattern: ' + e.message) } }
      let l = all.filter((m) => (!a.onlyErrors || /^(error|exception|assert)$/.test(m.level)) && (!re || re.test(m.text)))
      const lim = Number(a.limit) || 100
      l = l.slice(-lim)
      if (a.clear) all.length = 0
      if (!l.length) return done([T('No console messages found for this tab' + (a.pattern || a.onlyErrors ? ' matching the filter.' : '.'))])
      return done([T('Found ' + l.length + ' console message' + (l.length === 1 ? '' : 's') + ':\n\n' + l.map((m, i) => '[' + (i + 1) + '] [' + hhmm(m.at) + '] [' + (LEVEL[m.level] || String(m.level).toUpperCase()) + ']\n' + m.text).join('\n\n'))])
    }
    if (name === 'read_network_requests') {
      await watch(B, s)
      const map = B.net.get(tid) || new Map()
      const all = [...map.values()].filter((e) => !a.urlPattern || e.url.includes(a.urlPattern))
      if (a.clear) map.clear()
      if (!all.length) return done([T('No network requests found for this tab.\n\nNote: Network tracking starts the first time this tool is called on a tab. If the page loaded before that, you may need to refresh the page or perform actions that trigger network requests.')])
      const lim = Number(a.limit) || 100, shown = all.slice(0, lim)
      return done([T('Found ' + all.length + ' network request' + (all.length === 1 ? '' : 's') + (shown.length < all.length ? ' (showing first ' + shown.length + ' of ' + all.length + ')' : '') + ':\n\n' +
        shown.map((e, i) => (i + 1) + '. url: ' + (e.url.startsWith('data:') ? 'data:' : e.url) + '\n   method: ' + e.method + '\n   ' + (e.error ? 'error: ' + e.error : 'statusCode: ' + (e.status != null ? e.status : 'pending'))).join('\n\n'))])
    }
    if (name === 'resize_window') {
      const { windowId } = await B.send('Browser.getWindowForTarget', { targetId: tid })
      await B.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }).catch(() => {})
      await B.send('Browser.setWindowBounds', { windowId, bounds: { width: Math.round(a.width), height: Math.round(a.height) } })
      st.frames.delete(tid)
      return done([T('Resized window to ' + Math.round(a.width) + 'x' + Math.round(a.height))])
    }
    if (name === 'file_upload') {
      // files are read from this Mac, where Chrome runs, whichever machine the agent is on
      const o = await evalPage(B, s, '(' + PAGE_LIB + ').get(' + JSON.stringify(a.ref) + ')', false)
      const isFile = await B.send('Runtime.callFunctionOn', { objectId: o.objectId, functionDeclaration: 'function () { return this.tagName === "INPUT" && this.type === "file" }', returnByValue: true }, s)
      if (!isFile.result.value) throw new Error('Element ' + a.ref + ' is not a file input')
      let paths = Array.isArray(a.paths) ? a.paths : []
      if (Array.isArray(a.files) && a.files.length) paths = a.files.map((f) => writeTmp(f.name, Buffer.from(f.data, 'base64')))
      if (!paths.length) throw new Error('No files given: pass paths')
      for (const p of paths) if (!fs.existsSync(p)) throw new Error('File not found: ' + p)
      for (const p of paths) { refuseSecret(p); refuseSecret(fs.realpathSync(p)) }
      await B.send('DOM.setFileInputFiles', { files: paths, objectId: o.objectId }, s)
      B.send('Runtime.releaseObjectGroup', { objectGroup: 'adb' }, s).catch(() => {})
      return done([T('Uploaded ' + paths.length + ' file' + (paths.length === 1 ? '' : 's') + ' to ' + a.ref + ': ' + paths.map((p) => path.basename(p)).join(', '))])
    }
    if (name === 'upload_image') {
      const shot = shots.get(a.imageId)
      if (!shot) throw new Error('Screenshot ' + a.imageId + ' was not found or has expired. Take a new screenshot and upload that.')
      if (!!a.ref === Array.isArray(a.coordinate)) throw new Error('Provide either ref or coordinate, not both')
      const fp = writeTmp(a.filename || (shot.mime === 'image/png' ? 'image.png' : 'image.jpg'), Buffer.from(shot.data, 'base64'))
      if (a.ref) {
        const o = await evalPage(B, s, '(' + PAGE_LIB + ').get(' + JSON.stringify(a.ref) + ')', false)
        await B.send('DOM.setFileInputFiles', { files: [fp], objectId: o.objectId }, s)
        B.send('Runtime.releaseObjectGroup', { objectGroup: 'adb' }, s).catch(() => {})
        return done([T('Uploaded image ' + a.imageId + ' to element ' + a.ref)])
      }
      await dropFiles(B, s, st, tid, a.coordinate, [fp])
      return done([T('Dropped image ' + a.imageId + ' at (' + a.coordinate[0] + ', ' + a.coordinate[1] + ')')])
    }
    throw new Error('Unknown tool ' + name)
  }
  const computer = async (B, s, st, tid, a) => {
    const at = () => a.ref ? null : a.coordinate
    const target = async () => {
      if (a.ref) return lib(B, s, 'center(' + JSON.stringify(a.ref) + ')')
      if (!Array.isArray(a.coordinate) || a.coordinate.length !== 2) throw new Error('coordinate (or ref) is required for ' + a.action)
      return toCss(B, s, st, tid, a.coordinate[0], a.coordinate[1])
    }
    const xy = () => '(' + a.coordinate[0] + ', ' + a.coordinate[1] + ')'
    const mods = modBits(a.modifiers)
    const label = a.action_summary
    switch (a.action) {
      case 'screenshot': {
        const r = await screenshot(B, s, st, tid, a.scale)
        const sid = keepShot(r.data, 'image/jpeg')
        await recordFrame(B, s, st, tid, null)
        const msg = 'Successfully captured screenshot (' + r.W + 'x' + r.H + ', jpeg) - ID: ' + sid + (r.k < 1 ? ' — ' + r.k + '-scale view; coordinate frame: ' + r.fw + 'x' + r.fh + '.' : '') + (a.save_to_disk ? '\nSaved to: ' + saveImage(sid, r.data, 'jpg') : '')
        return [T(msg), IMG(r.data, 'image/jpeg')]
      }
      case 'zoom': {
        if (!Array.isArray(a.region) || a.region.length !== 4) throw new Error('region (x0, y0, x1, y1) is required for zoom')
        const [x0, y0, x1, y1] = a.region
        if (x1 <= x0 || y1 <= y0) throw new Error('Invalid region: x1 must be greater than x0 and y1 greater than y0')
        const p0 = await toCss(B, s, st, tid, x0, y0), p1 = await toCss(B, s, st, tid, x1, y1)
        const k = a.scale > 0 && a.scale < 1 ? Math.max(0.1, a.scale) : 1
        const W = Math.round((x1 - x0) * 2 * k), H = Math.round((y1 - y0) * 2 * k)
        const data = await capture(B, s, { x: p0.x, y: p0.y, width: p1.x - p0.x, height: p1.y - p0.y }, W, H, 'png')
        const sid = keepShot(data, 'image/png')
        return [T('Successfully captured zoomed screenshot of region (' + x0 + ',' + y0 + ') to (' + x1 + ',' + y1 + ') - ' + W + 'x' + H + ' pixels' + (a.save_to_disk ? '\nSaved to: ' + saveImage(sid, data, 'png') : '')), IMG(data, 'image/png')]
      }
      case 'left_click': case 'right_click': case 'double_click': case 'triple_click': {
        const p = await target()
        const count = a.action === 'double_click' ? 2 : a.action === 'triple_click' ? 3 : 1
        await click(B, s, p.x, p.y, a.action === 'right_click' ? 'right' : 'left', count, mods)
        await recordFrame(B, s, st, tid, { label: label || a.action.replace('_', ' '), at: at() })
        const verb = count === 2 ? 'Double-clicked' : count === 3 ? 'Triple-clicked' : 'Clicked'
        return [T(a.ref ? verb + ' on element ' + a.ref : verb + ' at ' + xy())]
      }
      case 'hover': {
        const p = await target()
        await mouse(B, s, 'mouseMoved', p.x, p.y, { modifiers: mods })
        return [T(a.ref ? 'Hovered over element ' + a.ref : 'Hovered at ' + xy())]
      }
      case 'left_click_drag': {
        if (!Array.isArray(a.start_coordinate) || !Array.isArray(a.coordinate)) throw new Error('start_coordinate and coordinate are required for left_click_drag')
        const p0 = await toCss(B, s, st, tid, a.start_coordinate[0], a.start_coordinate[1]), p1 = await toCss(B, s, st, tid, a.coordinate[0], a.coordinate[1])
        await mouse(B, s, 'mouseMoved', p0.x, p0.y)
        await mouse(B, s, 'mousePressed', p0.x, p0.y, { button: 'left', clickCount: 1, buttons: 1 })
        for (let i = 1; i <= 12; i++) await mouse(B, s, 'mouseMoved', p0.x + (p1.x - p0.x) * i / 12, p0.y + (p1.y - p0.y) * i / 12, { button: 'left', buttons: 1 })
        await mouse(B, s, 'mouseReleased', p1.x, p1.y, { button: 'left', clickCount: 1 })
        await recordFrame(B, s, st, tid, { label: label || 'Drag', from: a.start_coordinate, to: a.coordinate })
        return [T('Dragged from (' + a.start_coordinate[0] + ', ' + a.start_coordinate[1] + ') to ' + xy())]
      }
      case 'type': {
        await B.send('Input.insertText', { text: String(a.text || '') }, s)
        await recordFrame(B, s, st, tid, { label: label || 'Type "' + String(a.text || '').slice(0, 40) + '"' })
        return [T('Typed "' + String(a.text || '') + '"')]
      }
      case 'key': {
        const keys = String(a.text || '').split(/\s+/).filter(Boolean)
        if (!keys.length) throw new Error('text is required for key')
        const n = Math.min(Math.max(1, Math.floor(Number(a.repeat) || 1)), 100)
        for (const k of keys) if (ZOOM_KEY.test(k)) await pressKey(B, s, k) // throws the zoom error before anything is pressed
        for (let i = 0; i < n; i++) for (const k of keys) await pressKey(B, s, k)
        await recordFrame(B, s, st, tid, { label: label || 'Press ' + keys.join(' ') })
        return [T('Pressed ' + keys.length + ' key' + (keys.length === 1 ? '' : 's') + ': ' + keys.join(' ') + (n > 1 ? ' (repeated ' + n + ' times)' : ''))]
      }
      case 'scroll': {
        if (!Array.isArray(a.coordinate)) throw new Error('coordinate is required for scroll')
        const dir = a.scroll_direction
        if (!/^(up|down|left|right)$/.test(dir || '')) throw new Error('scroll_direction must be up, down, left or right')
        const p = await toCss(B, s, st, tid, a.coordinate[0], a.coordinate[1])
        const ticks = Math.min(Math.max(1, Math.floor(Number(a.scroll_amount) || 3)), 10), d = ticks * 100
        await mouse(B, s, 'mouseWheel', p.x, p.y, { deltaX: dir === 'left' ? -d : dir === 'right' ? d : 0, deltaY: dir === 'up' ? -d : dir === 'down' ? d : 0 })
        await sleep(350)
        const r = await screenshot(B, s, st, tid, a.scale)
        keepShot(r.data, 'image/jpeg')
        await recordFrame(B, s, st, tid, { label: label || 'Scroll ' + dir })
        return [T('Scrolled ' + dir + ' by ' + ticks + ' ticks at ' + xy()), IMG(r.data, 'image/jpeg')]
      }
      case 'scroll_to': {
        if (!a.ref) throw new Error('ref is required for scroll_to')
        await lib(B, s, 'scrollTo(' + JSON.stringify(a.ref) + ')')
        return [T('Scrolled to element with reference: ' + a.ref)]
      }
      case 'wait': {
        const sec = Math.min(Math.max(0, Number(a.duration) || 0), 10)
        await sleep(sec * 1000)
        return [T('Waited for ' + sec + ' second' + (sec === 1 ? '' : 's'))]
      }
      default: throw new Error('Unknown action: ' + a.action + '. Valid actions: ' + COMPUTER_ACTIONS.join(', '))
    }
  }
  // the tool name as batch output prefixes show it: computer gets its action
  const tag = (name, a) => (name === 'computer' || name === 'javascript_tool' ? name + ':' + (a.action || '') : name)
  const PAGE_TOOLS = new Set(['computer', 'read_page', 'find', 'form_input', 'get_page_text', 'javascript_tool', 'read_console_messages', 'read_network_requests', 'resize_window', 'file_upload', 'upload_image', 'gif_creator'])
  const callTool = async (prof, st, name, a) => {
    let res
    try { res = await callOne(prof, st, name, a) }
    finally {
      const B = await connect(prof.id, false).catch(() => null)
      for (const tid of (B && st.touched) || []) {
        B.agentUntil.set(tid, Date.now() + 5000) // a dialog that follows a click a moment later is still the agent's
        const d = B.dismissed.get(tid)
        if (d && res && res.content) res.content.push(T('Note: the page opened a ' + d.type + ' dialog ("' + String(d.message || '').slice(0, 200) + '"), which was ' + (d.type === 'alert' ? 'accepted' : 'dismissed (Cancel)') + ' automatically.'))
        B.dismissed.delete(tid)
      }
      if (st.touched) st.touched.clear()
    }
    return res
  }
  const callOne = async (prof, st, name, a) => {
    lastUse[prof.id] = Date.now()
    const B = await connect(prof.id, 'bg')
    if (name === 'browser_batch') {
      const acts = Array.isArray(a.actions) ? a.actions : []
      const content = [], textOnly = []
      let lastTab = null
      for (let i = 0; i < acts.length; i++) {
        const it = acts[i] || {}, nm = it.name, inp = it.input || {}
        try {
          if (nm === 'browser_batch') throw new Error('browser_batch cannot be nested')
          if (inp.browser_id && inp.browser_id !== prof.id) throw new Error('A batch runs on one profile: its browser_id is ' + prof.id)
          if (PAGE_TOOLS.has(nm) && (inp.tabId === undefined || inp.tabId === null)) throw new Error('tabId is required inside browser_batch')
          const r = await runTool(prof, st, nm, inp, true)
          if (r.tab) lastTab = r.tab
          const pre = '[' + tag(nm, inp) + '] '
          let first = true
          for (const p of r.parts) {
            if (p.type === 'text') { content.push(T((first ? pre : '') + p.text)); textOnly.push((first ? pre : '') + p.text); first = false }
            else { content.push(p); textOnly[textOnly.length - 1] += ' [Image omitted due to error]' }
          }
        } catch (e) {
          const msg = textOnly.join('\n') + (textOnly.length ? '\n\n' : '') + 'actions[' + i + '] (' + tag(nm, inp) + ') failed: ' + e.message + ' (' + i + ' completed, ' + (acts.length - i - 1) + ' remaining)'
          return { content: [T(msg)], isError: true }
        }
      }
      content.push(T(await tabContext(B, st, lastTab)))
      return { content }
    }
    try {
      const r = await runTool(prof, st, name, a, false)
      const content = [...r.parts]
      if (!r.noContext) content.push(T(await tabContext(B, st, r.tab)))
      return { content }
    } catch (e) { return { content: [T(e.message)], isError: true } }
  }

  // ── MCP server (Streamable HTTP, JSON responses) ──
  let token = null, port = null, server = null
  const mcpSessions = new Map() // Mcp-Session-Id → the session's tab group and state
  const newSession = () => ({ group: new Set(), frames: new Map(), everGroup: false, groupId: null, rec: { on: false, frames: [] } })
  const listBrowsers = async (agent) => Promise.all((await profilesByKey(agent)).map(async (p) => {
    const b = await bridge(p.id)
    let tabs = 0
    if (b) { try { tabs = (await (await fetch(bridgeUrl(b, 'list'), { signal: AbortSignal.timeout(1500) })).json()).filter((t) => t.type === 'page').length } catch (e) {} }
    return { browser_id: p.id, name: p.name, running: !!b, tabs }
  }))
  const rpc = async (agent, sid, msg) => {
    const { id, method, params } = msg || {}
    if (!method || id === undefined || id === null) return null // a response or a notification: nothing to answer
    const ok = (result) => ({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return ok({ protocolVersion: (params && params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: SERVER, version: '1.0.0' },
      instructions: 'Browser tools for Chrome windows on the user\'s Mac, one per browser profile, each with its own logins and cookies. Agent Desk opens a window on the first call. Call list_browsers first and pass a browser_id to every other tool. Then call tabs_context_mcp (createIfEmpty: true), or navigate with newTab: true. Use read_page / find for element refs, computer screenshot for coordinates, and browser_batch to run several steps in one call.' })
    if (method === 'ping') return ok({})
    if (method === 'tools/list') return ok({ tools: TOOLS })
    if (method === 'tools/call') {
      if (!params || typeof params.name !== 'string') return { jsonrpc: '2.0', id, error: { code: -32602, message: 'tools/call needs params.name' } }
      const args = params.arguments || {}
      const fail = (text) => ok({ content: [{ type: 'text', text }], isError: true })
      if (params.name === 'list_browsers') return ok({ content: [{ type: 'text', text: JSON.stringify(await listBrowsers(agent)) }] })
      const prof = (await profilesByKey(agent)).find((x) => x.id === args.browser_id)
      if (!prof) return fail((args.browser_id ? 'This agent has no browser profile with id "' + String(args.browser_id).slice(0, 80) + '".' : 'browser_id is required.') + ' Call list_browsers for the ids.')
      // a client keeps a separate tab group on each profile it uses
      const key = sid + '|' + prof.id
      const st = mcpSessions.get(key) || mcpSessions.set(key, newSession()).get(key)
      st.seen = Date.now()
      busy[prof.id] = (busy[prof.id] || 0) + 1
      try { return ok(await callTool(prof, st, params.name, args)) } catch (e) { return fail(e.message) }
      finally { busy[prof.id]--; lastUse[prof.id] = Date.now() }
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } }
  }
  // local agents use `token`; each SSH host gets its own token, so a request's host comes from its token, never from the request.
  let hostTokens = {}
  const hostOfToken = (t) => { for (const [d, k] of Object.entries(hostTokens)) if (k === t) return d; return null }
  const tokenFor = async (dest) => {
    if (!dest) return token
    if (!hostTokens[dest]) { hostTokens[dest] = ctx.crypto.randomBytes(24).toString('hex'); await ctx.storage.set('browserMcpHostSecrets', JSON.stringify(hostTokens)) }
    return hostTokens[dest]
  }
  let starting = null
  const start = () => starting || (starting = startServer().catch((e) => { starting = null; throw e }))
  const startServer = async () => {
    token = (await ctx.storage.get('browserMcpSecret')) || ctx.crypto.randomBytes(24).toString('hex')
    await ctx.storage.set('browserMcpSecret', token)
    try { hostTokens = JSON.parse((await ctx.storage.get('browserMcpHostSecrets')) || '{}') || {} } catch (e) { hostTokens = {} }
    const want = Number(await ctx.storage.get('browserMcpPort')) || 0
    const srv = http.createServer((req, res) => {
      const m0 = /^\/(mcp|sched)\/([a-f0-9]{16})\/?$/.exec((req.url || '').split('?')[0])
      if (!m0) { res.writeHead(404); return res.end() }
      const kind = m0[1], m = [m0[0], m0[2]] // m[1]: the agent key
      // no web pages: a browser sends Origin on what a page posts, and a DNS name rebound to 127.0.0.1 shows up in Host
      if (req.headers.origin !== undefined || !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.headers.host || '')) { res.writeHead(403); return res.end() }
      const auth = String(req.headers.authorization || '').replace(/^Bearer /, '')
      const host = auth && auth !== token ? hostOfToken(auth) : null
      if (!auth || (auth !== token && !host)) { res.writeHead(401); return res.end() }
      if (req.method === 'DELETE') {
        const gone = req.headers['mcp-session-id'], own = mcpSessions.get(gone)
        if (own && own.owner === auth) for (const k of mcpSessions.keys()) if (k === gone || k.startsWith(gone + '|')) mcpSessions.delete(k)
        res.writeHead(200); return res.end()
      }
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST, DELETE' }); return res.end() }
      let body = '', big = false
      req.on('data', (c) => { if (big) return; body += c; if (body.length > 64e6) { big = true; body = '' } })
      req.on('end', () => handle().catch((e) => {
        ctx.log('browser MCP request failed', e && e.message)
        if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: String(e && e.message) } })) }
      }))
      const handle = async () => {
        if (big) { res.writeHead(413, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Request over 64 MB: pass file paths instead of base64 files' } })) }
        let msg
        try { msg = JSON.parse(body) } catch (e) { res.writeHead(400); return res.end() }
        if (!msg || typeof msg !== 'object') { res.writeHead(400); return res.end() }
        const send = (code, obj, hdr) => { res.writeHead(code, { 'Content-Type': 'application/json', ...(hdr || {}) }); res.end(obj === null ? '' : JSON.stringify(obj)) }
        // scheduled-task tools keep no state between calls: no MCP session
        if (kind === 'sched') {
          if (!schedMcp) return send(503, { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Agent Desk is starting' } })
          if (Array.isArray(msg)) { const out = (await Promise.all(msg.map((x) => schedMcp(m[1], host, x)))).filter(Boolean); return out.length ? send(200, out) : send(202, null) }
          const out = await schedMcp(m[1], host, msg)
          return out ? send(200, out) : send(202, null)
        }
        let sid = req.headers['mcp-session-id']
        const isInit = (Array.isArray(msg) ? msg : [msg]).some((x) => x && x.method === 'initialize')
        if (isInit) { sid = ctx.crypto.randomUUID(); mcpSessions.set(sid, newSession()) }
        if (!sid) sid = 'anon:' + (host || 'local') + ':' + m[1] // a client without sessions shares one per agent
        if (!mcpSessions.has(sid)) mcpSessions.set(sid, newSession())
        const sess = mcpSessions.get(sid)
        if (!sess.owner) sess.owner = auth
        else if (sess.owner !== auth) return send(404, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Session not found' } }) // another token's session
        sess.seen = Date.now()
        const hdr = sid.startsWith('anon:') ? {} : { 'Mcp-Session-Id': sid }
        if (Array.isArray(msg)) { const out = (await Promise.all(msg.map((x) => rpc(m[1], sid, x)))).filter(Boolean); return out.length ? send(200, out, hdr) : send(202, null, hdr) }
        const out = await rpc(m[1], sid, msg)
        return out ? send(200, out, hdr) : send(202, null, hdr)
      }
    })
    await new Promise((resolve, reject) => {
      srv.once('error', (e) => { if (want && e.code === 'EADDRINUSE') srv.listen(0, '127.0.0.1', resolve); else reject(e) })
      srv.listen(want, '127.0.0.1', resolve)
    })
    server = srv
    port = srv.address().port
    await ctx.storage.set('browserMcpPort', String(port))
    ctx.log('Browser MCP on 127.0.0.1:' + port)
  }

  // ── SSH agents: a reverse tunnel per host makes the same 127.0.0.1:port reach this Mac ──
  const rtun = {}
  const ensureTunnel = (dest) => {
    const t = rtun[dest]
    if (t && t.p) return false
    const m = /^(.*):(\d+)$/.exec(dest)
    const args = ['-N', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4',
      '-o', 'ExitOnForwardFailure=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-R', '127.0.0.1:' + port + ':127.0.0.1:' + port]
    if (m) args.push('-p', m[2])
    args.push(...hostOpts(dest), '--', m ? m[1] : dest)
    const n = rtun[dest] = { p: null, err: '' }
    try { n.p = ctx.childProcess.spawn('ssh', args, { cwd: ctx.homePath, env: claudeEnv(), stdio: ['ignore', 'ignore', 'pipe'] }) } catch (e) { n.err = e.message; return }
    n.p.stderr.on('data', (b) => { n.err = (n.err + b).slice(-1000) })
    n.p.on('error', () => {})
    n.p.on('exit', () => { n.p = null; if (n.err.trim()) ctx.log('browser tunnel to ' + dest + ' closed:', n.err.trim().split('\n').pop()) })
    return true
  }

  // The config holds the bearer token, so it is a 0600 file and only its path goes on claude's command line:
  // `ps` shows command lines to every user of a machine. Returns the file's path on the agent's machine, or null.
  const writeConfig = async (dest, name, json) => {
    if (dest) {
      const r = await sshExec(dest, 'umask 077; d="$HOME/.nonla-agent-desk/mcp"; mkdir -p "$d" && chmod 700 "$d" && cat > "$d/.' + name + '.$$" && mv -f "$d/.' + name + '.$$" "$d/' + name + '" && printf %s "$d/' + name + '"', { input: json })
      return r.code === 0 ? r.out.toString().trim() : null
    }
    const dir = path.join(ctx.homePath, '.nonla-desk', 'agent-desk', 'mcp')
    const file = path.join(dir, name), tmp = file + '.' + ctx.crypto.randomBytes(4).toString('hex')
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(tmp, json, { mode: 0o600 })
    fs.renameSync(tmp, file)
    return file
  }

  // --mcp-config for an agent: the scheduled-task tools always, the browser tools once a browser profile is added to it
  const mcpArgs = async (cwd, store) => {
    const withBrowser = (await profilesOf((store || await getPeople())[cwd])).length > 0
    if (!withBrowser && !schedMcp) return []
    await start()
    const r = remoteOf(cwd)
    if (r) {
      if (ensureTunnel(r.dest)) await sleep(2500) // let the tunnel come up before claude connects
      // the forward failed (the port is taken on the host, or ssh could not connect): no browser, so the token never goes to another listener
      if (!rtun[r.dest] || !rtun[r.dest].p) { ctx.log('no browser for ' + cwd + ': tunnel to ' + r.dest + ' is not up', rtun[r.dest] && rtun[r.dest].err.trim().split('\n').pop()); return [] }
    }
    const headers = { Authorization: 'Bearer ' + (await tokenFor(r && r.dest)) }
    const servers = {}
    if (schedMcp) servers[SCHED_SERVER] = { type: 'http', url: 'http://127.0.0.1:' + port + '/sched/' + agentKey(cwd), headers }
    if (withBrowser) servers[SERVER] = { type: 'http', url: 'http://127.0.0.1:' + port + '/mcp/' + agentKey(cwd), headers }
    const cfg = { mcpServers: servers }
    // the name says which servers it has: it is part of the process's start signature, so an idle claude restarts when the set changes
    const file = await writeConfig(r && r.dest, agentKey(cwd) + '-' + port + (withBrowser ? '-b' : '') + '.json', JSON.stringify(cfg))
    if (!file) { ctx.log('no browser for ' + cwd + ': could not write its config on ' + r.dest); return [] }
    return ['--mcp-config', file]
  }
  // the browser server as a running claude takes it (mcp_set_servers), and whether this agent should have it now
  const browserServer = async (cwd, store) => {
    const on = (await profilesOf((store || await getPeople())[cwd])).length > 0
    await start()
    const r = remoteOf(cwd)
    return { name: SERVER, on, config: { type: 'http', url: 'http://127.0.0.1:' + port + '/mcp/' + agentKey(cwd), headers: { Authorization: 'Bearer ' + (await tokenFor(r && r.dest)) } } }
  }

  // ── UI ──
  // a running profile's Chrome: memory of its whole process tree, open tabs, how long it has run
  const psList = () => new Promise((resolve) => ctx.childProcess.execFile('ps', ['-axo', 'pid=,ppid=,rss=,etime=,command='], { maxBuffer: 16 * 1024 * 1024 }, (e, out) => resolve(String(out || '').split('\n').map((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)
    return m ? { pid: +m[1], ppid: +m[2], rss: +m[3], etime: m[4], cmd: m[5] } : null
  }).filter(Boolean))))
  // macOS `footprint`: the memory these processes really own, as Activity Monitor counts it
  const footprintMB = (pids) => new Promise((resolve) => ctx.childProcess.execFile('footprint', ['-f', 'bytes', '--noCategories', ...pids.flatMap((p) => ['-p', String(p)])], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (e, out) => {
    const m = /Summary Footprint:\s*(\d+)/.exec(String(out || ''))
    resolve(m ? Math.round(Number(m[1]) / 1048576) : null)
  }))
  const etimeSec = (t) => { const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(t || ''); return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3]) * 60 + (+m[4])) : 0 }
  // Chrome's tab strip order. CDP has no tab index, so it is read from the profile's session log (SNSS),
  // which Chrome writes a few seconds behind. Returns [{ win, url }] in window and strip order, [] when unreadable.
  const orderCache = {}
  const tabOrder = (id) => {
    try {
      const dir = path.join(profDir(id), 'Default', 'Sessions')
      let log = null
      for (const f of fs.readdirSync(dir)) {
        if (!f.startsWith('Session_')) continue
        const fp = path.join(dir, f), st = fs.statSync(fp)
        if (!log || st.mtimeMs > log.mtime) log = { fp, mtime: st.mtimeMs, size: st.size }
      }
      if (!log || log.size > 32e6) return []
      const key = log.fp + ':' + log.size + ':' + log.mtime
      if (orderCache[id] && orderCache[id].key === key) return orderCache[id].list
      const b = fs.readFileSync(log.fp)
      if (b.length < 8 || b.toString('latin1', 0, 4) !== 'SNSS') return []
      const tabs = new Map()
      const tab = (t) => tabs.get(t) || tabs.set(t, { win: 0, index: 0, nav: 0, urls: new Map() }).get(t)
      // records: uint16 size, uint8 command, payload
      for (let p = 8; p + 3 <= b.length;) {
        const size = b.readUInt16LE(p), cmd = b[p + 2], d = p + 3, n = size - 1
        if (!size || p + 2 + size > b.length) break
        if (cmd === 0 && n >= 8) tab(b.readInt32LE(d + 4)).win = b.readInt32LE(d)
        else if (cmd === 2 && n >= 8) tab(b.readInt32LE(d)).index = b.readInt32LE(d + 4)
        else if (cmd === 6 && n >= 16) { // navigation entry: pickle size, tab, entry index, url
          const len = b.readInt32LE(d + 12)
          if (len >= 0 && 16 + len <= n) tab(b.readInt32LE(d + 4)).urls.set(b.readInt32LE(d + 8), b.toString('utf8', d + 16, d + 16 + len))
        } else if (cmd === 7 && n >= 8) tab(b.readInt32LE(d)).nav = b.readInt32LE(d + 4)
        else if (cmd === 16 && n >= 4) tabs.delete(b.readInt32LE(d))
        else if (cmd === 17 && n >= 4) { const w = b.readInt32LE(d); for (const [k, t] of tabs) if (t.win === w) tabs.delete(k) }
        p += 2 + size
      }
      const list = [...tabs.values()].map((t) => ({ win: t.win, index: t.index, url: t.urls.get(t.nav) })).filter((t) => t.url).sort((x, y) => x.win - y.win || x.index - y.index)
      orderCache[id] = { key, list }
      return list
    } catch (e) { return [] }
  }
  // CDP lists the tab in front first; put them in strip order, keeping which one is in front
  const inStripOrder = (id, live) => {
    const left = live.map((t, i) => ({ title: t.title || t.url, url: t.url, icon: /^(https?|data):/.test(t.faviconUrl || '') ? t.faviconUrl : null, active: i === 0 }))
    const out = []
    for (const o of tabOrder(id)) {
      const k = left.findIndex((t) => t.url === o.url)
      if (k >= 0) out.push({ ...left.splice(k, 1)[0], win: o.win })
    }
    return [...out, ...left.reverse().map((t) => ({ ...t, win: out.length ? out[out.length - 1].win : 0 }))] // not logged yet: newest last
  }
  const stats = async (id, b, ps) => {
    const o = {}
    const main = ps.find((x) => runsIn(x.cmd, id) && !/\s--type=/.test(x.cmd))
    if (main) {
      const kids = {}
      for (const x of ps) (kids[x.ppid] = kids[x.ppid] || []).push(x)
      let rss = 0
      const pids = []
      const walk = (x) => { rss += x.rss; pids.push(x.pid); for (const k of kids[x.pid] || []) walk(k) }
      walk(main)
      const fp = await footprintMB(pids)
      o.ramMB = fp != null ? fp : Math.round(rss / 1024); o.upSec = etimeSec(main.etime); o.pid = main.pid
    }
    try {
      const l = await (await fetch(bridgeUrl(b, 'list'), { signal: AbortSignal.timeout(1500) })).json()
      const tabs = l.filter((t) => t.type === 'page' && !/^(devtools|chrome-extension):/.test(t.url))
      o.tabs = inStripOrder(id, tabs).slice(0, 60)
      o.tabCount = tabs.length
    } catch (e) {}
    try { const v = await (await fetch(bridgeUrl(b, 'version'), { signal: AbortSignal.timeout(1500) })).json(); o.version = v.Browser || '' } catch (e) {}
    return o
  }
  // Is a browser profile signed in to Google? Looks for the persistent Google session cookies (name and expiry only, never a value) in a copy of
  // the profile's cookie database, so it works while the browser is stopped. The address comes from the account Chrome keeps in its own
  // Preferences, when the profile is signed in to Chrome as well. Cached until one of the files changes.
  const googleCache = {}
  const googleOf = async (id) => {
    const dir = path.join(profDir(id), 'Default'), ck = path.join(dir, 'Cookies'), pf = path.join(dir, 'Preferences')
    const mt = (f) => { try { return fs.statSync(f).mtimeMs } catch (e) { return 0 } }
    if (!mt(ck)) return { in: false, email: '' }
    const key = [mt(ck), mt(ck + '-wal'), mt(pf)].join(':')
    if (googleCache[id] && googleCache[id].key === key) return googleCache[id].val
    const tmp = path.join(ctx.tmpPath || ctx.os.tmpdir(), 'nonla-agent-desk-ck-' + id + '.db')
    try {
      fs.copyFileSync(ck, tmp)
      if (mt(ck + '-wal')) fs.copyFileSync(ck + '-wal', tmp + '-wal')
      const sql = "select count(*) from cookies where host_key in ('.google.com','accounts.google.com') and name in ('SID','__Secure-1PSID') and (expires_utc = 0 or expires_utc / 1000000 - 11644473600 > cast(strftime('%s','now') as integer))"
      const out = await new Promise((resolve, reject) => ctx.childProcess.execFile('/usr/bin/sqlite3', ['-readonly', tmp, sql], { timeout: 5000 }, (e, o) => (e ? reject(e) : resolve(String(o).trim()))))
      const signed = Number(out) > 0
      let email = ''
      if (signed) { try { const a = (JSON.parse(fs.readFileSync(pf, 'utf8')).account_info || [])[0]; email = (a && a.email) || '' } catch (e) {} }
      const val = { in: signed, email }
      googleCache[id] = { key, val }
      return val
    } catch (e) { return { in: null, email: '' } } finally { for (const f of [tmp, tmp + '-wal', tmp + '-shm']) { try { fs.unlinkSync(f) } catch (e) {} } }
  }
  const pushStatus = async () => {
    const { list, def, idleMin } = await getProfiles()
    const goog = await Promise.all(list.map((x) => googleOf(x.id)))
    const up = await Promise.all(list.map((x) => bridge(x.id)))
    const ps = list.length ? await psList() : []
    const info = await Promise.all(list.map((x, i) => (up[i] ? stats(x.id, up[i], ps) : null)))
    const c = findChrome()
    ctx.ipc.send('browsers', { list: list.map((x, i) => ({ ...x, running: !!up[i], folder: profDir(x.id).replace(ctx.homePath, '~'), google: goog[i], idleSec: up[i] && lastUse[x.id] ? Math.round((Date.now() - lastUse[x.id]) / 1000) : null, ...(info[i] || {}) })), def, idleMin, chrome: c ? c.name : null })
  }
  ctx.ipc.on('browsers-load', () => pushStatus())
  ctx.ipc.on('browser-add', async ({ name }) => {
    const o = await getProfiles()
    name = String(name || '').trim().slice(0, 60) || 'Browser ' + (o.list.length + 1)
    const id = 'b' + Date.now().toString(36) + ctx.crypto.randomBytes(2).toString('hex')
    o.list.push({ id, name, created: Date.now() })
    await saveProfiles(o)
    pushStatus(); pushPeople(true)
  })
  ctx.ipc.on('browser-reveal', async ({ id }) => {
    if (!(await getProfiles()).list.some((x) => x.id === id)) return
    fs.mkdirSync(profDir(id), { recursive: true, mode: 0o700 })
    ctx.childProcess.execFile('/usr/bin/open', [profDir(id)], {}, (e) => { if (e) ctx.ipc.send('error', 'Folder not found: ' + profDir(id)) })
  })
  ctx.ipc.on('browser-rename', async ({ id, name, tint }) => {
    const o = await getProfiles(), x = o.list.find((p) => p.id === id)
    if (!x) return
    if (name !== undefined) x.name = String(name || '').trim().slice(0, 60) || x.name
    if (tint !== undefined) x.tint = /^#[0-9a-f]{6}$/i.test(tint) ? tint : null
    await saveProfiles(o); pushStatus()
  })
  ctx.ipc.on('browser-open', async ({ id }) => {
    lastUse[id] = Date.now()
    try {
      const B = await connect(id, true)
      let list = await pages(B)
      // a browser an agent started may have no window: give it one
      if (!list[0]) { const { targetId } = await B.send('Target.createTarget', { url: 'about:blank' }); list = [{ targetId }] }
      await B.send('Target.activateTarget', { targetId: list[0].targetId }).catch(() => {})
    } catch (e) { ctx.ipc.send('error', e.message) }
    pushStatus()
  })
  const stop = async (id) => {
    try { const B = await connect(id, false); if (B) await B.send('Browser.close', {}, null, 5000).catch(() => {}) } catch (e) {}
    for (let i = 0; i < 40 && await bridge(id); i++) await sleep(250)
  }
  ctx.ipc.on('browser-stop', async ({ id }) => { await stop(id); pushStatus() })

  ctx.ipc.on('browser-idle', async ({ min }) => { const o = await getProfiles(); o.idleMin = [0, 1, 5, 10, 15, 30, 60].includes(Number(min)) ? Number(min) : 15; await saveProfiles(o); for (const k of Object.keys(lastUse)) lastUse[k] = Date.now(); pushStatus() })
  // the pid of the app in front, 0 when nobody has touched the Mac for 5 minutes
  const output = (bin, args) => new Promise((resolve) => ctx.childProcess.execFile(bin, args, { timeout: 4000, maxBuffer: 1024 * 1024 }, (e, out) => resolve(e ? '' : String(out))))
  const frontPid = async () => {
    const m = /"HIDIdleTime" = (\d+)/.exec(await output('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4']))
    if (m && Number(m[1]) > 5 * 60e9) return 0
    return Number(await output('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier'])) || 0
  }
  // every 15 s: a running browser with no activity for idleMin minutes is closed (0: never), whoever opened it; its logins stay in the profile.
  // Activity is a tool call, Open, any tab opened, closed, navigated or retitled, or the user having its window in front.
  let checking = false
  const idleCheck = async () => {
    for (const [k, x] of mcpSessions) if (Date.now() - (x.seen || 0) > 24 * 3600e3) mcpSessions.delete(k)
    const o = await getProfiles()
    const idle = o.idleMin === undefined ? 15 : o.idleMin
    let front = null, procs = null
    for (const p of o.list) {
      const b = await bridge(p.id)
      if (!b) { delete tabSig[p.id]; delete lastUse[p.id]; delete emptyAt[p.id]; continue }
      let sig = null, pages = null
      try {
        const l = await (await fetch(bridgeUrl(b, 'list'), { signal: AbortSignal.timeout(1500) })).json()
        sig = JSON.stringify(l.filter((t) => t.type === 'page').map((t) => [t.id, t.url, t.title]))
        pages = l.filter((t) => t.type === 'page' && !/^(devtools|chrome-extension):/.test(t.url)).length
      } catch (e) {}
      // no tab left, whoever closed the last one: nothing to keep running. It has to hold over two sweeps, so a window that is still opening is not cut short.
      if (pages === 0 && !busy[p.id]) emptyAt[p.id] = emptyAt[p.id] || Date.now(); else delete emptyAt[p.id]
      if (emptyAt[p.id] && Date.now() - emptyAt[p.id] >= 10000) {
        ctx.log('closing browser with no tabs', p.name)
        delete lastUse[p.id]; delete tabSig[p.id]; delete emptyAt[p.id]
        await stop(p.id)
        pushStatus()
        continue
      }
      if (!lastUse[p.id] || (sig !== null && sig !== tabSig[p.id])) lastUse[p.id] = Date.now()
      tabSig[p.id] = sig
      if (!idle) continue
      if (front === null) { front = await frontPid(); procs = front ? await psList() : [] }
      if (busy[p.id] || procs.some((x) => x.pid === front && runsIn(x.cmd, p.id))) lastUse[p.id] = Date.now()
      if (Date.now() - lastUse[p.id] < idle * 60000) continue
      ctx.log('closing idle browser', p.name)
      delete lastUse[p.id]; delete tabSig[p.id]
      await stop(p.id)
      pushStatus()
    }
  }
  ctx.setInterval(async () => {
    if (checking) return
    checking = true
    try { await idleCheck() } catch (e) { ctx.log('idle check failed', e.message) } finally { checking = false }
  }, 15000)
  ctx.ipc.on('browser-delete', async ({ id }) => {
    const o = await getProfiles()
    if (!o.list.some((p) => p.id === id)) return
    await stop(id)
    for (let i = 0; i < 3; i++) {
      const left = (await psList()).filter((x) => runsIn(x.cmd, id))
      if (!left.length) break
      for (const x of left) { try { process.kill(x.pid, i ? 'SIGKILL' : 'SIGTERM') } catch (e) {} }
      await sleep(1000)
    }
    if ((await psList()).some((x) => runsIn(x.cmd, id))) { ctx.ipc.send('error', 'Chrome for this profile is still running; quit it and delete again'); return }
    const users = Object.entries(await getPeople()).filter(([, a]) => a && Array.isArray(a.browsers) && a.browsers.includes(id)).map(([cwd]) => cwd)
    o.list = o.list.filter((p) => p.id !== id)
    await saveProfiles(o)
    if (onAgentBrowsers) for (const cwd of users) onAgentBrowsers(cwd)
    try { fs.rmSync(profDir(id), { recursive: true, force: true }) } catch (e) { ctx.log('could not remove browser profile', e.message) }
    pushStatus(); pushPeople(true)
  })

  ctx.ipc.on('agent-browsers', async ({ cwd, ids }) => {
    const store = await getPeople()
    const have = (await getProfiles()).list.map((x) => x.id)
    store[cwd] = { ...(store[cwd] || { sessionId: null, name: null }), browsers: (Array.isArray(ids) ? ids : []).filter((x) => have.includes(x)) }
    delete store[cwd].browser // the single pick of 1.16 and before
    await ctx.storage.set('people', JSON.stringify(store))
    pushPeople(true); pushStatus()
    if (onAgentBrowsers) onAgentBrowsers(cwd)
  })

  return {
    mcpArgs,
    browserServer,
    setSchedMcp: (fn) => { schedMcp = fn },
    setOnAgentBrowsers: (fn) => { onAgentBrowsers = fn },
    close: () => {
      for (const B of Object.values(conns)) { try { B.ws.close() } catch (e) {} }
      for (const t of Object.values(rtun)) if (t.p) killHard(t.p)
      if (server) { try { server.close() } catch (e) {} }
    },
  }
}
