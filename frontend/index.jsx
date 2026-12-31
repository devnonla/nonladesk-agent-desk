import { useState as useStateR, useEffect as useEffectR, useRef as useRefR, useLayoutEffect as useLayoutEffectR, useMemo as useMemoR, memo } from 'react'
import 'https://cdn.jsdelivr.net/npm/@xterm/xterm@6.0.0/css/xterm.css'
import { Terminal } from '@xterm/xterm@6.0.0'
import { FitAddon } from '@xterm/addon-fit@0.11.0'
import { WebglAddon } from '@xterm/addon-webgl@0.19.0'
import 'https://cdn.jsdelivr.net/npm/devnonla-ui@0.20.7/dist/nonla-ui.css'
import 'https://cdn.jsdelivr.net/npm/@xyflow/react@12.12.0/dist/style.css'
import { ReactFlow, Background, Controls, Handle, Position, MarkerType } from '@xyflow/react@12.12.0'
import { App, Button, CodeBlock, ColorPicker, ContextMenu, Dropdown, Empty, Splitter, Tabs, Icon, Input, Modal, Popover, Select, SortableTree, Tag, TextArea, Tooltip, Tree, message  } from 'devnonla-ui@0.20.7/esm'
import { ChatMarkdown, ChatSpinner, ChatThinking, ChatToolCall, ChatUserMessage, ToolUiTrailing, resolveToolUI } from 'devnonla-ui@0.20.7/esm/chat'
import { MarkdownViewer } from 'devnonla-ui@0.20.7/esm/markdown'
import { createRoot } from 'react-dom/client'
import * as NA from 'react-nice-avatar@1.5.0'

const MODES = [
  { value: 'bypassPermissions', label: 'Bypass permissions' },
  { value: 'acceptEdits', label: 'Auto-accept edits' },
  { value: 'plan', label: 'Plan only' },
  { value: 'auto', label: 'Auto' },
]
const MODELS = [
  { value: 'opus', label: 'Opus 5.6' },
  { value: 'fable', label: 'Fable 5.2' },
  { value: 'sonnet', label: 'Sonnet 5.6' },
  { value: 'haiku', label: 'Haiku 5.5' },
]
// older models, under "More models" (full ids: the short aliases always mean the newest one)
const MORE_MODELS = [
  { value: 'claude-opus-5-5', label: 'Opus 5.5' },
  { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { value: 'claude-fable-5-1', label: 'Fable 5.1' },
  { value: 'claude-haiku-4-5', label: 'Haiku 4.5' },
  { value: 'claude-sonnet-5', label: 'Sonnet 5' },
  { value: 'claude-opus-5', label: 'Opus 5' },
  { value: 'claude-fable-5', label: 'Fable 5' },
  { value: 'claude-opus-4-8', label: 'Opus 4.8' },
  { value: 'claude-opus-4-7', label: 'Opus 4.7' },
  { value: 'claude-opus-4-6', label: 'Opus 4.6' },
]
const ALL_MODELS = [...MODELS, ...MORE_MODELS]
const EFFORTS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' },
]
const fmtN = (n) => (n == null ? '—' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n))
const labelOf = (list, v) => (list.find((x) => x.value === v) || list[0]).label

function MenuRow({ label, right, checked }) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 16, minWidth: 180, width: '100%' }}>
      <span style={{ flex: 1 }}>{label}</span>
      {right ? <span style={{ color: 'var(--muted-foreground)' }}>{right}</span> : null}
      {checked ? <span style={{ display: 'flex', color: '#2f7cf6' }}><Icon name="check" size={14} /></span> : null}
    </span>
  )
}
// Plan usage limits (from the rate_limit_event of the latest chat turn): a ring in the composer toolbar, a card with the bars on click
const WINDOW_LABEL = { five_hour: '5-hour limit', seven_day: 'Weekly · all models', seven_day_opus: 'Weekly · Opus', seven_day_sonnet: 'Weekly · Sonnet', seven_day_fable: 'Weekly · Fable', seven_day_oauth_apps: 'Weekly · OAuth apps' }
const windowLabel = (k) => WINDOW_LABEL[k] || (/^seven_day_(\w+)$/.test(k) ? 'Weekly · ' + k.slice(10).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : k.replace(/_/g, ' '))
const usageColor = (u) => (u >= 0.9 ? '#dc2626' : u >= 0.75 ? '#f0b43c' : '#3b7bd8')
const fmtReset = (sec) => {
  if (!sec) return ''
  const d = new Date(sec * 1000), now = new Date()
  const t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return 'Resets ' + (d.toDateString() === now.toDateString() ? 'at ' + t : d.toLocaleDateString([], { weekday: 'short' }) + ' ' + t)
}
// The card is a popover on the page itself (not inside the toolbar or sidebar that holds the ring), so it keeps its own width.
function PlanUsage({ ctx, usage, placement = 'topRight' }) {
  const [open, setOpen] = useStateR(false)
  // a window whose reset time has passed is shown as 0% until the next turn says otherwise
  const now = Date.now() / 1000
  // only the plain limits: variants such as seven_day_overage_included (the weekly limit counted with extra usage) are hidden, they read as noise
  const wins = usage && usage.windows ? Object.keys(usage.windows).filter((k) => !/overage/i.test(k)).map((k) => { const w = usage.windows[k]; const old = w.resetsAt && w.resetsAt < now; return { k, u: old ? 0 : w.utilization, reset: old ? null : w.resetsAt } }) : []
  wins.sort((a, b) => (a.k === 'five_hour' ? -1 : b.k === 'five_hour' ? 1 : a.k === 'seven_day' ? -1 : b.k === 'seven_day' ? 1 : a.k.localeCompare(b.k)))
  // the window closest to its limit drives the ring and the tooltip, like Claude Desktop
  const top = wins.reduce((m, w) => (!m || w.u > m.u ? w : m), null)
  const tu = top ? top.u : 0
  const R = 6, C = 2 * Math.PI * R
  const tip = top
    ? <div><div>{windowLabel(top.k)}: {Math.round(tu * 100)}%</div>{top.reset ? <div style={{ opacity: 0.6, fontSize: 12, marginTop: 2 }}>{fmtReset(top.reset)}</div> : null}</div>
    : 'Plan usage limits'
  const card = (
    <div role="dialog" aria-label="Plan usage limits">
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 16 }}>
            <span style={{ flex: 1, color: 'var(--muted-foreground)' }}>Plan usage limits{usage && usage.plan ? ' · ' + usage.plan : ''}</span>
            <a href="https://claude.ai/settings/usage" onClick={(e) => { e.preventDefault(); ctx.ipc.send('open-url', { url: 'https://claude.ai/settings/usage' }); setOpen(false) }}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--foreground)', textDecoration: 'none', cursor: 'pointer' }}>
              See all <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </a>
          </div>
          {!wins.length ? <div style={{ color: 'var(--muted-foreground)' }}>No usage yet. It shows after the next chat turn.</div> : wins.map((w, i) => (
            <div key={w.k} style={{ marginTop: i ? 14 : 0 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 8 }}>
                <span style={{ flex: 1 }}>{windowLabel(w.k)}</span>
                <span style={{ color: 'var(--muted-foreground)' }}>{fmtReset(w.reset)}</span>
                <span style={{ color: 'var(--muted-foreground)', fontVariantNumeric: 'tabular-nums' }}>{Math.round(w.u * 100)}%</span>
              </div>
              <div style={{ height: 5, borderRadius: 3, background: 'var(--muted)', overflow: 'hidden' }}>
                <div style={{ width: Math.min(100, w.u * 100) + '%', height: '100%', borderRadius: 3, background: usageColor(w.u) }} />
              </div>
            </div>
          ))}
    </div>
  )
  return (
    <Tooltip title={open ? null : tip}>
      <span style={{ display: 'inline-flex' }}>
        <style>{'.ad-usage-btn:hover{background:var(--muted)!important}'}</style>
        <Popover trigger="click" placement={placement} open={open} onOpenChange={setOpen} content={card}
          styles={{ body: { width: 360, maxWidth: 'calc(100vw - 24px)', padding: '16px 18px 18px', fontSize: 14, color: 'var(--foreground)', background: 'var(--popover, var(--background))', border: '1px solid var(--border)', borderRadius: 14, boxShadow: '0 12px 32px rgba(0,0,0,.10)', zIndex: 1000 } }}>
        <button type="button" className="ad-usage-btn" aria-label="Plan usage limits" aria-expanded={open}
          style={{ width: 24, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0, border: 0, borderRadius: 6, cursor: 'pointer', color: 'inherit', background: open ? 'var(--muted)' : 'transparent' }}>
          <svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r={R} fill="none" stroke="var(--border)" strokeWidth="2.3" /><circle cx="8" cy="8" r={R} fill="none" stroke={usageColor(tu)} strokeWidth="2.3" strokeLinecap="round" strokeDasharray={C * Math.min(1, tu) + ' ' + C} transform="rotate(-90 8 8)" /></svg>
        </button>
        </Popover>
      </span>
    </Tooltip>
  )
}
// ── Context window, like Claude Desktop: a small meter next to the model; the card breaks down what fills it
const fmtTok = (n) => (n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : n >= 1000 ? +(n / 1000).toFixed(1) + 'K' : String(n || 0))
const CTX_COLORS = { messages: '#3b7bd8', mcp_tools: '#e4793f', system_tools: '#4cb394', system_prompt: '#e6a83c' }
const CTX_WINDOWS = [100000, 200000, 400000, 600000, 800000]
function ContextMeter({ ctx, cwd, model, busy, onCompact, onSettings }) {
  const [info, setInfo] = useStateR(null) // { data, window, compactedAt, error }
  const [open, setOpen] = useStateR(false)
  const [more, setMore] = useStateR({}) // which lists are unfolded
  useEffectR(() => ctx.ipc.on('context-usage', (d) => { if (d.cwd === cwd) setInfo((p) => (d.data || d.reset || !(p && p.data) ? d : { ...d, data: p.data })) }), [cwd])
  useEffectR(() => { ctx.ipc.send('context-usage', { cwd, model, open: false }) }, [cwd, model])
  const data = info && info.data
  const max = (data && data.maxTokens) || 0
  const total = (data && data.totalTokens) || 0
  const used = max ? Math.min(1, total / max) : 0
  const share = (n) => (max ? (n / max) * 100 : 0)
  const cats = (data && data.categories) || []
  const filled = cats.filter((c) => c.kind === 'used' && c.tokens > 0).sort((a, b) => b.tokens - a.tokens)
  const rest = [...cats.filter((c) => c.kind === 'buffer'), ...cats.filter((c) => c.kind === 'free')]
  const deferred = cats.filter((c) => c.kind === 'deferred' && c.tokens > 0)
  const colorOf = (c) => (c.kind === 'free' ? 'var(--muted)' : c.kind === 'used' ? CTX_COLORS[c.id] || '#8a8a86' : '#c4c4bf')
  const lists = data ? [
    ['MCP tools', data.mcpTools.filter((t) => t.loaded)],
    ['Memory files', data.memoryFiles],
    ['Skills', data.skills],
    ['Custom agents', data.agents],
    ['MCP tools (deferred)', data.mcpTools.filter((t) => !t.loaded)],
  ].filter(([, l]) => l && l.length) : []
  const until = data && data.isAutoCompactEnabled && data.autoCompactThreshold ? Math.max(0, data.autoCompactThreshold - total) : null
  const win = (info && info.window) || 'default' // this session: 'default', 'auto' or tokens
  const def = (info && info.defaultWindow) || 0
  const mute = 'var(--muted-foreground)'
  const num = { fontVariantNumeric: 'tabular-nums' }
  const square = (c) => <span aria-hidden style={{ width: 10, height: 10, flexShrink: 0, borderRadius: 3, background: colorOf(c) }} />
  const row = (c, pct) => (
    <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '3px 0' }}>
      {square(c)}
      <span style={{ flex: 1, minWidth: 0, color: mute }}>{c.name}</span>
      <span style={{ color: mute, ...num }}>{fmtTok(c.tokens)}</span>
      <span style={{ width: 46, textAlign: 'right', color: pct ? undefined : mute, ...num }}>{pct ? share(c.tokens).toFixed(1) + '%' : '—'}</span>
    </div>
  )
  const pick = (v) => {
    setInfo((i) => (i ? { ...i, window: v } : i))
    ctx.ipc.send('context-window', { cwd, value: v, model })
  }
  const card = (
    <div role="dialog" aria-label="Context window">
      <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 12 }}>Context</div>
      {info && info.error ? <div style={{ color: '#b42318', marginBottom: 10, overflowWrap: 'anywhere' }}>{info.error}</div> : null}
      {!data ? (info && info.error ? null : <div style={{ color: mute }}>Reading…</div>) : (
        <div>
          <div style={{ display: 'flex', gap: 12, marginBottom: 8, ...num }}>
            <span style={{ flex: 1 }}>{Math.round(used * 100)}% used</span>
            <span style={{ color: mute }}>{fmtTok(total)} / {fmtTok(max)}</span>
          </div>
          <div style={{ display: 'flex', gap: 2, height: 6, borderRadius: 3, overflow: 'hidden', background: 'var(--muted)' }}>
            {[...filled, ...cats.filter((c) => c.kind === 'buffer')].map((c) => <span key={c.id} style={{ width: share(c.tokens) + '%', minWidth: 2, background: colorOf(c) }} />)}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
            <span style={{ flex: 1 }}>Auto-compact at</span>
            <select aria-label="Auto-compact at" value={win} onChange={(e) => pick(e.target.value === 'default' || e.target.value === 'auto' ? e.target.value : Number(e.target.value))} style={{ font: 'inherit', color: 'inherit', background: 'transparent', border: 0, borderRadius: 6, cursor: 'pointer', textAlign: 'right' }}>
              <option value="default">{'Default (' + (def ? fmtTok(def) : 'Auto') + ')'}</option>
              {def ? <option value="auto">Auto</option> : null}
              {CTX_WINDOWS.map((v) => <option key={v} value={v}>{fmtTok(v)}</option>)}
            </select>
          </div>
          <div style={{ fontSize: 12.5, color: mute, margin: '4px 0 12px' }}>This session only. The default for all sessions is in <button type="button" className="ad-ctx-more" onClick={() => { setOpen(false); onSettings() }} style={{ padding: 0, border: 0, background: 'none', cursor: 'pointer', font: 'inherit', color: 'var(--foreground)', textDecoration: 'underline' }}>Settings</button>.</div>
          {filled.map((c) => row(c, true))}
          <div style={{ height: 12 }} />
          {rest.map((c) => row(c, true))}
          {deferred.length ? <div style={{ marginTop: 8 }}>{deferred.map((c) => row(c, false))}</div> : null}
          {lists.length ? (
            <div style={{ marginTop: 8 }}>
              {lists.map(([name, list]) => (
                <div key={name}>
                  <button type="button" className="ad-ctx-more" aria-expanded={!!more[name]} onClick={() => setMore((m) => ({ ...m, [name]: !m[name] }))} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '3px 0', border: 0, background: 'none', cursor: 'pointer', font: 'inherit', color: mute, textAlign: 'left' }}>
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ flexShrink: 0, transform: more[name] ? 'rotate(90deg)' : 'none' }}><path d="m9 6 6 6-6 6" /></svg>
                    <span style={{ flex: 1 }}>{name}</span>
                    <span style={num}>{list.length}</span>
                  </button>
                  {more[name] ? (
                    <div style={{ maxHeight: 160, overflowY: 'auto', padding: '2px 0 4px 22px', fontSize: 12.5 }}>
                      {[...list].sort((a, b) => b.tokens - a.tokens).map((x) => (
                        <div key={x.name} style={{ display: 'flex', gap: 12, padding: '2px 0' }}>
                          <span title={x.name} style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name === 'Memory files' ? x.name.split('/').slice(-2).join('/') : x.name}</span>
                          <span style={{ color: mute, ...num }}>{fmtTok(x.tokens)}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 14 }}>
            <span style={{ flex: 1, color: mute, ...num }}>{until == null ? 'Auto-compact is off' : fmtTok(until) + ' until auto-compact'}</span>
            <Button size="small" disabled={busy || !info.started} onClick={() => { setOpen(false); onCompact() }}>Compact session</Button>
          </div>
          {info.compactedAt ? <div style={{ color: mute, marginTop: 10 }}>Compacted {ago(info.compactedAt) === 'just now' ? 'just now' : ago(info.compactedAt) + ' ago'}</div> : null}
        </div>
      )}
    </div>
  )
  const label = data ? 'Context: ' + Math.round(used * 100) + '% used' : 'Context window'
  return (
    <Tooltip title={open ? null : label}>
      <span style={{ display: 'inline-flex' }}>
        <style>{'.ad-usage-btn:hover{background:var(--muted)!important}.ad-usage-btn:focus-visible,.ad-ctx-more:focus-visible{outline:2px solid var(--nonla-brand);outline-offset:1px}'}</style>
        <Popover trigger="click" placement="topRight" open={open} onOpenChange={(v) => { setOpen(v); if (v) ctx.ipc.send('context-usage', { cwd, model, open: true }) }} content={card}
          styles={{ body: { width: 360, maxWidth: 'calc(100vw - 24px)', maxHeight: 'min(680px, calc(100vh - 90px))', overflowY: 'auto', padding: '16px 18px', fontSize: 13.5, color: 'var(--foreground)', background: 'var(--popover, var(--background))', border: '1px solid var(--border)', borderRadius: 14, boxShadow: '0 12px 32px rgba(0,0,0,.10)', zIndex: 1000 } }}>
          <button type="button" className="ad-usage-btn" aria-label={label} aria-expanded={open} style={{ width: 32, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0, border: 0, borderRadius: 6, cursor: 'pointer', background: open ? 'var(--muted)' : 'transparent' }}>
            <span style={{ width: 22, height: 12, borderRadius: 6, padding: 2, boxSizing: 'border-box', background: 'var(--border)', display: 'flex' }}>
              <span style={{ width: data ? Math.max(30, used * 100) + '%' : 0, height: '100%', borderRadius: 4, background: usageColor(data && data.autoCompactThreshold ? total / data.autoCompactThreshold : used) }} />
            </span>
          </button>
        </Popover>
      </span>
    </Tooltip>
  )
}
// progress of a Claude Code install on a server
function SshInstall({ label, text }) {
  return (
    <div role="status" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontSize: 12.5, color: 'var(--muted-foreground)' }}>{label}</span>
      {text ? <pre style={{ margin: 0, maxHeight: 110, overflow: 'auto', padding: 8, borderRadius: 8, background: 'var(--muted)', fontFamily: MONO, fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{text}</pre> : null}
    </div>
  )
}
// ── SSH hosts in the Add SSH agent dialog: pick one, or add a server, test it, trust its key
function SshHosts({ ctx, hosts, onPick, copy }) {
  const [form, setForm] = useStateR(null) // { id, name, hostname, user, port, key }
  const [keys, setKeys] = useStateR([])
  const [err, setErr] = useStateR('')
  const [tests, setTests] = useStateR({}) // dest -> { running } | the backend's answer
  const [other, setOther] = useStateR('')
  const test = (dest) => { setTests((t) => ({ ...t, [dest]: { running: true } })); ctx.ipc.send('ssh-host-test', { dest }) }
  useEffectR(() => {
    const offs = [
      ctx.ipc.on('ssh-keys', (l) => setKeys(l || [])),
      ctx.ipc.on('ssh-host-saved', (d) => { if (d.error) return setErr(d.error); setErr(''); setForm(null); test(d.host) }),
      ctx.ipc.on('ssh-host-tested', (d) => setTests((t) => ({ ...t, [d.dest]: d }))),
      ctx.ipc.on('ssh-install-out', (d) => setTests((t) => (t[d.dest] && t[d.dest].ok ? { ...t, [d.dest]: { ...t[d.dest], installing: true, log: d.text, installError: '' } } : t))),
      ctx.ipc.on('ssh-install-done', (d) => setTests((t) => (t[d.dest] && t[d.dest].ok ? { ...t, [d.dest]: { ...t[d.dest], installing: false, claude: d.version, installError: d.error } } : t))),
    ]
    ctx.ipc.send('ssh-keys', {})
    return () => offs.forEach((off) => off && off())
  }, [])
  // the key to hand to the server: the host's own, else the usual default
  const keyFor = (path) => keys.find((k) => k.path === path) || keys.find((k) => k.name === 'id_ed25519') || keys[0]
  const copyKey = (path) => copy(keyFor(path).pub, 'Public key copied')
  const copyId = (dest, path) => {
    const m = /^(.*):(\d+)$/.exec(dest)
    copy('ssh-copy-id -i "' + keyFor(path).path + '.pub"' + (m ? ' -p ' + m[2] : '') + ' ' + (m ? m[1] : dest), 'Command copied: run it in Terminal')
  }
  const keyButtons = (dest, path) => (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <Button size="small" onClick={() => copyKey(path)}>Copy public key</Button>
      {dest ? <Button size="small" onClick={() => copyId(dest, path)}>Copy ssh-copy-id command</Button> : null}
    </div>
  )
  const result = (h) => {
    const t = tests[h.host]
    if (!t) return null
    const box = { margin: '0 10px 8px 40px', fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 6 }
    if (t.running) return <div role="status" style={{ ...box, color: T.mute }}>Testing…</div>
    if (t.ok) return (
      <div role="status" style={box}>
        <span style={{ color: '#15803d' }}>Connected{t.claude ? ' · Claude Code ' + t.claude : ''}</span>
        {t.claude ? null : t.installing ? <SshInstall text={t.log} label="Installing Claude Code…" /> : <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}><span style={{ color: '#a16207' }}>Claude Code is not installed there.</span><Button size="small" onClick={() => ctx.ipc.send('ssh-install', { dest: h.host })}>Install it</Button></div>}
        {t.installError ? <span style={{ color: '#b42318', overflowWrap: 'anywhere' }}>{t.installError}</span> : null}
      </div>
    )
    if (t.unknown) return (
      <div role="status" style={box}>
        <span>First connection to this server. Check that the fingerprint is the server's:</span>
        {t.unknown.map((k) => <code key={k.print} style={{ fontFamily: MONO, fontSize: 11.5, color: T.mute, overflowWrap: 'anywhere' }}>{k.type.replace('ssh-', '')} {k.print}</code>)}
        <div><Button size="small" type="primary" onClick={() => { setTests((x) => ({ ...x, [h.host]: { running: true } })); ctx.ipc.send('ssh-host-trust', { dest: h.host, prints: t.unknown.map((k) => k.print) }) }}>Trust this server</Button></div>
      </div>
    )
    return (
      <div role="status" style={box}>
        <span style={{ color: '#b42318', overflowWrap: 'anywhere' }}>{t.error}</span>
        {t.denied && keyFor(h.key) ? keyButtons(h.host, h.key) : null}
      </div>
    )
  }
  const remove = (h) => Modal.confirm({
    title: 'Remove "' + h.name + '"?',
    content: h.agents ? h.agents + (h.agents === 1 ? ' agent stays' : ' agents stay') + ' and will connect with your default SSH settings.' : 'Nothing changes on the server.',
    okText: 'Remove', cancelText: 'Cancel', okButtonProps: { danger: true }, onOk: () => ctx.ipc.send('ssh-host-remove', { id: h.id }),
  })
  const edit = (h) => { setErr(''); setForm(h ? { id: h.id, name: h.name, hostname: h.hostname, user: h.user, port: String(h.port), key: h.key } : { name: '', hostname: '', user: 'root', port: '22', key: '' }) }
  const save = () => ctx.ipc.send('ssh-host-save', { ...form, port: Number(form.port) || 22 })
  const field = (label, k, props) => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <span style={{ fontSize: 12.5, color: T.mute }}>{label}</span>
      <Input value={form[k]} onChange={(e) => { const v = e.target.value; setForm((f) => ({ ...f, [k]: v })) }} onPressEnter={save} {...props} />
    </label>
  )
  if (form) return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ fontWeight: 600, fontSize: 14 }}>{form.id ? 'Edit host' : 'Add host'}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr) 90px', gap: 10 }}>
        {field('Host (IP or domain)', 'hostname', { autoFocus: true, placeholder: '203.0.113.10' })}
        {field('User', 'user', { placeholder: 'root' })}
        {field('Port', 'port', { inputMode: 'numeric' })}
      </div>
      {field('Name (optional)', 'name', { placeholder: 'Web server' })}
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <span style={{ fontSize: 12.5, color: T.mute }}>SSH key</span>
        <select value={form.key} onChange={(e) => { const v = e.target.value; setForm((f) => ({ ...f, key: v })) }} style={{ font: 'inherit', fontSize: 13.5, color: 'inherit', background: T.bg, border: '1px solid ' + T.border, borderRadius: 8, padding: '7px 8px', cursor: 'pointer' }}>
          <option value="">Default (ssh agent and ssh config)</option>
          {keys.map((k) => <option key={k.path} value={k.path}>{k.name}</option>)}
        </select>
      </label>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5, color: T.mute }}>
        {keyFor(form.key) ? <>
          <span>The server needs your public key. Paste it at your provider, or run the command in Terminal (it asks for the server password there).</span>
          {keyButtons(form.hostname.trim() ? (form.user.trim() ? form.user.trim() + '@' : '') + form.hostname.trim() + (Number(form.port) && Number(form.port) !== 22 ? ':' + Number(form.port) : '') : '', form.key)}
        </> : <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}><span>No SSH key in ~/.ssh yet.</span><Button size="small" onClick={() => copy('ssh-keygen -t ed25519', 'Command copied: run it in Terminal, then reopen this dialog')}>Copy ssh-keygen command</Button></div>}
      </div>
      {err ? <div role="alert" style={{ fontSize: 13, color: '#b42318' }}>{err}</div> : null}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <Button onClick={() => { setForm(null); setErr('') }}>Cancel</Button>
        <Button type="primary" disabled={!form.hostname.trim()} onClick={save}>Save and test</Button>
      </div>
    </div>
  )
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>Choose a host</div>
        <Button size="small" icon={<Icon name="add" size={14} />} onClick={() => edit(null)}>Add host</Button>
      </div>
      <div style={{ border: '1px solid ' + T.border, borderRadius: 12, padding: 4, maxHeight: 300, overflowY: 'auto' }}>
        {hosts.map((h) => (
          <div key={h.host}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <div className="ca-row" role="button" tabIndex={0} onClick={() => onPick(h.host)} onKeyDown={(e) => { if (e.key === 'Enter') onPick(h.host) }} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 12, padding: '9px 10px', borderRadius: 8, cursor: 'pointer' }}>
                <svg {...svgProps(18)}><rect x="3.5" y="4.5" width="17" height="6" rx="1.5" /><rect x="3.5" y="13.5" width="17" height="6" rx="1.5" /><path d="M7 7.5h.01M7 16.5h.01" /></svg>
                <span style={{ fontSize: 14, fontWeight: 500, ...ellipsis }}>{h.name}</span>
                <span style={{ ...ellipsis, fontSize: 12, color: T.mute, fontFamily: MONO, flex: 1, minWidth: 0 }}>{h.name !== h.host ? h.host : ''}</span>
                {h.mine ? null : <span style={{ flexShrink: 0, fontSize: 11.5, color: T.mute }}>Claude Desktop</span>}
              </div>
              <Dropdown trigger={['click']} placement="bottomRight" menu={{
                items: [
                  { key: 'test', label: 'Test connection', icon: <Icon name="refresh" size={14} /> },
                  ...(keyFor(h.key) ? [{ key: 'key', label: 'Copy public key', icon: <Icon name="copy" size={14} /> }] : []),
                  ...(h.mine ? [{ key: 'edit', label: 'Edit', icon: <Icon name="pen" size={14} /> }, { type: 'divider' }, { key: 'remove', label: 'Remove', icon: <Icon name="trash" size={14} />, danger: true }] : []),
                ],
                onClick: ({ key }) => { if (key === 'test') test(h.host); else if (key === 'key') copyKey(h.key); else if (key === 'edit') edit(h); else if (key === 'remove') remove(h) },
              }}>
                <button type="button" className="ca-iconbtn" aria-label={'More actions for ' + h.name} style={{ width: 30, height: 30, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0, border: 0, borderRadius: 6, background: 'transparent', color: T.mute, cursor: 'pointer' }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
                </button>
              </Dropdown>
            </div>
            {result(h)}
          </div>
        ))}
        {!hosts.length ? <div style={{ padding: '8px 10px', fontSize: 13, color: T.mute }}>No hosts yet. Add your server.</div> : null}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}><Input value={other} onChange={(e) => setOther(e.target.value)} onPressEnter={() => other.trim() && onPick(other.trim())} placeholder="Or type an ssh config alias or user@host[:port]" /></div>
        <Button disabled={!other.trim()} onClick={() => onPick(other.trim())}>Connect</Button>
      </div>
    </div>
  )
}
// ── Search in files (Files dialog), like VS Code's Search view. The backend greps; matches are highlighted here with the same query.
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const searchRe = (o) => {
  if (!o.query) return null
  try { const src = o.regex ? o.query : escRe(o.query); return new RegExp(o.word ? '\\b(?:' + src + ')\\b' : src, o.matchCase ? '' : 'i') } catch (e) { return null }
}
function SearchToggle({ on, title, onClick, children }) {
  return (
    <Tooltip title={title}>
      <button type="button" aria-label={title} aria-pressed={on} onClick={onClick}
        style={{ width: 24, height: 22, padding: 0, border: '1px solid ' + (on ? '#2563eb' : 'transparent'), borderRadius: 5, background: on ? 'rgba(37,99,235,.12)' : 'transparent', color: on ? '#2563eb' : 'var(--muted-foreground)', fontSize: 12, fontWeight: 600, fontFamily: MONO, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{children}</button>
    </Tooltip>
  )
}
function SearchPanel({ ctx, root, active, onOpen }) {
  const [o, setO] = useStateR({ query: '', matchCase: false, word: false, regex: false })
  const [res, setRes] = useStateR(null)
  const [busy, setBusy] = useStateR(false)
  const [closed, setClosed] = useStateR({}) // file path -> collapsed
  const seq = useRefR(0)
  const input = useRefR(null)
  useEffectR(() => { const t = setTimeout(() => input.current && input.current.focus(), 50); return () => clearTimeout(t) }, [])
  useEffectR(() => { const off = ctx.ipc.on('search-results', (d) => { if (d.seq === seq.current) { setRes(d); setBusy(false) } }); return () => off && off() }, [])
  useEffectR(() => {
    if (o.query.length < 2) { seq.current++; setRes(null); setBusy(false); return }
    const t = setTimeout(() => { const n = ++seq.current; setBusy(true); setClosed({}); ctx.ipc.send('search-text', { root, seq: n, ...o }) }, 350)
    return () => clearTimeout(t)
  }, [o.query, o.matchCase, o.word, o.regex, root])
  const re = useMemoR(() => searchRe(o), [o.query, o.matchCase, o.word, o.regex])
  const badRe = o.regex && o.query && !re
  const set = (k, v) => setO((x) => ({ ...x, [k]: v }))
  // one match line: cut so the match stays visible, match highlighted
  const lineEl = (text) => {
    const m = re ? re.exec(text) : null
    let i = m ? m.index : -1, len = m ? m[0].length : 0
    let t = text, cut = 0
    const lead = t.length - t.trimStart().length
    if (i < 0 || i - lead < 40) { cut = lead } else cut = i - 24
    t = t.slice(cut); i -= cut
    const pre = cut > lead ? '…' : ''
    return i >= 0 && m
      ? <>{pre}{t.slice(0, i)}<mark style={{ background: 'rgba(234,179,8,.35)', color: 'inherit', borderRadius: 2 }}>{t.slice(i, i + len)}</mark>{t.slice(i + len)}</>
      : <>{pre}{t}</>
  }
  const open = (f, mt) => {
    const m = re ? re.exec(mt.text) : null
    onOpen(f.path, mt.line, m ? m.index + 1 : 1, m ? m[0].length : 0)
  }
  const files = (res && res.files) || []
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ padding: '2px 8px 8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2, padding: '2px 4px 2px 8px', background: 'var(--background)', border: '1px solid ' + (badRe ? '#dc2626' : T.border), borderRadius: 7 }}>
          <input ref={input} value={o.query} onChange={(e) => set('query', e.target.value)} placeholder="Search" spellCheck={false} aria-label="Search in files"
            onKeyDown={(e) => { if (e.key === 'Escape' && o.query) { e.stopPropagation(); set('query', '') } }}
            style={{ flex: 1, minWidth: 0, border: 0, outline: 'none', background: 'transparent', color: 'var(--foreground)', fontSize: 13, padding: '4px 0' }} />
          <SearchToggle on={o.matchCase} title="Match case" onClick={() => set('matchCase', !o.matchCase)}>Aa</SearchToggle>
          <SearchToggle on={o.word} title="Match whole word" onClick={() => set('word', !o.word)}><span style={{ textDecoration: 'underline' }}>ab</span></SearchToggle>
          <SearchToggle on={o.regex} title="Use regular expression" onClick={() => set('regex', !o.regex)}>.*</SearchToggle>
        </div>
        <div style={{ fontSize: 12, color: badRe ? '#dc2626' : T.mute, padding: '6px 2px 0', minHeight: 16 }}>
          {badRe ? 'Not a valid regular expression'
            : busy ? 'Searching…'
            : res && res.error ? <span style={{ color: '#dc2626' }}>{res.error}</span>
            : res ? (res.total ? res.total + (res.truncated ? '+' : '') + ' result' + (res.total === 1 ? '' : 's') + ' in ' + files.length + ' file' + (files.length === 1 ? '' : 's') + (res.truncated ? ' (first ' + res.total + ' shown)' : '') : 'No results')
            : o.query.length === 1 ? 'Type one more character' : ''}
        </div>
      </div>
      <div style={{ opacity: busy ? 0.55 : 1 }}>
        {files.map((f) => {
          const name = f.rel.split('/').pop(), dir = f.rel.slice(0, f.rel.length - name.length).replace(/\/$/, '')
          const shut = !!closed[f.path]
          return (
            <div key={f.path}>
              <div className="ca-row" onClick={() => setClosed((c) => ({ ...c, [f.path]: !shut }))} title={f.rel}
                style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 8px 3px 6px', fontSize: 13, cursor: 'pointer', borderRadius: 6 }}>
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" style={{ flexShrink: 0, color: T.mute, transform: shut ? 'none' : 'rotate(90deg)', transition: 'transform .12s' }}><path d="m9 6 6 6-6 6" /></svg>
                <span style={{ display: 'flex', flexShrink: 0 }}><FileGlyph name={name} /></span>
                <span style={{ flexShrink: 0, maxWidth: '60%', ...ellipsis }}>{name}</span>
                <span style={{ flex: 1, minWidth: 0, fontSize: 11.5, color: T.mute, ...ellipsis }}>{dir}</span>
                <span style={{ flexShrink: 0, fontSize: 11, color: T.mute, background: 'var(--muted)', borderRadius: 9, padding: '0 6px' }}>{f.matches.length}</span>
              </div>
              {shut ? null : f.matches.map((mt, i) => (
                <div key={i} className="ca-row" onClick={() => open(f, mt)} title={'Line ' + mt.line}
                  style={{ display: 'flex', gap: 8, padding: '2px 8px 2px 30px', fontSize: 12.5, cursor: 'pointer', borderRadius: 6, background: active && active.path === f.path && active.line === mt.line ? 'var(--ad-sel)' : undefined }}>
                  <span style={{ flex: 1, minWidth: 0, fontFamily: MONO, fontSize: 12, whiteSpace: 'pre', overflow: 'hidden', textOverflow: 'ellipsis' }}>{lineEl(mt.text)}</span>
                  <span style={{ flexShrink: 0, fontSize: 11, color: T.mute, fontVariantNumeric: 'tabular-nums' }}>{mt.line}</span>
                </div>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
// A message waiting for Claude's turn to end: drawn where it will land, like your own message, but tinted and labelled
function QueuedMessage({ text, images, onSendNow, onCancel }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
      {images && images.length ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end', opacity: 0.8 }}>{images.map((x, i) => <img key={i} src={x} alt="" style={{ maxWidth: 160, maxHeight: 120, borderRadius: 8, border: '1px dashed rgba(161,98,7,.45)' }} />)}</div> : null}
      <div style={{ maxWidth: '88%', minWidth: 0, padding: '10px 14px', borderRadius: 16, background: 'rgba(234,179,8,.13)', border: '1px dashed rgba(161,98,7,.45)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, fontWeight: 600, color: '#a16207', marginBottom: 4 }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
          Queued message
          <span style={{ fontWeight: 400, color: 'var(--muted-foreground)' }}>· sent when Claude finishes this turn</span>
        </div>
        <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: 14, lineHeight: 1.55 }}>{text}</div>
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <Tooltip title="Claude reads it after its current step, without waiting for the whole turn (a running command keeps running)">
          <Button size="small" type="primary" onClick={onSendNow}>Send now</Button>
        </Tooltip>
        <Button size="small" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}
const NiceAvatar = NA.default && NA.default.default ? NA.default.default : NA.default
const genConfig = NA.genConfig || (NA.default && NA.default.genConfig)

const AV_OPTS = [
  ['sex', 'Gender', ['man', 'woman']],
  ['hairStyle', 'Hair style', ['normal', 'thick', 'mohawk', 'womanLong', 'womanShort']],
  ['hatStyle', 'Hat', ['none', 'beanie', 'turban']],
  ['glassesStyle', 'Glasses', ['none', 'round', 'square']],
  ['eyeStyle', 'Eyes', ['circle', 'oval', 'smile']],
  ['noseStyle', 'Nose', ['short', 'long', 'round']],
  ['mouthStyle', 'Mouth', ['laugh', 'smile', 'peace']],
  ['shirtStyle', 'Shirt', ['hoody', 'short', 'polo']],
  ['earSize', 'Tai', ['small', 'big']],
]
const AV_COLORS = [['bgColor', 'Background'], ['faceColor', 'Skin'], ['hairColor', 'Hair color'], ['shirtColor', 'Shirt color']]

// Theme tokens from the .nonla-ui host
const T = {
  fg: 'var(--foreground)', mute: 'var(--muted-foreground)', border: 'var(--border)',
  muted: 'var(--muted)', bg: 'var(--background)', card: 'var(--card)',
}

function ago(t) {
  if (!t) return ''
  const m = Math.floor((Date.now() - t) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return m + ' min'
  if (m < 1440) return Math.floor(m / 60) + ' h'
  return Math.floor(m / 1440) + ' d'
}
const dName = (p) => (p.profile && p.profile.name) || p.name
const genCache = {}
const baseAvatar = (p) => (p.profile && p.profile.avatar) || (genCache[p.name] || (genCache[p.name] = genConfig(p.name)))
const ellipsis = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }

// memo: the sidebar re-renders often (phase / busy events) and every avatar is a sizeable SVG; redraw only when this agent's picture changes
const AgentAvatar = memo(function AgentAvatar({ p, size, onClick }) {
  return <NiceAvatar style={{ width: size, height: size, flexShrink: 0, cursor: onClick ? 'pointer' : undefined }} {...baseAvatar(p)} onClick={onClick} />
}, (a, b) => a.size === b.size && a.onClick === b.onClick && a.p.name === b.p.name && JSON.stringify(a.p.profile && a.p.profile.avatar) === JSON.stringify(b.p.profile && b.p.profile.avatar))

// Icons devnonla-ui has no glyph for
const svgProps = (size) => ({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true })
// The Chrome logo in its own colors, for the browser profiles
const ChromeLogo = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="2 2 44 44" style={{ flexShrink: 0 }} aria-hidden="true">
    <path fill="#EA4335" d="M4.95 13A22 22 0 0 1 43.05 13H24A11 11 0 0 0 14.47 29.5Z" />
    <path fill="#FBBC05" d="M43.05 13A22 22 0 0 1 24 46L33.53 29.5A11 11 0 0 0 24 13Z" />
    <path fill="#34A853" d="M24 46A22 22 0 0 1 4.95 13L14.47 29.5A11 11 0 0 0 33.53 29.5Z" />
    <circle cx="24" cy="24" r="11" fill="#fff" />
    <circle cx="24" cy="24" r="8.8" fill="#4285F4" />
  </svg>
)
// ── Monaco (VS Code's editor), loaded from CDN on first use ──
const MONACO_BASE = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs'
function loadMonaco() {
  if (window.__monacoP) return window.__monacoP
  window.__monacoP = new Promise((resolve, reject) => {
    const boot = () => {
      window.MonacoEnvironment = {
        getWorkerUrl: () => 'data:text/javascript;charset=utf-8,' + encodeURIComponent("self.MonacoEnvironment={baseUrl:'" + MONACO_BASE + "/../'};importScripts('" + MONACO_BASE + "/base/worker/workerMain.js');"),
      }
      window.require.config({ paths: { vs: MONACO_BASE } })
      window.require(['vs/editor/editor.main'], () => { defineGithubThemes(window.monaco); resolve(window.monaco) }, reject)
    }
    if (window.require && window.require.config) return boot()
    const sc = document.createElement('script')
    sc.src = MONACO_BASE + '/loader.js'
    sc.onload = boot
    sc.onerror = () => { window.__monacoP = null; reject(new Error('Could not load Monaco (network required)')) }
    document.head.appendChild(sc)
  })
  return window.__monacoP
}
// GitHub's own editor colors (Primer): "GitHub Dark" and "GitHub Light"
function defineGithubThemes(monaco) {
  const rules = (c) => [
    { token: '', foreground: c.fg },
    { token: 'comment', foreground: c.comment, fontStyle: 'italic' },
    { token: 'keyword', foreground: c.keyword }, { token: 'keyword.flow', foreground: c.keyword }, { token: 'storage', foreground: c.keyword },
    { token: 'operator', foreground: c.keyword },
    { token: 'string', foreground: c.string }, { token: 'string.escape', foreground: c.constant }, { token: 'regexp', foreground: c.string },
    { token: 'number', foreground: c.constant }, { token: 'constant', foreground: c.constant }, { token: 'keyword.json', foreground: c.constant },
    { token: 'type', foreground: c.type }, { token: 'type.identifier', foreground: c.type }, { token: 'namespace', foreground: c.type },
    { token: 'identifier', foreground: c.fg }, { token: 'variable', foreground: c.type }, { token: 'variable.predefined', foreground: c.constant },
    { token: 'function', foreground: c.func }, { token: 'predefined', foreground: c.func },
    { token: 'tag', foreground: c.tag }, { token: 'metatag', foreground: c.tag }, { token: 'attribute.name', foreground: c.constant }, { token: 'attribute.value', foreground: c.string },
    { token: 'string.key.json', foreground: c.constant }, { token: 'string.value.json', foreground: c.string },
    { token: 'key', foreground: c.constant }, { token: 'string.yaml', foreground: c.string }, { token: 'type.yaml', foreground: c.tag },
    { token: 'keyword.md', foreground: c.constant }, { token: 'strong', fontStyle: 'bold' }, { token: 'emphasis', fontStyle: 'italic' }, { token: 'string.link', foreground: c.string },
    { token: 'delimiter', foreground: c.fg }, { token: 'delimiter.bracket', foreground: c.fg },
  ]
  const dark = { bg: '#0d1117', fg: '#e6edf3', comment: '#8b949e', keyword: '#ff7b72', string: '#a5d6ff', constant: '#79c0ff', type: '#ffa657', func: '#d2a8ff', tag: '#7ee787' }
  const light = { bg: '#ffffff', fg: '#1f2328', comment: '#6e7781', keyword: '#cf222e', string: '#0a3069', constant: '#0550ae', type: '#953800', func: '#8250df', tag: '#116329' }
  monaco.editor.defineTheme('github-dark', { base: 'vs-dark', inherit: true, rules: rules(dark), colors: {
    'editor.background': dark.bg, 'editor.foreground': dark.fg, 'editorLineNumber.foreground': '#6e7681', 'editorLineNumber.activeForeground': dark.fg,
    'editor.lineHighlightBackground': '#161b22', 'editor.lineHighlightBorder': '#161b22', 'editor.selectionBackground': '#264f78', 'editor.inactiveSelectionBackground': '#264f7855',
    'editorCursor.foreground': '#2f81f7', 'editorIndentGuide.background': '#21262d', 'editorIndentGuide.activeBackground': '#30363d', 'editorWhitespace.foreground': '#484f58',
    'editorBracketMatch.background': '#3fb95040', 'editorBracketMatch.border': '#3fb95099', 'editor.findMatchBackground': '#9e6a03', 'editor.findMatchHighlightBackground': '#f2cc6080',
    'editorGutter.background': dark.bg, 'scrollbarSlider.background': '#6e768133', 'scrollbarSlider.hoverBackground': '#6e768155', 'editorWidget.background': '#161b22', 'editorWidget.border': '#30363d',
  } })
  monaco.editor.defineTheme('github-light', { base: 'vs', inherit: true, rules: rules(light), colors: {
    'editor.background': light.bg, 'editor.foreground': light.fg, 'editorLineNumber.foreground': '#8c959f', 'editorLineNumber.activeForeground': light.fg,
    'editor.lineHighlightBackground': '#f6f8fa', 'editor.lineHighlightBorder': '#f6f8fa', 'editor.selectionBackground': '#0969da33', 'editorCursor.foreground': '#0969da',
    'editorIndentGuide.background': '#d0d7de80', 'editorIndentGuide.activeBackground': '#d0d7de', 'editorBracketMatch.background': '#4ac26b40', 'editorBracketMatch.border': '#4ac26b99',
    'editorGutter.background': light.bg, 'editorWidget.background': '#f6f8fa', 'editorWidget.border': '#d0d7de',
  } })
}
// original (string) = the committed version: shows a diff (side by side when wide, inline when narrow); the right side stays editable
function MonacoView({ path, content, original, dark, onEdit, onSave, readOnly, reveal }) {
  const cbs = useRefR({})
  cbs.current = { onEdit, onSave }
  const box = useRefR(null)
  const wrap = useRefR(null)
  const ed = useRefR(null)
  const models = useRefR({})
  const origModels = useRefR({})
  const diffBox = useRefR(null)
  const diff = useRefR(null)
  const [err, setErr] = useStateR(null)
  const latest = useRefR({ path, content, original, reveal })
  latest.current = { path, content, original, reveal }
  const revealDone = useRefR(0)
  useEffectR(() => {
    let dead = false
    loadMonaco().then((monaco) => {
      if (dead || !box.current) return
      defineGithubThemes(monaco) // every time: a Monaco loaded by an earlier version of this app (same window) does not have them yet
      ed.current = monaco.editor.create(box.current, { model: null, readOnly: !!readOnly, automaticLayout: true, theme: dark ? 'github-dark' : 'github-light', minimap: { enabled: false }, fontSize: 13, lineHeight: 20, bracketPairColorization: { enabled: false }, guides: { indentation: true }, stickyScroll: { enabled: false },
        scrollBeyondLastLine: false, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', renderWhitespace: 'selection', smoothScrolling: true, padding: { top: 8 } })
      ed.current.__monaco = monaco
      monaco.editor.setTheme(dark ? 'github-dark' : 'github-light')
      // edits: report "dirty" (value differs from what is on disk) per file; Cmd/Ctrl+S saves
      ed.current.onDidChangeModelContent(() => {
        const m = ed.current && ed.current.getModel()
        if (m && m.__path && cbs.current.onEdit) cbs.current.onEdit(m.__path, m.getValue(), m.getValue() !== m.__base)
      })
      ed.current.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => cbs.current.onSave && cbs.current.onSave())
      ed.current.__ready && ed.current.__ready()
      setErr(null)
      apply()
    }).catch((e) => setErr(String(e.message || e)))
    const apply = () => {
      const e = ed.current
      const { path, content, original } = latest.current
      if (!e || content == null) { if (diffBox.current) diffBox.current.style.display = 'none'; if (box.current) box.current.style.display = ''; return }
      const monaco = e.__monaco
      let m = models.current[path]
      if (!m || m.isDisposed()) { m = monaco.editor.createModel(content, undefined, monaco.Uri.file(path)); m.__path = path; m.__base = content; models.current[path] = m }
      else if (m.__base !== content) {
        // new content from disk: take it, unless the user has unsaved edits in this file (then keep theirs)
        const dirty = m.getValue() !== m.__base
        m.__base = content
        if (!dirty && m.getValue() !== content) m.setValue(content)
      }
      e.setModel(m)
      if (original != null && !readOnly) {
        if (!diff.current) {
          diff.current = monaco.editor.createDiffEditor(diffBox.current, { automaticLayout: true, theme: dark ? 'github-dark' : 'github-light', originalEditable: false, renderSideBySide: true,
            useInlineViewWhenSpaceIsLimited: true, renderSideBySideInlineBreakpoint: 900, minimap: { enabled: false }, fontSize: 13, lineHeight: 20, bracketPairColorization: { enabled: false },
            stickyScroll: { enabled: false }, scrollBeyondLastLine: false, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', renderWhitespace: 'selection', smoothScrolling: true, padding: { top: 8 } })
          diff.current.getModifiedEditor().addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => cbs.current.onSave && cbs.current.onSave())
        }
        let om = origModels.current[path]
        if (!om || om.isDisposed()) { om = monaco.editor.createModel(original, undefined, monaco.Uri.from({ scheme: 'git-head', path })); origModels.current[path] = om }
        else if (om.getValue() !== original) om.setValue(original)
        const cur = diff.current.getModel()
        if (!cur || cur.original !== om || cur.modified !== m) diff.current.setModel({ original: om, modified: m })
        box.current.style.display = 'none'; diffBox.current.style.display = ''
      } else {
        if (diffBox.current) diffBox.current.style.display = 'none'
        box.current.style.display = ''
      }
      // a search result was clicked: scroll to its line and select the match (once per click)
      const rv = latest.current.reveal
      if (rv && rv.n !== revealDone.current && rv.path === path) {
        revealDone.current = rv.n
        const t = original != null && !readOnly && diff.current ? diff.current.getModifiedEditor() : e
        requestAnimationFrame(() => {
          try {
            const line = Math.min(rv.line, m.getLineCount())
            t.revealLineInCenter(line)
            t.setSelection({ startLineNumber: line, startColumn: rv.col || 1, endLineNumber: line, endColumn: (rv.col || 1) + (rv.len || 0) })
            t.focus()
          } catch (er) {}
        })
      }
    }
    wrap.current.__apply = apply
    return () => { dead = true; if (diff.current) { diff.current.dispose(); diff.current = null }; Object.values(origModels.current).forEach((m) => { try { m.dispose() } catch (e) {} }); origModels.current = {}; if (ed.current) { ed.current.dispose(); ed.current = null }; Object.values(models.current).forEach((m) => { try { m.dispose() } catch (e) {} }); models.current = {} }
  }, [])
  useEffectR(() => { if (wrap.current && wrap.current.__apply) wrap.current.__apply() }, [path, content, original, reveal])
  if (err) return <div style={{ padding: 16, fontSize: 13, color: '#b91c1c' }}>{err}</div>
  return <div ref={wrap} style={{ width: '100%', height: '100%', position: 'relative' }}><div ref={box} style={{ position: 'absolute', inset: 0 }} /><div ref={diffBox} style={{ position: 'absolute', inset: 0, display: 'none' }} /></div>
}

// ── Terminal helpers of the bottom shell dock (PTYs live in the backend) ──
const b64bytes = (b64) => { const s = atob(b64); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a }
// Powerline / Nerd Font glyphs (prompt separators, git icon) as a fallback font next to the normal monospace one
try { const st = document.createElement('style'); st.textContent = "@font-face{font-family:'Symbols Nerd Font Mono';src:url(https://cdn.jsdelivr.net/gh/ryanoasis/nerd-fonts@v3.2.1/patched-fonts/NerdFontsSymbolsOnly/SymbolsNerdFontMono-Regular.ttf) format('truetype');font-display:swap}"; document.head.appendChild(st) } catch (e) {}
// WebGL renderer: draws powerline arrows and box-drawing chars itself so they fill the whole cell (the DOM renderer uses font glyphs that leave gaps).
// Falls back to the DOM renderer when WebGL is not available or its context is lost.
const loadGl = (term) => { try { const gl = new WebglAddon(); gl.onContextLoss(() => { try { gl.dispose() } catch (e) {} }); term.loadAddon(gl) } catch (e) {} }
// Terminal color scheme: Oh My Posh (ohmyposh.dev hero) — #151515 background, #e0def4 text, yellow / orange / blue / teal accents.
const TERM_THEME = { background: '#151515', foreground: '#e0def4', cursor: '#e0def4', cursorAccent: '#151515', selectionBackground: 'rgba(75,149,233,.35)',
  black: '#262b44', red: '#e5534b', green: '#59c9a5', yellow: '#f3ae35', blue: '#4b95e9', magenta: '#c386f1', cyan: '#5ccfe6', white: '#e0def4',
  brightBlack: '#6b6f8a', brightRed: '#ff6b6b', brightGreen: '#7ee0bf', brightYellow: '#ffc85c', brightBlue: '#6aaaf2', brightMagenta: '#d6a4ff', brightCyan: '#8de3f0', brightWhite: '#ffffff' }
// ── Bottom terminal dock (like VS Code): several shell tabs per agent folder, toggled with Ctrl+` ──
// Vietnamese / Telex IMEs (macOS) type into xterm's hidden textarea with `insertText` and then `insertReplacementText` (the whole word each time,
// "l" -> "ll"), never with composition events, so xterm sends only the first letter. Like other apps: keep the word being typed as underlined text
// at the cursor and send it to the terminal only when it ends (space, punctuation, Enter, Tab, arrows…). Backspace edits the underlined word.
// Listens on the xterm container in the capture phase, so it runs before xterm's own handlers on the textarea.
function attachImeFix(term, host) {
  const ta = term.textarea
  const par = host && host.parentNode
  if (!ta || !par) return () => {}
  let pend = '', ime = false, swallowUntil = 0, swallowKey = '', passed = 0 // passed = chars of the textarea already sent to the shell as plain keys (the first letter of a word is not an IME key)
  const ov = document.createElement('div')
  ov.style.cssText = 'position:absolute;display:none;z-index:6;pointer-events:none;white-space:pre;font:13px ui-monospace,SFMono-Regular,Menlo,monospace;text-decoration:underline;text-decoration-color:' + TERM_THEME.blue + ';text-decoration-thickness:2px;text-underline-offset:3px;color:' + TERM_THEME.foreground + ';background:' + TERM_THEME.background
  par.appendChild(ov)
  const paint = () => {
    if (!pend) { ov.style.display = 'none'; return }
    const scr = host.querySelector('.xterm-screen')
    if (!scr) return
    // exact cell size from xterm's renderer when available, else from the screen size
    let d = null
    try { d = term._core._renderService.dimensions.css.cell } catch (e) {}
    const sr = scr.getBoundingClientRect(), pr = par.getBoundingClientRect()
    const cw = d && d.width ? d.width : sr.width / (term.cols || 1), ch = d && d.height ? d.height : sr.height / (term.rows || 1)
    const b = term.buffer.active
    ov.textContent = pend
    // best: the cursor cell xterm really drew (exact pixels, same font); fallback: computed from the cell size
    const cel = host.querySelector('.xterm-rows .xterm-cursor'), rows = host.querySelector('.xterm-rows')
    if (rows) { const cs = getComputedStyle(rows); ov.style.fontFamily = cs.fontFamily; ov.style.fontSize = cs.fontSize; ov.style.letterSpacing = cs.letterSpacing }
    else { ov.style.fontFamily = term.options.fontFamily; ov.style.fontSize = term.options.fontSize + 'px' }
    if (cel) {
      const r = cel.getBoundingClientRect()
      ov.style.left = r.left - pr.left + 'px'; ov.style.top = r.top - pr.top + 'px'; ov.style.height = r.height + 'px'; ov.style.lineHeight = r.height + 'px'
    } else {
      ov.style.left = sr.left - pr.left + b.cursorX * cw + 'px'; ov.style.top = sr.top - pr.top + b.cursorY * ch + 'px'; ov.style.height = ch + 'px'; ov.style.lineHeight = ch + 'px'
    }
    ov.style.display = 'block'
  }
  const paintSoon = () => { paint(); requestAnimationFrame(paint); setTimeout(paint, 60) } // the shell's echo of what we just sent moves the cursor a moment later
  const commit = () => { const t = pend; pend = ''; passed = 0; ta.value = ''; paint(); if (t) term.input(t, true) }
  const onBefore = (e) => {
    if (Date.now() < swallowUntil && (typeof e.data !== 'string' || e.data.length > 1 || e.data === swallowKey)) { e.stopImmediatePropagation(); return } // IME echo of a key onKey already sent
    if (!ime) { if (e.inputType === 'insertText' && typeof e.data === 'string') passed = e.data.length; return } // not an IME key: leave it to xterm (and remember what it sent)
    let nw = null
    // the IME's data is the word being typed (it replaces its own marked range, not the whole textarea)
    if (e.inputType === 'insertText' && typeof e.data === 'string') nw = pend + e.data
    else if (e.inputType === 'insertReplacementText' && typeof e.data === 'string') nw = e.data
    else if (e.inputType === 'deleteContentBackward') nw = pend.slice(0, -1)
    if (nw === null) return
    if (passed) { term.input('\x7f'.repeat(passed), true); passed = 0 } // take back the first letter xterm already sent; the whole word follows
    e.stopImmediatePropagation()
    if (/[^\p{L}\p{M}]/u.test(nw)) { pend = nw; setTimeout(commit, 0); return } // a digit or punctuation ends the word
    pend = nw; paintSoon()
  }
  const onInput = (e) => { if (Date.now() < swallowUntil && (typeof e.data !== 'string' || e.data.length > 1 || e.data === swallowKey)) { e.stopImmediatePropagation(); return } if (ime && (e.inputType === 'insertText' || e.inputType === 'insertReplacementText' || e.inputType === 'deleteContentBackward')) e.stopImmediatePropagation() }
  const onKey = (e) => {
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Process'].includes(e.key)) return
    const k = e.key, is229 = e.keyCode === 229
    if (is229) ime = true; else ime = false
    // a key that ends the word (space, punctuation, Enter, Tab): send the word plus this key ourselves in one go
    const printable = k.length === 1 && !e.ctrlKey && !e.metaKey && /[^\p{L}\p{M}\[\]]/u.test(k)
    const out = printable && (pend || is229) ? k : pend && k === 'Enter' ? '\r' : pend && k === 'Tab' ? '\t' : null
    if (out !== null) {
      e.preventDefault(); e.stopImmediatePropagation()
      const t = pend + out
      pend = ''; passed = 0; swallowUntil = Date.now() + 120; swallowKey = k; paint(); term.input(t, true)
      setTimeout(() => { ta.value = '' }, 0)
      return
    }
    if (is229) return
    passed = 0
    if (pend) {
      if (k === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopImmediatePropagation(); pend = pend.slice(0, -1); ta.value = ''; paint(); return }
      commit() // arrows, shortcuts…: send the word first, then the key
    } else ta.value = ''
  }
  const onBlur = () => { if (pend) commit() }
  const cur = term.onCursorMove(paint), wp = term.onWriteParsed(paint)
  host.addEventListener('beforeinput', onBefore, true)
  host.addEventListener('input', onInput, true)
  host.addEventListener('keydown', onKey, true)
  host.addEventListener('focusout', onBlur, true)
  return () => { cur.dispose(); wp.dispose(); host.removeEventListener('beforeinput', onBefore, true); host.removeEventListener('input', onInput, true); host.removeEventListener('keydown', onKey, true); host.removeEventListener('focusout', onBlur, true); ov.remove() }
}
function ShellTerm({ ctx, id, cwd, run, server, url, visible, open = true, focusTick, onExit }) {
  const box = useRefR(null)
  const api = useRefR({})
  const exitRef = useRefR(onExit)
  exitRef.current = onExit
  const sync = () => {
    const { term, fit } = api.current
    if (!term || !box.current || box.current.clientWidth < 20 || box.current.clientHeight < 20) return
    try { fit.fit() } catch (e) {}
    ctx.ipc.send('sh-resize', { id, cols: term.cols, rows: term.rows })
  }
  useEffectR(() => {
    const term = new Terminal({ fontFamily: "ui-monospace, SFMono-Regular, Menlo, 'Symbols Nerd Font Mono', monospace", fontSize: 13.5, lineHeight: 1, cursorBlink: true, allowProposedApi: true, scrollback: 5000, theme: TERM_THEME })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(box.current)
    loadGl(term)
    api.current = { term, fit }
    try { fit.fit() } catch (e) {}
    const offs = [
      ctx.ipc.on('sh-data', (d) => { if (d.id !== id) return; if (d.reset) term.reset(); if (d.b64) term.write(b64bytes(d.b64)) }),
      ctx.ipc.on('sh-exit', (d) => { if (d.id === id) exitRef.current && exitRef.current(id, d.error) }),
    ]
    const imeOff = attachImeFix(term, box.current)
    // batch fast keystrokes into one message and number each one, so identical messages (e.g. "l","l") are never merged or dropped
    let pend = '', seq = 0, ft = null
    const flush = () => { ft = null; if (pend) { const data = pend; pend = ''; ctx.ipc.send('sh-input', { id, data, seq: ++seq }) } }
    const sub = term.onData((data) => { pend += data; if (!ft) ft = setTimeout(flush, 5) })
    ctx.ipc.send('sh-open', { id, cwd, cols: term.cols, rows: term.rows, run: run || undefined, server, url })
    let t = null
    const ro = new ResizeObserver(() => { clearTimeout(t); t = setTimeout(sync, 80) })
    ro.observe(box.current)
    return () => { offs.forEach((o) => o && o()); sub.dispose(); imeOff(); clearTimeout(ft); flush(); ro.disconnect(); clearTimeout(t); term.dispose(); api.current = {} }
  }, [id])
  useEffectR(() => {
    if (!visible) return
    if (!open) { if (api.current.term) api.current.term.blur(); return }
    const r = requestAnimationFrame(() => { sync(); if (api.current.term) api.current.term.focus() })
    return () => cancelAnimationFrame(r)
  }, [visible, open, focusTick])
  return <div style={{ position: 'absolute', inset: 0, padding: '4px 0 0 8px', display: visible ? 'block' : 'none' }}><div ref={box} style={{ width: '100%', height: '100%' }} /></div>
}
const DOCK_CSS = `
.nd-dock-bar{flex-shrink:0;display:flex;align-items:center;height:38px;padding:0 8px;gap:4px;background:#1b1b1b;border-top:1px solid #2b2b2b;border-bottom:1px solid #232323;overflow-x:auto;scrollbar-width:none}
.nd-dock-bar::-webkit-scrollbar{display:none}
.nd-tab{position:relative;display:flex;align-items:center;gap:7px;height:28px;padding:0 6px 0 10px;border-radius:8px;cursor:pointer;font-size:12.5px;white-space:nowrap;color:#8b8b99;transition:background .12s,color .12s;user-select:none}
.nd-tab:hover{background:#242424;color:#c9c7dd}
.nd-tab.on{background:#262626;color:#e0def4;box-shadow:inset 0 0 0 1px #333}
.nd-tab .ic{display:flex;color:#6b6f8a}
.nd-tab.on .ic{color:#f3ae35}
.nd-tab .x{display:flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:5px;color:#8b8b99;opacity:0;transition:opacity .12s,background .12s}
.nd-tab:hover .x,.nd-tab.on .x{opacity:1}
.nd-tab .x:hover{background:#3a3a3a;color:#e0def4}
.nd-btn{display:flex;align-items:center;justify-content:center;width:28px;height:28px;border:none;border-radius:8px;background:transparent;color:#8b8b99;cursor:pointer;transition:background .12s,color .12s}
.nd-btn:hover{background:#262626;color:#e0def4}
.nd-keys{display:flex;align-items:center;gap:3px;margin-right:2px;color:#6b6b78;font:11px system-ui,-apple-system,sans-serif;white-space:nowrap;user-select:none}
.nd-kbd{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 6px;box-sizing:border-box;border-radius:5px;border:1px solid #333;border-bottom-width:2px;background:#222;color:#a9a9b8;font:500 11px/1 system-ui,-apple-system,sans-serif}
.nd-kbd.mono{font:600 13px/1 ui-monospace,Menlo,monospace;padding-top:3px}
`
// ▶ in the agent header: the Dev servers of .claude/launch.json in a popover below it (a green dot while one of them runs)
function DevPopover({ open, setOpen, running, children }) {
  const box = useRefR(null)
  useEffectR(() => {
    if (!open) return
    const off = (e) => { if (box.current && !box.current.contains(e.target) && !(e.target.closest && e.target.closest('.dn-tooltip, [role="tooltip"]'))) setOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc) }
  }, [open])
  return (
    <span ref={box} style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
      <Tooltip title={open ? null : running ? 'Dev servers · running' : 'Dev servers'}>
        <Button type={open ? 'default' : 'icon'} aria-label="Dev servers" aria-expanded={open} onClick={() => setOpen(!open)}
          icon={<span style={{ position: 'relative', display: 'inline-flex' }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><path d="M7 4.8v14.4a1 1 0 0 0 1.53.85l11.2-7.2a1 1 0 0 0 0-1.7L8.53 3.95A1 1 0 0 0 7 4.8z" /></svg>
            {running ? <span style={{ position: 'absolute', right: -3, top: -3, width: 7, height: 7, borderRadius: 99, background: '#16a34a', boxShadow: '0 0 0 2px var(--background)' }} /> : null}
          </span>} />
      </Tooltip>
      {open ? (
        <div role="dialog" aria-label="Dev servers" style={{ position: 'absolute', right: 0, top: 'calc(100% + 8px)', zIndex: 60, width: 400, maxHeight: '70vh', overflowY: 'auto', padding: '12px 14px 14px', background: 'var(--popover, var(--background))', color: 'var(--foreground)', border: '1px solid var(--border)', borderRadius: 14, boxShadow: '0 12px 32px rgba(0,0,0,.10)' }}>
          {children}
        </div>
      ) : null}
    </span>
  )
}
const DockIcon = ({ d, size = 14, sw = 2 }) => <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
const dockSeen = new Set() // cwds whose dock was already shown once: switching back to that agent shows it without sliding again
function ShellDock({ ctx, cwd, dock, setDock, height, setHeight }) {
  const { open, tabs, active, tick } = dock
  const [shown, setShown] = useStateR(open && dockSeen.has(cwd))
  const [dragging, setDragging] = useStateR(false)
  useEffectR(() => {
    if (open) dockSeen.add(cwd)
    let r2 = 0
    const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => setShown(open)) }) // two frames: let the 0 height paint first
    return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2) }
  }, [open])
  const close = (id) => { ctx.ipc.send('sh-close', { id }); setDock((d) => { const left = d.tabs.filter((t) => t.id !== id); return { ...d, tabs: left, open: left.length ? d.open : false, active: d.active === id ? (left.length ? left[left.length - 1].id : null) : d.active } }) }
  const add = () => setDock((d) => { const n = (d.seq || 0) + 1; const id = 'sh-' + Math.random().toString(36).slice(2, 10); return { ...d, open: true, seq: n, tabs: [...d.tabs, { id, title: 'Terminal ' + n }], active: id, tick: (d.tick || 0) + 1 } })
  const startDrag = (e) => {
    e.preventDefault()
    const y0 = e.clientY, h0 = height
    const move = (ev) => setHeight(Math.max(120, Math.min(h0 + (y0 - ev.clientY), (window.innerHeight || 800) - 220)))
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); document.body.style.userSelect = ''; setDragging(false) }
    setDragging(true)
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  }
  return (
    <div style={{ flexShrink: 0, height: shown ? height : 0, overflow: 'hidden', background: TERM_THEME.background, position: 'relative', transition: dragging ? 'none' : 'height .32s cubic-bezier(.22,1,.36,1)' }}>
      <style>{DOCK_CSS}</style>
      {shown ? <div onMouseDown={startDrag} style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 5, cursor: 'row-resize', zIndex: 5 }} /> : null}
      <div style={{ height, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div className="nd-dock-bar">
        {tabs.map((t) => (
          <div key={t.id} className={'nd-tab' + (t.id === active ? ' on' : '')} onClick={() => setDock((d) => ({ ...d, active: t.id, tick: (d.tick || 0) + 1 }))}
            onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); close(t.id) } }}>
            {t.run
              ? <span className="ic" title={t.exited ? 'Stopped' : 'Running'}><span style={{ width: 7, height: 7, borderRadius: 99, margin: '0 3.5px', background: t.exited ? '#6b6f8a' : '#3fb950' }} /></span>
              : <span className="ic"><DockIcon d={<><path d="m5 8 4 4-4 4" /><path d="M12 17h7" /></>} /></span>}
            <span>{t.title}</span>
            <span className="x" title="Kill terminal" onClick={(e) => { e.stopPropagation(); close(t.id) }}><DockIcon size={12} sw={2.4} d={<path d="M6 6l12 12M18 6 6 18" />} /></span>
          </div>
        ))}
        <button type="button" className="nd-btn" onClick={add} title="New terminal"><DockIcon size={15} d={<path d="M12 5v14M5 12h14" />} /></button>
        <div style={{ flex: 1 }} />
        <span className="nd-keys" title="Show / hide the terminal"><span className="nd-kbd">Ctrl</span><span className="nd-kbd mono">`</span></span>
        <button type="button" className="nd-btn" onClick={() => setDock((d) => ({ ...d, open: false }))} title="Hide panel"><DockIcon size={15} d={<path d="m6 9 6 6 6-6" />} /></button>
      </div>
      <div style={{ position: 'relative', flex: 1, minHeight: 0, overflow: 'hidden', paddingTop: 4 }}>
        {tabs.map((t) => <ShellTerm key={t.id} ctx={ctx} id={t.id} cwd={cwd} run={t.run} server={t.server} url={t.url} visible={t.id === active} open={open} focusTick={tick} onExit={() => { if (!t.run) close(t.id) }} />)}
      </div>
      </div>
    </div>
  )
}
const TEAM_COLORS =['#d97757', '#2563eb', '#16a34a', '#9333ea', '#db2777', '#0d9488', '#ca8a04', '#64748b']
const navRow = { display: 'flex', alignItems: 'center', gap: 11, padding: '8px 12px', borderRadius: 10, cursor: 'pointer', fontSize: 14.5, userSelect: 'none' }
// Right sidebar (session details) toggle
const PanelRightIcon = ({ size = 16 }) => <svg {...svgProps(size)}><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M14.5 4.5v15" /></svg>
const ST_COLOR = { M: '#a16207', U: '#15803d', A: '#15803d', R: '#15803d', C: '#15803d', D: '#b91c1c', '!': '#b91c1c', T: '#a16207' }
// ── VS Code–style file & folder icons (colors follow the Material icon theme) ──
const FOLDER_COLORS = {
  src: '#42a5f5', app: '#42a5f5', lib: '#26a69a', components: '#7e57c2', pages: '#ffa726', routes: '#ffa726', hooks: '#ec407a', utils: '#78909c', helpers: '#78909c',
  public: '#ffca28', static: '#ffca28', assets: '#ffca28', images: '#66bb6a', img: '#66bb6a', styles: '#ab47bc', css: '#ab47bc',
  docs: '#29b6f6', doc: '#29b6f6', test: '#ff7043', tests: '#ff7043', __tests__: '#ff7043', spec: '#ff7043', e2e: '#ff7043',
  node_modules: '#8bc34a', vendor: '#8bc34a', dist: '#a1887f', build: '#a1887f', out: '#a1887f', target: '#a1887f', '.next': '#a1887f',
  config: '#ff9800', configs: '#ff9800', scripts: '#ef5350', bin: '#ef5350', api: '#26c6da', server: '#26c6da', backend: '#26c6da', frontend: '#42a5f5',
  '.github': '#90a4ae', '.git': '#f4511e', '.vscode': '#42a5f5', '.claude': '#d97757', '.husky': '#90a4ae', migrations: '#ffa726', db: '#ffa726', database: '#ffa726',
  types: '#3178c6', typings: '#3178c6', i18n: '#66bb6a', locales: '#66bb6a', plugins: '#ab47bc', middleware: '#ffa726', models: '#26a69a', services: '#26c6da', controllers: '#ef5350',
}
function FolderFill({ size = 16, name = '', open = false }) {
  const c = FOLDER_COLORS[name] || FOLDER_COLORS[(name || '').toLowerCase()] || '#6f9fd8'
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0, minWidth: 0, maxWidth: '100%' }}>
      {open ? (
        <>
          <path d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v1H3z" fill={c} opacity=".72" />
          <path d="M2.6 11a1 1 0 0 1 1-.9h17.2a1 1 0 0 1 .98 1.2l-1.7 6.8a2 2 0 0 1-1.94 1.5H5a2 2 0 0 1-2-1.8z" fill={c} />
        </>
      ) : <path d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" fill={c} />}
    </svg>
  )
}
const FILE_BY_NAME = {
  'package.json': ['pkg', '#8bc34a'], 'package-lock.json': ['lock', '#e53935'], 'bun.lock': ['lock', '#f5c2a0'], 'bun.lockb': ['lock', '#f5c2a0'], 'yarn.lock': ['lock', '#2c8ebb'], 'pnpm-lock.yaml': ['lock', '#f9ad00'],
  'tsconfig.json': ['TS', '#3178c6'], 'jsconfig.json': ['JS', '#f0d24a'], 'dockerfile': ['dock', '#2496ed'], 'docker-compose.yml': ['dock', '#2496ed'], 'docker-compose.yaml': ['dock', '#2496ed'],
  '.gitignore': ['git', '#f4511e'], '.gitattributes': ['git', '#f4511e'], '.gitmodules': ['git', '#f4511e'], '.env': ['env', '#fbc02d'], '.env.local': ['env', '#fbc02d'], '.env.example': ['env', '#fbc02d'],
  'readme.md': ['info', '#42a5f5'], 'readme': ['info', '#42a5f5'], 'license': ['key', '#fdd835'], 'license.md': ['key', '#fdd835'], 'claude.md': ['claude', '#d97757'], 'agents.md': ['claude', '#d97757'],
  'makefile': ['gear', '#ef6c00'], '.prettierrc': ['gear', '#56b3b4'], '.eslintrc': ['gear', '#7c4dff'], 'biome.json': ['gear', '#60a5fa'], 'vite.config.ts': ['vite', '#a855f7'], 'vite.config.js': ['vite', '#a855f7'],
}
const FILE_BY_EXT = {
  ts: ['TS', '#3178c6'], mts: ['TS', '#3178c6'], cts: ['TS', '#3178c6'], tsx: ['react', '#00bcd4'], jsx: ['react', '#00bcd4'],
  js: ['JS', '#f0d24a', '#333'], mjs: ['JS', '#f0d24a', '#333'], cjs: ['JS', '#f0d24a', '#333'], json: ['braces', '#f9a825'], jsonc: ['braces', '#f9a825'], json5: ['braces', '#f9a825'],
  md: ['md', '#42a5f5'], mdx: ['md', '#42a5f5'], txt: ['text', '#90a4ae'], log: ['text', '#90a4ae'], csv: ['table', '#66bb6a'], tsv: ['table', '#66bb6a'],
  html: ['<>', '#e44d26'], htm: ['<>', '#e44d26'], vue: ['V', '#41b883'], svelte: ['S', '#ff3e00'], astro: ['A', '#ff5d01'],
  css: ['#', '#7e57c2'], scss: ['S', '#ec407a'], sass: ['S', '#ec407a'], less: ['L', '#1d365d'],
  py: ['PY', '#3776ab', '#ffd43b'], rb: ['RB', '#cc342d'], php: ['php', '#7a86b8'], go: ['GO', '#00add8'], rs: ['RS', '#dea584', '#333'], java: ['JV', '#e76f00'], kt: ['KT', '#a97bff'], swift: ['SW', '#f05138'],
  c: ['C', '#5c6bc0'], h: ['H', '#5c6bc0'], cpp: ['C+', '#00599c'], cs: ['C#', '#68217a'], lua: ['LU', '#2c2d72'], dart: ['DT', '#0175c2'],
  sh: ['$', '#4caf50'], zsh: ['$', '#4caf50'], bash: ['$', '#4caf50'], fish: ['$', '#4caf50'], ps1: ['$', '#2d79c7'],
  yml: ['yaml', '#ef5350'], yaml: ['yaml', '#ef5350'], toml: ['gear', '#9c4221'], ini: ['gear', '#90a4ae'], conf: ['gear', '#90a4ae'], env: ['env', '#fbc02d'],
  sql: ['db', '#f29111'], db: ['db', '#f29111'], sqlite: ['db', '#f29111'], graphql: ['GQ', '#e535ab'], proto: ['PB', '#4285f4'],
  png: ['img', '#26a69a'], jpg: ['img', '#26a69a'], jpeg: ['img', '#26a69a'], gif: ['img', '#26a69a'], webp: ['img', '#26a69a'], ico: ['img', '#26a69a'], bmp: ['img', '#26a69a'], avif: ['img', '#26a69a'], svg: ['svg', '#ffb300'],
  pdf: ['PDF', '#e53935'], zip: ['zip', '#a1887f'], gz: ['zip', '#a1887f'], tar: ['zip', '#a1887f'], tgz: ['zip', '#a1887f'], rar: ['zip', '#a1887f'], '7z': ['zip', '#a1887f'],
  mp4: ['play', '#ec407a'], mov: ['play', '#ec407a'], webm: ['play', '#ec407a'], mp3: ['music', '#ab47bc'], wav: ['music', '#ab47bc'], ogg: ['music', '#ab47bc'],
  woff: ['A', '#90a4ae'], woff2: ['A', '#90a4ae'], ttf: ['A', '#90a4ae'], otf: ['A', '#90a4ae'], lock: ['lock', '#90a4ae'], wasm: ['WA', '#654ff0'], xlsx: ['table', '#1d6f42'], docx: ['W', '#2b579a'], pptx: ['P', '#d24726'],
}
function FileGlyph({ name }) {
  const lower = (name || '').toLowerCase()
  const ext = lower.includes('.') ? lower.split('.').pop() : ''
  const hit = FILE_BY_NAME[lower] || (lower.startsWith('.env') ? ['env', '#fbc02d'] : null) || FILE_BY_EXT[ext]
  const sv = (c, kids, sw = 1.9) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={c} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, minWidth: 0, maxWidth: '100%' }} aria-hidden="true">{kids}</svg>
  const badge = (t, bg, fg = '#fff') => <span style={{ width: 16, height: 16, borderRadius: 4, background: bg, color: fg, fontSize: t.length > 2 ? 6.5 : t.length > 1 ? 7.5 : 9.5, fontWeight: 800, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, lineHeight: 1, letterSpacing: '-.02em', fontFamily: 'Arial, sans-serif' }}>{t}</span>
  if (!hit) return sv('#8a8f98', <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>, 1.7)
  const [k, c, fg] = hit
  switch (k) {
    case 'react': return sv(c, <><circle cx="12" cy="12" r="1.7" fill={c} /><ellipse cx="12" cy="12" rx="9.5" ry="3.8" /><ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(60 12 12)" /><ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(120 12 12)" /></>, 1.5)
    case 'braces': return sv(c, <path d="M9 4.5C7 4.5 6.5 5.5 6.5 7v2c0 1.2-.8 2-2 3 1.2 1 2 1.8 2 3v2c0 1.5.5 2.5 2.5 2.5M15 4.5c2 0 2.5 1 2.5 2.5v2c0 1.2.8 2 2 3-1.2 1-2 1.8-2 3v2c0 1.5-.5 2.5-2.5 2.5" />, 2.1)
    case 'md': return sv(c, <><rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6 15V9l3 3.2L12 9v6M16.5 9v6m0 0-2-2m2 2 2-2" /></>, 1.6)
    case 'text': return sv(c, <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M8.5 12.5h7M8.5 16h5" /></>, 1.6)
    case 'table': return sv(c, <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M3.5 10h17M3.5 15h17M10 4.5v15" /></>, 1.6)
    case 'lock': return sv(c, <><rect x="5" y="10.5" width="14" height="9.5" rx="2" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" /></>, 1.8)
    case 'key': return sv(c, <><circle cx="8" cy="15" r="4" /><path d="m11 12 8.5-8.5M16 7l2.5 2.5" /></>)
    case 'git': return sv(c, <><circle cx="7" cy="6" r="2" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="9" r="2" /><path d="M7 8v8M17 11c0 3.5-8 2.5-10 5" /></>, 1.6)
    case 'env': return sv(c, <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><circle cx="12" cy="14" r="2.2" fill={c} stroke="none" /></>, 1.6)
    case 'gear': return sv(c, <><circle cx="12" cy="12" r="3" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8" /></>, 1.8)
    case 'info': return sv(c, <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></>, 2)
    case 'claude': return sv(c, <path d="M12 3v18M3 12h18M6 6l12 12M18 6 6 18" />, 2.2)
    case 'pkg': return sv(c, <><path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" /><path d="m4 7.5 8 4.5 8-4.5M12 12v9" /></>, 1.6)
    case 'dock': return sv(c, <><rect x="3" y="11" width="3.5" height="3.5" /><rect x="7" y="11" width="3.5" height="3.5" /><rect x="11" y="11" width="3.5" height="3.5" /><rect x="7" y="7.5" width="3.5" height="3.5" /><path d="M2.5 15.5c1 4 5 5 9.5 4.5 4-.5 6.5-3 7.5-6.5 1-.3 2-.2 2.5.5-.7 1-1.7 1.2-2.5 1" /></>, 1.4)
    case 'vite': return sv(c, <path d="m13 3-8 11h6l-1 7 8-11h-6z" fill={c} />, 1)
    case 'db': return sv(c, <><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" /></>, 1.6)
    case 'img': return sv(c, <><rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="9" cy="10" r="1.6" fill={c} stroke="none" /><path d="m4 18 5-5 4 3.5 3-3 4.5 4.5" /></>, 1.6)
    case 'svg': return sv(c, <><path d="M12 3.5 20 8v8l-8 4.5L4 16V8z" /><circle cx="12" cy="12" r="2.4" fill={c} stroke="none" /></>, 1.6)
    case 'zip': return sv(c, <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M11 8v1.5M13 10.5V12M11 13.5V15" /></>, 1.5)
    case 'play': return sv(c, <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="m10.5 9.5 4 2.5-4 2.5z" fill={c} /></>, 1.6)
    case 'music': return sv(c, <><path d="M9 17.5V6l10-2v11.5" /><circle cx="6.5" cy="17.5" r="2.5" /><circle cx="16.5" cy="15.5" r="2.5" /></>, 1.6)
    case 'yaml': return badge('YML', c)
    case '<>': return sv(c, <path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" />, 2)
    default: return badge(k, c, fg || '#fff')
  }
}
function buildTree(files) {
  const root = { dirs: {}, files: [] }
  for (const f of files) {
    const parts = f.rel.replace(/\/$/, '').split('/')
    let n = root
    for (let i = 0; i < parts.length - 1; i++) n = n.dirs[parts[i]] || (n.dirs[parts[i]] = { dirs: {}, files: [] })
    n.files.push({ name: parts[parts.length - 1], status: f.status, rel: f.rel })
  }
  return root
}
// Changed-files tree: same look as the Files tab (chevron + folder, click to expand / collapse), but only changed files
function TreeDir({ name, node, depth, onOpen }) {
  const [open, setOpen] = useStateR(true)
  return (
    <div>
      <div className="ca-row" onClick={() => setOpen(!open)} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '3px 10px 3px ' + (10 + depth * 16) + 'px', fontSize: 13, cursor: 'pointer', borderRadius: 6 }}>
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" style={{ flexShrink: 0, color: 'var(--muted-foreground)', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }}><path d="m9 6 6 6-6 6" /></svg>
        <FolderFill size={16} name={name} open={open} /><span style={{ ...ellipsis, flex: 1, minWidth: 0 }}>{name}</span>
      </div>
      {open ? <TreeNode node={node} depth={depth + 1} onOpen={onOpen} /> : null}
    </div>
  )
}
function TreeNode({ node, depth, onOpen }) {
  const pad = 10 + depth * 16
  return (
    <>
      {Object.keys(node.dirs).sort().map((d) => <TreeDir key={'d:' + d} name={d} node={node.dirs[d]} depth={depth} onOpen={onOpen} />)}
      {node.files.sort((a, b) => a.name.localeCompare(b.name)).map((f) => (
        <div key={'f:' + f.rel} title={f.rel} className="ca-row" onClick={f.status === 'D' ? undefined : () => onOpen(f.rel)} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '3px 10px 3px ' + pad + 'px', fontSize: 13, cursor: f.status === 'D' ? 'default' : 'pointer', borderRadius: 6 }}>
          <span style={{ width: 10, flexShrink: 0 }} />
          <FileGlyph name={f.name} />
          <span style={{ ...ellipsis, flex: 1, minWidth: 0, color: ST_COLOR[f.status] || 'inherit', textDecoration: f.status === 'D' ? 'line-through' : 'none' }}>{f.name}</span>
          <span style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12, fontWeight: 600, color: ST_COLOR[f.status] || 'inherit' }}>{f.status}</span>
        </div>
      ))}
    </>
  )
}
const BranchIcon = ({ size = 14 }) => <svg {...svgProps(size)}><circle cx="6" cy="5.5" r="2" /><circle cx="6" cy="18.5" r="2" /><circle cx="18" cy="8" r="2" /><path d="M6 7.5v9M18 10c0 4-6 3.5-11 7" /></svg>
const GitMark = () => <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect x="4.2" y="4.2" width="15.6" height="15.6" rx="2.6" transform="rotate(45 12 12)" fill="#e5533c" /><g stroke="#fff" strokeWidth="1.7" strokeLinecap="round" fill="none"><path d="M9.5 8.5l5 5M11 10v5" /></g><circle cx="11" cy="15.5" r="1.4" fill="#fff" /><circle cx="14.8" cy="13.8" r="1.4" fill="#fff" /><circle cx="9.4" cy="8.4" r="1.3" fill="#fff" /></svg>
// ── Message box (own implementation, Claude-desktop style): "+" · auto-growing text · send / stop, "/" command menu, toolbar under it ──
const drafts = {} // agent -> unsent text
const Composer = memo(function Composer({ draftKey, commands, busy, placeholder, toolbar, attach, onRemoveAttach, onPickFiles, onSend, onStop, restore }) {
  // onSend(text, now): now = send at once even while Claude is working (it reads it mid-turn) instead of queueing it
  const [text, setText] = useStateR(drafts[draftKey] || '')
  const [caret, setCaret] = useStateR(0)
  const [sel, setSel] = useStateR(0)
  const [menuOff, setMenuOff] = useStateR(false)
  const [focus, setFocus] = useStateR(false)
  const ta = useRefR(null)
  const fileRef = useRefR(null)
  const listRef = useRefR(null)
  useEffectR(() => { setText(drafts[draftKey] || ''); setMenuOff(false); setTimeout(() => ta.current && ta.current.focus(), 50) }, [draftKey])
  // grow with the text; empty = exactly one line (the placeholder must never decide the height). Re-measured when the box is resized,
  // otherwise a measure taken while the window was still narrow (right after a reload) stays stuck.
  // Runs as a layout effect (before paint) so a new or removed line never shows one frame at the old height.
  const fit = () => {
    const el = ta.current; if (!el) return
    const cur = el.style.height
    if (!el.value) { if (cur !== '30px') el.style.height = '30px'; return }
    // Measuring collapses the textarea to one line for a moment. Pin its row's height meanwhile, so the chat above is never
    // resized mid-measure: that resize would clamp the chat's scroll position and nothing would put it back (the jumpy scroll).
    const row = el.parentNode
    if (row) row.style.height = row.offsetHeight + 'px'
    el.style.height = 'auto'
    const h = Math.min(el.scrollHeight, 220) + 'px'
    el.style.height = h
    if (row) row.style.height = ''
  }
  // Uncontrolled on purpose: React would write the value (and defaultValue) back into the textarea after every keystroke, which can cancel the
  // marked text of macOS Telex mid-word. The DOM is written only when the text was set from code (clear, pick, restore, other agent).
  useLayoutEffectR(() => { const el = ta.current; if (el && el.value !== text) el.value = text }, [text])
  useLayoutEffectR(fit, [text])
  useEffectR(() => { const el = ta.current; if (!el || typeof ResizeObserver === 'undefined') return; let w = el.clientWidth; const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; fit() } }); ro.observe(el); return () => ro.disconnect() }, [])
  // "/name" right before the caret (start of text or after whitespace)
  const m = /(^|\s)\/([^\s/]*)$/.exec(text.slice(0, caret))
  const q = m ? m[2].toLowerCase() : null
  const matches = useMemoR(() => (q === null || menuOff ? [] : commands.filter((n) => !q || n.toLowerCase().includes(q)).sort((x, y) => (x.toLowerCase().startsWith(q) ? 0 : 1) - (y.toLowerCase().startsWith(q) ? 0 : 1)).slice(0, 60)), [q, menuOff, commands])
  useEffectR(() => { setSel(0) }, [q])
  useEffectR(() => { const el = listRef.current && listRef.current.children[sel]; if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' }) }, [sel, matches.length])
  const change = (v) => { setText(v); drafts[draftKey] = v; if (menuOff) setMenuOff(false) }
  // a queued message that was cancelled comes back into the box (before what is typed there now, a blank line between)
  useEffectR(() => {
    if (!restore || !restore.n || restore.key !== draftKey) return
    const now = drafts[draftKey] || ''
    const v = now.trim() ? restore.text + '\n\n' + now : restore.text
    change(v)
    setTimeout(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(v.length, v.length); setCaret(v.length) } }, 0)
  }, [restore && restore.n])
  const pick = (name) => {
    // /clear (/new, /reset) runs at once when picked, like Claude Desktop: no Enter needed, and the box is left empty
    if (/^(clear|new|reset)$/i.test(name)) {
      onSend('/' + name, false)
      setText(''); drafts[draftKey] = ''; setMenuOff(false); setCaret(0)
      setTimeout(() => ta.current && ta.current.focus(), 0)
      return
    }
    const at = caret - (m[2].length + 1)
    const next = text.slice(0, at) + '/' + name + ' ' + text.slice(caret)
    change(next)
    const pos = at + name.length + 2
    setTimeout(() => { const el = ta.current; if (el) { el.focus(); el.setSelectionRange(pos, pos); setCaret(pos) } }, 0)
  }
  const submit = (now) => {
    const t = text.trim()
    if (!t) return
    if (onSend(t, now === true) === false) return // not sent: keep what was typed
    setText(''); drafts[draftKey] = ''; setMenuOff(false)
  }
  const onKeyDown = (e) => {
    if ((e.nativeEvent && e.nativeEvent.isComposing) || e.keyCode === 229) return
    if (matches.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => (x + 1) % matches.length); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => (x - 1 + matches.length) % matches.length); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(matches[sel] || matches[0]); return }
      if (e.key === 'Escape') { e.preventDefault(); setMenuOff(true); return }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(e.metaKey || e.ctrlKey) }
  }
  const canSend = !!text.trim()
  const showStop = busy && !text.trim()
  const circle = { width: 30, height: 30, borderRadius: 15, border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, transition: 'background .12s, opacity .12s' }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ position: 'relative' }}>
        {matches.length ? (
          <div ref={listRef} style={{ position: 'absolute', left: 0, right: 0, bottom: 'calc(100% + 6px)', maxHeight: 264, overflowY: 'auto', padding: 4, borderRadius: 14, border: '1px solid var(--border)', background: 'var(--background)', boxShadow: '0 8px 28px rgba(0,0,0,.10)', zIndex: 20 }}>
            {matches.map((n, i) => (
              <div key={n} onMouseDown={(e) => { e.preventDefault(); pick(n) }} onMouseEnter={() => setSel(i)} style={{ padding: '6px 10px', borderRadius: 9, cursor: 'pointer', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13, background: i === sel ? 'var(--muted)' : 'transparent' }}>/{n}</div>
            ))}
          </div>
        ) : null}
        <div style={{ display: 'flex', flexDirection: 'column', borderRadius: 20, border: '1px solid var(--border)', background: 'var(--card)', boxShadow: '0 1px 2px rgba(0,0,0,.04), 0 6px 22px rgba(0,0,0,.06)' }}>
          {attach.length ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: '12px 14px 0' }}>
              {attach.map((a) => (
                <div key={a.id} style={{ position: 'relative', width: 56, height: 56, borderRadius: 10, overflow: 'hidden', border: '1px solid var(--border)' }}>
                  <img src={a.dataUrl} alt={a.name} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                  <span onClick={() => onRemoveAttach(a.id)} title="Remove image" style={{ position: 'absolute', top: 3, right: 3, width: 18, height: 18, borderRadius: 9, background: 'rgba(0,0,0,.6)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, cursor: 'pointer' }}>✕</span>
                </div>
              ))}
            </div>
          ) : null}
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, padding: '8px 10px' }}>
            <Dropdown trigger={['click']} placement="topLeft" menu={{
              items: [
                { key: 'photos', label: <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}><svg {...svgProps(16)}><path d="m21.4 11.1-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8" /></svg>Add photos</span> },
                // more actions go here: add an item + a case in onClick below
              ],
              onClick: ({ key }) => { if (key === 'photos' && fileRef.current) fileRef.current.click() },
            }}>
              <button type="button" title="Add" style={{ ...circle, background: 'transparent', color: 'var(--muted-foreground)', cursor: 'pointer' }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
              </button>
            </Dropdown>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple style={{ display: 'none' }} onChange={(e) => { if (e.target.files && e.target.files.length) onPickFiles(e.target.files); e.target.value = '' }} />
            <textarea ref={ta} rows={1} placeholder={placeholder}
              spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off"
              onChange={(e) => { change(e.target.value); setCaret(e.target.selectionStart) }}
              onSelect={(e) => { const c = e.target.selectionStart; if (c !== caret) setCaret(c) }}
              onKeyDown={onKeyDown} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
              style={{ flex: 1, minWidth: 0, resize: 'none', border: 'none', outline: 'none', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 15, lineHeight: '22px', padding: '4px 0', maxHeight: 220 }} />
            {showStop ? (
              <button type="button" title="Stop" onClick={onStop} style={{ ...circle, background: 'var(--foreground)', color: 'var(--background)', cursor: 'pointer' }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="4" width="16" height="16" rx="3" /></svg>
              </button>
            ) : (
              busy ? (
                // Claude is working: Enter queues the message (plain "↵"), the round arrow sends it now and Claude reads it mid-turn
                <>
                  <button type="button" title="Add to queue (Enter): sent when this turn ends" disabled={!canSend} onClick={() => submit(false)} style={{ ...circle, background: 'transparent', color: canSend ? 'var(--foreground)' : 'var(--muted-foreground)', opacity: canSend ? 1 : 0.5, cursor: canSend ? 'pointer' : 'default' }}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6v6a2 2 0 0 1-2 2H5M9 10l-4 4 4 4" /></svg>
                  </button>
                  <button type="button" title="Send now (⌘Enter): Claude reads it as soon as its current step ends (a running command is not stopped: use Stop for that)" disabled={!canSend} onClick={() => submit(true)} style={{ ...circle, background: canSend ? 'var(--foreground)' : 'var(--muted)', color: canSend ? 'var(--background)' : 'var(--muted-foreground)', cursor: canSend ? 'pointer' : 'default' }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>
                  </button>
                </>
              ) : (
                <button type="button" title="Send (Enter)" disabled={!canSend} onClick={() => submit(false)} style={{ ...circle, background: canSend ? 'var(--foreground)' : 'var(--muted)', color: canSend ? 'var(--background)' : 'var(--muted-foreground)', cursor: canSend ? 'pointer' : 'default' }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" /></svg>
                </button>
              )
            )}
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '0 6px' }}>{toolbar}</div>
    </div>
  )
})
const BOT_COLORS = ['#d9744f', '#e3a72f', '#e05aa0', '#4f8fd9', '#4fae7a', '#8a6fd1', '#3fb3b0']
const botHash = (name) => { let h = 0; for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h }
const botColor = (name) => BOT_COLORS[botHash(name) % BOT_COLORS.length]
function PixelBot({ name, size = 30, ground = true }) {
  const h = botHash(name)
  const c = BOT_COLORS[h % BOT_COLORS.length]
  const antenna = (h >> 3) % 2 === 0
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" style={{ flexShrink: 0, minWidth: 0, maxWidth: '100%' }} aria-hidden="true">
      {antenna ? <rect x="7" y="1" width="2" height="2" fill={c} /> : null}
      <rect x="3" y="3" width="10" height="6" fill={c} />
      <rect x="1" y="5" width="2" height="2" fill={c} /><rect x="13" y="5" width="2" height="2" fill={c} />
      <rect x="5" y="5" width="1" height="2" fill="#1d1d1d" /><rect x="10" y="5" width="1" height="2" fill="#1d1d1d" />
      <rect x="4" y="9" width="1" height="3" fill={c} /><rect x="6" y="9" width="1" height="3" fill={c} /><rect x="9" y="9" width="1" height="3" fill={c} /><rect x="11" y="9" width="1" height="3" fill={c} />
      {ground ? <rect x="4" y="14" width="8" height="1" fill="#000" opacity=".12" /> : null}
    </svg>
  )
}
// Tree of absolute paths; single-child folder chains are merged ("a/b/c"), the shared root is shown with ~
function buildPathTree(items) {
  const root = { name: '', dirs: {}, files: [] }
  for (const it of items) {
    const parts = it.path.split('/').filter(Boolean)
    let n = root
    for (let i = 0; i < parts.length - 1; i++) n = n.dirs[parts[i]] || (n.dirs[parts[i]] = { name: parts[i], dirs: {}, files: [] })
    n.files.push({ ...it, name: parts[parts.length - 1] })
  }
  const compact = (n) => {
    for (const k of Object.keys(n.dirs)) {
      let c = n.dirs[k]
      while (Object.keys(c.dirs).length === 1 && c.files.length === 0) {
        const only = Object.values(c.dirs)[0]
        c = { ...only, name: c.name + '/' + only.name }
      }
      delete n.dirs[k]
      n.dirs[c.name] = c
      compact(c)
    }
    return n
  }
  return compact(root)
}
function MemTree({ node, depth, onOpen }) {
  const pad = 12 + depth * 16
  const home = (name) => name.replace(/^Users\/[^/]+/, '~')
  return (
    <>
      {Object.values(node.dirs).sort((a, b) => a.name.localeCompare(b.name)).map((d) => (
        <div key={'d:' + d.name}>
          <div title={'/' + d.name} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '3px 12px 3px ' + pad + 'px', fontSize: 13, color: 'var(--muted-foreground)' }}>
            <FolderFill size={15} /><span style={{ ...ellipsis, minWidth: 0 }}>{depth === 0 ? home(d.name) : d.name}</span>
          </div>
          <MemTree node={d} depth={depth + 1} onOpen={onOpen} />
        </div>
      ))}
      {node.files.sort((a, b) => a.name.localeCompare(b.name)).map((f) => (
        <div key={'f:' + f.path} className="ca-row" onClick={() => onOpen(f.path)} title={f.path} style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '4px 12px 4px ' + pad + 'px', fontSize: 13, cursor: 'pointer' }}>
          <FileGlyph name={f.name} />
          <span style={{ ...ellipsis, flex: 1, minWidth: 0 }}>{f.name}</span>
          <span style={{ fontSize: 11, color: 'var(--muted-foreground)', flexShrink: 0 }}>{f.scope} · {f.size >= 1024 ? Math.round(f.size / 1024) + ' KB' : f.size + ' B'}</span>
        </div>
      ))}
    </>
  )
}
// ── Remote MCP as a React Flow graph ──
const MCP_COLORS = { connected: '#15803d', 'needs-auth': '#a16207', failed: '#b91c1c', pending: '#6b7280' }
const mcpKey = (name) => name.replace(/[^a-zA-Z0-9_-]/g, '_')
function ClaudeNode({ data }) {
  return (
    <div style={{ padding: '8px 14px', borderRadius: 12, background: 'var(--foreground)', color: 'var(--background)', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8, boxShadow: '0 2px 8px rgba(0,0,0,.12)' }}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" /></svg>
      {data.label}
      <Handle type="source" position={Position.Bottom} style={{ opacity: 0 }} />
    </div>
  )
}
function McpNode({ data }) {
  const c = MCP_COLORS[data.status] || '#6b7280'
  return (
    <div style={{ width: 150, padding: '8px 10px', borderRadius: 12, background: 'var(--card, #fff)', border: '1px solid ' + c, fontSize: 12, boxShadow: '0 1px 3px rgba(0,0,0,.06)' }}>
      <Handle type="target" position={Position.Top} style={{ opacity: 0 }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: c, flexShrink: 0 }} />
        <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={data.label}>{data.label}</span>
      </div>
      <div style={{ marginTop: 3, color: c }}>{data.status}{data.tools ? ' · ' + data.tools + ' tools' : ''}</div>
      {data.source ? <div style={{ marginTop: 1, color: 'var(--muted-foreground)', fontSize: 11 }}>{data.source}</div> : null}
    </div>
  )
}
const FLOW_TYPES = { claude: ClaudeNode, mcp: McpNode }
function McpFlow({ center, servers, tools }) {
  const toolName = (t) => (typeof t === 'string' ? t : (t && t.name) || '')
  const names = (tools || []).map(toolName)
  const W = 170
  const nodes = [{ id: 'c', type: 'claude', position: { x: ((servers.length - 1) * W) / 2 - 20, y: 0 }, data: { label: center || 'Claude' }, draggable: false }]
  const edges = []
  servers.forEach((m, i) => {
    const key = mcpKey(m.name)
    const count = names.filter((n) => n.startsWith('mcp__' + key + '__')).length
    nodes.push({ id: 'm' + i, type: 'mcp', position: { x: i * W - 25, y: 120 }, data: { label: m.name, status: m.status, source: m.source, tools: count }, draggable: false })
    edges.push({ id: 'e' + i, source: 'c', target: 'm' + i, type: 'smoothstep', style: { stroke: MCP_COLORS[m.status] || '#94a3b8' } })
  })
  return (
    <div style={{ height: 300, border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={FLOW_TYPES} fitView fitViewOptions={{ padding: 0.2 }} nodesConnectable={false} nodesDraggable={false} proOptions={{ hideAttribution: true }}>
        <Background gap={18} size={1} />
      </ReactFlow>
    </div>
  )
}

// ── Anatomy flow, n8n style: trigger → hooks → Claude (agent) → reply; agent has sub-nodes ──
// Where each hook event sits in the flow (only configured hooks are drawn)
const HOOK_GROUP = {
  Setup: 'session', SessionStart: 'session', ConfigChange: 'session',
  UserPromptSubmit: 'prompt', UserPromptExpansion: 'prompt',
  Stop: 'stop', StopFailure: 'stop', MessageDisplay: 'stop', SessionEnd: 'end',
  InstructionsLoaded: 'memory',
  PreCompact: 'model', PostCompact: 'model', PreModelSwitch: 'model', PostModelSwitch: 'model',
  PreToolUse: 'tools', PostToolUse: 'tools', PostToolUseFailure: 'tools', PostToolBatch: 'tools', PermissionRequest: 'tools', PermissionDenied: 'tools',
  Elicitation: 'tools', ElicitationResult: 'tools',
  SubagentStart: 'agents', SubagentStop: 'agents', TeammateIdle: 'agents', TaskCreated: 'agents', TaskCompleted: 'agents',
  Notification: 'other', CwdChanged: 'other', DirectoryAdded: 'other', FileChanged: 'other', WorktreeCreate: 'other', WorktreeRemove: 'other',
}
const HOOK_ORDER = Object.keys(HOOK_GROUP)
const PHASE_LABEL = { session: 'Starting session', claude: 'Claude is working', compact: 'Compacting the conversation', tools: 'Running tool', skills: 'Using skill', agents: 'Delegating to subagent', mcp: 'Calling MCP', stop: 'Turn finished', reply: 'Replied' }
// a hook is the project's own script (.claude/settings.json): a slow Stop hook (a type check…) keeps the turn going, and a message sent then waits for it
const phaseText = (ph) => !ph ? '' : (ph.phase.startsWith('hook:') ? 'Running the ' + ph.phase.slice(5) + ' hook' + (ph.phase === 'hook:Stop' ? ' (a script of this project; Stop skips it)' : '') : PHASE_LABEL[ph.phase] || ph.phase) + (ph.detail && ph.detail !== ph.phase.slice(5) ? ' · ' + ph.detail : '')

// Line icons, 24×24, stroke = currentColor
const FI_PATHS = {
  play: <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none" />,
  message: <><path d="M4.5 6.5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H10l-4 3.5v-3.5h0.5a2 2 0 0 1-2-2z" /><path d="M8.5 9.5h7M8.5 12.5h4.5" /></>,
  hook: <><path d="M12 3.5v9.5a4 4 0 1 1-8 0v-1.5" /><path d="M4 11.5 2.5 13M4 11.5l1.5 1.5" /><circle cx="12" cy="3.5" r="1.3" /></>,
  claude: <path d="M12 3.5v17M3.5 12h17M6 6l12 12M18 6 6 18" strokeWidth="2.4" />,
  check: <><circle cx="12" cy="12" r="8.5" /><path d="m8.3 12.2 2.6 2.6 5-5.3" /></>,
  model: <><rect x="6.5" y="6.5" width="11" height="11" rx="2.5" /><path d="M9.5 3.5v3M14.5 3.5v3M9.5 17.5v3M14.5 17.5v3M3.5 9.5h3M3.5 14.5h3M17.5 9.5h3M17.5 14.5h3" /><path d="M10 10h4v4h-4z" /></>,
  memory: <><path d="M6 4.5h10.5a2 2 0 0 1 2 2v13H8a2 2 0 0 1-2-2z" /><path d="M6 17.5a2 2 0 0 1 2-2h10.5M9.5 8.5h5.5M9.5 11.5h4" /></>,
  tools: <path d="M14.5 6a4 4 0 0 0 5 5l-8.5 8.5a2.1 2.1 0 0 1-3-3L16.5 8a4 4 0 0 0-2-2z" />,
  skills: <><path d="M12 4l1.8 4.7 4.7 1.8-4.7 1.8L12 17l-1.8-4.7L5.5 10.5l4.7-1.8z" /><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" /></>,
  bot: <><rect x="5" y="8" width="14" height="10.5" rx="3" /><path d="M12 8V5M12 5a1 1 0 1 0 0-.1" /><circle cx="9.5" cy="13" r="1" fill="currentColor" /><circle cx="14.5" cy="13" r="1" fill="currentColor" /><path d="M3 12.5v2M21 12.5v2" /></>,
  plug: <><path d="M9 3.5v4M15 3.5v4" /><path d="M6.5 7.5h11v3.5a5.5 5.5 0 0 1-11 0z" /><path d="M12 16.5v4" /></>,
}
// Skills grouped by where they come from (the anatomy's source: project / user / built-in / a plugin's name)
const SKILL_GROUPS = [['project', 'project'], ['user', 'user'], ['plugin', 'plugin'], ['built-in', 'built-in']]
// a "plugin:skill" name is a plugin's skill even when its plugin is not listed (e.g. one Claude Desktop provides)
const skillGroup = (src, name) => (src === 'project' || src === 'user' ? src : String(name || '').includes(':') ? 'plugin' : src === 'built-in' || !src ? 'built-in' : 'plugin')
// The tool tree has one root, "Tools", holding every tool in the order Claude Code lists them (no made-up categories)
function groupTools(names) { return [['Tools', names]] }
const Switch = ({ on, onChange, title }) => (
  <span role="switch" aria-checked={on} title={title} onClick={(e) => { e.stopPropagation(); onChange(!on) }}
    style={{ width: 28, height: 16, borderRadius: 8, flexShrink: 0, cursor: 'pointer', position: 'relative', background: on ? '#16a34a' : '#d0d5dd', transition: 'background .15s' }}>
    <span style={{ position: 'absolute', top: 2, left: on ? 14 : 2, width: 12, height: 12, borderRadius: 6, background: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,.2)', transition: 'left .15s' }} />
  </span>
)
// Model Context Protocol logo (three interlocking strokes), drawn in currentColor
const McpLogo = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="1 0 180 180" fill="none" stroke="currentColor" strokeWidth="14" strokeLinecap="round" aria-hidden="true">
    <path d="M18 84.85L85.88 16.97c9.37-9.37 24.57-9.37 33.94 0v0c9.37 9.37 9.37 24.57 0 33.94l-51.26 51.27" />
    <path d="M69.27 101.47l50.56-50.56c9.37-9.37 24.57-9.37 33.94 0l.35.35c9.37 9.37 9.37 24.57 0 33.94l-61.39 61.4c-3.13 3.12-3.13 8.19 0 11.31l12.6 12.61" />
    <path d="M102.85 33.94L52.65 84.15c-9.37 9.37-9.37 24.56 0 33.94v0c9.37 9.37 24.57 9.37 33.94 0l50.2-50.21" />
  </svg>
)
function FIcon({ name, size = 20, stroke = 1.8 }) {
  if (name === 'mcp') return <McpLogo size={Math.round(size * 0.95)} />
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{FI_PATHS[name]}</svg>
}
const tint = (hex, a) => { const n = parseInt(hex.slice(1), 16); return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')' }
// Small spinner badge in the corner of the active node
function BusyBadge({ color }) {
  return (
    <span style={{ position: 'absolute', top: -9, left: -9, width: 20, height: 20, borderRadius: 10, background: 'var(--card, #fff)', boxShadow: '0 1px 4px rgba(0,0,0,.18)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2 }}>
      <svg className="ca-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke={tint(color, 0.2)} strokeWidth="3" /><path d="M21 12a9 9 0 0 0-9-9" stroke={color} strokeWidth="3" strokeLinecap="round" /></svg>
    </span>
  )
}
const POS = { left: Position.Left, right: Position.Right, top: Position.Top, bottom: Position.Bottom }
const HDOT = { width: 9, height: 9, background: 'var(--card, #fff)', border: '1.5px solid #b6bcc6' }
const cardStyle = (accent, { active, dim, radius }) => ({
  position: 'relative', background: 'var(--card, #fff)', borderRadius: radius,
  border: active ? '1.5px solid ' + accent : dim ? '1.5px dashed #d1d5db' : '1px solid #e3e5e8',
  boxShadow: active ? '0 0 0 4px ' + tint(accent, 0.16) + ', 0 6px 16px ' + tint(accent, 0.18) : dim ? 'none' : '0 1px 2px rgba(16,24,40,.05), 0 2px 8px rgba(16,24,40,.06)',
  animation: active ? 'ca-pulse 1.6s ease-in-out infinite' : 'none', ['--pc']: tint(accent, 0.22),
})
const flatCard = (accent, { active, dim, selected, radius }) => ({
  position: 'relative', borderRadius: radius, display: 'flex', alignItems: 'center', justifyContent: 'center',
  background: dim ? '#f3f4f6' : tint(accent, 0.13), color: dim ? '#9ca3af' : accent,
  border: dim ? '1.5px dashed #d1d5db' : '3px solid #fff',
  boxShadow: active ? '0 0 0 2px ' + accent + ', 0 4px 12px ' + tint(accent, 0.25) : selected ? '0 0 0 2px ' + accent : '0 1px 3px rgba(16,24,40,.10), 0 0 0 1px rgba(16,24,40,.04)',
  animation: active ? 'ca-pulse 1.6s ease-in-out infinite' : 'none', ['--pc']: tint(accent, 0.22),
})
const IconBox = ({ icon, accent, size = 40, dim }) => (
  <div style={{ width: size, height: size, borderRadius: size * 0.3, display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: dim ? '#f3f4f6' : tint(accent, 0.12), color: dim ? '#9ca3af' : accent }}>
    <FIcon name={icon} size={Math.round(size * 0.55)} />
  </div>
)
const Label = ({ title, sub, active, accent, oneLine }) => (
  <div style={{ textAlign: 'center', lineHeight: 1.3, maxWidth: oneLine ? 190 : 130 }} title={oneLine ? title : undefined}>
    <div style={{ fontSize: 12, fontWeight: 600, color: active ? accent : 'var(--foreground)', ...(oneLine ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : null) }}>{title}</div>
    {sub ? <div style={{ fontSize: 11, color: 'var(--muted-foreground)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</div> : null}
  </div>
)
function TileNode({ data }) {
  const hook = data.kind === 'hook'
  const accent = hook ? '#e07a1f' : (data.color || '#64748b')
  const dim = data.dim && !data.active
  const S = hook ? 48 : 56
  return (
    <div style={{ width: 130, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, opacity: dim ? 0.55 : 1, cursor: data.pick || data.list ? 'pointer' : 'default' }}>
      <div data-face style={{ ...flatCard(accent, { active: data.active, dim, selected: data.selected, radius: data.trigger ? (S / 2) + 'px 14px 14px ' + (S / 2) + 'px' : 14 }), width: S, height: S, boxSizing: 'border-box' }}>
        {data.active ? <BusyBadge color={accent} /> : null}
        {data.trigger ? null : <Handle type="target" position={POS[data.inPos || 'left']} id="in" style={HDOT} />}
        <FIcon name={data.icon} size={hook ? 22 : 26} />
        {data.last ? null : <Handle type="source" position={POS[data.outPos || 'right']} id="out" style={HDOT} />}
        {data.hasKids ? <Handle type="source" position={Position.Bottom} id="down" style={{ ...HDOT, width: 8, height: 8 }} /> : null}
        {data.count != null && !dim ? <span style={{ position: 'absolute', top: -7, right: -7, minWidth: 18, height: 18, padding: '0 5px', borderRadius: 9, background: accent, color: '#fff', fontSize: 10, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 0 0 2px var(--card, #fff)' }}>{data.count}</span> : null}
      </div>
      <Label title={data.title} sub={data.sub} active={data.active} accent={accent} />
    </div>
  )
}
function AgentNode({ data }) {
  const accent = '#d97757'
  return (
    <div style={{ ...cardStyle(accent, { active: data.active, radius: 18 }), width: 310, height: 84, display: 'flex', alignItems: 'center', gap: 12, padding: '0 16px' }}>
      {data.active ? <BusyBadge color={accent} /> : null}
      <Handle type="target" position={Position.Left} id="in" style={HDOT} />
      <div style={{ width: 48, height: 48, borderRadius: 14, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', background: 'linear-gradient(135deg, #e8906b, #c8613f)', boxShadow: '0 4px 10px rgba(201,97,63,.35)' }}>
        <FIcon name="claude" size={24} />
      </div>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontWeight: 700, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{data.title}</div>
        <div style={{ fontSize: 11, marginTop: 2, color: data.active ? accent : 'var(--muted-foreground)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{data.sub || 'AI Agent · reads, thinks, picks what to use'}</div>
      </div>
      {/* right: tools / MCP / skills / subagents (mind map) · top: memory · bottom: the reply */}
      <Handle type="source" position={Position.Right} id="out" style={HDOT} />
      <Handle type="source" position={Position.Top} id="up" style={HDOT} />
      <Handle type="source" position={Position.Bottom} id="down" style={HDOT} />
    </div>
  )
}
function SubNode({ data }) {
  const accent = data.color || '#64748b'
  const dim = data.dim && !data.active
  return (
    <div style={{ width: data.big ? 120 : 100, display: 'flex', flexDirection: data.labelTop ? 'column-reverse' : 'column', alignItems: 'center', gap: 7, opacity: dim && !data.selected ? 0.55 : 1, cursor: data.pick || data.list ? 'pointer' : 'default' }}>
      <div data-face style={{ ...flatCard(accent, { active: data.active, dim, selected: data.selected, radius: data.big ? 36 : 24 }), width: data.big ? 72 : 48, height: data.big ? 72 : 48, boxSizing: 'border-box' }}>
        {data.active ? <BusyBadge color={accent} /> : null}
        <Handle type="target" position={POS[data.inPos || 'left']} id="in" style={{ ...HDOT, width: 8, height: 8 }} />
        {data.avatar ? <div style={{ opacity: dim ? 0.5 : 1, display: 'flex' }}><PixelBot name={data.avatar} size={30} ground={false} /></div> : <FIcon name={data.icon} size={data.big ? 32 : 22} />}
        <Handle type="source" position={POS[data.outPos || 'right']} id="out" style={{ ...HDOT, width: 8, height: 8, opacity: data.hasKids ? 1 : 0 }} />
      </div>
      <Label title={data.title} sub={data.sub} active={data.active} accent={accent} oneLine />
    </div>
  )
}
// one item of an expanded branch (a tool): a small pill, so 25+ of them stay readable in one column
function LeafNode({ data }) {
  const accent = data.color || '#64748b'
  return (
    <div style={{ height: 26, display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px', borderRadius: 13, background: data.active || data.selected ? tint(accent, 0.14) : data.plain ? 'transparent' : 'var(--card, #fff)', cursor: data.list ? 'pointer' : 'default',
      border: data.plain && !(data.active || data.selected) ? '1px solid transparent' : '1px solid ' + (data.active || data.selected ? accent : '#e3e5e8'), boxShadow: data.plain ? 'none' : '0 1px 2px rgba(16,24,40,.05)', fontSize: 12, fontWeight: 450, fontFamily: data.plain ? 'ui-monospace, Menlo, monospace' : undefined, whiteSpace: 'nowrap', color: data.active || data.selected ? accent : 'var(--foreground)' }}>
      <Handle type="target" position={Position.Left} id="in" style={{ opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, border: 'none' }} />
      {data.plain ? null : <span style={{ width: 6, height: 6, borderRadius: 3, background: accent, opacity: 0.7 }} />}{data.title}
    </div>
  )
}
// a subagent: small round avatar with its name on the right, like a person in a list
function PersonNode({ data }) {
  const accent = data.color || '#0d9488'
  const bc = data.icon ? accent : botColor(data.avatar || data.title)
  const on = data.active || data.selected
  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 8, height: 40, cursor: data.list || data.toggle ? 'pointer' : 'default' }}>
      {/* flat avatar: the bot's own color, lightly tinted, no grey shadow */}
      <div data-face style={{ position: 'relative', width: 36, height: 36, flexShrink: 0, borderRadius: 18, background: tint(bc, 0.14), display: 'flex', alignItems: 'center', justifyContent: 'center',
        boxShadow: on ? '0 0 0 2px var(--background), 0 0 0 4px ' + bc : 'none' }}>
        {data.active ? <BusyBadge color={accent} /> : null}
        <Handle type="target" position={Position.Left} id="in" style={{ opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, border: 'none' }} />
        {data.icon ? <span style={{ color: bc, display: 'flex' }}><FIcon name={data.icon} size={18} /></span> : <PixelBot name={data.avatar || data.title} size={22} ground={false} />}
      </div>
      <span style={{ fontSize: 12.5, fontWeight: 450, whiteSpace: 'nowrap', color: data.active ? accent : 'var(--foreground)' }}>{data.title}</span>
      {data.hasKids ? <Handle type="source" position={Position.Right} id="out" style={{ opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, border: 'none', right: -6 }} /> : null}
    </div>
  )
}
const STEP_TYPES = { tile: TileNode, agent: AgentNode, sub: SubNode, leaf: LeafNode, person: PersonNode }
const AnatomyFlow = memo(function AnatomyFlow({ anat, name, sub, big, onPick, onSelect, selected, phase, off }) {
  const offSet = new Set(off || [])
  const [open, setOpen] = useStateR({}) // group rows (built-in agents, skill groups) expanded in the tree, by node id
  const rfRef = useRefR(null)
  const pinRef = useRefR(null) // { id, x, y }: the row just clicked, kept at the same place on screen after the tree re-lays out
  const openBuiltin = !!open['a-builtin']

  // configured hooks grouped by event
  const hooksBy = {}
  for (const h of anat.hooks || []) (hooksBy[h.event] = hooksBy[h.event] || []).push(h)
  const events = HOOK_ORDER.filter((e) => hooksBy[e]).concat(Object.keys(hooksBy).filter((e) => !HOOK_GROUP[e]))
  const inGroup = (g) => events.filter((e) => (HOOK_GROUP[e] || 'other') === g)
  const hookNode = (ev, x, y) => ({ id: 'h-' + ev, type: 'tile', position: { x, y }, data: { kind: 'hook', icon: 'hook', title: ev, sub: hooksBy[ev].length + ' commands', count: hooksBy[ev].length,
    list: { key: 'h-' + ev, title: 'Hook · ' + ev, items: hooksBy[ev].map((h, i) => ({ name: (h.matcher ? 'matcher: ' + h.matcher : 'any case') + ' #' + (i + 1), desc: (h.type && h.type !== 'command' ? h.type + ': ' : '$ ') + h.command, tag: h.source + (h.script ? ' · ' + h.script.split('/').pop() : ''), file: h.script || h.file, mono: true })) } } })

  const tools = (anat.tools || []).filter((t) => !t.startsWith('mcp__'))
  const mcps = anat.mcp || []
  const nodes = [], edges = []
  const live = new Set()
  const grey = '#c3c8d0', blue = '#2563eb'
  const link = (a, b, o = {}) => edges.push({ id: a + '>' + b, source: a, target: b, sourceHandle: o.sh || 'out', targetHandle: 'in', type: 'default', label: o.label,
    labelStyle: { fontSize: 10, fill: o.color || '#6b7280', fontWeight: 600 }, labelBgStyle: { fill: 'var(--background)' }, labelBgPadding: [4, 2], labelBgBorderRadius: 4,
    _color: o.color, _dash: o.dash })

  const hookAt = (ev, x, y, o) => { const n = hookNode(ev, x, y); n.data = { ...n.data, ...(o || {}) }; nodes.push(n) }
  // ── row: start → session hooks → prompt → prompt hooks → Claude
  const chain = [{ id: 'start', node: { type: 'tile', data: { trigger: true, icon: 'play', title: 'Open session', sub: 'Claude Code starts', color: blue } } }]
  inGroup('session').forEach((e) => chain.push({ id: 'h-' + e, hook: e }))
  chain.push({ id: 'prompt', node: { type: 'tile', data: { icon: 'message', title: 'You send a message', sub: 'text or /command', color: blue } } })
  inGroup('prompt').forEach((e) => chain.push({ id: 'h-' + e, hook: e }))
  let x = 0
  chain.forEach((c, i) => {
    if (c.hook) hookAt(c.hook, x, 38 - 24)
    else nodes.push({ id: c.id, type: c.node.type, position: { x, y: 38 - 28 }, data: c.node.data })
    if (i > 0) link(chain[i - 1].id, c.id)
    x += 130 + 40
  })
  const claudeX = x, CW = 310, CH = 84, cx = claudeX + CW / 2, cy = -4 + CH / 2
  nodes.push({ id: 'claude', type: 'agent', position: { x: claudeX, y: -4 }, data: { title: name || 'Claude', sub } })
  link(chain[chain.length - 1].id, 'claude')

  // ── below Claude: stop hooks → Reply to you → end hooks (top to bottom)
  const down = [...inGroup('stop').map((e) => ({ id: 'h-' + e, hook: e })), { id: 'reply', node: { type: 'tile', data: { icon: 'check', title: 'Reply to you', sub: 'shown in the chat', color: '#16a34a' } } }, ...inGroup('end').map((e) => ({ id: 'h-' + e, hook: e }))]
  let dy = -4 + CH + 70
  down.forEach((c, i) => {
    const o = { inPos: 'top', outPos: 'bottom', last: i === down.length - 1 }
    if (c.hook) hookAt(c.hook, cx - 65, dy, o)
    else nodes.push({ id: c.id, type: 'tile', position: { x: cx - 65, y: dy }, data: { ...c.node.data, ...o } })
    link(i ? down[i - 1].id : 'claude', c.id, i ? {} : { sh: 'down' })
    dy += (c.hook ? 100 : 120) + 40
  })

  // ── above Claude: memory (its hooks, e.g. PreCompact, above it)
  const mem = anat.memory || []
  const memHooks = inGroup('memory')
  const MEMY = -4 - 70 - 100
  nodes.push({ id: 's-memory', type: 'sub', position: { x: cx - 60, y: MEMY - 30 }, data: { big: true, icon: 'memory', title: 'Memory', sub: mem.length + ' file', dim: !mem.length, color: '#9333ea', inPos: 'bottom', outPos: 'top', labelTop: true, hasKids: memHooks.length > 0,
    list: { key: 's-memory', title: 'Memory', items: mem.map((m) => ({ name: m.path.split('/').slice(-2).join('/'), desc: m.path.replace(/^\/Users\/[^/]+/, '~'), tag: m.scope + ' · ' + (m.size >= 1024 ? Math.round(m.size / 1024) + ' KB' : m.size + ' B'), file: m.path })) } } })
  link('claude', 's-memory', { sh: 'up', color: '#9333ea', dash: true })
  memHooks.forEach((e, i) => {
    hookAt(e, cx - (memHooks.length * 136 - 6) / 2 + i * 136, MEMY - 170, { inPos: 'bottom', last: true })
    link('s-memory', 'h-' + e, { color: '#e07a1f', dash: true })
  })

  // ── right of Claude, mind map: Tools / MCP / Skills / Subagents, each branching out to its own items
  const subOf = (id, data) => ({ id, node: { type: 'sub', data } })
  const agentNode = (a) => ({ id: 'a-' + a.name, person: true, node: { type: 'person', data: { avatar: a.name, title: a.name, color: '#0d9488', list: { key: 'a-' + a.name, title: 'Subagent · ' + a.name, items: [{ name: a.name, desc: (a.desc || '') + (a.tools ? '  ·  tools: ' + a.tools : ''), tag: a.source, file: a.file }] } } } })
  const builtinAgents = (anat.agents || []).filter((a) => a.source === 'built-in')
  const slots = [
    { k: 'tools', icon: 'tools', title: 'Tools', sub: tools.length + ' built-in' + (tools.filter((t) => offSet.has(t)).length ? ' · ' + tools.filter((t) => offSet.has(t)).length + ' off' : ''), color: blue, list: { key: 's-tools', title: 'Built-in tools', kind: 'tools', prefix: '', items: tools },
      kids: [] },
    { k: 'mcp', icon: 'mcp', title: 'MCP', sub: mcps.length + ' server', dim: !mcps.length, color: '#0891b2',
      kids: mcps.map((m) => {
        const pre = 'mcp__' + mcpKey(m.name) + '__'
        const items = (anat.tools || []).filter((t) => t.startsWith(pre)).map((t) => t.slice(pre.length))
        return subOf('m-' + m.name, { icon: 'mcp', title: m.name, sub: m.status + (items.length ? ' · ' + items.length + ' tool' : ''), color: MCP_COLORS[m.status] || '#64748b', dim: m.status !== 'connected', list: { key: 'm-' + m.name, title: m.name, status: m.status, source: m.source, kind: 'tools', prefix: pre, items } })
      }) },
    { k: 'skills', icon: 'skills', title: 'Skills', sub: (anat.skills || []).length + ' skill', dim: !(anat.skills || []).length, color: '#db2777',
      kids: SKILL_GROUPS.map(([g, label]) => {
        const list = (anat.skills || []).filter((k) => skillGroup(k.source, k.name) === g)
        if (!list.length) return null
        const id = 'sg-' + g
        // a group row opens a popover with its skills (it does not expand in the tree)
        return { id, person: true, node: { type: 'person', data: { icon: 'skills', title: list.length + ' ' + label + (list.length === 1 ? ' skill' : ' skills'), color: '#db2777',
          list: { key: id, compact: true, title: list.length + ' ' + label + (list.length === 1 ? ' skill' : ' skills'), items: list.map((k) => ({ name: '/' + k.name, desc: k.desc || 'No description.', tag: k.source, file: k.file })) } } } }
      }).filter(Boolean) },
    { k: 'agents', icon: 'bot', title: 'Subagents', sub: (anat.agents || []).length + ' agent', dim: !(anat.agents || []).length, color: '#0d9488', // its agents are child nodes: no popover
      kids: [
        ...(anat.agents || []).filter((a) => a.source !== 'built-in').map(agentNode),
        ...(builtinAgents.length ? [{ id: 'a-builtin', person: true, node: { type: 'person', data: { icon: 'bot', title: builtinAgents.length + ' built-in agents', color: '#0d9488', toggle: 'a-builtin', hasKids: openBuiltin } }, grand: builtinAgents.map(agentNode) }] : []),
      ] },
  ]
  // tool hooks (Pre/PostToolUse…) hang off Tools, skill / subagent hooks off theirs
  for (const sl of slots) sl.kids.unshift(...inGroup(sl.k).map((e) => ({ id: 'h-' + e, hook: e })))
  // ── tidy tree (mind map to the right of Claude): every subtree gets a vertical band as tall as all its children need,
  // bands of siblings never overlap, and each parent sits in the middle of its children → balanced above and below.
  const ROWH = 120, LEAFH = 32, PERSONH = 52, SGAP = 24
  const COLX = [claudeX + CW + 120]
  COLX.push(COLX[0] + 100 + 110); COLX.push(COLX[1] + 100 + 130)
  const ownH = (t) => (t.kind === 'slot' ? ROWH + 24 : t.kind === 'leaf' ? LEAFH : t.kind === 'person' ? PERSONH : ROWH)
  const tree = slots.map((sl) => ({ kind: 'slot', sl, children: sl.kids.map((c) => ({
    kind: c.hook ? 'hook' : c.leaf ? 'leaf' : c.person ? 'person' : 'sub', c, parent: 's-' + sl.k, color: c.hook ? '#e07a1f' : sl.color,
    children: c.grand && open[c.id] ? c.grand.map((g) => ({ kind: g.leaf ? 'leaf' : 'person', c: g, parent: c.id, color: sl.color === blue ? blue : (c.node.data.color || sl.color), children: [] })) : [],
  })) }))
  const gapOf = (depth) => (depth === 0 ? SGAP : 0)
  const size = (t, depth) => {
    if (t._s != null) return t._s
    const kids = t.children.reduce((h, ch) => h + size(ch, depth + 1), 0) + gapOf(depth + 1) * Math.max(0, t.children.length - 1)
    return (t._s = Math.max(ownH(t), kids))
  }
  // returns the center y of t, placed in the band [top, top + size]
  const place = (t, top, depth) => {
    const s = size(t, depth), g = gapOf(depth + 1)
    const kidsH = t.children.reduce((h, ch) => h + size(ch, depth + 1), 0) + g * Math.max(0, t.children.length - 1)
    let y = top + (s - kidsH) / 2
    const centers = t.children.map((ch) => { const c = place(ch, y, depth + 1); y += size(ch, depth + 1) + g; return c })
    const mid = centers.length ? (centers[0] + centers[centers.length - 1]) / 2 : top + s / 2
    const x = COLX[depth]
    if (t.kind === 'slot') {
      const { kids, k, ...data } = t.sl
      nodes.push({ id: 's-' + k, type: 'sub', position: { x: x - 10, y: mid - 36 }, data: { ...data, big: true, hasKids: kids.length > 0 } })
      link('claude', 's-' + k, { color: t.sl.color, dash: true })
    } else {
      const c = t.c
      if (t.kind === 'hook') hookAt(c.hook, x, mid - 24, { last: true })
      else if (t.kind === 'leaf') nodes.push({ id: c.id, type: 'leaf', position: { x: x + 15, y: mid - 13 }, data: c.node.data })
      else if (t.kind === 'person') nodes.push({ id: c.id, type: 'person', position: { x: x + 15, y: mid - 20 }, data: c.node.data })
      else nodes.push({ id: c.id, type: c.node.type, position: { x: x + 15, y: mid - 24 }, data: c.node.data })
      link(t.parent, c.id, { color: t.color, dash: true, label: c.hook ? (/^Pre/.test(c.hook) ? 'before' : /^Post/.test(c.hook) ? 'after' : null) : null })
    }
    return mid
  }
  const totalH = tree.reduce((h, t) => h + size(t, 0), 0) + SGAP * (tree.length - 1)
  let top = cy - totalH / 2
  tree.forEach((t) => { place(t, top, 0); top += size(t, 0) + SGAP })

  // hooks not tied to the turn (Notification, FileChanged…): a row under "Open session"
  const other = inGroup('other')
  other.forEach((e, i) => { hookAt(e, i * 136, 190, { inPos: 'top', last: true }); link('start', 'h-' + e, { sh: 'down', color: '#e07a1f', dash: true }) })
  if (other.length) nodes[0].data = { ...nodes[0].data, hasKids: true }

  // ── live phase → active nodes
  if (phase) {
    const p = phase.phase
    const add = (...ids) => ids.forEach((id) => live.add(id))
    if (p === 'session') add('start')
    else if (p.startsWith('hook:')) { add('h-' + p.slice(5)); if (HOOK_GROUP[p.slice(5)] === 'tools') add('s-tools') }
    else if (p === 'claude' || p === 'compact') add('claude')
    else if (p === 'tools') add('claude', 's-tools')
    else if (p === 'mcp') { add('claude', 's-mcp'); const m = mcps.find((x) => (phase.detail || '').startsWith('mcp__' + mcpKey(x.name) + '__')); if (m) add('m-' + m.name) }
    else if (p === 'skills') add('claude', 's-skills')
    else if (p === 'agents') add('claude', 's-agents')
    else if (p === 'stop') add(nodes.some((n) => n.id === 'h-Stop') ? 'h-Stop' : 'reply')
    else if (p === 'reply') add('reply')
  }
  nodes.forEach((n) => { if (live.has(n.id)) n.data = { ...n.data, active: true, detail: phase && phase.detail }; if (selected && selected === n.id) n.data = { ...n.data, selected: true } })
  edges.forEach((e) => {
    const on = live.has(e.target)
    const c = e._color
    e.animated = on
    e.style = c ? { stroke: on ? c : tint(c, 0.45), strokeWidth: on ? 2 : 1.4, strokeDasharray: e._dash ? '5 5' : undefined }
      : { stroke: on ? blue : grey, strokeWidth: on ? 2.2 : 1.8 }
    if (!e._dash) e.markerEnd = { type: MarkerType.ArrowClosed, width: 16, height: 16, color: on ? blue : grey }
    delete e._color; delete e._dash
  })
  useLayoutEffectR(() => {
    const pin = pinRef.current, rf = rfRef.current
    if (!pin || !rf) return
    pinRef.current = null
    const n = nodes.find((x) => x.id === pin.id)
    if (!n) return
    const v = rf.getViewport()
    rf.setViewport({ x: v.x - (n.position.x - pin.x) * v.zoom, y: v.y - (n.position.y - pin.y) * v.zoom, zoom: v.zoom })
  }, [open])
  return (
    <>
    <style>{`@keyframes ca-spin{to{transform:rotate(360deg)}}.ca-spin{animation:ca-spin .9s linear infinite}
@keyframes ca-pulse{0%,100%{box-shadow:0 0 0 3px var(--pc),0 6px 16px var(--pc)}50%{box-shadow:0 0 0 7px transparent,0 6px 16px var(--pc)}}
.ca-flow .react-flow__controls{box-shadow:0 1px 4px rgba(0,0,0,.08);border-radius:10px;overflow:hidden}`}</style>
    <ReactFlow className="ca-flow" nodes={nodes} edges={edges} nodeTypes={STEP_TYPES} fitView fitViewOptions={{ padding: 0.1 }} minZoom={0.1}
      onInit={(rf) => { rfRef.current = rf; setTimeout(() => { try { rf.fitView({ padding: 0.1 }) } catch (e) {} }, 60) }} // fit once, when the nodes are measured
      onNodeClick={(ev, n) => {
        if (!n.data) return
        if (n.data.toggle) { if (onSelect) onSelect(null); pinRef.current = { id: n.id, x: n.position.x, y: n.position.y }; const k = n.data.toggle; setOpen((o) => ({ ...o, [k]: !o[k] })); return }
        if (n.data.list && onSelect) {
          if (selected === n.data.list.key) return onSelect(null)
          const el = ev.target.closest('.react-flow__node'), box = el && el.closest('.ca-flow') && el.closest('.ca-flow').parentElement
          let anchor = null
          const face = el && (el.querySelector('[data-face]') || el)
          if (el && box) { const r = face.getBoundingClientRect(), b = box.getBoundingClientRect(); anchor = { x: r.left - b.left, y: r.top - b.top, w: r.width, h: r.height, cw: b.width, ch: b.height } }
          onSelect(n.data.list, anchor)
        } else if (n.data.pick && onPick) onPick(n.data.pick)
      }}
      onPaneClick={() => onSelect && onSelect(null)}
      onMoveStart={(ev) => { if (ev && onSelect) onSelect(null) }} // the popover is pinned to the node: panning / zooming closes it
      nodesConnectable={false} nodesDraggable={false} zoomOnScroll panOnScroll={false} preventScrolling proOptions={{ hideAttribution: true }}>
      <Background gap={20} size={1.2} color="#d7dbe0" />
    </ReactFlow>
    </>
  )
})

// ── Collapsible JSON tree ──
function JsonStr({ v }) {
  const [more, setMore] = useStateR(false)
  const LIM = 400
  const long = v.length > LIM
  return (
    <span style={{ color: '#15803d', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
      "{long && !more ? v.slice(0, LIM) : v}{long && !more ? '…' : ''}"
      {long ? <button type="button" onClick={() => setMore(!more)} style={{ marginLeft: 6, border: 'none', background: 'var(--muted)', borderRadius: 6, padding: '0 6px', fontSize: 11, cursor: 'pointer', color: 'var(--foreground)' }}>{more ? 'collapse' : 'show all · ' + v.length.toLocaleString() + ' chars'}</button> : null}
    </span>
  )
}
function JsonNode({ k, v, depth, openDepth }) {
  const [open, setOpen] = useStateR(depth < openDepth)
  const isArr = Array.isArray(v)
  const isObj = v !== null && typeof v === 'object'
  const keyEl = k != null ? <span style={{ color: '#7c3aed' }}>{typeof k === 'number' ? k : '"' + k + '"'}<span style={{ color: 'var(--muted-foreground)' }}>: </span></span> : null
  if (!isObj) {
    const val = typeof v === 'string' ? <JsonStr v={v} /> : <span style={{ color: v === null ? '#6b7280' : typeof v === 'number' ? '#2563eb' : '#b45309' }}>{String(v)}</span>
    return <div style={{ paddingLeft: 16 }}>{keyEl}{val}</div>
  }
  const entries = isArr ? v.map((x, i) => [i, x]) : Object.entries(v)
  const summary = isArr ? '[' + entries.length + ']' : '{' + entries.length + '}'
  const hint = !isArr && v.name ? ' ' + v.name : !isArr && v.type ? ' ' + v.type : ''
  return (
    <div style={{ paddingLeft: depth ? 16 : 0 }}>
      <span onClick={() => setOpen(!open)} style={{ cursor: 'pointer', userSelect: 'none' }}>
        <span style={{ display: 'inline-block', width: 12, color: 'var(--muted-foreground)', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .1s' }}>▸</span>
        {keyEl}<span style={{ color: 'var(--muted-foreground)' }}>{open ? (isArr ? '[' : '{') : summary}</span>
        {!open && hint ? <span style={{ color: 'var(--muted-foreground)', fontStyle: 'italic' }}>{hint}</span> : null}
      </span>
      {open ? (
        <>
          {entries.map(([ck, cv]) => <JsonNode key={ck} k={ck} v={cv} depth={depth + 1} openDepth={openDepth} />)}
          <div style={{ paddingLeft: 12, color: 'var(--muted-foreground)' }}>{isArr ? ']' : '}'}</div>
        </>
      ) : null}
    </div>
  )
}
function JsonTree({ value, openDepth = 2 }) {
  return <div style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12, lineHeight: 1.6 }}><JsonNode k={null} v={value} depth={0} openDepth={openDepth} /></div>
}
const FolderIcon = ({ size = 16 }) => <svg {...svgProps(size)}><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" /></svg>

// ── Custom tool UIs (devnonla-ui ToolUIProps: { msg, generating }) ──
const parseInput = (s) => { if (s && typeof s === 'object') return s; try { return JSON.parse(s) } catch (e) { return null } }

// Claude Code style: "● Tool(arg)" with the result under a "⎿" gutter
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace'
function ccName(name) {
  const m = /^mcp__(.+?)__(.+)$/.exec(name || '')
  return m ? m[1].replace(/_/g, '-') + ' - ' + m[2] + ' (MCP)' : (name || 'Tool')
}
function ccArg(name, inp) {
  const short = (v) => String(v == null ? '' : v).split('\n')[0].slice(0, 140)
  const home = (v) => short(v).replace(/^\/Users\/[^/]+/, '~')
  if (!inp) return ''
  if (name === 'Bash') return short(inp.description || inp.command) // the plain-language description if Claude wrote one, else the start of the command
  if (/^(Read|Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return home(inp.file_path || inp.notebook_path)
  if (name === 'Grep') return short(inp.pattern) + (inp.path ? ', ' + home(inp.path) : '')
  if (name === 'Glob') return short(inp.pattern)
  if (name === 'WebFetch') return short(inp.url)
  if (name === 'WebSearch') return short(inp.query)
  if (name === 'Agent' || name === 'Task') return short(inp.description)
  if (name === 'Skill') return short(inp.skill)
  const first = Object.values(inp).find((v) => typeof v === 'string' && v)
  return short(first)
}
const mainAgent = { p: null } // the agent that is open in the chat (it is the one that hands work to subagents)
const allAgents = { list: [] } // every agent in the sidebar: a message from another session is shown under its agent's name and avatar
// the agent behind another session: by folder (the backend knows it while that claude runs), else by its session name, else by the name you gave it
const agentFor = (cwd, name) => {
  const l = allAgents.list
  if (cwd) { const p = l.find((x) => x.cwd === cwd); if (p) return p }
  if (!name) return null
  const by = (f) => { const hit = l.filter(f); return hit.length === 1 ? hit[0] : null }
  return by((x) => x.name === name) || by((x) => dName(x) === name)
}
// A subagent hand-off, drawn like a task given to a colleague: who, what for, the brief, and the outcome (internal launch metadata is hidden)
function AgentCard({ msg, generating }) {
  const [open, setOpen] = useStateR(false)
  const inp = parseInput(msg.toolInput) || {}
  const who = inp.subagent_type || inp.name || 'agent'
  const out = msg.toolOutput == null ? '' : String(msg.toolOutput)
  const done = msg.toolDone // completion notice of a background agent (arrives later)
  const launched = /Async agent launched/i.test(out) && !done
  const failed = !!msg.toolError || (!!done && /fail|error|killed|stopped/i.test(done.status || ''))
  const running = msg.toolOutput == null && !failed && generating
  const st = failed ? ['Error', '#b91c1c'] : running ? ['Working', '#2563eb'] : launched ? ['Running in background', '#a16207'] : ['Done', '#15803d']
  const brief = String(inp.prompt || '').trim()
  const agentId = msg.toolAgentId
  const [subTools, setSubTools] = useStateR(null)
  useEffectR(() => {
    const mp = mainAgent.p
    if (!open || !agentId || !mp || !mp.bound || !window.__caOn) return
    const off = window.__caOn('agent-tools', (d) => { if (d.agentId === agentId) setSubTools(d) })
    window.__caSend('agent-tools', { project: mp.dir.replace(/[^a-zA-Z0-9]/g, '-'), sessionId: mp.bound.sessionId, agentId })
    return () => off && off()
  }, [open, agentId, !!done, running])
  const stt = msg.toolStats
  const sttText = stt && stt.tokens != null ? [fmtN(stt.tokens) + ' token', stt.tools != null ? stt.tools + ' tool' : null, stt.ms != null ? fmtSecs(Math.round(stt.ms / 1000)) : null].filter(Boolean).join(' · ') : ''
  const label = { fontSize: 11, fontWeight: 600, letterSpacing: '.04em', textTransform: 'uppercase', color: 'var(--muted-foreground)', marginBottom: 4 }
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 14, padding: '10px 12px', background: 'var(--background)', margin: '2px 0', fontSize: 14, lineHeight: 1.55 }}>
      <div onClick={() => setOpen(!open)} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', minWidth: 0 }}>
        <PixelBot name={who} size={30} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <span style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{who}</span>
            <span style={{ fontSize: 11, fontWeight: 600, padding: '1px 8px', borderRadius: 999, background: st[1] + '1f', color: st[1], flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              {running ? <svg className="ca-spin" width="10" height="10" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity=".3" strokeWidth="3" /><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></svg> : null}
              {st[0]}
            </span>
          </div>
          {inp.description ? <div style={{ color: 'var(--muted-foreground)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{inp.description}</div> : null}
          {sttText ? <div style={{ fontSize: 12, color: 'var(--muted-foreground)' }}>{sttText}</div> : null}
        </div>
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--muted-foreground)" strokeWidth="2.4" strokeLinecap="round" style={{ flexShrink: 0 }}><path d="m9 6 6 6-6 6" /></svg>
      </div>
      <Modal open={open} onCancel={() => setOpen(false)} footer={null} width={800} centered styles={{ body: { padding: 0, background: 'var(--background)' }, header: { background: 'var(--background)' }, content: { background: 'var(--background)' } }}
        title={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}><PixelBot name={who} size={26} /><span>{who}</span><span style={{ fontSize: 11, fontWeight: 600, padding: '1px 8px', borderRadius: 999, background: st[1] + '1f', color: st[1] }}>{st[0]}</span></span>}>
        <div className="ca-msgs" style={{ display: 'flex', flexDirection: 'column', gap: 14, maxHeight: '70vh', overflowY: 'auto', overflowX: 'hidden', padding: '8px 20px 20px', fontSize: 14, lineHeight: 1.6 }}>
          {brief ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--muted-foreground)' }}>
                <span>{mainAgent.p ? dName(mainAgent.p) : 'Main agent'} delegates{inp.description ? ' · ' + inp.description : ''}</span>
                {mainAgent.p ? <AgentAvatar p={mainAgent.p} size={28} /> : null}
              </div>
              <div style={{ padding: '11px 16px', borderRadius: 18, background: 'var(--bar)', minWidth: 0, maxWidth: '92%', wordBreak: 'break-word', fontSize: 14, textAlign: 'left' }}><ChatMarkdown content={brief} /></div>
            </div>
          ) : null}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--muted-foreground)' }}>
              <PixelBot name={who} size={28} />
              <span>{who}{stt && stt.model ? ' · ' + stt.model : ''}</span>
              {sttText ? <span style={{ marginLeft: 'auto' }}>{sttText}</span> : null}
            </div>
            {subTools && subTools.msgs && subTools.msgs.length ? (
              // the subagent's own timeline, drawn like the main chat: its notes, thinking and tool calls in the order they happened
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}><ChatList chat={subTools.msgs} limit={1000} onMore={() => {}} /></div>
            ) : subTools && subTools.error ? <div style={{ fontSize: 12, color: 'var(--muted-foreground)' }}>{subTools.error}</div> : null}
            <div style={{ minWidth: 0, marginTop: 4, padding: '12px 14px', borderRadius: 12, border: '1px solid ' + st[1] + '40', background: st[1] + '0d' }}>
              {running ? <div style={{ color: 'var(--muted-foreground)' }}>Working…</div>
                : failed ? <div style={{ color: '#b91c1c', whiteSpace: 'pre-wrap' }}>{done ? (done.result || done.summary) : out}</div>
                : done ? (done.result ? <ChatMarkdown content={done.result} /> : <div style={{ color: 'var(--muted-foreground)' }}>{done.summary || 'Done'}</div>)
                : launched ? <div style={{ color: 'var(--muted-foreground)' }}>Running in background. The result will appear here when done.</div>
                : out ? <ChatMarkdown content={out} /> : <div style={{ color: 'var(--muted-foreground)' }}>(no content)</div>}
            </div>
          </div>
        </div>
      </Modal>
    </div>
  )
}
function CCTool({ msg, generating }) {
  if (msg.toolName === 'Agent' || msg.toolName === 'Task') return <AgentCard msg={msg} generating={generating} />
  const [open, setOpen] = useStateR(false)
  const inp = parseInput(msg.toolInput) || {}
  const name = msg.toolName || 'Tool'
  const running = msg.toolOutput == null && !msg.toolError && generating
  const failed = !!msg.toolError
  const out = msg.toolOutput == null ? '' : String(msg.toolOutput)
  const lines = out ? out.replace(/\s+$/, '').split('\n') : []
  const hasOut = out !== '' || (!running && msg.toolOutput != null) || (name === 'Bash' && !!inp.command)
  const dot = running ? <span style={{ width: 8, height: 8, borderRadius: 4, border: '1.5px solid #94a3b8', boxSizing: 'border-box', display: 'inline-block' }} />
    : <span style={{ width: 8, height: 8, borderRadius: 4, background: failed ? '#dc2626' : '#16a34a', display: 'inline-block' }} />
  // collapsed by default: only "● Tool(arg)"; the result opens on click
  return (
    <div style={{ fontSize: 14, lineHeight: 1.6 }}>
      <div onClick={() => hasOut && setOpen(!open)} style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, cursor: hasOut ? 'pointer' : 'default' }}>
        <span style={{ width: 12, display: 'inline-flex', justifyContent: 'center', flexShrink: 0 }}>{dot}</span>
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          <span style={{ fontWeight: 700, color: 'var(--foreground)' }}>{ccName(name)}</span>
          <span style={{ color: 'var(--muted-foreground)' }}>({ccArg(name, inp)})</span>
        </span>
        {hasOut ? <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--muted-foreground)" strokeWidth="2.4" strokeLinecap="round" style={{ flexShrink: 0, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }}><path d="m9 6 6 6-6 6" /></svg> : null}
      </div>
      {msg.media && msg.media.length ? <div style={{ paddingLeft: 20 }}><MediaStrip items={msg.media} /></div> : null}
      {open && name === 'Bash' && inp.command ? (
        <div style={{ margin: '4px 0 2px 20px', padding: '6px 10px', borderRadius: 8, fontFamily: MONO, fontSize: 12.5, background: 'var(--muted)', color: 'var(--foreground)', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 220, overflowY: 'auto' }}>
          <span style={{ color: 'var(--muted-foreground)', userSelect: 'none' }}>$ </span>{inp.command}
        </div>
      ) : null}
      {open ? (
        <div style={{ display: 'flex', gap: 8, paddingLeft: 2, color: failed ? '#b91c1c' : 'var(--muted-foreground)' }}>
          <span style={{ width: 18, flexShrink: 0, textAlign: 'right' }}>⎿</span>
          <div style={{ minWidth: 0, flex: 1, maxHeight: 420, overflowY: 'auto', fontFamily: MONO, fontSize: 12.5 }}>
            {name === 'Read' && /\.(png|jpe?g|gif|webp)$/i.test(inp.file_path || '') ? <div style={{ padding: '2px 0 6px' }}><ChatImage src={inp.file_path} /></div>
              : lines.length ? lines.map((l, i) => <div key={i} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{l || ' '}</div>)
              : running ? <div style={{ fontFamily: 'inherit' }}>Still running. Claude Code hands over the output only when the command ends; "What's running?" under the chat shows what it is doing now.</div>
              : <div>(no output)</div>}
          </div>
        </div>
      ) : null}
    </div>
  )
}

// Consecutive tool calls fold into one row ("Ran 3 commands, read 2 files"), like Claude Desktop
const TOOL_KIND = (n) => /^Bash$/.test(n) ? 'cmd' : /^(Read|NotebookRead)$/.test(n) ? 'read' : /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(n) ? 'edit' : /^(Grep|Glob|ToolSearch)$/.test(n) ? 'search' : /^(WebFetch|WebSearch)$/.test(n) ? 'web' : /^(Agent|Task)$/.test(n) ? 'agent' : /^mcp__/.test(n) ? 'mcp' : 'other'
const pl = (n, one, many) => n + ' ' + (n === 1 ? one : many)
const TOOL_TEXT = { cmd: (n) => 'ran ' + pl(n, 'command', 'commands'), read: (n) => 'read ' + pl(n, 'file', 'files'), edit: (n) => 'edited ' + pl(n, 'file', 'files'), search: (n) => 'searched ' + pl(n, 'time', 'times'), web: (n) => 'browsed the web ' + pl(n, 'time', 'times'), agent: (n) => 'delegated to ' + pl(n, 'subagent', 'subagents'), mcp: (n) => 'called MCP ' + pl(n, 'time', 'times'), other: (n) => 'used ' + pl(n, 'tool', 'tools') }
const ToolGroup = memo(function ToolGroup({ ms, last }) {
  const [open, setOpen] = useStateR(false)
  const counts = {}
  ms.forEach((m) => { const k = TOOL_KIND(m.name); counts[k] = (counts[k] || 0) + 1 })
  const summary = Object.keys(counts).map((k) => TOOL_TEXT[k](counts[k])).join(', ').replace(/^./, (c) => c.toUpperCase())
  const running = ms.filter((m) => m.result === null)
  const failed = ms.some((m) => m.error)
  const dot = running.length
    ? <span style={{ width: 8, height: 8, borderRadius: 4, border: '1.5px solid #94a3b8', boxSizing: 'border-box', display: 'inline-block' }} />
    : <span style={{ width: 8, height: 8, borderRadius: 4, background: failed ? '#dc2626' : '#16a34a', display: 'inline-block' }} />
  const toolMsg = (m) => ({ id: m.id, toolCallId: m.id, toolName: m.name, toolLabel: m.summary, toolInput: m.input, toolOutput: m.result == null ? undefined : m.result, toolError: m.error ? (m.result || true) : undefined, toolDone: m.done, toolStats: m.stats, media: m.media, toolAgentId: m.agentId, timestamp: m.ts })
  return (
    <div style={{ fontSize: 14, lineHeight: 1.6 }}>
      <div onClick={() => setOpen(!open)} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', color: 'var(--muted-foreground)' }}>
        <span style={{ width: 12, display: 'inline-flex', justifyContent: 'center', flexShrink: 0 }}>{dot}</span>
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summary}</span>
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" style={{ flexShrink: 0, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }}><path d="m9 6 6 6-6 6" /></svg>
      </div>
      {!open && ms.some((m) => m.media && m.media.length) ? <div style={{ paddingLeft: 20 }}><MediaStrip items={ms.flatMap((m) => m.media || [])} /></div> : null}
      {open ? <div style={{ paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8, marginBottom: 4 }}>{ms.map((m, i) => <CCTool key={m.id || i} msg={toolMsg(m)} generating={m.result === null} />)}</div> : null}
    </div>
  )
}, (a, b) => a.ms.length === b.ms.length && a.ms.every((m, i) => m === b.ms[i]))

// What Claude is doing right now, under the last message, like Claude Desktop: animated Claude-orange dots and a few words with the time
// of the current step. Thinking: three dots breathing, "5s · Thinking". A tool: four dots going round, "Running a command 10s".
const busyStart = {}
const stepStart = {} // cwd -> { key, t }: what the status line shows now and since when
function fmtSecs(n) { return n < 60 ? n + 's' : Math.floor(n / 60) + 'm ' + (n % 60) + 's' }
const STATUS_CSS = '@keyframes ca-breath{0%,100%{transform:scale(.55);opacity:.55}50%{transform:scale(1);opacity:1}}'
  + '.ca-think i{width:5px;height:5px;border-radius:50%;background:#d97757;display:block;animation:ca-breath 1.2s ease-in-out infinite}'
  + '.ca-think i:nth-child(2){animation-delay:.2s}.ca-think i:nth-child(3){animation-delay:.4s}'
  + '@keyframes ca-orbit{0%,100%{opacity:1}50%{opacity:.25}}'
  + '.ca-orbit i{width:5px;height:5px;border-radius:50%;background:#d97757;display:block;animation:ca-orbit 1s linear infinite}'
  + '.ca-orbit i:nth-child(1){animation-delay:0s}.ca-orbit i:nth-child(2){animation-delay:.25s}.ca-orbit i:nth-child(4){animation-delay:.5s}.ca-orbit i:nth-child(3){animation-delay:.75s}'
function StatusLine({ ctx, cwd, chat, phase }) {
  const [, tick] = useStateR(0)
  const [showProcs, setShowProcs] = useStateR(false)
  const [procs, setProcs] = useStateR(null)
  useEffectR(() => { if (!busyStart[cwd]) busyStart[cwd] = Date.now(); const t = setInterval(() => tick((x) => x + 1), 1000); return () => { clearInterval(t) } }, [cwd])
  useEffectR(() => { setShowProcs(false); setProcs(null) }, [cwd])
  // "What's running?": the claude process's children, refreshed every 3s while open
  useEffectR(() => {
    if (!showProcs || !ctx) return
    const off = ctx.ipc.on('proc-tree', (d) => { if (d.cwd === cwd) setProcs(d) })
    const ask = () => ctx.ipc.send('proc-tree', { cwd })
    ask()
    const t = setInterval(ask, 3000)
    return () => { clearInterval(t); off && off() }
  }, [showProcs, cwd])
  const pending = [...chat].reverse().find((m) => m.kind === 'tool' && m.result === null)
  let text = 'Thinking'
  if (pending) {
    const n = pending.name || ''
    text = TASK_TOOLS.has(n) ? 'Updating tasks' : n === 'Bash' ? 'Running a command' : /^(Read|NotebookRead)$/.test(n) ? 'Reading a file'
      : /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(n) ? 'Editing a file' : /^(Grep|Glob|ToolSearch)$/.test(n) ? 'Searching' : /^Web(Fetch|Search)$/.test(n) ? 'Browsing the web'
        : n === 'Skill' ? 'Using a skill' : (n === 'Agent' || n === 'Task') ? 'Running a subagent' : n.startsWith('mcp__') ? 'Calling ' + n.split('__')[1] : 'Running ' + n
  } else if (phase && /^hook:/.test(phase.phase)) text = 'Running a hook'
  else if (phase && phase.detail === 'writing reply') text = 'Writing'
  else if (phase && phase.phase === 'compact') text = 'Compacting the conversation'
  else if (phase && phase.phase === 'session') text = 'Starting'
  // the timer counts the current step (this tool call, this thinking / writing stretch), not the whole turn:
  // a tool call counts from its own timestamp, anything else from when the words last changed
  const key = pending ? 'tool:' + pending.id : text
  let at = stepStart[cwd]
  if (!at || at.key !== key) {
    const t = pending && Date.parse(pending.ts)
    at = stepStart[cwd] = { key, t: t && t <= Date.now() ? t : Date.now() }
  }
  const secs = Math.max(0, Math.round((Date.now() - at.t) / 1000))
  const time = fmtSecs(secs)
  // a command past a minute and a half is usually a git hook, a build or tests, or something waiting for input that never comes
  const slow = pending && pending.name === 'Bash' && secs >= 90
  const dots = pending
    ? <span className="ca-orbit" style={{ display: 'grid', gridTemplateColumns: '5px 5px', gap: 4, flexShrink: 0 }}><i /><i /><i /><i /></span>
    : <span className="ca-think" style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0 }}><i /><i /><i /></span>
  const link = { marginLeft: 12, color: slow ? '#b45309' : 'var(--muted-foreground)', textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer', fontSize: 13 }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, fontSize: 14, color: 'var(--muted-foreground)', lineHeight: 1.5, padding: '2px 0 2px 2px', whiteSpace: 'nowrap' }}>
        <style>{STATUS_CSS}</style>
        <span style={{ width: 16, display: 'flex', justifyContent: 'center', flexShrink: 0 }}>{dots}</span>
        {pending
          ? <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{text}<span style={{ marginLeft: 10, fontVariantNumeric: 'tabular-nums', color: slow ? '#b45309' : undefined }}>{time}</span>
            {ctx ? <span onClick={() => setShowProcs(!showProcs)} style={link}>{showProcs ? 'Hide' : slow ? 'Taking long · what\'s running?' : 'What\'s running?'}</span> : null}</span>
          : <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}><span style={{ fontVariantNumeric: 'tabular-nums' }}>{time}</span><span style={{ margin: '0 8px' }}>·</span>{text}</span>}
      </div>
      {pending && showProcs ? (
        <div style={{ marginLeft: 30, padding: '8px 10px', borderRadius: 10, background: '#16161e', border: '1px solid #2a2b36', fontFamily: MONO, fontSize: 11.5, lineHeight: 1.55, color: '#a9b1d6', maxHeight: 240, overflow: 'auto' }}>
          {!procs ? <div style={{ color: '#565f89' }}>Looking…</div>
            : procs.error ? <div style={{ color: '#f7768e' }}>{procs.error}</div>
            : !procs.procs.length ? <div style={{ color: '#565f89' }}>Claude has no child process right now (it is waiting on the model or a tool that runs inside it).</div>
            : procs.procs.map((p) => (
              <div key={p.pid} title={p.cmd} style={{ display: 'flex', gap: 10, whiteSpace: 'nowrap' }}>
                <span style={{ color: '#565f89', width: 64, flexShrink: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{p.etime}</span>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', paddingLeft: p.depth * 14 }}>{p.depth ? <span style={{ color: '#565f89' }}>└ </span> : null}{p.cmd}</span>
              </div>
            ))}
          <div style={{ marginTop: 6, color: '#565f89', fontFamily: 'inherit', whiteSpace: 'normal' }}>Live from ps, every 3s. Stop ends the whole turn; a message you send now is read only after this step.</div>
        </div>
      ) : null}
    </div>
  )
}

// ── Activity dock: pinned on top of the input, like a tray behind it. One line when folded (task progress + background tasks),
// opened it lists the tasks and the background tasks of the agent's live claude process (Bash run_in_background, background agents),
// each with what it runs, its live output and a Stop button. Background tasks never hold the chat: Claude is told when one finishes.
function taskIcon(st, size = 16) {
  if (st === 'completed') return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ opacity: 0.55 }}><circle cx="12" cy="12" r="9.5" fill="var(--muted-foreground)" /><path d="m7.8 12.4 2.8 2.8 5.6-5.7" stroke="var(--background)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
  // in progress: a still circle, half filled (no spinner: the list stays on screen after the session stopped, and a spinner would say it still runs)
  if (st === 'in_progress') return <svg width={size} height={size} viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="var(--foreground)" strokeWidth="1.8" /><path d="M12 5.5a6.5 6.5 0 0 1 0 13z" fill="var(--foreground)" /></svg>
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="8.5" stroke="var(--muted-foreground)" strokeWidth="1.8" strokeDasharray="3.3 3" /></svg>
}
const BG_KIND = (t) => (/agent/i.test(t.type) ? ['Agent', '#7c3aed'] : /bash|shell/i.test(t.type) ? ['Command', '#b45309'] : ['Task', '#475569'])
// a background task's command and output, terminal-like (live in the dock, or read back from its output file once it ended)
function OutputBox({ command, out, style }) {
  const pre = useRefR(null)
  const stick = useRefR(true)
  useEffectR(() => { const el = pre.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [out && out.output])
  const text = out ? (out.error ? out.error : out.output || '(no output)') : 'Loading…'
  // a command that sends its output to a file (`> /tmp/x.log`) leaves almost nothing here: say where it went
  const redirect = /(?:^|[^0-9&2])>{1,2}\s*([^\s;&|]+)/.exec(command || '')
  return (
    <div style={{ borderRadius: 10, overflow: 'hidden', background: '#16161e', border: '1px solid #2a2b36', ...(style || {}) }}>
      {command ? <div title={command} style={{ padding: '7px 10px', fontFamily: MONO, fontSize: 12, color: '#c0caf5', borderBottom: '1px solid #2a2b36', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 66, overflowY: 'auto' }}><span style={{ color: '#9ece6a' }}>$ </span>{command}</div> : null}
      <pre ref={pre} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}
        style={{ margin: 0, padding: '8px 10px', fontFamily: MONO, fontSize: 11.5, lineHeight: 1.5, color: out && out.error ? '#f7768e' : '#a9b1d6', whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 220, overflowY: 'auto' }}>
        {out && out.truncated ? <span style={{ color: '#565f89' }}>… earlier output cut ({Math.round((out.total || 0) / 1024)} KB in all){'\n'}</span> : null}{text}
        {redirect && out && !out.error ? <span style={{ color: '#565f89' }}>{'\n'}(the command wrote its output to {redirect[1]})</span> : null}
      </pre>
    </div>
  )
}
function BgOutput({ task, out, onPoll }) {
  useEffectR(() => { onPoll(task.id); const t = setInterval(() => onPoll(task.id), 1500); return () => clearInterval(t) }, [task.id])
  return <OutputBox command={task.command} out={out} style={{ margin: '6px 0 4px 15px' }} />
}
// A background task ended (finished, stopped, failed): one line in the chat at that moment, its output one click away
function BgNote({ m }) {
  const [open, setOpen] = useStateR(false)
  const [out, setOut] = useStateR(null)
  useEffectR(() => {
    if (!open) return
    const off = window.__caOn('task-output-file', (d) => { if (d.taskId === m.taskId) setOut(d) })
    const ag = mainAgent.p
    window.__caSend('task-output-file', { cwd: ag ? ag.cwd : '', file: m.file, taskId: m.taskId })
    return off
  }, [open])
  const exit = /exit code (\d+)/.exec(m.summary || '')
  const st = m.status === 'killed' || m.status === 'stopped' ? 'stopped' : m.status === 'completed' && !(exit && exit[1] !== '0') ? 'finished' : 'failed'
  const icon = st === 'finished'
    ? <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9.5" fill="var(--muted-foreground)" /><path d="m7.8 12.4 2.8 2.8 5.6-5.7" stroke="var(--background)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
    : st === 'stopped'
      ? <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9.5" stroke="var(--muted-foreground)" strokeWidth="1.8" /><rect x="8.5" y="8.5" width="7" height="7" rx="1.5" fill="var(--muted-foreground)" /></svg>
      : <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9.5" fill="#dc2626" /><path d="m9 9 6 6M15 9l-6 6" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" /></svg>
  const what = m.desc || (/"([^"]+)"/.exec(m.summary || '') || [])[1] || m.command || 'Background task'
  return (
    // a quiet line like a tool row (no box: a box reads as a message)
    <div style={{ ...WRAP, fontSize: 13 }}>
      <style>{'.ca-bgn:hover .ca-bgn-o{color:var(--foreground)}'}</style>
      <div className="ca-bgn" onClick={() => setOpen(!open)} title={m.summary} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, maxWidth: '100%', padding: '2px 0', cursor: 'pointer', userSelect: 'none', color: 'var(--muted-foreground)' }}>
        <span style={{ display: 'flex', flexShrink: 0 }}>{icon}</span>
        <span style={{ fontWeight: 500, flexShrink: 0, color: st === 'failed' ? '#dc2626' : 'var(--muted-foreground)' }}>Background {/agent/i.test(m.summary || '') ? 'task' : 'command'} {st}</span>
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.8 }}>{what}</span>
        {exit && st !== 'stopped' ? <span style={{ flexShrink: 0, fontSize: 11, fontFamily: MONO, color: 'var(--muted-foreground)' }}>exit {exit[1]}</span> : null}
        <span className="ca-bgn-o" style={{ flexShrink: 0, fontSize: 12, color: 'var(--muted-foreground)', display: 'flex', alignItems: 'center', gap: 3, textDecoration: 'underline', textUnderlineOffset: 3, textDecorationColor: 'var(--border)' }}>Output<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }}><path d="m6 9 6 6 6-6" /></svg></span>
      </div>
      {open ? <OutputBox command={m.command} out={out} style={{ marginTop: 6 }} /> : null}
    </div>
  )
}
const WRAP = { flexShrink: 0, minWidth: 0, maxWidth: '100%' }
// Claude Code compacted the conversation: a quiet divider like Claude Desktop's, the summary Claude continues from one click away
function CompactNote({ m }) {
  const [open, setOpen] = useStateR(false)
  const rule = <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
  return (
    <div style={{ ...WRAP, margin: '6px 0' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 13, color: 'var(--muted-foreground)' }}>
        {rule}
        <button type="button" disabled={!m.text} aria-expanded={open} onClick={() => setOpen(!open)} title={m.text ? (open ? 'Hide the summary' : 'Show the summary Claude continues from') : undefined}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: 0, padding: '2px 0', background: 'none', font: 'inherit', color: 'inherit', cursor: m.text ? 'pointer' : 'default' }}>
          <span>{m.auto ? 'Conversation compacted automatically' : 'Conversation compacted'}</span>
          {m.pre && m.post ? <span style={{ opacity: 0.8, fontVariantNumeric: 'tabular-nums' }}>· {fmtTok(m.pre)} → {fmtTok(m.post)} tokens</span> : null}
          {m.text ? <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ transform: open ? 'rotate(180deg)' : 'none' }}><path d="m6 9 6 6 6-6" /></svg> : null}
        </button>
        {rule}
      </div>
      {open ? <div style={{ marginTop: 8, padding: '10px 14px', maxHeight: 360, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 10 }}><ChatMarkdown content={m.text} /></div> : null}
    </div>
  )
}
// The task list (Claude Code's TaskCreate / TaskUpdate) as a card in the chat, right under the last message and above the "working" line,
// like Claude Desktop: no header, the task in progress has a half-filled circle, done ones fade.
function TaskCard({ tasks }) {
  return (
    <div style={{ ...WRAP, border: '1px solid var(--border)', borderRadius: 14, background: 'var(--background)', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }}>
      <style>{'@keyframes ca-spin{to{transform:rotate(360deg)}}.ca-spin{animation:ca-spin 1s linear infinite}'}</style>
      {tasks.map((t) => (
        <div key={t.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0 }}>
          <span style={{ flexShrink: 0, marginTop: 2, display: 'flex' }}>{taskIcon(t.status, 16)}</span>
          <span style={{ minWidth: 0, wordBreak: 'break-word', lineHeight: 1.5, color: t.status === 'in_progress' ? 'var(--foreground)' : 'var(--muted-foreground)', opacity: t.status === 'completed' ? 0.6 : 1 }}>
            {t.status === 'in_progress' && t.activeForm ? t.activeForm : t.subject}
          </span>
        </div>
      ))}
    </div>
  )
}
// ── Background dock: pinned on top of the input, like a tray behind it. One line when folded (what runs, how long); opened it lists the
// background tasks of the agent's live claude process (Bash run_in_background, background agents), each with what it runs, its live output
// and a Stop button. They never hold the chat: Claude is told when one finishes.
function ActivityDock({ bg, subs, outputs, onPoll, onStop, onView }) {
  const [open, setOpen] = useStateR(false)
  const [outFor, setOutFor] = useStateR(null)
  const [askStop, setAskStop] = useStateR(null) // task id whose Stop waits for a second click (a stray click must not kill a dev server)
  useEffectR(() => { if (!askStop) return; const t = setTimeout(() => setAskStop(null), 5000); return () => clearTimeout(t) }, [askStop])
  const [h, setH] = useStateR(34)
  const inner = useRefR(null)
  const [, tick] = useStateR(0)
  useEffectR(() => { if (!bg.length) return; const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t) }, [bg.length])
  useEffectR(() => { if (outFor && !bg.some((t) => t.id === outFor)) setOutFor(null) }, [bg, outFor])
  // the box animates its height to whatever is inside: opening, the summary line slides up and the list opens under it (and back down)
  useEffectR(() => {
    const el = inner.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setH(el.offsetHeight))
    ro.observe(el)
    setH(el.offsetHeight)
    return () => ro.disconnect()
  }, [open, bg.length > 0])
  if (!bg.length) return null
  const age = (t) => fmtSecs(Math.max(0, Math.round((Date.now() - t.since) / 1000)))
  const btn = { border: 'none', background: 'transparent', color: 'var(--muted-foreground)', cursor: 'pointer', fontSize: 12, padding: '3px 7px', borderRadius: 6, fontFamily: 'inherit', flexShrink: 0 }
  const oldest = bg.reduce((a, b) => (a.since < b.since ? a : b))
  return (
    <div className="ca-dock" style={{ margin: '0 14px -18px', paddingBottom: 10, border: '1px solid var(--border)', borderBottom: 'none', borderRadius: '14px 14px 0 0', background: 'color-mix(in srgb, var(--muted) 55%, var(--background))', fontSize: 13 }}>
      <style>{'@keyframes ca-pulse{0%{box-shadow:0 0 0 0 rgba(217,119,6,.45)}70%{box-shadow:0 0 0 5px rgba(217,119,6,0)}100%{box-shadow:0 0 0 0 rgba(217,119,6,0)}}.ca-pulse{animation:ca-pulse 1.6s ease-out infinite}@keyframes ca-rise{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}.ca-rise{animation:ca-rise .24s cubic-bezier(.2,.8,.2,1)}.ca-dock .ca-db:hover{background:var(--muted);color:var(--foreground)}.ca-dock .ca-tap:hover .ca-chev{color:var(--foreground)}'}</style>
      <div style={{ height: h, overflow: 'hidden', transition: 'height .26s cubic-bezier(.2,.8,.2,1)' }}>
        <div ref={inner}>
          <div className="ca-tap" onClick={() => setOpen(!open)} title={bg.map((t) => t.description).join('\n')} style={{ display: 'flex', alignItems: 'center', gap: 8, height: 34, padding: '0 12px 0 14px', cursor: 'pointer', userSelect: 'none', minWidth: 0 }}>
            <span className="ca-pulse" style={{ width: 7, height: 7, borderRadius: 4, background: '#d97706', flexShrink: 0, marginRight: 2 }} />
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {bg.length === 1 ? <><span style={{ color: 'var(--muted-foreground)' }}>Running in background: </span>{bg[0].description || 'task'}</> : bg.length + ' tasks running in background'}
            </span>
            <span style={{ color: 'var(--muted-foreground)', fontVariantNumeric: 'tabular-nums', fontSize: 12, flexShrink: 0 }}>{age(oldest)}</span>
            <svg className="ca-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ marginLeft: 'auto', flexShrink: 0, color: 'var(--muted-foreground)', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }}><path d="m6 15 6-6 6 6" /></svg>
          </div>
          {open ? (
            <div className="ca-rise" style={{ maxHeight: 360, overflowY: 'auto', padding: '10px 14px 8px', borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {bg.map((t) => {
                const [kind, kc] = BG_KIND(t)
                const sub = subs.find((s) => s.id === t.id) // a subagent has a conversation, not an output: Claude Code only hands out the output of commands
                return (
                  <div key={t.id}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                      <span style={{ fontSize: 10.5, fontWeight: 600, color: kc, background: kc + '14', padding: '1px 6px', borderRadius: 5, flexShrink: 0 }}>{kind}</span>
                      <span title={t.command || t.description} style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--foreground)' }}>{t.description || t.command || t.id}</span>
                      <span style={{ color: 'var(--muted-foreground)', fontVariantNumeric: 'tabular-nums', fontSize: 12, flexShrink: 0 }}>{age(t)}</span>
                      {sub ? <button type="button" className="ca-db" style={btn} onClick={() => onView(sub)} title="Open this subagent's conversation">View</button>
                        : t.type === 'local_agent' ? null
                        : <button type="button" className="ca-db" style={btn} onClick={() => setOutFor(outFor === t.id ? null : t.id)} title="See what it runs and its output">{outFor === t.id ? 'Hide' : 'Output'}</button>}
                      {askStop === t.id ? (
                        <>
                          <span style={{ fontSize: 12, color: 'var(--foreground)', flexShrink: 0 }}>Stop it?</span>
                          <button type="button" className="ca-db" style={btn} onClick={() => setAskStop(null)}>Cancel</button>
                          <button type="button" style={{ ...btn, background: '#dc2626', color: '#fff', fontWeight: 600 }} onClick={() => { setAskStop(null); onStop(t.id) }}>Stop</button>
                        </>
                      ) : <button type="button" className="ca-db" style={btn} onClick={() => setAskStop(t.id)} title="Stop this background task">Stop</button>}
                    </div>
                    {outFor === t.id ? <BgOutput task={t} out={outputs[t.id]} onPoll={onPoll} /> : null}
                  </div>
                )
              })}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

// The message list as its own memo'd component: it re-renders only when the messages change, not on every phase / busy / queue event of the app.
// Only the last `limit` messages are drawn (a long session has hundreds); older ones come back with "Show earlier messages".
// ── Task list (Claude Code's TaskCreate / TaskUpdate, or the older TodoWrite), rebuilt from the session's tool calls.
// The calls themselves are hidden from the message list; the current list is drawn as one card under the last message (TaskCard).
const TASK_TOOLS = new Set(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TodoWrite'])
function taskListOf(chat) {
  let list = []
  const inp = (m) => { try { return JSON.parse(m.input || '{}') || {} } catch (e) { return {} } }
  chat.forEach((m, i) => {
    if (m.kind !== 'tool' || !TASK_TOOLS.has(m.name) || m.error) return
    const o = inp(m)
    if (m.name === 'TodoWrite') { if (Array.isArray(o.todos)) list = o.todos.map((t, k) => ({ id: 'w' + k, subject: t.content || '', activeForm: t.activeForm || '', status: t.status || 'pending' })); return }
    if (m.name === 'TaskCreate') {
      // a list that is all done was cleared at turn end, like the interactive CLI (resetDoneTasks in the backend): new tasks start a new
      // list, numbered from #1 again
      if (list.length && list.every((t) => t.status === 'completed')) list = []
      const r = /#(\S+?)\s+created/.exec(m.result || '')
      list.push({ id: r ? r[1] : 'p' + i, subject: o.subject || '', activeForm: o.activeForm || '', status: 'pending' })
    } else if (m.name === 'TaskUpdate' && o.taskId != null) {
      const t = list.find((x) => x.id === String(o.taskId))
      if (!t) return
      if (o.status === 'deleted') { list = list.filter((x) => x !== t); return }
      if (o.status) t.status = o.status
      if (o.subject) t.subject = o.subject
      if (o.activeForm) t.activeForm = o.activeForm
    }
  })
  return list
}
const ChatList = memo(function ChatList({ chat: all, limit, onMore }) {
  const chat = all.filter((m) => !(m.kind === 'tool' && TASK_TOOLS.has(m.name))) // drawn as the task card instead
  const inRun = (m) => m.kind === 'tool' && m.name !== 'SendMessage' && !isAgentMsg(m.name) // a message to another agent is a card of its own, never folded into a tool group
  let start = Math.max(0, chat.length - limit)
  while (start > 0 && inRun(chat[start]) && inRun(chat[start - 1])) start-- // never cut a run of tool calls in half
  const out = []
  if (start > 0) out.push(<div key="more" style={{ display: 'flex', justifyContent: 'center', flexShrink: 0 }}><button type="button" onClick={onMore} style={{ border: '1px solid var(--border)', background: 'var(--background)', color: 'var(--muted-foreground)', borderRadius: 999, padding: '4px 14px', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>Show {start} earlier messages</button></div>)
  // fold runs of 2+ consecutive tool calls into one group
  for (let i = start; i < chat.length; i++) {
    if (inRun(chat[i])) {
      let j = i
      while (j + 1 < chat.length && inRun(chat[j + 1])) j++
      const run = chat.slice(i, j + 1)
      out.push(run.length >= 2 ? <div key={'g' + i} style={WRAP}><ToolGroup ms={run} /></div> : <div key={i} style={WRAP}><Item m={chat[i]} /></div>)
      i = j
    } else out.push(<div key={i} style={WRAP}><Item m={chat[i]} /></div>)
  }
  return <>{out}</>
})

// One subagent's own conversation, laid over its agent's chat (which stays mounted underneath, so its draft and scroll position are kept).
// It is read from the subagent's transcript like a session; read only: a subagent takes its orders from the agent.
function SubagentView({ ctx, p, sub, running, onBack, onLinkClick }) {
  const [msgs, setMsgs] = useStateR(null)
  const [limit, setLimit] = useStateR(80)
  const box = useRefR(null), scr = useRefR(null), stick = useRefR(true)
  useEffectR(() => { if (box.current) box.current.focus() }, [sub.sid])
  useEffectR(() => {
    let sv = { seq: 0, msgs: [] }
    const ask = (force) => ctx.ipc.send('load-session', { cwd: p.cwd, id: sub.sid, force })
    const offs = [
      ctx.ipc.on('session', (d) => { if (d.id !== sub.sid) return; sv = { seq: d.seq || 0, msgs: d.msgs || [] }; setMsgs(sv.msgs) }),
      ctx.ipc.on('session-delta', (d) => {
        if (d.id !== sub.sid) return
        if (sv.seq !== d.prev) return ask(true) // out of sync: ask for all of it
        const next = sv.msgs.slice()
        for (const [i, m] of d.changed) next[i] = m
        next.length = d.total
        sv = { seq: d.seq, msgs: next }
        setMsgs(next)
      }),
    ]
    ask(true)
    const t = running ? setInterval(() => ask(false), 1500) : null
    return () => { clearInterval(t); offs.forEach((f) => f && f()) }
  }, [sub.sid, running])
  useEffectR(() => { const el = scr.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [msgs])
  const stats = [sub.tools ? pl(sub.tools, 'tool call', 'tool calls') : null, sub.tokens ? fmtTok(sub.tokens) + ' tokens' : null].filter(Boolean).join(' · ')
  const color = running ? '#2563eb' : '#15803d'
  return (
    <div ref={box} tabIndex={-1} onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); onBack() } }}
      style={{ position: 'absolute', inset: 0, zIndex: 20, display: 'flex', flexDirection: 'column', background: 'var(--card, #fff)', outline: 'none' }}>
      <div style={{ flexShrink: 0, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, borderBottom: '1px solid var(--border)' }}>
        <Button type="icon" aria-label={'Back to ' + dName(p)} title={'Back to ' + dName(p) + ' · Esc'} onClick={onBack}
          icon={<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>} />
        <PixelBot name={sub.type} size={34} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={sub.description}>{sub.description || sub.type}</div>
          <div style={{ fontSize: 12, color: 'var(--muted-foreground)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub.type} · subagent of {dName(p)}{stats ? ' · ' + stats : ''}</div>
        </div>
        <span style={{ fontSize: 11, fontWeight: 600, padding: '1px 8px', borderRadius: 999, background: color + '1f', color, flexShrink: 0 }}>{running ? 'Working' : 'Finished'}</span>
      </div>
      <div ref={scr} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }} onClickCapture={onLinkClick} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '16px 24px 40px' }}>
        <div className="ca-msgs" style={{ maxWidth: 760, width: 'calc(100% - 32px)', minWidth: 0, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {msgs && msgs.length ? <ChatList chat={msgs} limit={limit} onMore={() => { stick.current = false; setLimit((n) => n + 80) }} />
            : <div style={{ fontSize: 13, color: 'var(--muted-foreground)', textAlign: 'center', padding: 24 }}>{!msgs ? 'Loading…' : running ? 'The subagent is starting…' : 'No transcript found for this subagent.'}</div>}
          {running && msgs && msgs.length ? <StatusLine ctx={null} cwd={sub.sid} chat={msgs} phase={null} /> : null}
        </div>
      </div>
    </div>
  )
}

// Markdown file preview (devnonla-ui MarkdownViewer, which renders README-style HTML too). Images with a relative path
// (docs/shot.png) point at files next to the .md: once drawn, each is read through the backend and swapped in as a data URL.
// Monaco's AMD loader leaves a global `define`. Mermaid (inside the devnonla-ui markdown bundle) has UMD parts, such as fastdom,
// that call any global `define` instead of running: Monaco throws "anonymous define" and every mermaid block stays as code.
// While a preview is open, the global `define` is hidden; it comes back when the last preview closes (Monaco only needs it
// when it loads more of its own modules, and the editor is hidden under the preview).
let amdHidden = 0, amdSaved
const hideAmd = () => { if (amdHidden++ === 0 && typeof window.define === 'function') { amdSaved = window.define; window.define = undefined } }
const restoreAmd = () => { if (--amdHidden === 0 && amdSaved) { window.define = amdSaved; amdSaved = undefined } }
// Mermaid sets itself up once per page, on its first diagram, and a failed setup stays failed. So it is set up when Agent Desk
// starts, with `define` hidden: one tiny diagram drawn off screen. Monaco may already be loaded (the page outlives a reload).
function warmMermaid() {
  if (window.__caMermaidWarm) return
  window.__caMermaidWarm = true
  hideAmd()
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:480px;height:320px;visibility:hidden;pointer-events:none'
  document.body.appendChild(host)
  const root = createRoot(host)
  root.render(<MarkdownViewer value={'```mermaid\nflowchart LR\n  A --> B\n```\n'} />)
  const start = Date.now()
  const iv = setInterval(() => {
    if (!host.querySelector('svg[id^="mermaid"]') && Date.now() - start < 15000) return
    clearInterval(iv)
    setTimeout(() => { root.unmount(); host.remove(); restoreAmd() }, 0)
  }, 200)
}
function MdPreview({ path, value }) {
  const box = useRefR(null)
  // hidden during render, before MarkdownViewer's mermaid blocks load (child effects run before this component's own)
  const amdRef = useRefR(false)
  if (!amdRef.current) { amdRef.current = true; hideAmd() }
  useEffectR(() => () => { if (amdRef.current) { amdRef.current = false; restoreAmd() } }, [])
  useEffectR(() => {
    const el = box.current
    if (!el || !window.__caOn) return
    // an SSH agent's file is ssh://user@host/abs/path: keep that prefix, resolve the path part
    const m = /^(ssh:\/\/[^/]+)(\/.*)$/.exec(path)
    const pre = m ? m[1] : '', fp = m ? m[2] : path
    const dir = fp.slice(0, fp.lastIndexOf('/'))
    const want = {} // absolute path -> img elements
    el.querySelectorAll('img').forEach((img) => {
      const raw = img.getAttribute('src') || ''
      if (!raw || /^(https?:|data:|blob:|\/\/)/i.test(raw)) return
      let clean = raw.split(/[?#]/)[0]
      try { clean = decodeURIComponent(clean) } catch (e) {}
      const out = []
      for (const p of (clean.startsWith('/') ? clean : dir + '/' + clean).split('/')) { if (p === '..') out.pop(); else if (p !== '.' && p !== '') out.push(p) }
      const key = pre + '/' + out.join('/')
      ;(want[key] || (want[key] = [])).push(img)
    })
    if (!Object.keys(want).length) return
    const off = window.__caOn('image-data', (d) => {
      const imgs = want[d.path]
      if (!imgs || !d.dataUrl) return
      imgs.forEach((img) => { img.src = d.dataUrl })
    })
    Object.keys(want).forEach((p) => window.__caSend('read-image', { path: p }))
    return () => off && off()
  }, [path, value])
  // The markdown bundle keeps its own copy of devnonla-ui's color mode, which nothing sets, so Mermaid would draw dark boxes.
  // Every diagram gets the light theme instead (a diagram that sets its own %%{init}%% keeps it).
  const shown = useMemoR(() => value.replace(/^([ \t]*)(```|~~~)[ \t]*mermaid[^\n]*\n(?![ \t]*%%\{)/gm,
    (open, ind) => open + ind + '%%{init: {"theme": "default"}}%%\n'), [value])
  return <div ref={box}><MarkdownViewer value={shown} sandbox /></div>
}

function ChatImage({ src: raw }) {
  const ag = mainAgent.p
  const src = ag && ag.remote && raw.startsWith('/') ? 'ssh://' + ag.remote + raw : raw // a remote agent's images are on its host
  const isData = src.startsWith('data:')
  const [url, setUrl] = useStateR(isData ? src : null)
  const [big, setBig] = useStateR(false)
  useEffectR(() => {
    if (isData) return
    const off = window.__caOn && window.__caOn('image-data', (d) => { if (d.path === src && d.dataUrl) setUrl(d.dataUrl) })
    window.__caSend && window.__caSend('read-image', { path: src })
    return () => off && off()
  }, [src])
  useEffectR(() => {
    if (!big) return
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setBig(false) } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [big])
  if (!url) return <div style={{ width: 240, height: 180, borderRadius: 10, background: 'var(--muted)' }} />
  return (
    <>
      <img src={url} alt="" onClick={() => setBig(true)} style={{ maxWidth: 440, maxHeight: 320, borderRadius: 10, border: '1px solid var(--border)', cursor: 'zoom-in', display: 'block' }} />
      {big ? (
        <div onClick={() => setBig(false)} style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'zoom-out' }}>
          <img src={url} alt="" style={{ maxWidth: '92vw', maxHeight: '92vh', borderRadius: 8 }} />
        </div>
      ) : null}
    </>
  )
}
// Pictures and videos a tool read, made or handed back (m.media from the backend): small thumbnails under its row, like Claude Code
// shows the image it read. Its tooltip says whether it was read, created, or a screenshot a tool returned. A click opens the preview.
const MEDIA_TIP = { read: 'Read', made: 'Created', shot: 'Screenshot from' }
const thumbCache = {} // path -> data URL, or 'x' when there is none
const thumbAsked = {} // path -> true while its thumbnail is on the way: asked once, however many rows show it
const thumbGood = (u) => !!u && u !== 'x' && u !== 'gone'
// one listener for the whole app keeps the cache: an answer that comes after its row was gone (scrolled, folded) still lands.
// 'gone' = the file was deleted, 'x' = there is no thumbnail (not a picture sips can read…)
let thumbHooked = false
const thumbHook = () => {
  if (thumbHooked || !window.__caOn) return
  thumbHooked = true
  const take = (d) => { if (!d || !d.path || !thumbAsked[d.path]) return; delete thumbAsked[d.path]; const u = d.url || d.dataUrl; if (u) thumbCache[d.path] = u; else if (!thumbGood(thumbCache[d.path])) thumbCache[d.path] = d.error === 'gone' ? 'gone' : 'x' }
  window.__caOn('media-thumb', take); window.__caOn('image-data', take)
}
const fullCache = {} // path -> full-size data URL (or 'x'), for the viewer: the newest 30
const fullKeep = (src, u) => { delete fullCache[src]; fullCache[src] = u; const ks = Object.keys(fullCache); if (ks.length > 30) delete fullCache[ks[0]] }
// an SSH agent's files are on its host; screenshots are on this Mac
const mediaSrc = (it) => { const ag = mainAgent.p; return ag && ag.remote && it.how !== 'shot' && it.path.startsWith('/') ? 'ssh://' + ag.remote + it.path : it.path }
// the chat shows the files as they are: one that was deleted since keeps its tile, with its name and a Deleted tag
const mediaGone = (it) => thumbCache[mediaSrc(it)] === 'gone'
// a tool of the last minutes may still be writing its file: the backend waits for it. In an older chat a missing file was deleted.
const mediaRecent = (it) => !!it.ts && Date.now() - Date.parse(it.ts) < 10 * 60000
function useThumb(it) {
  const src = mediaSrc(it), remote = src.startsWith('ssh://')
  const [url, setUrl] = useStateR(thumbCache[src] || null)
  useEffectR(() => {
    setUrl(thumbCache[src] || null)
    if (thumbGood(thumbCache[src]) || thumbCache[src] === 'gone') return
    if (remote && it.type === 'video') { thumbCache[src] = 'x'; setUrl('x'); return }
    const ev = remote ? 'image-data' : 'media-thumb'
    thumbHook()
    // an answer that failed never replaces a picture that arrived (two rows of one file get both answers)
    const off = window.__caOn && window.__caOn(ev, (d) => {
      if (d.path !== src) return
      const u = d.url || d.dataUrl
      if (u) return setUrl(u)
      if (thumbGood(thumbCache[src])) return setUrl(thumbCache[src])
      setUrl(d.error === 'gone' ? 'gone' : 'x')
    })
    // a file that had no thumbnail is asked again when its row shows again (it may exist by now)
    if (!thumbAsked[src]) { thumbAsked[src] = true; window.__caSend && window.__caSend(remote ? 'read-image' : 'media-thumb', { path: src, wait: mediaRecent(it) }) }
    return () => off && off()
  }, [src])
  return url
}
const PlayDot = ({ size = 22 }) => (
  <span style={{ position: 'absolute', top: '50%', left: '50%', width: size, height: size, margin: (-size / 2) + 'px 0 0 ' + (-size / 2) + 'px', borderRadius: size / 2, background: 'rgba(0,0,0,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
    <svg width={size * 0.45} height={size * 0.45} viewBox="0 0 24 24" fill="#fff"><path d="M7 4v16l13-8z" /></svg>
  </span>
)
function MediaThumb({ it, size = 64, bare, on, onClick }) {
  const url = useThumb(it)
  const name = it.path.split('/').pop()
  const tip = MEDIA_TIP[it.how] + ' ' + (it.type === 'video' ? 'video' : 'image') + (it.how === 'shot' ? ' a tool' : '') + '\n' + (it.how === 'shot' ? name : it.path)
  const gone = url === 'gone'
  return (
    <div title={gone ? tip + '\nDeleted since' : tip} onClick={(e) => { e.stopPropagation(); if (!gone && onClick) onClick() }} style={{ position: 'relative', width: size, height: size, borderRadius: bare ? 6 : 8, overflow: 'hidden', border: on ? '2px solid #fff' : '1px solid ' + (bare ? 'rgba(255,255,255,.18)' : 'var(--border)'), background: bare ? 'rgba(255,255,255,.08)' : 'var(--muted)', cursor: gone ? 'default' : 'pointer', flexShrink: 0, opacity: bare && !on ? 0.6 : 1, boxSizing: 'border-box' }}>
      {url && url !== 'x' ? <img src={url} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', ...IMG_BGS.light.css, backgroundSize: '10px 10px', backgroundPosition: '0 0,5px 5px' }} />
        : bare ? null : <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--muted-foreground)', fontSize: 10, padding: 4, textAlign: 'center', wordBreak: 'break-all', lineHeight: 1.2 }}>{url === 'x' || gone ? name : ''}</span>}
      {gone && !bare ? <span style={{ position: 'absolute', left: 3, bottom: 3, fontSize: 9.5, lineHeight: '14px', padding: '0 5px', borderRadius: 7, background: '#b91c1c', color: '#fff', fontWeight: 600 }}>Deleted</span> : null}
      {it.type === 'video' ? <PlayDot size={bare ? 16 : 22} /> : null}
    </div>
  )
}
// The preview: one picture big, ← → (or the side buttons, or the strip below) to go through the others of the same row, Esc to close.
// A video shows its frame; Play opens it in its app.
function MediaViewer({ list, start, onClose }) {
  const [i, setI] = useStateR(start)
  const [, bump] = useStateR(0)
  const it = list[i]
  const thumb = useThumb(it)
  const src = mediaSrc(it), remote = src.startsWith('ssh://')
  const go = (d) => setI((x) => Math.max(0, Math.min(list.length - 1, x + d)))
  const [bg, setBgS] = useStateR(() => { try { return IMG_BGS[localStorage.getItem('ca-img-bg')] ? localStorage.getItem('ca-img-bg') : 'light' } catch (e) { return 'light' } })
  const setBg = (v) => { setBgS(v); try { localStorage.setItem('ca-img-bg', v) } catch (e) {} }
  useEffectR(() => {
    const off = window.__caOn && window.__caOn('image-data', (d) => { if (!d || !list.some((x) => mediaSrc(x) === d.path)) return; fullKeep(d.path, d.dataUrl || 'x'); bump((n) => n + 1) })
    return () => off && off()
  }, [list])
  useEffectR(() => {
    // the picture on screen first, then its neighbours, so the next one is already there
    for (const k of [i, i + 1, i - 1]) {
      const x = list[k]
      if (!x || x.type === 'video') continue
      const s = mediaSrc(x)
      if (fullCache[s] === undefined) { fullCache[s] = null; window.__caSend && window.__caSend('read-image', { path: s }) }
    }
  }, [i, list])
  useEffectR(() => {
    const onKey = (e) => {
      const k = e.key
      if (k === 'Escape') onClose()
      else if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'j' || k === ' ') go(1)
      else if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'k') go(-1)
      else if (k === 'Home') setI(0)
      else if (k === 'End') setI(list.length - 1)
      else return
      e.preventDefault(); e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [list.length])
  const full = fullCache[src]
  const shown = it.type === 'video' ? (thumb !== 'x' ? thumb : null) : full && full !== 'x' ? full : thumb && thumb !== 'x' ? thumb : null
  const loading = it.type !== 'video' && !full
  const name = it.path.split('/').pop()
  const btn = { border: 0, borderRadius: 8, padding: '6px 12px', background: 'rgba(255,255,255,.12)', color: '#fff', cursor: 'pointer', fontSize: 13, font: 'inherit' }
  const side = (d, dis) => (
    <button type="button" disabled={dis} onClick={(e) => { e.stopPropagation(); go(d) }} style={{ position: 'absolute', top: '50%', [d < 0 ? 'left' : 'right']: 18, marginTop: -24, width: 48, height: 48, borderRadius: 24, border: 0, background: 'rgba(255,255,255,.14)', color: '#fff', cursor: dis ? 'default' : 'pointer', opacity: dis ? 0.25 : 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d={d < 0 ? 'm15 6-6 6 6 6' : 'm9 6 6 6-6 6'} /></svg>
    </button>
  )
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(12,12,14,.95)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', display: 'flex', flexDirection: 'column', userSelect: 'none' }}>
      <div onClick={(e) => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', color: '#fff', fontSize: 13 }}>
        <span title={it.path} style={{ ...ellipsis, fontWeight: 600 }}>{it.how === 'shot' ? 'Screenshot from a tool' : name}</span>
        <span style={{ color: 'rgba(255,255,255,.6)', flexShrink: 0 }}>{i + 1} / {list.length}</span>
        <span style={{ flex: 1 }} />
        {/* transparent pictures: checkerboard (default), dark, or nothing behind them; the choice is shared with the file viewer */}
        <span style={{ display: 'inline-flex', borderRadius: 8, overflow: 'hidden', background: 'rgba(255,255,255,.12)' }}>
          {Object.keys(IMG_BGS).map((k) => <button key={k} type="button" onClick={() => setBg(k)} style={{ ...btn, borderRadius: 0, background: bg === k ? 'rgba(255,255,255,.28)' : 'transparent' }}>{IMG_BGS[k].label}</button>)}
        </span>
        <button type="button" style={btn} onClick={() => window.__caSend && window.__caSend('open-path', { path: src })}>{it.type === 'video' ? 'Play' : 'Open'}</button>
        {remote ? null : <button type="button" style={btn} onClick={() => window.__caSend && window.__caSend('reveal-path', { path: src })}>Show in Finder</button>}
        <button type="button" title="Close (Esc)" style={{ ...btn, padding: '6px 10px' }} onClick={onClose}>✕</button>
      </div>
      <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 84px' }}>
        {shown ? (
          <div onClick={(e) => { e.stopPropagation(); if (it.type === 'video') window.__caSend && window.__caSend('open-path', { path: src }) }} style={{ position: 'relative', maxWidth: '100%', maxHeight: '100%', display: 'flex', cursor: it.type === 'video' ? 'pointer' : 'default' }}>
            <img key={src} src={shown} alt="" draggable={false} style={{ maxWidth: '100%', maxHeight: 'calc(100vh - 170px)', objectFit: 'contain', borderRadius: 8, filter: loading ? 'blur(6px)' : 'none', transition: 'filter .15s', ...(it.type === 'video' ? {} : IMG_BGS[bg].css) }} />
            {it.type === 'video' ? <PlayDot size={64} /> : null}
          </div>
        ) : <span style={{ color: 'rgba(255,255,255,.6)', fontSize: 13 }}>{loading ? 'Loading…' : 'No preview for ' + name}</span>}
        {full === 'x' && it.type !== 'video' ? <span style={{ position: 'absolute', bottom: 8, color: 'rgba(255,255,255,.6)', fontSize: 12 }}>Full size could not be loaded (over 8 MB?): Open shows it</span> : null}
        {list.length > 1 ? <>{side(-1, i === 0)}{side(1, i === list.length - 1)}</> : null}
      </div>
      {list.length > 1 ? (
        <div onClick={(e) => e.stopPropagation()} style={{ display: 'flex', gap: 6, padding: '10px 16px 14px', overflowX: 'auto', justifyContent: list.length * 50 < 900 ? 'center' : 'flex-start' }}>
          {list.map((x, k) => <MediaThumb key={x.how + x.path} it={x} size={44} bare on={k === i} onClick={() => setI(k)} />)}
        </div>
      ) : null}
    </div>
  )
}
function MediaStrip({ items, max = 8 }) {
  const [view, setView] = useStateR(null)
  const seen = new Set(), list = []
  for (const it of items || []) { const k = it && it.how + it.path; if (it && it.path && !seen.has(k)) { seen.add(k); list.push(it) } }
  const open = (k) => { const vis = list.filter((x) => !mediaGone(x)); const at = vis.indexOf(list[k]); if (at >= 0) setView({ vis, at }) } // the preview skips deleted files
  if (!list.length) return null
  const more = list.length - max
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '6px 0 2px' }}>
      {list.slice(0, max).map((it, k) => <MediaThumb key={it.how + it.path} it={it} onClick={() => open(k)} />)}
      {more > 0 ? <div title="Show all" onClick={(e) => { e.stopPropagation(); const k = list.findIndex((x, j) => j >= max && !mediaGone(x)); if (k >= 0) open(k) }} style={{ width: 64, height: 64, borderRadius: 8, border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, color: 'var(--muted-foreground)', cursor: 'pointer' }}>+{more}</div> : null}
      {view ? <MediaViewer list={view.vis} start={view.at} onClose={() => setView(null)} /> : null}
    </div>
  )
}
const IMG_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i
const MD_RE = /\.(md|markdown|mdx)$/i
// Image preview in the file viewer: the backend reads the file as a data URL.
// Background switch like VS Code's image preview: white icons/SVGs disappear on a light checkerboard, so the viewer can flip to dark.
const IMG_BGS = {
  light: { label: 'Light', css: { backgroundColor: '#fff', backgroundImage: 'linear-gradient(45deg,#e5e5e5 25%,transparent 25%,transparent 75%,#e5e5e5 75%),linear-gradient(45deg,#e5e5e5 25%,transparent 25%,transparent 75%,#e5e5e5 75%)', backgroundSize: '16px 16px', backgroundPosition: '0 0,8px 8px' } },
  dark: { label: 'Dark', css: { backgroundColor: '#1e1e1e', backgroundImage: 'linear-gradient(45deg,#2c2c2c 25%,transparent 25%,transparent 75%,#2c2c2c 75%),linear-gradient(45deg,#2c2c2c 25%,transparent 25%,transparent 75%,#2c2c2c 75%)', backgroundSize: '16px 16px', backgroundPosition: '0 0,8px 8px' } },
  none: { label: 'None', css: { background: 'transparent' } },
}
function ExplorerImage({ path }) {
  const [st, setSt] = useStateR(null)
  useEffectR(() => {
    setSt(null)
    const off = window.__caOn && window.__caOn('image-data', (d) => { if (d.path !== path) return; if (d.dataUrl) setSt({ url: d.dataUrl }); else setSt({ error: d.error || 'could not read image' }) })
    window.__caSend && window.__caSend('read-image', { path })
    return () => off && off()
  }, [path])
  const [dim, setDim] = useStateR(null)
  useEffectR(() => setDim(null), [path])
  const [bg, setBgS] = useStateR(() => { try { return IMG_BGS[localStorage.getItem('ca-img-bg')] ? localStorage.getItem('ca-img-bg') : 'light' } catch (e) { return 'light' } })
  const setBg = (v) => { setBgS(v); try { localStorage.setItem('ca-img-bg', v) } catch (e) {} }
  const isSvg = /\.svg$/i.test(path)
  // tiny icons (16–24px SVGs) are unreadable at natural size: show vectors at least 160px, they scale cleanly
  const small = isSvg && dim && Math.max(dim[0], dim[1]) < 160
  const scale = small ? 160 / Math.max(dim[0], dim[1] || 1) : 1
  // toolbar pinned to the top of the viewer, image centered in the space below it
  return (
    <div style={{ position: 'absolute', inset: 0, background: 'var(--background)', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px', borderBottom: '1px solid var(--border)', fontSize: 12, color: 'var(--muted-foreground)', flexShrink: 0 }}>
        <span style={{ flex: 1 }}>{dim ? dim[0] + ' × ' + dim[1] + (small ? ' (zoomed)' : '') : ''}</span>
        <span>Background</span>
        <span style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden' }}>
          {Object.keys(IMG_BGS).map((k) => (
            <span key={k} onClick={() => setBg(k)} title={'Background: ' + IMG_BGS[k].label}
              style={{ padding: '2px 8px', cursor: 'pointer', background: bg === k ? 'var(--muted)' : 'transparent', color: bg === k ? 'var(--foreground)' : undefined, fontWeight: bg === k ? 600 : 400 }}>{IMG_BGS[k].label}</span>
          ))}
        </span>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, overflow: 'auto' }}>
        {!st ? <span style={{ fontSize: 13, color: 'var(--muted-foreground)' }}>Loading image…</span>
          : st.error ? <span style={{ fontSize: 13, color: '#b91c1c' }}>{st.error}</span>
          : <img src={st.url} alt="" onLoad={(e) => setDim([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
            style={{ maxWidth: '100%', maxHeight: '100%', width: small ? Math.round(dim[0] * scale) : undefined, height: small ? Math.round(dim[1] * scale) : undefined, objectFit: 'contain', borderRadius: 6, border: '1px solid var(--border)', ...IMG_BGS[bg].css }} />}
      </div>
    </div>
  )
}
// Agents talking to each other (Claude Code's SendMessage between sessions). In: a message card with who sent it.
// Out: the agent's SendMessage call as a "sent to" card; the result says who got it ("“summary” → Chat · abc (…)").
const MailIcon = ({ size = 15 }) => <svg {...svgProps(size)}><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m4 7 8 6 8-6" /></svg>
const SendIcon = ({ size = 15 }) => <svg {...svgProps(size)}><path d="M21 3 10.5 13.5" /><path d="M21 3l-6.5 18-4-7.5L3 9.5 21 3z" /></svg>
// agent_message of Agent Desk's own MCP server: a message that reaches the other agent even when its session is closed
const isAgentMsg = (n) => n === 'mcp__agent-desk-schedules__agent_message'
const peerWho = (s) => (!s || /^(uds:|bridge:|local_|session_|[0-9a-f]{8}-[0-9a-f]{4}-)/i.test(s) ? 'another session' : s)
function PeerNote({ m, out }) {
  let inp = {}
  if (out) { try { inp = JSON.parse(m.input || '{}') } catch (e) {} }
  // who got it: the name the backend knows for that address, else the name in the result ("“summary” → Chat · abc (…)"), never a socket path
  const rawTo = out ? m.toName || (((/→\s*([^;(\n]+?)\s*(?:[;(]|$)/m.exec(m.result || '') || [])[1] || '').trim()) || inp.to || inp.recipient : ''
  const who = out ? agentFor(m.toCwd, rawTo) : agentFor(m.cwd, m.name)
  const label = who ? dName(who) : peerWho(out ? rawTo : m.name || m.from)
  const body = out ? String(inp.message || inp.content || '') : String(m.text || '')
  const title = out ? String(inp.summary || '') : ''
  const long = body.length > 900 || body.split('\n').length > 14
  const [open, setOpen] = useStateR(!out && !long)
  const sending = out && m.result == null, failed = out && m.error
  const time = m.ts ? new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''
  const tip = out ? String(inp.to || '') : [m.name && m.name !== label ? 'Session: ' + m.name : '', m.from, m.mode ? 'Mode: ' + m.mode : ''].filter(Boolean).join('\n')
  const avatar = who ? <AgentAvatar p={who} size={28} /> : <span style={{ width: 28, height: 28, borderRadius: 14, background: T.muted, color: T.mute, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><MailIcon size={14} /></span>
  const bubble = { borderRadius: 14, border: '1px solid ' + T.border, background: out ? 'transparent' : T.card, padding: '8px 14px', fontSize: 14, minWidth: 0 }
  if (!out) return (
    // a message from another agent: like a chat line from a person, its avatar and name, then what it said
    <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', margin: '8px 0', maxWidth: '92%' }}>
      <div style={{ flexShrink: 0, marginTop: 2 }}>{avatar}</div>
      <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div title={tip} style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 12.5, color: T.mute }}>
          <span style={{ ...ellipsis, color: 'var(--foreground)', fontWeight: 600, fontSize: 13.5 }}>{label}</span>
          <span style={{ flexShrink: 0 }}>{time}</span>
        </div>
        <div style={bubble}>
          {open ? <ChatMarkdown content={body} /> : <div style={{ ...ellipsis, color: T.mute }}>{body.replace(/\s+/g, ' ').slice(0, 200)}</div>}
          {long ? <button type="button" onClick={() => setOpen(!open)} style={{ border: 0, background: 'transparent', padding: 0, marginTop: 4, color: T.mute, cursor: 'pointer', fontSize: 12.5, font: 'inherit' }}>{open ? 'Show less' : 'Show all'}</button> : null}
        </div>
      </div>
    </div>
  )
  return (
    // the agent's own message to another agent: a quiet line on the right, "To <avatar> name · summary", opened for the text
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, margin: '6px 0' }}>
      <div role="button" tabIndex={0} onClick={() => setOpen(!open)} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(!open) }} title={tip}
        style={{ display: 'flex', alignItems: 'center', gap: 7, maxWidth: '88%', cursor: 'pointer', userSelect: 'none', fontSize: 12.5, color: failed ? '#dc2626' : T.mute, padding: '3px 4px' }}>
        <span style={{ display: 'flex', flexShrink: 0 }}><SendIcon size={13} /></span>
        <span style={{ flexShrink: 0 }}>{sending ? 'Sending to' : failed ? 'Could not send to' : 'To'}</span>
        {who ? <AgentAvatar p={who} size={18} /> : null}
        <span style={{ ...ellipsis, minWidth: 0 }}><span style={{ color: 'var(--foreground)', fontWeight: 600 }}>{label}</span>{title ? ' · ' + title : ''}</span>
        {time ? <span style={{ flexShrink: 0 }}>{time}</span> : null}
        <span style={{ flexShrink: 0, fontSize: 11 }}>{open ? 'Hide' : 'Show'}</span>
      </div>
      {open ? <div style={{ ...bubble, maxWidth: '88%' }}>{body ? <ChatMarkdown content={body} /> : null}{failed && m.result ? <div style={{ fontSize: 12.5, color: '#dc2626' }}>{String(m.result).slice(0, 400)}</div> : null}</div> : null}
    </div>
  )
}
const Item = memo(function Item({ m, generating }) {
  if (m.kind === 'interrupt') return <div style={{ fontSize: 12.5, color: 'var(--muted-foreground)', margin: '2px 0', display: 'flex', alignItems: 'center', gap: 6 }}><svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3" fill="currentColor" /></svg>Stopped</div>
  // what Claude answers to a turn that had nothing to do after a Stop: a quiet line, not a reply
  if (m.role === 'assistant' && m.kind === 'text' && /^\s*No response requested\.?\s*$/.test(m.text || '')) return <div style={{ fontSize: 12.5, color: 'var(--muted-foreground)', margin: '2px 0' }}>Nothing to answer</div>
  if (m.kind === 'peer') return <PeerNote m={m} />
  if (m.kind === 'tool' && (m.name === 'SendMessage' || isAgentMsg(m.name))) return <PeerNote m={m} out />
  if (m.kind === 'tool') {
    const msg = { id: m.id, toolCallId: m.id, toolName: m.name, toolLabel: m.summary, toolInput: m.input, toolOutput: m.result == null ? undefined : m.result, toolError: m.error ? (m.result || true) : undefined, toolDone: m.done, toolStats: m.stats, media: m.media, toolAgentId: m.agentId, timestamp: m.ts }
    return <CCTool msg={msg} generating={m.result === null} />
  }
  if (m.kind === 'thinking') return <ChatThinking thinking={m.text} />
  if (m.kind === 'bgnote') return <BgNote m={m} />
  if (m.kind === 'compact') return <CompactNote m={m} />
  if (m.role === 'user' && /<command-name>|<local-command-stdout>/.test(m.text || '')) {
    // Claude Code's own slash commands come back from the session as tagged text (<command-name>…, <local-command-stdout>…):
    // a command shows as the line the user typed, its result as one quiet line. /model has no line of its own, its result says it all.
    const tag = (n) => { const r = new RegExp('<' + n + '>([\\s\\S]*?)</' + n + '>').exec(m.text); return r ? r[1].trim() : '' }
    const cmd = tag('command-name'), args = tag('command-args')
    const line = tag('local-command-stdout').replace(/\u001b\[[0-9;]*m/g, '').replace(/^Set model to `?[^`(]*\(([^)]+)\)`?\s*$/, 'Set model to $1').replace(/`/g, '').trim()
    return (
      <>
        {cmd && cmd !== '/model' ? <div style={{ display: 'flex', justifyContent: 'flex-end' }}><div style={{ maxWidth: '88%', minWidth: 0 }}><ChatUserMessage content={cmd + (args ? ' ' + args : '')} /></div></div> : null}
        {line ? <div style={{ fontSize: 13, color: 'var(--muted-foreground)', margin: '4px 0' }}>{line}</div> : null}
      </>
    )
  }
  if (m.role === 'user' && /^\s*<task-notification>/.test(m.text || '')) {
    // Claude Code tells the session a background task ended (as a user message): show one quiet line instead of the raw XML
    const tag = (n) => { const r = new RegExp('<' + n + '>([\\s\\S]*?)</' + n + '>').exec(m.text); return r ? r[1].trim() : '' }
    const st = tag('status')
    const label = { completed: 'done', stopped: 'stopped', failed: 'failed', killed: 'stopped' }[st] || st
    return <div style={{ fontSize: 12, color: 'var(--muted-foreground)', margin: '2px 0 2px 28px' }} title={tag('summary') + '\n' + tag('note')}>● Background task {tag('task-id')} {label}{tag('summary') ? ' — ' + tag('summary') : ''}</div>
  }
  if (m.role === 'user') {
    // images attached with "@/path/to/image.png" (saved by the app) come back from the session as plain text: show them as pictures
    const paths = []
    const text = String(m.text || '').replace(/(?:^|\s)@(\/\S+\.(?:png|jpe?g|gif|webp))(?=\s|$)/gi, (all, p) => { paths.push(p); return ' ' }).trim()
    const shots = [...(m.images || []), ...paths]
    return (
      <div>
        {shots.length ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end', margin: '0 16px ' + (text ? '-28px' : '0') }}>{shots.map((x, i) => <ChatImage key={i} src={x} />)}</div> : null}
        {text ? <div style={{ display: 'flex', justifyContent: 'flex-end' }}><div style={{ maxWidth: '88%', minWidth: 0 }}><ChatUserMessage content={text} /></div></div> : null}
      </div>
    )
  }
  // markdown pictures that point at a local file (![x](/abs/path.png)) can't load in the webview: read them through the backend, keep them where Claude put them
  const parts = String(m.text || '').split(/(!\[[^\]]*\]\(\/[^)\s]+\.(?:png|jpe?g|gif|webp)\))/i)
  return (
    <>
      {parts.map((t, i) => {
        const mm = /^!\[[^\]]*\]\((\/[^)\s]+)\)$/.exec(t)
        if (mm) return <div key={i} style={{ margin: '4px 0' }}><ChatImage src={mm[1]} /></div>
        return t.trim() ? <ChatMarkdown key={i} content={t} /> : null
      })}
    </>
  )
})

// ── Settings page: defaults for every session, and Claude Code itself
function SettingsPage({ ctx, settings, cc, run }) {
  const win = (settings && settings.compactWindow) || 0
  const head = { margin: 0, fontSize: 13, fontWeight: 600, color: T.mute }
  const card = { borderRadius: 14, background: T.card, border: '1px solid ' + T.border, padding: '16px 20px' }
  return (
    <div style={{ height: '100%', overflowY: 'auto', background: T.bg }}>
      <div style={{ maxWidth: 760, margin: '0 auto', padding: '36px 32px 48px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <h1 style={{ margin: '0 0 12px', fontSize: 22, fontWeight: 700, letterSpacing: '-.01em' }}>Settings</h1>
        <h2 style={head}>Sessions</h2>
        <div style={{ ...card, display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 3 }}>
            <label htmlFor="ad-compact" style={{ fontSize: 14.5, fontWeight: 600 }}>Auto-compact at</label>
            <span style={{ fontSize: 12.5, color: T.mute }}>For every session. A session can set its own in its Context card.</span>
          </div>
          <select id="ad-compact" value={win} disabled={!settings} onChange={(e) => ctx.ipc.send('settings-set', { compactWindow: Number(e.target.value) })} style={{ font: 'inherit', fontSize: 13.5, color: 'inherit', background: T.bg, border: '1px solid ' + T.border, borderRadius: 8, padding: '6px 8px', cursor: 'pointer', minWidth: 150 }}>
            <option value={0}>Auto (by model)</option>
            {CTX_WINDOWS.map((v) => <option key={v} value={v}>{fmtTok(v)}</option>)}
          </select>
        </div>
        <h2 style={{ ...head, marginTop: 16 }}>Claude Code</h2>
        <ClaudeCodeSection ctx={ctx} cc={cc} run={run} auto={!settings || settings.autoUpdate !== false} />
      </div>
    </div>
  )
}
// the installed version, whether a newer one is out, and an Update button (`claude update`)
function ClaudeCodeSection({ ctx, cc, run, auto }) {
  const [more, setMore] = useStateR(false)
  const upd = !!(run && run.running) || !!(cc && cc.updating)
  const state = !cc || (cc.checking && !cc.current) ? 'checking' : !cc.current ? 'missing' : cc.available ? 'available' : cc.error ? 'error' : 'current'
  const tone = state === 'available' ? '#b45309' : state === 'error' || state === 'missing' ? '#b42318' : state === 'current' ? '#15803d' : T.mute
  const note = { checking: 'Checking…', missing: 'Claude Code was not found on this Mac', error: cc && cc.error, available: cc && 'Version ' + cc.latest + ' is available', current: 'Up to date' }[state]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <style>{'.ca-spin{width:14px;height:14px;flex-shrink:0;border-radius:50%;border:2px solid var(--border);border-top-color:#d97706;animation:ca-rot .8s linear infinite}@keyframes ca-rot{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){.ca-spin{animation:none}}.ca-link:hover{color:var(--foreground)!important}.ca-link:focus-visible{outline:2px solid var(--nonla-brand);outline-offset:2px;border-radius:6px}'}</style>
        <div style={{ borderRadius: 14, background: T.card, border: '1px solid ' + (state === 'available' ? 'rgba(217,119,6,.45)' : T.border), padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <span aria-hidden style={{ width: 44, height: 44, flexShrink: 0, borderRadius: 12, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: '#d97757', color: '#fff' }}>
              <svg {...svgProps(22)}><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" /></svg>
            </span>
            <div style={{ flex: 1, minWidth: 200, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-.01em', fontVariantNumeric: 'tabular-nums' }}>{cc && cc.current ? cc.current : '–'}</span>
              <span role="status" aria-live="polite" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13.5, color: tone }}>
                {state === 'checking' || upd ? <span className="ca-spin" aria-hidden /> : <span aria-hidden style={{ width: 7, height: 7, borderRadius: 4, background: tone }} />}
                {upd ? 'Updating…' : note}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {state === 'available' || upd
                ? <Button type="primary" disabled={upd} onClick={() => { setMore(false); ctx.ipc.send('claude-update-run', {}) }}>{upd ? 'Updating…' : 'Update to ' + cc.latest}</Button>
                : <Button disabled={state === 'checking'} onClick={() => ctx.ipc.send('claude-update-check', {})}>Check for updates</Button>}
            </div>
          </div>
          {run && (run.running || run.error) ? (
            <div style={{ borderTop: '1px solid ' + T.border, paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {run.error ? <div style={{ fontSize: 13.5, color: '#b42318' }}>{run.error}</div> : null}
              {run.text ? (
                <div>
                  <button type="button" className="ca-link" aria-expanded={more || !!run.error} onClick={() => setMore(!more)} style={{ padding: 0, border: 0, background: 'none', cursor: 'pointer', color: T.mute, fontSize: 12 }}>{more || run.error ? 'Hide details' : 'Show details'}</button>
                  {more || run.error ? <pre style={{ margin: '8px 0 0', maxHeight: 180, overflow: 'auto', padding: 10, borderRadius: 8, background: T.muted, color: T.fg, fontFamily: MONO, fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{run.text}</pre> : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {run && run.done ? <div role="status" style={{ borderTop: '1px solid ' + T.border, paddingTop: 14, fontSize: 13.5, color: T.mute }}>Updated to {run.version}. Agents that are already running switch to it when they restart.</div> : null}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 12.5, color: T.mute }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}><input type="checkbox" checked={!!auto} onChange={(e) => ctx.ipc.send('settings-set', { autoUpdate: e.target.checked })} />Update automatically when no agent is replying</label>
          {cc && cc.checkedAt ? <span>Checked {ago(cc.checkedAt) === 'just now' ? 'just now' : ago(cc.checkedAt) + ' ago'}</span> : null}
          <button type="button" className="ca-link" onClick={() => ctx.ipc.send('open-url', { url: 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md' })} style={{ padding: 0, border: 0, background: 'none', cursor: 'pointer', color: T.mute, font: 'inherit' }}>Release notes</button>
        </div>
    </div>
  )
}
// ── Claude accounts page: the Default login and the profiles, one of them active for every local agent
// stable per profile, so an account looks the same in the sidebar and on its card
// Default account avatars: simple warm marks, one per account. The Default login gets the first; the others pick one from
// their id and skip one already taken, so two accounts never look alike (until there are more accounts than marks).
const ACC_LOOKS = [
  { bg: '#d97757', art: <g stroke="#fff8f0" strokeWidth="2.6" strokeLinecap="round">{[0, 45, 90, 135, 180, 225, 270, 315].map((d, i) => <path key={d} d={i % 2 ? 'M16 12V9' : 'M16 12V6.5'} transform={'rotate(' + d + ' 16 16)'} />)}</g> },
  { bg: '#6f8b62', art: <g fill="#f4f7ec">{[0, 60, 120, 180, 240, 300].map((d) => <ellipse key={d} cx="16" cy="10" rx="3" ry="4.6" transform={'rotate(' + d + ' 16 16)'} />)}<circle cx="16" cy="16" r="2.6" fill="#e8b04b" /></g> },
  { bg: '#5b87b8', art: <g fill="none" stroke="#eef5fc" strokeWidth="2.4" strokeLinecap="round"><path d="M7 12q4.5-4 9 0t9 0" /><path d="M7 17q4.5-4 9 0t9 0" /><path d="M7 22q4.5-4 9 0t9 0" /></g> },
  { bg: '#8268a8', art: <g><ellipse cx="16" cy="16" rx="11" ry="4.6" fill="none" stroke="#f3eefb" strokeWidth="1.8" transform="rotate(-28 16 16)" /><circle cx="16" cy="16" r="5" fill="#f3eefb" /><circle cx="24.6" cy="10" r="2.2" fill="#f2c56b" /></g> },
  { bg: '#c08a3e', art: <g fill="#fff6e3"><path d="M9 21a7 7 0 0 1 14 0z" /><g stroke="#fff6e3" strokeWidth="2.2" strokeLinecap="round"><path d="M16 7.5v3" /><path d="m8.5 11 2 2" /><path d="m23.5 11-2 2" /><path d="M7 25h18" /></g></g> },
  { bg: '#b95f7c', art: <g fill="#fdf0f3"><path d="M14 6c.8 5.6 2.4 7.2 8 8-5.6.8-7.2 2.4-8 8-.8-5.6-2.4-7.2-8-8 5.6-.8 7.2-2.4 8-8z" /><path d="M23 19c.4 2.8 1.2 3.6 4 4-2.8.4-3.6 1.2-4 4-.4-2.8-1.2-3.6-4-4 2.8-.4 3.6-1.2 4-4z" /></g> },
]
const accLook = (id, list) => {
  if (id === 'default') return ACC_LOOKS[0]
  const n = ACC_LOOKS.length - 1, taken = new Set()
  for (const x of list || []) {
    let h = 0; for (const c of x.id) h = (h * 31 + c.charCodeAt(0)) >>> 0
    let k = h % n
    while (taken.has(k) && taken.size < n) k = (k + 1) % n
    taken.add(k)
    if (x.id === id) return ACC_LOOKS[k + 1]
  }
  return ACC_LOOKS[1]
}
// Google's "G", in colour when the profile is signed in to Google and grey when it is not
const GoogleG = ({ on }) => (
  <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden style={{ flexShrink: 0, filter: on ? 'none' : 'grayscale(1)', opacity: on ? 1 : 0.55 }}>
    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z" />
    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z" />
    <path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84z" />
    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.18 7.06l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z" />
  </svg>
)
function AccAvatar({ x, list, size = 40 }) {
  const look = accLook(x.id, list)
  return <svg aria-hidden width={size} height={size} viewBox="0 0 32 32" style={{ flexShrink: 0, display: 'block' }}><circle cx="16" cy="16" r="16" fill={look.bg} />{look.art}</svg>
}
// the 5-hour and weekly limits of one account, as reported by its latest reply
function AccUsage({ usage }) {
  const now = Date.now() / 1000
  const ks = usage && usage.windows ? ['five_hour', 'seven_day'].filter((k) => usage.windows[k]) : []
  if (!ks.length) return <div style={{ fontSize: 12.5, color: T.mute }}>No usage yet.</div>
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '12px 28px' }}>
        {ks.map((k) => {
          const w = usage.windows[k], old = w.resetsAt && w.resetsAt < now, u = old ? 0 : w.utilization || 0
          return (
            <div key={k}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 12.5, marginBottom: 6 }}>
                <span style={{ flex: 1 }}>{windowLabel(k)}</span>
                <span style={{ color: T.mute, fontVariantNumeric: 'tabular-nums' }}>{Math.round(u * 100)}%</span>
              </div>
              <div role="progressbar" aria-label={windowLabel(k)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(u * 100)} style={{ height: 4, borderRadius: 2, background: T.muted, overflow: 'hidden' }}>
                <div style={{ width: Math.min(100, u * 100) + '%', height: '100%', borderRadius: 2, background: usageColor(u) }} />
              </div>
              {!old && w.resetsAt ? <div style={{ fontSize: 11.5, color: T.mute, marginTop: 5 }}>{fmtReset(w.resetsAt)}</div> : null}
            </div>
          )
        })}
      </div>
      {usage.at ? <div style={{ fontSize: 11.5, color: T.mute, marginTop: 10 }}>Updated {ago(usage.at) === 'just now' ? 'just now' : ago(usage.at) + ' ago'}</div> : null}
    </div>
  )
}
// A sign-in that is running (`claude auth login` in a PTY): a browser window approves it, a code may be pasted here
function AccLogin({ ctx, run, onRetry }) {
  const [code, setCode] = useStateR('')
  const [more, setMore] = useStateR(false)
  const url = ((run.text || '').match(/https:\/\/\S+/) || [])[0]
  const send = () => { if (!code.trim()) return; ctx.ipc.send('claude-fix-input', { data: code.trim() + '\r' }); setCode('') }
  return (
    <div role="status" aria-live="polite" style={{ borderTop: '1px solid ' + T.border, paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
      {run.running ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span className="ca-spin" aria-hidden />
          <span style={{ flex: 1, minWidth: 180, fontSize: 13.5 }}>Approve in the browser window…</span>
          {url ? <Button size="small" onClick={() => ctx.ipc.send('open-url', { url })}>Open sign-in page</Button> : null}
          <Button size="small" onClick={() => ctx.ipc.send('claude-fix-cancel', {})}>Cancel</Button>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 180, fontSize: 13.5, color: '#b42318' }}>{run.error || 'Sign in did not finish.'}</span>
          <Button size="small" onClick={onRetry}>Try again</Button>
        </div>
      )}
      {run.running ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ flex: 1, minWidth: 0 }}><Input size="small" aria-label="Code from the sign-in page" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code, if the page shows one" onPressEnter={send} /></div>
            <Button size="small" disabled={!code.trim()} onClick={send}>Submit</Button>
          </div>
          <div style={{ fontSize: 12, color: T.mute }}>A 6-digit verification code goes on the claude.ai page, not here.</div>
        </div>
      ) : null}
      {run.text ? (
        <div>
          <button type="button" className="ca-link" aria-expanded={more} onClick={() => setMore(!more)} style={{ padding: 0, border: 0, background: 'none', cursor: 'pointer', color: T.mute, fontSize: 12 }}>{more ? 'Hide details' : 'Show details'}</button>
          {more ? <pre style={{ margin: '8px 0 0', maxHeight: 140, overflow: 'auto', padding: 10, borderRadius: 8, background: T.muted, color: T.fg, fontFamily: MONO, fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{run.text}</pre> : null}
        </div>
      ) : null}
    </div>
  )
}
function ClaudeAccountsPage({ ctx, cprof, usage, run, onSignIn }) {
  const [adding, setAdding] = useStateR(false)
  const [name, setName] = useStateR('')
  const [ren, setRen] = useStateR(null) // id of the profile being renamed
  const active = cprof.active || 'default'
  const signing = !!(run && run.kind === 'login' && run.running)
  const accounts = [{ id: 'default', ...(cprof.dflt || { loggedIn: null }), name: (cprof.dflt && cprof.dflt.email) || 'Claude account' }, ...cprof.list]
  // who is signed in changes outside the app too (a Terminal, another window): look again on open and on focus
  useEffectR(() => {
    const look = () => ctx.ipc.send('claude-profiles', { fresh: true })
    look(); window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [])
  const add = () => { ctx.ipc.send('claude-profile-add', { name: name.trim() }); setName(''); setAdding(false) }
  const confirmDelete = (x) => Modal.confirm({
    title: 'Delete "' + x.name + '"?',
    content: 'Its login and folder are removed from this Mac. Your sessions are kept.',
    okText: 'Delete', cancelText: 'Cancel', okButtonProps: { danger: true }, onOk: () => ctx.ipc.send('claude-profile-delete', { id: x.id }),
  })
  const card = (x) => {
    const on = x.id === active, own = x.id === 'default'
    const mine = run && run.kind === 'login' && (run.profile || 'default') === x.id ? run : null
    const out = x.loggedIn === false
    return (
      <div key={x.id} className="ca-acc" aria-current={on ? 'true' : undefined} style={{ borderRadius: 14, background: T.card, border: '1px solid ' + (on ? '#16a34a' : T.border), boxShadow: on ? '0 0 0 3px rgba(22,163,74,.10)' : 'none', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <AccAvatar x={x} list={cprof.list} />
          <div style={{ flex: 1, minWidth: 200, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              {ren === x.id ? (
                <input autoFocus defaultValue={x.name} aria-label="Account name" maxLength={40}
                  style={{ minWidth: 0, width: 240, padding: '2px 8px', margin: '-3px 0 -3px -9px', border: '1px solid ' + T.border, borderRadius: 6, background: T.bg, color: T.fg, font: 'inherit', fontSize: 15, fontWeight: 600, outline: 'none' }}
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== x.name) ctx.ipc.send('claude-profile-rename', { id: x.id, name: v }); setRen(null) }}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); else if (e.key === 'Escape') { e.target.value = x.name; e.target.blur() } }} />
              ) : <span style={{ fontSize: 15, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.name}</span>}
              {on ? <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600, padding: '2px 9px', borderRadius: 999, background: 'rgba(34,197,94,.14)', color: '#15803d' }}><span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: '#16a34a' }} />Active</span> : null}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: T.mute, minWidth: 0 }}>
              {x.loggedIn === null ? <span>Checking…</span>
                : out ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#b42318' }}><span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: '#dc2626' }} />Signed out</span>
                : x.email && x.email !== x.name ? <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.email}</span> : !x.plan ? <span>Signed in</span> : null}
              {x.loggedIn && x.plan ? <span style={{ flexShrink: 0, fontSize: 11.5, fontWeight: 600, padding: '1px 8px', borderRadius: 6, background: T.muted, color: T.fg }}>{x.plan}</span> : null}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {mine && mine.running ? null
              : out ? <Button size="small" type="primary" disabled={signing} onClick={() => onSignIn(x.id)}>Sign in</Button>
              : !on && x.loggedIn ? <Button size="small" onClick={() => { ctx.ipc.send('claude-profile-use', { id: x.id }); message.success('Now using ' + x.name) }}>Use this account</Button>
              : null}
            {own ? null : (
              <Dropdown trigger={['click']} placement="bottomRight" menu={{
                items: [
                  { key: 'rename', label: 'Rename', icon: <Icon name="pen" size={14} /> },
                  ...(x.loggedIn ? [{ key: 'signin', label: 'Sign in again', icon: <Icon name="refresh" size={14} />, disabled: signing }] : []),
                  { type: 'divider' },
                  { key: 'delete', label: 'Delete account', icon: <Icon name="trash" size={14} />, danger: true },
                ],
                onClick: ({ key }) => { if (key === 'rename') setRen(x.id); else if (key === 'signin') onSignIn(x.id); else if (key === 'delete') confirmDelete(x) },
              }}>
                <button type="button" className="ca-iconbtn" aria-label={'More actions for ' + x.name} style={{ width: 30, height: 30, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0, border: 0, borderRadius: 8, background: 'transparent', color: T.mute, cursor: 'pointer' }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
                </button>
              </Dropdown>
            )}
          </div>
        </div>
        {mine ? <AccLogin ctx={ctx} run={mine} onRetry={() => onSignIn(x.id)} />
          : !out && x.loggedIn ? <div style={{ borderTop: '1px solid ' + T.border, paddingTop: 14 }}><AccUsage usage={usage[x.id]} /></div> : null}
      </div>
    )
  }
  return (
    <div style={{ height: '100%', overflowY: 'auto', background: T.bg }}>
      <style>{'.ca-spin{width:14px;height:14px;flex-shrink:0;border-radius:50%;border:2px solid var(--border);border-top-color:#d97706;animation:ca-rot .8s linear infinite}@keyframes ca-rot{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){.ca-spin{animation:none}}.ca-iconbtn:hover{background:var(--muted)!important;color:var(--foreground)!important}.ca-iconbtn:focus-visible,.ca-link:focus-visible{outline:2px solid var(--nonla-brand);outline-offset:2px;border-radius:6px}.ca-link:hover{color:var(--foreground)!important}'}</style>
      <div style={{ maxWidth: 760, margin: '0 auto', padding: '36px 32px 48px', display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: '-.01em' }}>Claude accounts</h1>
            <p style={{ margin: '4px 0 0', fontSize: 13.5, color: T.mute }}>Agents on this Mac use the active account.</p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Tooltip title="Refresh"><Button type="icon" aria-label="Refresh accounts" icon={<Icon name="refresh" size={15} />} onClick={() => ctx.ipc.send('claude-profiles', { fresh: true })} /></Tooltip>
            <Button type="primary" disabled={adding} icon={<Icon name="add" size={14} />} onClick={() => setAdding(true)}>Add account</Button>
          </div>
        </div>
        {adding ? (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{ flex: 1, minWidth: 0 }}><Input autoFocus aria-label="Account name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="Account name, such as Work" onPressEnter={add} /></div>
            <Button onClick={() => { setAdding(false); setName('') }}>Cancel</Button>
            <Button type="primary" disabled={signing} onClick={add}>Continue</Button>
          </div>
        ) : null}
        {accounts.map(card)}
      </div>
    </div>
  )
}

// Claude Code missing or not signed in on this Mac: without it no agent here can answer, so say it on top of everything and offer the fix
function ClaudeSetup({ ctx, status, run, onStart, onCopy, profile = 'default', profileName = '' }) {
  const [code, setCode] = useStateR('')
  const out = useRefR(null)
  useEffectR(() => { const el = out.current; if (el) el.scrollTop = el.scrollHeight }, [run && run.text])
  if (!status || (status.installed && status.loggedIn !== false)) return null
  const install = !status.installed
  const kind = install ? 'install' : 'login'
  const own = profile !== 'default' // a Claude profile of its own: its folder is not in the command line, so there is no command to copy
  const cmd = install ? status.cmd : own ? '' : 'claude auth login'
  const mine = run && run.kind === kind && (install || (run.profile || 'default') === profile) ? run : null
  const busy = !!(mine && mine.running)
  const sendCode = () => { ctx.ipc.send('claude-fix-input', { data: code + '\r' }); setCode('') }
  return (
    <div role="alert" style={{ flexShrink: 0, maxHeight: '60%', overflowY: 'auto', padding: '14px 18px', borderBottom: '1px solid #f0b43c', background: 'color-mix(in srgb, #f0b43c 16%, var(--background))', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontWeight: 700, fontSize: 15 }}>{install ? 'Claude Code is not installed on this Mac' : own ? 'The Claude profile "' + profileName + '" is not signed in' : 'Claude Code is not signed in'}</div>
      <div style={{ fontSize: 13.5, maxWidth: 760 }}>{install
        ? 'Agent Desk runs your agents with the Claude Code command line tool, so agents on this Mac cannot answer until it is installed. Having the Claude desktop app is not enough.'
        : own ? 'Agents that use this profile cannot answer until you sign in with its Claude account. A browser window opens to approve it.'
        : 'Agents on this Mac cannot answer until you sign in with your Claude account. A browser window opens to approve it.'}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {cmd ? <code style={{ fontFamily: MONO, fontSize: 13, padding: '5px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--background)', userSelect: 'all' }}>{cmd}</code> : null}
        {cmd ? <Tooltip title="Copy"><Button type="icon" aria-label="Copy command" icon={<Icon name="copy" size={16} />} onClick={() => onCopy(cmd)} /></Tooltip> : null}
        <Button type="primary" disabled={busy} onClick={() => { onStart(kind); ctx.ipc.send('claude-fix', { kind, profile }) }}>{busy ? (install ? 'Installing…' : 'Signing in…') : (install ? 'Install' : 'Sign in')}</Button>
        {busy ? <Button onClick={() => ctx.ipc.send('claude-fix-cancel', {})}>Cancel</Button> : <Button onClick={() => ctx.ipc.send('claude-check', { profile })}>Check again</Button>}
      </div>
      {mine && (mine.text || busy || mine.error) ? (
        <pre ref={out} style={{ margin: 0, flexShrink: 0, maxHeight: 150, overflow: 'auto', padding: 10, borderRadius: 8, background: '#111827', color: '#e5e7eb', fontFamily: MONO, fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{(mine.text || '').trim() || (busy ? 'Starting…' : '')}</pre>
      ) : null}
      {mine && mine.error ? <div style={{ fontSize: 13, color: '#dc2626' }}>{mine.error}.{cmd ? ' You can also run the command above in Terminal, then click Check again.' : ''}</div> : null}
      {busy && !install ? (
        <div style={{ display: 'flex', gap: 8, maxWidth: 520 }}>
          <div style={{ flex: 1, minWidth: 0 }}><Input size="small" value={code} onChange={(e) => setCode(e.target.value)} placeholder="If it asks for a code, paste it here" onPressEnter={sendCode} /></div>
          <Button size="small" onClick={sendCode}>Send ⏎</Button>
        </div>
      ) : null}
    </div>
  )
}

// ── Scheduled tasks page: a prompt sent to an agent at the times its cron lines give (the timer is in the backend)
const CRON_PRESETS = [
  ['Every day 08:00', ['0 8 * * *']],
  ['Weekdays 09:00', ['0 9 * * 1-5']],
  ['08:00 and 17:00 daily', ['0 8,17 * * *']],
  ['Mondays 08:30', ['30 8 * * 1']],
  ['Every hour', ['0 * * * *']],
]
const RUN_LOOK = {
  waiting: ['Waiting for the agent', '#a16207', 'rgba(161,98,7,.12)'],
  running: ['Running', '#c2603e', 'rgba(217,119,87,.14)'],
  done: ['Done', '#15803d', 'rgba(21,128,61,.12)'],
  error: ['Failed', '#b91c1c', 'rgba(185,28,28,.10)'],
  missed: ['Missed', 'var(--muted-foreground)', 'var(--muted)'],
  skipped: ['Skipped', 'var(--muted-foreground)', 'var(--muted)'],
}
const DAYS3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const hm = (d) => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
// "Today 17:00", "Tomorrow 08:00", "Thu 1 Jan 08:00"
const whenText = (t) => {
  if (!t) return ''
  const d = new Date(t), now = new Date()
  const day0 = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day0(d) - day0(now)) / 86400000)
  const lead = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : DAYS3[d.getDay()] + ' ' + d.getDate() + ' ' + d.toLocaleString('en', { month: 'short' })
  return lead + ' ' + hm(d)
}
const inText = (t) => {
  const m = Math.round((t - Date.now()) / 60000)
  if (m < 1) return 'now'
  if (m < 60) return 'in ' + m + ' min'
  if (m < 1440) return 'in ' + Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '')
  return 'in ' + Math.round(m / 1440) + ' d'
}
const ClockIcon = ({ size = 18 }) => <svg {...svgProps(size)}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
// what a task does with a time it missed (the backend's t.missed)
const MISSED_OPTS = [
  { value: 'run', label: 'Run once when back', hint: 'Runs the latest missed time once, never once per missed time. Not when the next run is under an hour away, and not past 12 hours late.' },
  { value: 'ask', label: 'Ask me', hint: 'Only notifies you. Run now on the task does it.' },
  { value: 'skip', label: 'Skip it', hint: 'Waits for the next time. You still get a notification.' },
]
const RunPill = ({ r }) => {
  const k = RUN_LOOK[r.status] || RUN_LOOK.missed
  return <span title={r.error || r.note || ''} style={{ flexShrink: 0, fontSize: 11.5, fontWeight: 500, padding: '2px 9px', borderRadius: 999, color: k[1], background: k[2] }}>{r.status === 'waiting' && r.busy ? 'Waiting · agent busy' : k[0]}</span>
}

function ScheduleEditor({ ctx, draft, setDraft, people, onClose }) {
  const [preview, setPreview] = useStateR({ errors: [], texts: [], next: [] })
  const [words, setWords] = useStateR('')
  const [writing, setWriting] = useStateR(false)
  const [saving, setSaving] = useStateR(false)
  const [err, setErr] = useStateR('')
  const [whenErr, setWhenErr] = useStateR('')
  const [cronOpen, setCronOpen] = useStateR(false)
  const [more, setMore] = useStateR(false)
  const rid = useRefR(0)
  const set = (k, v) => setDraft((d) => ({ ...d, [k]: v }))
  const crons = draft.crons.length ? draft.crons : ['']
  useEffectR(() => {
    const offs = [
      ctx.ipc.on('schedule-preview', (d) => { if (d.rid === rid.current) setPreview({ errors: d.errors || [], texts: d.texts || [], next: d.next || [] }) }),
      ctx.ipc.on('schedule-write-cron', (d) => {
        if (d.rid !== rid.current) return
        setWriting(false)
        if (d.error) return setWhenErr(d.error)
        setWhenErr('')
        setWords('')
        setDraft((x) => ({ ...x, crons: d.crons }))
      }),
      ctx.ipc.on('schedule-saved', (d) => {
        if (d.rid !== rid.current) return
        setSaving(false)
        if (d.error) return setErr(d.error)
        onClose()
      }),
    ]
    return () => offs.forEach((o) => o())
  }, [])
  useEffectR(() => {
    const t = setTimeout(() => { rid.current++; ctx.ipc.send('schedule-preview', { rid: rid.current, crons: draft.crons }) }, 150)
    return () => clearTimeout(t)
  }, [JSON.stringify(draft.crons)])
  const lines = (draft.crons || []).map((c) => c.trim()).filter(Boolean)
  const bad = preview.errors.some(Boolean)
  const okLines = lines.length && !bad
  const canSave = draft.cwd && draft.prompt.trim() && okLines && !saving && !writing
  const write = () => { if (!words.trim() || writing) return; setWriting(true); setWhenErr(''); rid.current++; ctx.ipc.send('schedule-write-cron', { rid: rid.current, text: words }) }
  const save = () => { if (!canSave) return; setSaving(true); setErr(''); rid.current++; ctx.ipc.send('schedule-save', { ...draft, rid: rid.current }) }
  const label = { fontSize: 14, fontWeight: 600 }
  const hint = { fontSize: 12.5, color: T.mute }
  const plain = lines.map((c, i) => preview.texts[i] || c).join('; ')
  const linkBtn = { border: 0, background: 'transparent', color: T.mute, cursor: 'pointer', fontSize: 12.5, padding: 0, font: 'inherit', textDecoration: 'underline', textUnderlineOffset: 3, textDecorationColor: 'var(--border)' }
  const agents = people.filter((p) => !p.missing)
  return (
    <Modal open width={600} title={draft.id ? 'Edit scheduled task' : 'New scheduled task'} onCancel={onClose}
      footer={
        <div style={{ display: 'flex', gap: 8, width: '100%', alignItems: 'center' }}>
          {draft.id ? <Button danger onClick={() => Modal.confirm({ title: 'Delete "' + draft.name + '"?', content: 'Its run history goes too. The agent and its conversations stay.', okText: 'Delete', cancelText: 'Cancel', okButtonProps: { danger: true }, onOk: () => { ctx.ipc.send('schedule-delete', { id: draft.id }); onClose() } })}>Delete</Button> : null}
          <span style={{ flex: 1, fontSize: 12.5, color: '#b91c1c', textAlign: 'right' }}>{err}</span>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="primary" disabled={!canSave} onClick={save}>{saving ? 'Saving…' : 'Save'}</Button>
        </div>
      }>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20, paddingTop: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 13.5, color: T.mute }}>Agent</span>
          <div style={{ width: 240 }}>
            <Select size="small" aria-label="Agent" value={draft.cwd || undefined} placeholder="Pick an agent" onChange={(v) => set('cwd', v)}
              options={agents.map((p) => ({ value: p.cwd, label: dName(p) + (p.remote ? ' · SSH' : '') }))} />
          </div>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={label}>What should the agent do?</span>
          <TextArea autoFocus rows={4} value={draft.prompt} placeholder="e.g. Check last night's CI on main and tell me what broke." onChange={(e) => set('prompt', e.target.value)} />
        </label>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={label}>When?</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {CRON_PRESETS.map(([n, c]) => {
              const on = JSON.stringify(lines) === JSON.stringify(c)
              return <button key={n} type="button" className="ad-chip" aria-pressed={on} onClick={() => { set('crons', c); setWhenErr('') }} style={{ border: '1px solid ' + (on ? 'var(--nonla-brand)' : 'var(--border)'), background: on ? 'var(--ad-sel)' : 'transparent', color: 'var(--foreground)', borderRadius: 999, padding: '4px 12px', fontSize: 13, cursor: 'pointer', font: 'inherit' }}>{n}</button>
            })}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ flex: 1, minWidth: 0 }}><Input value={words} placeholder="Or say it: 8am and 5pm on weekdays" onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); write() } }} /></div>
            {words.trim() || writing ? <Button disabled={writing} onClick={write}>{writing ? 'Reading…' : 'Use this'}</Button> : null}
          </div>
          {whenErr ? <span style={{ fontSize: 12.5, color: '#b91c1c' }}>{whenErr}</span> : null}

          <div style={{ borderRadius: 10, background: T.muted, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {okLines ? (
              <>
                <div style={{ fontSize: 14, fontWeight: 500 }}>{plain}</div>
                <div style={hint}>{preview.next.length ? 'Next: ' + preview.next.slice(0, 3).map(whenText).join(' · ') : 'This never runs.'}</div>
              </>
            ) : <div style={{ fontSize: 13.5, color: bad ? '#b91c1c' : T.mute }}>{bad ? 'A cron line has a mistake.' : 'Pick a time above or say it in words.'}</div>}
            <div><button type="button" onClick={() => setCronOpen((v) => !v)} aria-expanded={cronOpen || bad} style={linkBtn}>{cronOpen || bad ? 'Hide cron' : 'Edit as cron'}</button></div>
            {cronOpen || bad ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
                {crons.map((c, i) => (
                  <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input aria-label={'Cron line ' + (i + 1)} value={c} spellCheck={false} placeholder="minute hour day month weekday"
                        onChange={(e) => set('crons', crons.map((x, j) => (j === i ? e.target.value : x)))}
                        style={{ flex: 1, minWidth: 0, height: 30, boxSizing: 'border-box', padding: '0 10px', border: '1px solid ' + (preview.errors[i] && c.trim() ? '#dc2626' : 'var(--input)'), borderRadius: 8, background: 'var(--card)', color: 'var(--foreground)', fontFamily: MONO, fontSize: 13, outline: 'none' }} />
                      {crons.length > 1 ? <button type="button" aria-label={'Remove cron line ' + (i + 1)} onClick={() => set('crons', crons.filter((x, j) => j !== i))} style={{ width: 26, height: 26, border: 0, borderRadius: 6, background: 'transparent', color: T.mute, cursor: 'pointer', fontSize: 16 }}>×</button> : null}
                    </div>
                    {preview.errors[i] && c.trim() ? <span style={{ fontSize: 12, color: '#b91c1c' }}>{preview.errors[i]}</span> : null}
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                  <button type="button" onClick={() => set('crons', [...crons, ''])} style={linkBtn}>Add a line</button>
                  <span style={{ ...hint, fontSize: 12 }}>minute · hour · day of month · month · day of week (0 = Sun)</span>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div><button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} style={linkBtn}>{more ? 'Fewer options' : 'More options'}</button></div>
          {more ? (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 13.5 }}>Name</span>
                <Input value={draft.name} maxLength={80} placeholder="From the first words of the task" onChange={(e) => set('name', e.target.value)} />
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{ flex: 1 }}><div style={{ fontSize: 14 }}>If a time is missed</div><div style={hint}>Mac asleep or Agent Desk closed at that time (more than 15 min late). You get a notification either way.</div></div>
                <div style={{ width: 190, flexShrink: 0 }}>
                  <Select size="small" aria-label="If a time is missed" value={draft.missed || 'run'} onChange={(v) => set('missed', v)} options={MISSED_OPTS} />
                </div>
              </div>
              <div style={hint}>{(MISSED_OPTS.find((o) => o.value === (draft.missed || 'run')) || MISSED_OPTS[0]).hint}</div>
            </>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}

function SchedulePage({ ctx, sched, people, modelOf, onOpenAgent, editReq, onEditReq }) {
  const [draft, setDraft] = useStateR(null)
  const [open, setOpen] = useStateR({})
  const [, tick] = useStateR(0)
  useEffectR(() => { const t = setInterval(() => tick((x) => x + 1), 30000); return () => clearInterval(t) }, [])
  const byCwd = {}
  for (const p of people) byCwd[p.cwd] = p
  const list = sched.list || []
  const fresh = () => {
    const p = people.find((x) => !x.missing)
    return { name: '', cwd: p ? p.cwd : '', prompt: '', crons: ['0 8 * * *'], missed: 'run', enabled: true }
  }
  const edit = (t) => setDraft({ id: t.id, name: t.name, cwd: t.cwd, prompt: t.prompt, crons: t.crons.slice(), missed: t.missed || 'run', enabled: t.enabled !== false })
  const close = () => setDraft(null)
  // the Info tab asks to edit a task ({ id }) or make one for an agent ({ cwd })
  useEffectR(() => {
    if (!editReq) return
    if (editReq.id) { const t = list.find((x) => x.id === editReq.id); if (t) edit(t) }
    else if (editReq.cwd) setDraft({ ...fresh(), cwd: editReq.cwd, ...modelOf(editReq.cwd) })
    onEditReq(null)
  }, [editReq])
  const withModel = (d) => ({ ...d, ...(d.cwd ? modelOf(d.cwd) : {}) })
  const card = { borderRadius: 14, background: T.card, border: '1px solid ' + T.border, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }
  const soonest = list.filter((t) => t.enabled && t.nextRun).sort((a, b) => a.nextRun - b.nextRun)[0]
  return (
    <div style={{ height: '100%', overflowY: 'auto', background: T.bg }}>
      <style>{'.ad-chip:hover{background:var(--muted)!important}.ad-sch-btn:hover{background:var(--muted)!important;color:var(--foreground)!important}.ad-sch-btn:focus-visible,.ad-chip:focus-visible{outline:2px solid var(--nonla-brand);outline-offset:1px}'}</style>
      <div style={{ maxWidth: 760, margin: '0 auto', padding: '36px 32px 48px', display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: '-.01em' }}>Scheduled</h1>
          {soonest ? <span style={{ fontSize: 12.5, color: T.mute }}>Next: {soonest.name} {inText(soonest.nextRun)}</span> : null}
          <span style={{ flex: 1 }} />
          <Button type="primary" icon={<Icon name="add" size={14} />} disabled={!people.length} onClick={() => setDraft(fresh())}>New scheduled task</Button>
        </div>
        <div style={{ fontSize: 13.5, color: T.mute, lineHeight: 1.6 }}>A prompt sent to an agent at set times, as if you typed it. Tasks run only while Agent Desk is open; a time missed while the Mac slept runs once when it wakes.</div>

        {!list.length ? (
          <div style={{ ...card, alignItems: 'center', textAlign: 'center', padding: '36px 24px', gap: 12, color: T.mute }}>
            <span style={{ color: T.mute }}><ClockIcon size={28} /></span>
            <div style={{ fontSize: 14 }}>No scheduled tasks yet.</div>
            <div style={{ fontSize: 13 }}>For example: every weekday at 9:00, ask an agent to check last night's CI and report what broke.</div>
          </div>
        ) : null}

        {list.map((t) => {
          const p = byCwd[t.cwd]
          const runs = t.runs || []
          const last = runs[0]
          const showRuns = !!open[t.id]
          return (
            <div key={t.id} style={{ ...card, opacity: t.enabled ? 1 : 0.7 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                {p ? <AgentAvatar p={p} size={34} /> : <span style={{ width: 34, height: 34, borderRadius: 17, background: T.muted }} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ ...ellipsis, fontSize: 15, fontWeight: 600 }}>{t.name}</div>
                  <div style={{ ...ellipsis, fontSize: 12.5, color: T.mute }}>
                    {p ? <span role="button" tabIndex={0} onClick={() => onOpenAgent(p)} onKeyDown={(e) => { if (e.key === 'Enter') onOpenAgent(p) }} style={{ cursor: 'pointer', textDecoration: 'underline', textDecorationColor: 'var(--border)', textUnderlineOffset: 3 }}>{dName(p)}</span> : 'Agent removed'}
                    {t.by === 'agent' ? ' · made by the agent' : ''}
                    {t.missed === 'ask' ? ' · asks when missed' : t.missed === 'skip' ? ' · skips missed times' : ''}
                  </div>
                </div>
                <Switch on={!!t.enabled} onChange={(v) => ctx.ipc.send('schedule-toggle', { id: t.id, enabled: v })} title={t.enabled ? 'Turn off' : 'Turn on'} />
                <Button size="small" disabled={!p || (last && (last.status === 'waiting' || last.status === 'running'))} onClick={() => ctx.ipc.send('schedule-run-now', { id: t.id })}>Run now</Button>
                <Button size="small" type="icon" aria-label={'Edit ' + t.name} icon={<Icon name="pen" size={14} />} onClick={() => edit(t)} />
              </div>
              <div title={t.crons.join('\n')} style={{ fontSize: 13.5, fontWeight: 500 }}>{t.when || t.crons.join('; ')}</div>
              <div style={{ fontSize: 13, color: T.mute, whiteSpace: 'pre-wrap', wordBreak: 'break-word', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{t.prompt}</div>
              {last && last.status === 'missed' ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, padding: '7px 10px', borderRadius: 8, background: 'color-mix(in srgb, var(--nonla-warning, #d97706) 12%, transparent)' }}>
                  <span style={{ fontWeight: 600, flexShrink: 0 }}>Missed {whenText(last.due || last.at)}</span>
                  <span style={{ ...ellipsis, flex: 1, minWidth: 0, color: T.mute }} title={last.error || ''}>{last.error || ''}</span>
                  {p ? <Button size="small" onClick={() => ctx.ipc.send('schedule-run-now', { id: t.id })}>Run it now</Button> : null}
                </div>
              ) : null}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', borderTop: '1px solid ' + T.border, paddingTop: 10, fontSize: 12.5, color: T.mute }}>
                <span>{t.enabled && t.nextRun ? <>Next <span style={{ color: 'var(--foreground)' }}>{whenText(t.nextRun)}</span> · {inText(t.nextRun)}</> : t.enabled ? 'No upcoming run' : 'Off'}</span>
                <span style={{ flex: 1 }} />
                {last ? <><span>Last {whenText(last.at)}</span><RunPill r={last} /></> : <span>Never run</span>}
                {runs.length ? <button type="button" className="ad-sch-btn" aria-expanded={showRuns} onClick={() => setOpen((o) => ({ ...o, [t.id]: !o[t.id] }))} style={{ border: 0, background: 'transparent', color: T.mute, cursor: 'pointer', fontSize: 12.5, padding: '2px 6px', borderRadius: 6, font: 'inherit' }}>{showRuns ? 'Hide history' : 'History (' + runs.length + ')'}</button> : null}
              </div>
              {showRuns ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {runs.map((r) => (
                    <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '5px 2px', fontSize: 12.5 }}>
                      <span style={{ width: 150, flexShrink: 0 }}>{whenText(r.at)}</span>
                      <RunPill r={r} />
                      <span style={{ ...ellipsis, flex: 1, minWidth: 0, color: T.mute }} title={r.error || r.note || ''}>
                        {[r.how === 'caught up' ? 'caught up (due ' + whenText(r.due) + ')' : r.how === 'by hand' ? 'run by hand' : '', r.end && r.status !== 'missed' ? Math.max(1, Math.round((r.end - r.at) / 1000)) + 's' : '', r.error || r.note || ''].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
      {draft ? <ScheduleEditor ctx={ctx} draft={draft} setDraft={(f) => setDraft((d) => withModel(typeof f === 'function' ? f(d) : f))} people={people} onClose={close} /> : null}
    </div>
  )
}

function Inner({ ctx }) {
  const { useState, useEffect, useMemo, useRef, useCallback } = ctx
  const [people, setPeople] = useState([])
  const peopleRef = useRef([])
  peopleRef.current = people
  const [cur, setCur] = useState(null)
  mainAgent.p = cur
  allAgents.list = people
  const [chat, setChat] = useState([])
  const chatRef = useRef([])
  const srvRef = useRef({ id: null, seq: 0, msgs: [] })
  // how many of the latest messages are drawn (per agent; resets to 80 when another agent is opened)
  const [lim, setLim] = useState({ cwd: null, n: 80 })
  const chatLimit = cur && lim.cwd === cur.cwd ? lim.n : 80
  const anchorRef = useRef(null)
  const showMoreChat = useCallback(() => {
    const el = scrollRef.current
    if (el) anchorRef.current = { h: el.scrollHeight, top: el.scrollTop }
    stickRef.current = false
    setLim((l) => { const c = curRef.current; const cw = c ? c.cwd : null; return { cwd: cw, n: (l.cwd === cw ? l.n : 80) + 120 } })
  }, [])
  // revealing older messages above must not move what you are reading (WebKit has no scroll anchoring)
  useLayoutEffectR(() => {
    const el = scrollRef.current, a = anchorRef.current
    if (el && a) { el.scrollTop = a.top + (el.scrollHeight - a.h); anchorRef.current = null }
  }, [chatLimit])
  chatRef.current = chat
  const [sname, setSname] = useState('')
  const mode = 'bypassPermissions' // always bypass permissions
  const [sideW, setSideW] = useState(null)
  useEffect(() => {
    ctx.storage.get('sidebarWidth').then((v) => { const n = Number(v); setSideW(n >= 200 ? Math.min(n, 360) : 288) }).catch(() => setSideW(288))
  }, [])
  const [groupOpen, setGroupOpen] = useState(true)
  const [commands, setCommands] = useState([])
  const [infoOpen, setInfoOpen] = useState(false)
  const [rightTab, setRightTab] = useState('info')
  const [viewFile, setViewFile] = useState(null) // { path, content?, error? }  (virtual content only)
  const [explorer, setExplorer] = useState(null) // { tabs: [path], active }
  const [baseData, setBaseData] = useState({}) // path -> committed (HEAD) text or null, for the diff view
  const [diffOff, setDiffOff] = useState({}) // path -> true when the user switched the diff off
  const [mdPreview, setMdPreview] = useState({}) // file viewer: Markdown files shown as a rendered preview instead of the editor
  const [dirtyFiles, setDirtyFiles] = useState({}) // path -> true while the editor holds unsaved changes
  const editsRef = useRef({})                        // path -> latest editor text
  const [fileData, setFileData] = useState({})   // path -> { content?, error?, size? }
  const [anat, setAnat] = useState(null)
  const [sysp, setSysp] = useState(null)
  const [phases, setPhases] = useState({})
  const [subs, setSubs] = useState({}) // cwd -> subagents at work in its live claude process
  const [subOpen, setSubOpen] = useState(null) // { cwd, sub }: the subagent whose conversation covers its agent's chat
  const [bgTasks, setBgTasks] = useState({}) // cwd -> background tasks of its live claude process
  const [bgOut, setBgOut] = useState({}) // task id -> { output, total, truncated, error } while its output is open
  const [lastAgent, setLastAgent] = useState(undefined) // undefined = not read yet, null = none
  useEffect(() => { ctx.storage.get('lastAgent').then((v) => setLastAgent(v || null)).catch(() => setLastAgent(null)) }, [])
  const [attach, setAttach] = useState([]) // pasted images: [{ id, name, dataUrl }]
  const attachRef = useRef([])
  attachRef.current = attach
  const addImages = (files) => {
    const list = Array.from(files || []).filter((f) => /^image\/(png|jpe?g|gif|webp)$/.test(f.type)).slice(0, 8)
    if (!list.length) return false
    list.forEach((f) => {
      if (f.size > 12 * 1024 * 1024) { message.error('Image ' + (f.name || '') + ' is larger than 12 MB'); return }
      const r = new FileReader()
      r.onload = () => setAttach((a) => (a.length >= 8 ? a : [...a, { id: Math.random().toString(36).slice(2), name: f.name || 'pasted image', dataUrl: String(r.result) }]))
      r.readAsDataURL(f)
    })
    return true
  }
  const [teams, setTeams] = useState({})
  const [teamDlg, setTeamDlg] = useState(null) // { id?, name, brief, color, assign? }
  const [browsers, setBrowsers] = useState({ list: [], def: null, chrome: null }) // Chrome profiles agents drive through Agent Desk's MCP server
  const [brOpen, setBrOpen] = useState(false)
  const [schOpen, setSchOpen] = useState(false)
  const [schEdit, setSchEdit] = useState(null) // { id } or { cwd }: open the Scheduled page's editor
  const [sched, setSched] = useState({ list: [], now: 0 })
  const [brName, setBrName] = useState('')
  const [brAdding, setBrAdding] = useState(false)
  const [brPaint, setBrPaint] = useState(null)
  const folded = {} // teams are always open
  // Bottom shell dock: cwd -> { open, tabs: [{ id, title }], active, seq, tick }
  const [docks, setDocks] = useState({})
  const [fwd, setFwd] = useState({}) // cwd -> { on, ports: { port -> { state, error } } }: Auto forward ports of an SSH agent
  const [devCfg, setDevCfg] = useState({}) // cwd -> { exists, configs, file, error, at } from .claude/launch.json
  const [devStopping, setDevStopping] = useState({}) // cwd + '|' + server name -> when Stop was pressed; Run stays hidden until it is really gone
  const [dockH, setDockH] = useState(260)
  useEffect(() => { ctx.storage.get('dockHeight').then((v) => { const n = Number(v); if (n >= 120) setDockH(n) }).catch(() => {}) }, [])
  const setDockHeight = (h) => { setDockH(h); ctx.storage.set('dockHeight', String(Math.round(h))) }
  const toggleDock = () => {
    const c = curRef.current
    if (!c || c.missing) return
    setDocks((m) => {
      const d = m[c.cwd] || { open: false, tabs: [], active: null, seq: 0, tick: 0 }
      if (d.open) return { ...m, [c.cwd]: { ...d, open: false } }
      if (d.tabs.length) return { ...m, [c.cwd]: { ...d, open: true, tick: d.tick + 1 } }
      const id = 'sh-' + Math.random().toString(36).slice(2, 10)
      return { ...m, [c.cwd]: { open: true, tabs: [{ id, title: 'Terminal 1' }], active: id, seq: 1, tick: 1 } }
    })
  }
  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.code === 'Backquote' || e.key === '`')) { e.preventDefault(); e.stopPropagation(); toggleDock() }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const [anatSub, setAnatSub] = useState('skills') // the first tab
  const [flowBig, setFlowBig] = useState(false)
  const [flowSel, setFlowSel] = useState(null) // { key, title, items, status? }
  const [anatQ, setAnatQ] = useState('')
  const [anatOpen, setAnatOpen] = useState({}) // Anatomy › MCP: servers whose tool list is expanded
  const [rightW, setRightW] = useState(340)
  useEffect(() => { ctx.storage.get('rightWidth').then((v) => { const n = Number(v); if (n >= 260) setRightW(Math.min(n, 700)) }).catch(() => {}) }, [])
  const [git, setGit] = useState(null)
  const [pulling, setPulling] = useState({}) // repo top -> true while its Pull runs
  useEffect(() => { ctx.storage.get('rightTab').then((v) => { if (v === 'git' || v === 'files' || v === 'info' || v === 'anatomy') setRightTab(v) }).catch(() => {}) }, [])
  const pickTab = (k) => { setRightTab(k); ctx.storage.set('rightTab', k) }
  const [info, setInfo] = useState(null)
  const [rcMap, setRcMap] = useState({}) // cwd -> { on, url, busy, error }: Remote Control (phone) per agent
  useEffect(() => { ctx.storage.get('infoOpen').then((v) => { if (v === '1') setInfoOpen(true) }).catch(() => {}) }, [])
  const toggleInfo = () => setInfoOpen((o) => { ctx.storage.set('infoOpen', o ? '0' : '1'); return !o })
  // Model and effort are per agent (cwd -> { model, effort }, in 'agentModels'). An agent with no choice of its own uses the default:
  // 'model' / 'effort', the app-wide pick from before it was per agent. Picking for one agent never changes another.
  const [defModel, setDefModel] = useState('opus')
  const [defEffort, setDefEffort] = useState('medium')
  const [agentModels, setAgentModels] = useState({})
  const agentModelsRef = useRef({})
  agentModelsRef.current = agentModels
  const defRef = useRef({})
  defRef.current = { model: defModel, effort: defEffort }
  useEffect(() => {
    ctx.storage.get('model').then((v) => { if (v && ALL_MODELS.some((m) => m.value === v)) setDefModel(v) })
    ctx.storage.get('effort').then((v) => { if (v && EFFORTS.some((e) => e.value === v)) setDefEffort(v) })
    ctx.storage.get('agentModels').then((v) => { try { const o = JSON.parse(v || '{}'); if (o && typeof o === 'object') setAgentModels(o) } catch (e) {} }).catch(() => {})
  }, [])
  const modelOf = (cwd) => {
    const a = (cwd && agentModelsRef.current[cwd]) || {}
    return {
      model: ALL_MODELS.some((m) => m.value === a.model) ? a.model : defRef.current.model,
      effort: EFFORTS.some((e) => e.value === a.effort) ? a.effort : defRef.current.effort,
    }
  }
  const pickModel = (k, v) => {
    const c = curRef.current
    if (!c) return
    const n = { ...agentModelsRef.current, [c.cwd]: { ...modelOf(c.cwd), [k]: v } }
    agentModelsRef.current = n
    setAgentModels(n)
    ctx.storage.set('agentModels', JSON.stringify(n))
  }
  const setModel = (v) => pickModel('model', v)
  const setEffort = (v) => pickModel('effort', v)
  const { model, effort } = modelOf(cur && cur.cwd)
  const [busyMap, setBusyMap] = useState({})
  const [planUsage, setPlanUsage] = useState(null)
  const flushRef = useRef(null)
  const [edit, setEdit] = useState(null)
  // Add SSH agent: Claude Desktop's SSH sessions + its SSH hosts (ssh_configs.json)
  const [sshDlg, setSshDlg] = useState(false)
  const [sshHosts, setSshHosts] = useState([])
  const [sshHost, setSshHost] = useState('')
  const [sshDir, setSshDir] = useState('~')
  const [sshBrowse, setSshBrowse] = useState(null) // { dir, dirs } | { error }
  const [sshBusy, setSshBusy] = useState(false)
  const [sshStep, setSshStep] = useState('host') // 'host' → pick a host, 'folder' → browse its folders
  const [sshQ, setSshQ] = useState('')
  const [sshAdding, setSshAdding] = useState(false)
  const [sshInstall, setSshInstall] = useState(null) // output of a Claude Code install on the host, while adding
  const [tok, setTok] = useState(null) // { set, hint }: the Claude login pushed to SSH hosts with every run
  const [setup, setSetup] = useState(null) // `claude setup-token` run: { running, text, error }
  const [setupIn, setSetupIn] = useState('')
  const [claudeBy, setClaudeBy] = useState({}) // Claude profile id → { installed, loggedIn, cmd }: Claude Code on this Mac and whether that profile is signed in
  const [cprof, setCprof] = useState({ active: 'default', dflt: null, list: [] }) // the Claude profiles, who is signed in on each and which one is active
  const [accOpen, setAccOpen] = useState(false) // the Claude accounts page
  const [ccOpen, setCcOpen] = useState(false) // the Settings page
  const [cc, setCc] = useState(null) // { current, latest, available, checkedAt, error, checking, updating }
  const [settings, setSettings] = useState(null) // { compactWindow }
  const [ccRun, setCcRun] = useState(null) // an update: { running, text, error } and, once done, { done, version }
  const curProf = cprof.active || 'default' // the active Claude profile: every local agent runs under it
  const hasAccounts = !!cprof.dflt
  useEffect(() => {
    if (hasAccounts) return
    const t = setInterval(() => { ctx.ipc.send('claude-profiles', {}); ctx.ipc.send('claude-update-check', {}); ctx.ipc.send('settings-get', {}) }, 4000)
    return () => clearInterval(t)
  }, [hasAccounts])
  const claude = claudeBy[curProf] || (claudeBy.default ? { installed: claudeBy.default.installed, loggedIn: null, cmd: claudeBy.default.cmd } : null)
  const [claudeRun, setClaudeRun] = useState(null) // install / sign in from the banner: { kind, running, text, error }
  const claudeOk = !claude || (claude.installed && claude.loggedIn !== false)
  useEffect(() => { // fixed outside the app (in Terminal): look again when the window comes back
    if (claudeOk) return
    const again = () => ctx.ipc.send('claude-check', { profile: curProf })
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [claudeOk, curProf])
  useEffect(() => { ctx.ipc.send('claude-check', { profile: curProf }); ctx.ipc.send('plan-usage', {}) }, [curProf])
  useEffect(() => {
    const offs = [
      ctx.ipc.on('ssh-hosts', (l) => setSshHosts(l || [])),
      ctx.ipc.on('token-state', (d) => setTok(d)),
      ctx.ipc.on('claude-status', (d) => setClaudeBy((m) => ({ ...m, [d.profile || 'default']: d }))),
      ctx.ipc.on('claude-update', (d) => setCc(d)),
      ctx.ipc.on('settings', (d) => setSettings(d)),
      ctx.ipc.on('claude-update-out', (d) => setCcRun({ running: true, text: d.text || '', error: '' })),
      ctx.ipc.on('claude-update-done', (d) => { if (d.error) setCcRun((x) => ({ running: false, text: (x && x.text) || '', error: d.error })); else { setCcRun({ done: true, version: d.version }); message.success('Claude Code ' + d.version) } }),
      ctx.ipc.on('claude-profiles', (d) => setCprof(d || { active: 'default', dflt: null, list: [] })),
      ctx.ipc.on('claude-profile-added', (d) => { setClaudeRun({ kind: 'login', profile: d.id, running: true, text: '', error: '' }); ctx.ipc.send('claude-fix', { kind: 'login', profile: d.id }) }),
      ctx.ipc.on('claude-fix-out', (d) => setClaudeRun({ kind: d.kind, profile: d.profile, running: true, text: d.text, error: '' })),
      ctx.ipc.on('claude-fix-done', (d) => { if (d.kind === 'login' && !d.error && !d.cancelled) message.success('Signed in'); setClaudeRun((x) => (d.error ? { kind: d.kind, profile: d.profile, running: false, text: (x && x.text) || '', error: d.error } : null)) }),
      ctx.ipc.on('token-setup-out', (d) => setSetup((x) => ({ ...(x || {}), running: true, text: d.text }))),
      ctx.ipc.on('token-setup-done', (d) => setSetup((x) => (d.ok ? null : { ...(x || {}), running: false, error: d.error }))),
      ctx.ipc.on('ssh-browse', (d) => { setSshBusy(false); setSshQ(''); setSshBrowse((b) => (d.error && b && !b.error ? b : d)); if (d.dir && !d.error) setSshDir(d.dir); if (d.error) message.error(d.error) }),
      ctx.ipc.on('ssh-install-out', (d) => setSshInstall({ dest: d.dest, text: d.text || '' })),
      ctx.ipc.on('ssh-install-done', () => setSshInstall(null)),
      ctx.ipc.on('ssh-added', (d) => {
        setSshBusy(false); setSshAdding(false)
        if (d.error) return message.error(d.error)
        message.success('SSH agent added' + (d.version ? ' · Claude Code ' + d.version : ''))
        if (d.again) againRef.current = d.cwd
        setSshDlg(false)
      }),
    ]
    return () => offs.forEach((f) => f && f())
  }, [])
  const openSsh = () => { setSshDlg(true); setSshStep('host'); setSshBrowse(null); setSshAdding(false); ctx.ipc.send('ssh-hosts', {}); ctx.ipc.send('token-get', {}) }
  const sshHostRef = useRef('')
  const browseSsh = (dir, host) => { const h = host || sshHostRef.current; if (!h) return; setSshBusy(true); ctx.ipc.send('ssh-browse', { dest: h, dir }) }
  const pickSshHost = (h) => { sshHostRef.current = h; setSshHost(h); setSshStep('folder'); setSshBrowse(null); setSshQ(''); setSshDir('~'); browseSsh('~', h) }
  const curRef = useRef(null)
  const endRef = useRef(null)
  const busy = !!(cur && busyMap[cur.cwd])
  // the task card shows while work is left, or while Claude is still on the turn that finished the list; a list finished in an
  // earlier turn stays hidden when a new message starts a turn
  const taskList = useMemo(() => taskListOf(chat), [chat])
  const taskTouchedNow = useMemo(() => {
    let lastTask = -1, lastUser = -1
    chat.forEach((m, i) => { if (m.kind === 'tool' && TASK_TOOLS.has(m.name)) lastTask = i; else if (m.role === 'user' && m.kind === 'text') lastUser = i })
    return lastTask > lastUser
  }, [chat])
  if (cur && !busy) delete busyStart[cur.cwd]
  const busyRef = useRef(false)
  // Message just sent but not yet written to the session file: { [cwd]: { text, before } }
  const pendingRef = useRef({})
  const userCount = (list) => list.filter((m) => m.role === 'user' && m.kind === 'text').length
  busyRef.current = busy

  useEffect(() => {
    // Session list from the backend: a full snapshot (`session`), then only what was added / changed (`session-delta`).
    // srvRef is the server-side list; what is shown is that list plus the message you just sent but Claude Code has not written yet.
    const show = (c) => {
      let msgs = srvRef.current.msgs
      const pend = pendingRef.current[c.cwd]
      if (pend) {
        // Keep showing the sent message until Claude Code has written it to the session file
        if (userCount(msgs) > pend.before) delete pendingRef.current[c.cwd]
        else msgs = msgs.concat([{ role: 'user', kind: 'text', text: pend.text }])
      }
      // keep the previous object for every message that did not change, so memo(Item) skips re-rendering it
      const prev = chatRef.current
      const same = (a, b) => a && b && a.kind === b.kind && a.role === b.role && a.id === b.id && (a.text || '') === (b.text || '') && (a.result == null ? null : a.result.length) === (b.result == null ? null : b.result.length) && !!a.error === !!b.error && (a.done ? a.done.result.length : -1) === (b.done ? b.done.result.length : -1) && (a.stats ? a.stats.tokens : -1) === (b.stats ? b.stats.tokens : -1) && (a.images || []).length === (b.images || []).length
      msgs = msgs.map((m, i) => (same(prev[i], m) ? prev[i] : m))
      setChat(msgs)
    }
    const offs = [
      ctx.ipc.on('error', (m) => message.error(m)),
      ctx.ipc.on('notice', (m) => message.info(m)),
      ctx.ipc.on('session', (d) => {
        const c = curRef.current
        if (!c || !c.bound || c.bound.sessionId !== d.id) return
        srvRef.current = { id: d.id, seq: d.seq || 0, msgs: d.msgs || [] }
        show(c)
      }),
      ctx.ipc.on('session-delta', (d) => {
        const c = curRef.current
        if (!c || !c.bound || c.bound.sessionId !== d.id) return
        const sv = srvRef.current
        if (sv.id !== d.id || sv.seq !== d.prev) { ctx.ipc.send('chat-load', { cwd: c.cwd }); return } // out of sync: ask for a full snapshot
        const next = sv.msgs.slice()
        for (const [i, m] of d.changed) next[i] = m
        next.length = d.total
        srvRef.current = { id: d.id, seq: d.seq, msgs: next }
        show(c)
      }),
      ctx.ipc.on('agent-added', (d) => { if (d.again) againRef.current = d.cwd }),
      ctx.ipc.on('people', (l) => {
        setPeople(l || [])
        const c = curRef.current
        if (c) { const n = (l || []).find((x) => x.cwd === c.cwd); if (n) { curRef.current = n; setCur(n) } }
      }),
      ctx.ipc.on('commands', (d) => { const c = curRef.current; if (!c || c.cwd === d.cwd) setCommands(d.list || []) }),
      ctx.ipc.on('file-saved', (d) => {
        if (d.error) return message.error('Could not save: ' + d.error)
        setDirtyFiles((m) => { if (!m[d.path]) return m; const n = { ...m }; delete n[d.path]; return n })
        message.success('Saved ' + d.path.split('/').pop())
        const c = curRef.current; if (c) ctx.ipc.send('git-changes', { cwd: c.cwd })
      }),
      ctx.ipc.on('file-base', (d) => setBaseData((m) => (m[d.path] === d.base ? m : { ...m, [d.path]: d.base }))),
      ctx.ipc.on('file-content', (d) => { setFileData((m) => (m[d.path] && m[d.path].content === d.content && m[d.path].error === d.error ? m : { ...m, [d.path]: d })); setViewFile((v) => (v && v.path === d.path ? d : v)) }),
      ctx.ipc.on('teams', (t) => setTeams(t || {})),
      ctx.ipc.on('browsers', (b) => setBrowsers(b || { list: [], def: null, chrome: null })),
      ctx.ipc.on('plan-usage', (u) => setPlanUsage(u || null)),
      ctx.ipc.on('port-forwards', (d) => setFwd((m) => ({ ...m, [d.cwd]: d }))),
      ctx.ipc.on('dev-servers', (d) => {
        setDevCfg((m) => ({ ...m, [d.cwd]: { ...d, at: Date.now() } }))
        // server tabs the backend still runs (the window was reloaded): bring their tabs back, without opening the dock
        if (d.own && d.own.length) setDocks((m) => {
          const dk = m[d.cwd] || { open: false, tabs: [], active: null, seq: 0, tick: 0 }
          const miss = d.own.filter((o) => !dk.tabs.some((t) => t.id === o.id))
          if (!miss.length) return m
          return { ...m, [d.cwd]: { ...dk, tabs: [...dk.tabs, ...miss.map((o) => ({ id: o.id, title: o.name, run: o.script, server: o.name, url: o.url }))], active: dk.active || miss[0].id } }
        })
      }),
      // a dev server ended (stopped or crashed): close its tab, even when its dock is not on screen; the backend drops its kept output
      ctx.ipc.on('sh-exit', (d) => {
        if (!d.run) return
        ctx.ipc.send('sh-close', { id: d.id })
        setDocks((m) => {
          const k = Object.keys(m).find((c) => m[c] && m[c].tabs.some((t) => t.id === d.id))
          if (!k) return m
          const dk = m[k], left = dk.tabs.filter((t) => t.id !== d.id)
          return { ...m, [k]: { ...dk, tabs: left, open: left.length ? dk.open : false, active: dk.active === d.id ? (left.length ? left[left.length - 1].id : null) : dk.active } }
        })
      }),
      ctx.ipc.on('running-list', (l) => setBusyMap((b) => { const n = { ...b }; (l || []).forEach((cwd) => { n[cwd] = true }); return n })),
      ctx.ipc.on('chat-cleared', (d) => { const c = curRef.current; if (c && c.cwd === d.cwd) { delete pendingRef.current[d.cwd]; setChat([]) } }),
      ctx.ipc.on('folder-state', (d) => {
        setPeople((list) => list.map((p) => (p.cwd === d.cwd && (!!p.missing !== d.missing || !!p.offline !== !!d.offline) ? { ...p, missing: d.missing, offline: !!d.offline } : p)))
        const c = curRef.current
        if (c && c.cwd === d.cwd && (!!c.missing !== d.missing || !!c.offline !== !!d.offline)) { const n = { ...c, missing: d.missing, offline: !!d.offline }; curRef.current = n; setCur(n) }
      }),
      ctx.ipc.on('team-saved', () => setTeamDlg(null)),
      ctx.ipc.on('phase', (d) => {
        setPhases((m) => { const cur_ = m[d.cwd]; const next = d.phase === 'idle' ? null : { phase: d.phase, detail: d.detail }; return (cur_ && next && cur_.phase === next.phase && cur_.detail === next.detail) || (!cur_ && !next) ? m : { ...m, [d.cwd]: next } })
        if (d.phase === 'reply' || d.phase === 'idle') setTimeout(() => setPhases((m) => (m[d.cwd] && m[d.cwd].phase === 'reply' ? { ...m, [d.cwd]: null } : m)), 3000)
      }),
      ctx.ipc.on('system-prompt', (d) => { const c = curRef.current; if (c && c.cwd === d.cwd) setSysp(d) }),
      ctx.ipc.on('anatomy', (d) => { const c = curRef.current; if (c && c.cwd === d.cwd) setAnat(d) }),
      ctx.ipc.on('git-pull-done', (d) => {
        setPulling((m) => { const n = { ...m }; delete n[d.top]; return n })
        if (d.error) message.error('Pull failed: ' + d.error.split('\n').slice(0, 3).join(' '))
        else message.success('Pulled ' + d.top.split('/').pop())
        const c = curRef.current; if (c && c.cwd === d.cwd) ctx.ipc.send('git-changes', { cwd: c.cwd })
      }),
      ctx.ipc.on('git-changes', (d) => { const c = curRef.current; if (c && c.cwd === d.cwd) setGit((g) => (g && g.cwd === d.cwd && JSON.stringify(g.repos) === JSON.stringify(d.repos) && g.error === d.error ? g : d)) }),
      ctx.ipc.on('session-info', (d) => { const c = curRef.current; if (c && c.cwd === d.cwd) setInfo(d); if (!d.none) setRcMap((m) => (m[d.cwd] && m[d.cwd].busy) ? m : { ...m, [d.cwd]: { on: !!d.rc, url: d.rc || '' } }) }),
      ctx.ipc.on('remote-control', (d) => setRcMap((m) => ({ ...m, [d.cwd]: { on: !!d.on, url: d.url || '', error: d.error || '' } }))),
      ctx.ipc.on('turn-start', (d) => setBusyMap((b) => (b[d.cwd] ? b : { ...b, [d.cwd]: true }))), // also a turn Claude starts by itself (a background task finished)
      ctx.ipc.on('bg-output', (d) => setBgOut((m) => { const o = m[d.taskId]; return o && o.output === d.output && o.error === d.error ? m : { ...m, [d.taskId]: d } })),
      ctx.ipc.on('subagents', (d) => {
        const list = d.list || []
        setSubs((m) => ((m[d.cwd] || []).length === 0 && !list.length ? m : { ...m, [d.cwd]: list }))
        setSubOpen((o) => { const s = o && o.cwd === d.cwd && list.find((x) => x.id === o.sub.id); return s ? { ...o, sub: s } : o }) // keeps its last numbers once it is finished
      }),
      ctx.ipc.on('bg-tasks', (d) => setBgTasks((m) => ((m[d.cwd] || []).length === 0 && !(d.tasks || []).length ? m : { ...m, [d.cwd]: d.tasks || [] }))),
      ctx.ipc.on('send-done', (d) => {
        ctx.ipc.send('session-info', { cwd: d.cwd })
        ctx.ipc.send('git-changes', { cwd: d.cwd })
        setBusyMap((b) => ({ ...b, [d.cwd]: false }))
        if (d.error) { delete pendingRef.current[d.cwd]; message.error(d.error); setQueues((m) => ({ ...m, [d.cwd]: [] })) }
        else setTimeout(() => flushRef.current && flushRef.current(d.cwd), 300)
      }),
      ctx.ipc.on('schedules', (d) => setSched({ list: (d && d.list) || [], now: (d && d.now) || Date.now() })),
      ctx.ipc.on('schedule-start', (d) => setBusyMap((b) => ({ ...b, [d.cwd]: true }))),
      ctx.ipc.on('agent-message', (d) => {
        // one agent messaged another (agent_message): the receiver is working from now on, even if its session was closed
        setBusyMap((b) => ({ ...b, [d.to]: true }))
        const name = (cwd) => { const p = peopleRef.current.find((x) => x.cwd === cwd); return p ? dName(p) : 'An agent' }
        message.info(name(d.from) + ' → ' + name(d.to) + ': ' + String(d.text || '').replace(/\s+/g, ' ').slice(0, 80))
      }),
      ctx.ipc.on('schedule-by-agent', (d) => {
        const who = (peopleRef.current.find((p) => p.cwd === d.cwd) || {})
        const line = (who.name ? dName(who) : 'An agent') + ' ' + d.what + ' the scheduled task "' + d.name + '"'
        message.info(line)
        try { ctx.notify('Scheduled task ' + d.what, line) } catch (e) {}
      }),
      ctx.ipc.on('schedule-missed', (d) => {
        const at = new Date(d.due), t = String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0')
        const body = d.did === 'ran' ? d.name + ': running it now' : d.did === 'ask' ? d.name + ': open Scheduled and use Run it now' : d.name + ': ' + (d.error || 'skipped')
        try { ctx.notify('Missed the ' + t + ' run', body) } catch (e) {}
      }),
      ctx.ipc.on('schedule-done', (d) => { try { ctx.notify(d.error ? 'Scheduled task failed' : 'Scheduled task done', d.name + (d.error ? ': ' + d.error : '')) } catch (e) {} }),
    ]
    warmMermaid()
    ctx.ipc.send('load-people', {})
    ctx.ipc.send('load-teams', {})
    ctx.ipc.send('browsers-load', {})
    ctx.ipc.send('schedules-load', {})
    ctx.ipc.send('running-list', {})
    ctx.ipc.send('plan-usage', {})
    ctx.ipc.send('claude-check', {})
    ctx.ipc.send('claude-profiles', {})
    ctx.ipc.send('claude-update-check', {})
    ctx.ipc.send('settings-get', {})
    return () => offs.forEach((o) => o())
  }, [])

  // Follow new messages only while the reader is at the bottom; scrolling up to read stops it until they come back down
  const scrollRef = useRef(null)
  const stickRef = useRef(true)
  const [showJump, setShowJump] = useState(false)
  const onChatScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    stickRef.current = gap < 80
    const far = gap > Math.max(400, el.clientHeight) // only offer the jump once the reader is about a screen up
    setShowJump((v) => (v === far ? v : far))
  }
  const jumpBottom = () => { stickRef.current = true; setShowJump(false); const el = scrollRef.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }) }
  useEffect(() => {
    const el = scrollRef.current
    if (el && stickRef.current) el.scrollTop = el.scrollHeight
  }, [chat, busy])
  useEffect(() => { stickRef.current = true; setShowJump(false) }, [cur && cur.cwd]) // opening an agent starts at the bottom
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (stickRef.current) el.scrollTop = el.scrollHeight })
    ro.observe(el)
    return () => ro.disconnect()
  }, [cur && cur.cwd])

  // after a reload: reopen the agent that was open
  useEffect(() => {
    if (lastAgent === undefined || curRef.current || !people.length) return
    const last = people.find((x) => x.cwd === lastAgent)
    setLastAgent(null)
    if (last) { curRef.current = last; setCur(last); setChat([]); setSname('Chat · ' + last.name); ctx.ipc.send('chat-load', { cwd: last.cwd }) }
  }, [lastAgent, people])

  const pick = (p) => {
    setSubOpen(null)
    setBrOpen(false)
    setAccOpen(false)
    setCcOpen(false)
    setSchOpen(false)
    if (cur && cur.cwd === p.cwd) return // already the open agent: clicking it again must not reload anything
    ctx.storage.set('lastAgent', p.cwd)
    ctx.ipc.send('check-folder', { cwd: p.cwd })
    curRef.current = p; setCur(p); setChat([])
    setSname('Chat · ' + p.name)
    ctx.ipc.send('chat-load', { cwd: p.cwd })
  }
  const openSub = (p, sub) => { pick(p); setSubOpen({ cwd: p.cwd, sub }) }
  // Typing is never locked: while Claude is busy, what you send waits in a queue (like Claude Code) and goes out one by one
  const [queues, setQueues] = useState({})
  const queuesRef = useRef({})
  queuesRef.current = queues
  const sendNow = (cwd, t, imgs) => {
    stickRef.current = true
    const isCur = curRef.current && curRef.current.cwd === cwd
    if (isCur) {
      pendingRef.current[cwd] = { text: t, before: userCount(chat) }
      setChat((c) => c.concat([{ role: 'user', kind: 'text', text: t, images: imgs.map((i) => i.dataUrl) }]))
    }
    setBusyMap((b) => ({ ...b, [cwd]: true }))
    ctx.ipc.send('chat-send', { cwd, text: t, name: sname, mode, ...modelOf(cwd), images: imgs.map((i) => ({ dataUrl: i.dataUrl })) })
  }
  // Cancel on a queued message: it goes back into the input box (and its images back to the attachments), nothing is lost
  const [restoreDraft, setRestoreDraft] = useState(null)
  const cancelQueued = (cwd, i) => {
    const item = (queuesRef.current[cwd] || [])[i]
    if (!item) return
    setQueues((m) => ({ ...m, [cwd]: (m[cwd] || []).filter((_, k) => k !== i) }))
    if (item.imgs && item.imgs.length) setAttach((a) => item.imgs.concat(a))
    setRestoreDraft((r) => ({ key: cwd, text: item.text, n: ((r && r.n) || 0) + 1 }))
  }
  // "Send now" on a queued message: hand it to Claude at once (read mid-turn) instead of after the turn
  const sendQueuedNow = (cwd, i) => {
    const item = (queuesRef.current[cwd] || [])[i]
    if (!item) return
    setQueues((m) => ({ ...m, [cwd]: (m[cwd] || []).filter((_, k) => k !== i) }))
    sendNow(cwd, item.text, item.imgs || [])
  }
  flushRef.current = (cwd) => {
    const q = queuesRef.current[cwd]
    if (!q || !q.length) return
    const [first, ...rest] = q
    setQueues((m) => ({ ...m, [cwd]: rest }))
    sendNow(cwd, first.text, first.imgs)
  }
  const send = (text, now) => {
    const t = (text || '').trim()
    const imgs = attachRef.current
    if ((!t && !imgs.length) || !cur) return
    // /clear empties the chat at once (no waiting, no notice), also while Claude is replying: the backend stops that reply
    if (/^\/(clear|new|reset)\s*$/i.test(t)) { delete pendingRef.current[cur.cwd]; srvRef.current = { id: null, seq: 0, msgs: [] }; setChat([]); setQueues((m) => ({ ...m, [cur.cwd]: [] })); ctx.ipc.send('chat-clear', { cwd: cur.cwd }); return }
    if (!t) return
    if (!cur.remote && claude && !claude.installed) { message.warning('Install Claude Code first: use the Install button at the top'); return false }
    // while Claude is busy, a message waits; typing another one adds it to the waiting one (a blank line between), so one message goes out
    if (busy && !now) {
      stickRef.current = true
      setQueues((m) => {
        const q = m[cur.cwd] || []
        if (!q.length) return { ...m, [cur.cwd]: [{ text: t, imgs }] }
        const last = q[q.length - 1]
        return { ...m, [cur.cwd]: q.slice(0, -1).concat([{ text: last.text + '\n\n' + t, imgs: (last.imgs || []).concat(imgs) }]) }
      })
      setAttach([]); return
    }
    sendNow(cur.cwd, t, imgs)
    setAttach([])
  }
  const copy = (text, note) => { ctx.ipc.send('copy', { text }); message.success(note) }
  const rcSet = (cwd, on) => { setRcMap((m) => ({ ...m, [cwd]: { ...(m[cwd] || {}), busy: true, error: '' } })); ctx.ipc.send('remote-control', { cwd, enabled: on, mode, ...modelOf(cwd) }) }
  const removeFolder = (p) => {
    if (cur && cur.cwd === p.cwd) { curRef.current = null; setCur(null); setChat([]) }
    ctx.ipc.send('remove-folder', { cwd: p.cwd })
  }
  // Links inside markdown open in the browser instead of the webview
  const onLinkClick = (e) => {
    const a = e.target.closest && e.target.closest('a[href]')
    if (!a) return
    const href = a.getAttribute('href')
    if (!href || href.startsWith('#')) return
    e.preventDefault()
    ctx.ipc.send('open-url', { url: href })
  }
  const openEdit = (p) => setEdit({ cwd: p.cwd, base: p.name, name: (p.profile && p.profile.name) || '', description: (p.profile && p.profile.description) || '', avatar: genConfig(baseAvatar(p)) })
  // One more agent on a folder that already has one: open it and ask for its name, so the two can be told apart
  const againRef = useRef(null)
  useEffect(() => {
    const p = againRef.current && people.find((x) => x.cwd === againRef.current)
    if (p) { againRef.current = null; pick(p); openEdit(p) }
  }, [people])
  const setAv = (k, v) => setEdit((e) => ({ ...e, avatar: { ...e.avatar, [k]: v } }))
  const saveEdit = () => {
    ctx.ipc.send('set-profile', { cwd: edit.cwd, name: edit.name.trim(), description: (edit.description || '').trim(), avatar: edit.avatar })
    setEdit(null)
  }
  useEffect(() => {
    if (!brOpen) return
    ctx.ipc.send('browsers-load', {})
    const t = setInterval(() => ctx.ipc.send('browsers-load', {}), 3000)
    return () => clearInterval(t)
  }, [brOpen])
  // The tree starts a drag after 4px and then swallows the click, so a slightly shaky click did nothing.
  // The row decides by itself: released within 10px of where it was pressed, it was a click.
  const [draggingAgent, setDraggingAgent] = useState(false) // shows the "No team" box as a place to drop
  const pressRow = (e, p) => {
    if (e.button !== 0 || e.ctrlKey) return
    const x = e.clientX, y = e.clientY
    let far = false
    const move = (m) => { if (!far && Math.hypot(m.clientX - x, m.clientY - y) > 10) { far = true; setDraggingAgent(true) } }
    const end = (u) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end)
      if (far) setTimeout(() => setDraggingAgent(false), 0) // after the tree has handled the drop
      else if (u.type === 'pointerup') pick(p)
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end)
  }
  const rowMenu = (p) => ({
    items: [
      { key: 'edit', label: 'Edit name, description & avatar', icon: <Icon name="pen" size={14} /> },
      ...(p.remote ? [] : [{ key: 'open', label: 'Open folder', icon: <FolderIcon size={14} /> }]),
      { key: 'copy', label: 'Copy path', icon: <Icon name="copy" size={14} /> },
      { type: 'divider' },
      { key: 'remove', label: 'Remove from list', icon: <Icon name="close" size={14} />, danger: true },
    ],
    onClick: ({ key }) => {
      if (key === 'edit') openEdit(p)
      else if (key === 'open') ctx.ipc.send('open-folder', { cwd: p.cwd })
      else if (key === 'copy') copy(p.dir, 'Path copied')
      else if (key === 'remove') removeFolder(p)
    },
  })

  // Context ring: how full the model's context window is (last request of this session). 200K window, 1M once the session is past it.
  const ctxUsed = info && info.lastCtx ? info.lastCtx : 0
  const ctxMax = ctxUsed > 200000 ? 1000000 : 200000
  const ctxPct = Math.min(1, ctxUsed / ctxMax)
  const ctxColor = ctxPct > 0.9 ? '#dc2626' : ctxPct > 0.75 ? '#d97706' : '#3b82f6'
  const ctxRing = (
    <Tooltip title={ctxUsed ? 'Context: ' + fmtN(ctxUsed) + ' / ' + fmtN(ctxMax) + ' (' + Math.round(ctxPct * 100) + '%)' : 'Context: no data yet'}>
      <span style={{ display: 'inline-flex', padding: '0 4px', cursor: 'default' }}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9" stroke="var(--border)" strokeWidth="3" />
          <circle cx="12" cy="12" r="9" stroke={ctxColor} strokeWidth="3" strokeLinecap="round" strokeDasharray={2 * Math.PI * 9} strokeDashoffset={2 * Math.PI * 9 * (1 - ctxPct)} transform="rotate(-90 12 12)" />
        </svg>
      </span>
    </Tooltip>
  )
  // Composer is memo'd: give it stable callbacks (they read the latest closures through a ref) and a toolbar that only
  // changes with model/effort, so streaming replies and polling don't re-render the message box while you type.
  const composerCb = useRef({})
  composerCb.current = { send, addImages, settings: () => openSettings(), compact: () => { const c = curRef.current; if (c) sendNow(c.cwd, '/compact', []) }, stop: () => { const c = curRef.current; if (c) ctx.ipc.send('chat-stop', { cwd: c.cwd }) } }
  const composerSend = useCallback((t, now) => composerCb.current.send(t, now), [])
  const composerPick = useCallback((fs) => composerCb.current.addImages(fs), [])
  const composerStop = useCallback(() => composerCb.current.stop(), [])
  const composerRemoveAttach = useCallback((id) => setAttach((l) => l.filter((x) => x.id !== id)), [])
  const toolbar = useMemo(() => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <Dropdown trigger={['click']} placement="topLeft" menu={{
        items: [
          ...MODELS.map((m, i) => ({ key: 'm:' + m.value, label: <MenuRow label={m.label} right={m.value === model ? null : String(i + 1)} checked={m.value === model} /> })),
          { type: 'divider' },
          { key: 'effort', label: <MenuRow label="Effort" right={labelOf(EFFORTS, effort)} />, children: EFFORTS.map((e) => ({ key: 'e:' + e.value, label: <MenuRow label={e.label} checked={e.value === effort} /> })) },
          { type: 'divider' },
          { key: 'more', label: <MenuRow label="More models" />, children: MORE_MODELS.map((m) => ({ key: 'm:' + m.value, label: <MenuRow label={m.label} checked={m.value === model} /> })) },
        ],
        onClick: ({ key }) => {
          if (key.startsWith('m:')) setModel(key.slice(2))
          else if (key.startsWith('e:')) setEffort(key.slice(2))
        },
      }}>
        <Button size="small" type="text">{labelOf(ALL_MODELS, model)} <span style={{ color: 'var(--muted-foreground)', marginLeft: 6 }}>{labelOf(EFFORTS, effort)}</span></Button>
      </Dropdown>
      {cur ? <ContextMeter key={cur.cwd} ctx={ctx} cwd={cur.cwd} model={model} busy={busy} onCompact={() => composerCb.current.compact()} onSettings={() => composerCb.current.settings()} /> : null}
    </div>
  ), [model, effort, cur && cur.cwd, busy])

  useEffect(() => { setInfo(null); if (cur && !cur.missing) ctx.ipc.send('session-info', { cwd: cur.cwd }) }, [cur && cur.cwd, cur && cur.bound && cur.bound.sessionId])

  useEffect(() => { setGit(null) }, [cur && cur.cwd])
  useEffect(() => {
    if (!cur || cur.missing || !infoOpen) return
    const ask = () => ctx.ipc.send('git-changes', { cwd: cur.cwd })
    // always: decides whether the Git tab exists. Opening the Git tab also fetches, so "behind" is fresh
    ctx.ipc.send('git-changes', { cwd: cur.cwd, fetch: rightTab === 'git' })
    if (rightTab !== 'git' && rightTab !== 'files') return
    const t = setInterval(ask, 5000)
    return () => clearInterval(t)
  }, [cur && cur.cwd, infoOpen, rightTab])
  const hasGit = !!(cur && git && git.cwd === cur.cwd && git.repos.length > 0)
  useEffect(() => { if (rightTab === 'git' && git && cur && git.cwd === cur.cwd && !git.repos.length) setRightTab('info') }, [git, rightTab])
  const [devOpen, setDevOpen] = useState(false) // the Dev servers popover under the ▶ button in the header
  useEffect(() => { if (cur && !cur.missing) ctx.ipc.send('dev-servers', { cwd: cur.cwd }) }, [cur && cur.cwd, devOpen])
  useEffect(() => { if (cur && /^ssh:\/\//.test(cur.cwd)) ctx.ipc.send('port-forwards', { cwd: cur.cwd }) }, [cur && cur.cwd, devOpen])
  useEffect(() => { setDevOpen(false) }, [cur && cur.cwd])
  // while the popover is open, look again now and then: a server started or stopped elsewhere shows up (SSH less often, it costs a round trip)
  useEffect(() => {
    if (!cur || cur.missing || !devOpen) return
    const cwd = cur.cwd, t = setInterval(() => ctx.ipc.send('dev-servers', { cwd }), /^ssh:\/\//.test(cwd) ? 15000 : 5000)
    return () => clearInterval(t)
  }, [cur && cur.cwd, devOpen])
  const devInfo = cur ? devCfg[cur.cwd] : null
  const hasDev = !!(devInfo && devInfo.exists)
  const devRunning = !!(cur && devInfo && (devInfo.configs || []).some((c) => { const t = docks[cur.cwd] && docks[cur.cwd].tabs.find((x) => x.server === c.name); return (t && !t.exited) || (c.port && devInfo.listen && (devInfo.listen[c.port] || []).some((x) => x.mine)) }))

  // ── Files tab: lazy tree
  const [dirs, setDirs] = useState({})       // abs path -> entries
  const [openDirs, setOpenDirs] = useState({}) // abs path -> true
  useEffect(() => {
    const off = ctx.ipc.on('dir-list', (d) => setDirs((m) => (JSON.stringify(m[d.path]) === JSON.stringify(d) ? m : { ...m, [d.path]: d })))
    return () => off && off()
  }, [])
  useEffect(() => { setDirs({}); setOpenDirs({}) }, [cur && cur.cwd])
  useEffect(() => { if (infoOpen && rightTab === 'files') loadMonaco().catch(() => {}) }, [infoOpen, rightTab]) // warm up the editor before the first file is opened
  const explorerRootRef = useRef(null)
  explorerRootRef.current = explorer && explorer.root
  const openDirsRef = useRef({})
  openDirsRef.current = openDirs
  useEffect(() => {
    if (!cur || cur.missing || !((infoOpen && rightTab === 'files') || explorer)) return
    // refresh on entry and every few seconds while the tree is visible
    const refresh = () => {
      ctx.ipc.send('list-dir', { path: cur.dir })
      if (explorerRootRef.current && explorerRootRef.current !== cur.dir) ctx.ipc.send('list-dir', { path: explorerRootRef.current })
      Object.keys(openDirsRef.current).filter((k) => openDirsRef.current[k]).forEach((k) => ctx.ipc.send('list-dir', { path: k }))
    }
    refresh()
    const t = setInterval(refresh, 4000)
    return () => clearInterval(t)
  }, [cur && cur.cwd, infoOpen, rightTab, !!explorer])
  const toggleDir = (p) => setOpenDirs((o) => { const n = { ...o, [p]: !o[p] }; if (n[p]) ctx.ipc.send('list-dir', { path: p }); return n })
  const gitStatusOf = useMemo(() => {
    const m = {}
    if (git) for (const r of git.repos) for (const f of r.files) m[r.top + '/' + f.rel] = f.status
    return m
  }, [git])
  const dirtyDirsOf = useMemo(() => {
    const m = {}
    for (const p of Object.keys(gitStatusOf)) { let c = p; while (true) { const i = c.lastIndexOf('/'); if (i <= 0) break; c = c.slice(0, i); m[c] = true } }
    return m
  }, [gitStatusOf])
  // The tree beside the viewer: the project for a project file; for a file outside it, the folder that holds it when that folder
  // belongs to the file (a memory folder, a skill folder, the agents folder), so it opens next to its siblings. A CLAUDE.md outside
  // the project sits in a general folder (~/.claude, another repo): it opens on its own, without a tree.
  // diff: opened from Git changes, so the viewer starts on the diff vs. the last commit; from anywhere else it starts as a plain editor
  const openFile = (p, root, diff = false) => {
    setDiffOff((m) => (!!m[p] === !diff ? m : { ...m, [p]: !diff }))
    // a Markdown file opens on its rendered preview, except from Git changes (there the diff is what you came for)
    if (MD_RE.test(p)) setMdPreview((m) => (!!m[p] === !diff ? m : { ...m, [p]: !diff }))
    const inProject = !!cur && p.startsWith(cur.dir.replace(/\/$/, '') + '/')
    if (!root && !inProject && /\/CLAUDE(\.local)?\.md$/i.test(p)) {
      setExplorer({ active: p, root: null, solo: true })
      if (!IMG_RE.test(p)) ctx.ipc.send('read-file', { path: p })
      return
    }
    const r = root || (inProject ? cur.dir : p.slice(0, p.lastIndexOf('/')) || '/')
    setExplorer({ active: p, root: r }) // one file at a time
    if (!IMG_RE.test(p)) ctx.ipc.send('read-file', { path: p }) // images are shown by ExplorerImage
    ctx.ipc.send('list-dir', { path: r })
    // reveal it in the tree: open every folder between the root and the file, then scroll the row into view
    const base = r.replace(/\/$/, '')
    if (p.startsWith(base + '/')) {
      const parts = p.slice(base.length + 1).split('/').slice(0, -1)
      const chain = parts.map((_, i) => base + '/' + parts.slice(0, i + 1).join('/'))
      if (chain.length) setOpenDirs((o) => { const n = { ...o }; chain.forEach((d) => { n[d] = true }); return n })
      chain.forEach((d) => ctx.ipc.send('list-dir', { path: d }))
    }
    revealRef.current = p
  }
  const revealRef = useRef(null)
  const [explorerView, setExplorerView] = useState('files') // Files dialog sidebar: 'files' | 'search'
  // the Files dialog sidebar: one width for both tabs, dragged on its right edge, remembered
  const [explorerW, setExplorerW] = useState(280)
  useEffect(() => { ctx.storage.get('explorerWidth').then((v) => { const n = Number(v); if (n >= 200) setExplorerW(Math.min(n, 720)) }).catch(() => {}) }, [])
  const dragExplorer = (e) => {
    e.preventDefault()
    const x0 = e.clientX, w0 = explorerW
    let w = w0
    const move = (ev) => { w = Math.max(200, Math.min(720, w0 + ev.clientX - x0, window.innerWidth - 400)); setExplorerW(w) }
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.style.cursor = ''; document.body.style.userSelect = ''; ctx.storage.set('explorerWidth', String(Math.round(w))) }
    document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none'
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up)
  }
  const [searchReveal, setSearchReveal] = useState(null) // { path, line, col, len, n }: where the editor jumps for a clicked result
  const openSearchHit = (p, line, col, len) => {
    const root = (explorer && explorer.root) || (cur && cur.dir)
    openFile(p, root)
    setSearchReveal((r) => ({ path: p, line, col, len, n: ((r && r.n) || 0) + 1 }))
  }
  // modified tracked file open in the viewer: fetch its HEAD version for the diff (again when its git status changes)
  const activeSt = explorer && explorer.active ? gitStatusOf[explorer.active] : null
  useEffect(() => {
    const p = explorer && explorer.active
    if (!p || IMG_RE.test(p)) return
    if (activeSt && activeSt !== 'U' && activeSt !== '!') ctx.ipc.send('read-file-base', { path: p })
    else setBaseData((m) => (m[p] == null ? m : { ...m, [p]: null }))
  }, [explorer && explorer.active, activeSt])
  useEffect(() => {
    const p = revealRef.current
    if (!p) return
    const el = document.querySelector('[data-tree-path="' + CSS.escape(p) + '"]')
    if (el) { el.scrollIntoView({ block: 'center' }); revealRef.current = null }
  })
  // right-click on a tree row. Finder only for a path on this Mac; for an SSH agent the path is the one on the host (no ssh:// prefix)
  const fileMenu = (abs) => {
    const remote = /^ssh:\/\//.test(abs)
    const plain = remote ? abs.replace(/^ssh:\/\/[^/]+/, '') || '/' : abs
    const root = cur ? cur.dir.replace(/\/$/, '') : ''
    const rel = root && abs.startsWith(root + '/') ? abs.slice(root.length + 1) : null
    return {
      items: [
        { key: 'newfile', label: 'New file', icon: <Icon name="add" size={14} /> },
        { type: 'divider' },
        ...(remote ? [] : [{ key: 'finder', label: 'Open in Finder', icon: <FolderIcon size={14} /> }]),
        { key: 'copy', label: 'Copy path', icon: <Icon name="copy" size={14} /> },
        ...(rel ? [{ key: 'rel', label: 'Copy relative path', icon: <Icon name="copy" size={14} /> }] : []),
        { type: 'divider' },
        { key: 'rename', label: 'Rename (Enter)', icon: <Icon name="pen" size={14} /> },
        { key: 'delete', label: remote ? 'Delete (⌫)' : 'Move to Trash (⌫)', icon: <Icon name="trash" size={14} />, danger: true },
      ],
      onClick: ({ key }) => {
        if (key === 'newfile') startCreate(isDirPath(abs) ? abs : abs.slice(0, abs.lastIndexOf('/')) || '/')
        else if (key === 'finder') ctx.ipc.send('reveal-path', { path: abs })
        else if (key === 'copy') copy(plain, 'Path copied')
        else if (key === 'rel') copy(rel, 'Path copied')
        else if (key === 'rename') { setTreeSel(abs); startRename(abs) }
        else if (key === 'delete') { setTreeSel(abs); askDelete(abs) }
      },
    }
  }
  // ── Rename / delete in the tree, like Finder: click a row to select it, Enter renames it in place, Delete (⌫) removes it after a confirm
  const [treeSel, setTreeSel] = useState(null)   // abs path of the selected row
  const [renaming, setRenaming] = useState(null) // { path, value }
  const isDirPath = (p) => { const i = p.lastIndexOf('/'); const d = dirs[p.slice(0, i) || '/']; const e = d && d.entries && d.entries.find((x) => x.name === p.slice(i + 1)); return !!(e && e.isDir) }
  const under = (p, base) => p === base || p.startsWith(base + '/')
  const startRename = (p) => {
    if (Object.keys(dirtyFiles).some((f) => under(f, p))) return message.warning('Save or discard the unsaved changes first')
    setRenaming({ path: p, value: p.slice(p.lastIndexOf('/') + 1) })
  }
  // the ref, not the state: Enter / Escape and the blur that follows when the input goes away must act once
  const renameRef = useRef(null)
  renameRef.current = renaming
  const cancelRename = () => { renameRef.current = null; setRenaming(null) }
  // ── New file: a name field at the top of the folder, Enter creates it and opens it, Escape cancels
  const [creating, setCreating] = useState(null) // { dir, value }
  const creatingRef = useRef(null)
  creatingRef.current = creating
  const openFileRef = useRef(null)
  openFileRef.current = openFile
  const startCreate = (dir) => {
    if (cur && dir !== cur.dir && dir !== (explorer && explorer.root)) setOpenDirs((o) => (o[dir] ? o : { ...o, [dir]: true }))
    if (!dirs[dir]) ctx.ipc.send('list-dir', { path: dir })
    setCreating({ dir, value: '' })
  }
  const cancelCreate = () => { creatingRef.current = null; setCreating(null) }
  // fromBlur: leaving the field with a name that can't be used just drops it, no error popup
  const commitCreate = (fromBlur) => {
    const c = creatingRef.current
    if (!c) return
    const name = c.value.trim()
    const d = dirs[c.dir]
    const taken = !!(d && d.entries && d.entries.some((x) => x.name.toLowerCase() === name.toLowerCase()))
    const bad = !name || name === '.' || name === '..' || name.includes('/')
    if (bad || taken) {
      if (fromBlur || !name) return cancelCreate()
      return message.error(name.includes('/') ? 'A name cannot contain "/"' : '"' + name + '" already exists')
    }
    creatingRef.current = null
    setCreating(null)
    ctx.ipc.send('create-file', { dir: c.dir, name })
  }
  const commitRename = () => {
    const r = renameRef.current
    if (!r) return
    renameRef.current = null
    setRenaming(null)
    const name = r.value.trim()
    if (!name || name === r.path.slice(r.path.lastIndexOf('/') + 1)) return
    if (name.includes('/')) return message.error('A name cannot contain "/"')
    ctx.ipc.send('rename-path', { path: r.path, name })
  }
  const askDelete = (p) => {
    const name = p.slice(p.lastIndexOf('/') + 1)
    const remote = /^ssh:\/\//.test(p)
    const dir = isDirPath(p)
    Modal.confirm({
      title: remote ? 'Delete "' + name + '"?' : 'Move "' + name + '" to the Trash?',
      content: remote ? 'This ' + (dir ? 'folder and everything in it' : 'file') + ' is deleted on ' + p.replace(/^ssh:\/\/([^/]+).*/, '$1') + '. This cannot be undone.'
        : (dir ? 'The folder and everything in it go' : 'The file goes') + ' to the Trash. You can put it back from Finder.',
      okText: remote ? 'Delete' : 'Move to Trash', cancelText: 'Cancel', okButtonProps: { danger: true },
      onOk: () => ctx.ipc.send('delete-path', { path: p }),
    })
  }
  useEffect(() => {
    const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/'
    const offs = [
      ctx.ipc.on('path-renamed', (d) => {
        if (d.error) return message.error('Could not rename: ' + d.error)
        if (!d.to || d.to === d.path) return
        const move = (p) => (p && under(p, d.path) ? d.to + p.slice(d.path.length) : p)
        ctx.ipc.send('list-dir', { path: parent(d.path) })
        setTreeSel((s) => move(s))
        setOpenDirs((o) => { const n = {}; for (const k of Object.keys(o)) n[move(k)] = o[k]; return n })
        setExplorer((x) => {
          if (!x || !x.active || !under(x.active, d.path)) return x
          const a = move(x.active)
          if (!IMG_RE.test(a)) ctx.ipc.send('read-file', { path: a })
          return { ...x, active: a }
        })
      }),
      ctx.ipc.on('file-created', (d) => {
        if (d.error) return message.error('Could not create the file: ' + d.error)
        ctx.ipc.send('list-dir', { path: d.dir })
        setOpenDirs((o) => (o[d.dir] ? o : { ...o, [d.dir]: true }))
        setTreeSel(d.path)
        if (openFileRef.current) openFileRef.current(d.path)
      }),
      ctx.ipc.on('path-deleted', (d) => {
        if (d.error) return message.error('Could not delete: ' + d.error)
        message.success((d.trash ? 'Moved to Trash: ' : 'Deleted ') + d.path.slice(d.path.lastIndexOf('/') + 1))
        ctx.ipc.send('list-dir', { path: parent(d.path) })
        setTreeSel((s) => (s && under(s, d.path) ? null : s))
        setExplorer((x) => (x && x.active && under(x.active, d.path) ? { ...x, active: null } : x))
      }),
    ]
    return () => offs.forEach((f) => f && f())
  }, [])
  // keys on the tree container (it takes focus when a row is clicked); the rename input handles its own keys
  const treeKeys = (e) => {
    if (renaming || !treeSel || e.target.tagName === 'INPUT') return
    if (e.key === 'Enter') { e.preventDefault(); startRename(treeSel) }
    else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); askDelete(treeSel) }
  }
  // ign: the folder itself is git-ignored, so everything under it is shown dimmed too
  const renderDir = (dir, depth, onFile = openFile, activePath = null, ign = false) => {
    const d = dirs[dir]
    if (!d) return <div style={{ padding: '3px 0 3px ' + (12 + depth * 16) + 'px', fontSize: 12, color: T.mute }}>Reading…</div>
    if (d.error) return <div style={{ padding: '3px 12px', fontSize: 12, color: '#b91c1c' }}>{d.error}</div>
    const newRow = creating && creating.dir === dir ? (
      <div key="__new" style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '3px 10px 3px ' + (10 + depth * 16) + 'px', fontSize: 13, borderRadius: 6 }}>
        <span style={{ width: 10, flexShrink: 0 }} />
        <span style={{ display: 'flex', flexShrink: 0 }}><FileGlyph name={creating.value || 'file'} /></span>
        <input autoFocus value={creating.value} spellCheck={false} aria-label="New file name" placeholder="File name"
          onChange={(ev) => { const value = ev.target.value; setCreating((c) => (c ? { ...c, value } : c)) }}
          onClick={(ev) => ev.stopPropagation()}
          onKeyDown={(ev) => {
            ev.stopPropagation()
            if (ev.key === 'Enter') { ev.preventDefault(); commitCreate(false) }
            else if (ev.key === 'Escape') { ev.preventDefault(); cancelCreate(); ev.currentTarget.closest('[tabindex]') && ev.currentTarget.closest('[tabindex]').focus() }
          }}
          onBlur={() => commitCreate(true)}
          style={{ flex: 1, minWidth: 0, font: 'inherit', fontSize: 13, padding: '0 4px', margin: '-1px 0', border: '1px solid var(--nonla-brand)', borderRadius: 4, outline: '2px solid rgba(217,119,87,.25)', background: 'var(--background)', color: 'inherit' }} />
      </div>
    ) : null
    if (!d.entries.length) return newRow || <div style={{ padding: '3px 0 3px ' + (12 + depth * 16) + 'px', fontSize: 12, color: T.mute }}>(empty)</div>
    return [newRow, ...d.entries.map((e) => {
      const abs = dir.replace(/\/$/, '') + '/' + e.name
      const st = gitStatusOf[abs]
      const open = !!openDirs[abs]
      const dim = ign || !!e.ignored
      return (
        <div key={abs}>
          <ContextMenu menu={fileMenu(abs)}>
          <div className="ca-row" data-tree-path={activePath ? abs : undefined} onClick={() => { if (renaming && renaming.path === abs) return; setTreeSel(abs); e.isDir ? toggleDir(abs) : onFile(abs) }} title={abs}
            style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '3px 10px 3px ' + (10 + depth * 16) + 'px', fontSize: 13, cursor: 'pointer', borderRadius: 6, background: treeSel === abs ? 'rgba(217,119,87,.26)' : activePath === abs ? 'var(--ad-sel)' : undefined }}>
            {e.isDir ? <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" style={{ flexShrink: 0, color: T.mute, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }}><path d="m9 6 6 6-6 6" /></svg> : <span style={{ width: 10, flexShrink: 0 }} />}
            <span style={{ display: 'flex', flexShrink: 0, opacity: dim ? 0.45 : 1 }}>{e.isDir ? <FolderFill size={16} name={e.name} open={open} /> : <FileGlyph name={e.name} />}</span>
            {renaming && renaming.path === abs ? (
              <input autoFocus value={renaming.value} spellCheck={false} aria-label="New name"
                onFocus={(ev) => { const v = ev.target.value, dot = e.isDir ? -1 : v.lastIndexOf('.'); ev.target.setSelectionRange(0, dot > 0 ? dot : v.length) }}
                onChange={(ev) => { const value = ev.target.value; setRenaming((r) => (r ? { ...r, value } : r)) }}
                onClick={(ev) => ev.stopPropagation()}
                onKeyDown={(ev) => {
                  ev.stopPropagation()
                  if (ev.key === 'Enter') { ev.preventDefault(); commitRename(); ev.currentTarget.closest('[tabindex]') && ev.currentTarget.closest('[tabindex]').focus() }
                  else if (ev.key === 'Escape') { ev.preventDefault(); cancelRename(); ev.currentTarget.closest('[tabindex]') && ev.currentTarget.closest('[tabindex]').focus() }
                }}
                onBlur={commitRename}
                style={{ flex: 1, minWidth: 0, font: 'inherit', fontSize: 13, padding: '0 4px', margin: '-1px 0', border: '1px solid var(--nonla-brand)', borderRadius: 4, outline: '2px solid rgba(217,119,87,.25)', background: 'var(--background)', color: 'var(--foreground)' }} />
            ) : <span style={{ ...ellipsis, flex: 1, minWidth: 0, color: st ? ST_COLOR[st] : (e.isDir && dirtyDirsOf[abs] ? '#a16207' : dim ? T.mute : undefined), opacity: dim && !st ? 0.75 : 1 }}>{e.name}</span>}
            {st ? <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 600, color: ST_COLOR[st] }}>{st}</span> : (e.isDir && dirtyDirsOf[abs] ? <span style={{ width: 6, height: 6, borderRadius: 3, background: '#a16207' }} /> : null)}
          </div>
          </ContextMenu>
          {e.isDir && open ? renderDir(abs, depth + 1, onFile, activePath, dim) : null}
        </div>
      )
    })]
  }
  // the project folder's name above the tree, as a heading (the tree itself is not nested under it)
  const filesEl = cur ? (
    <div style={{ margin: '0 -6px' }}>
      <ContextMenu menu={{ items: [{ key: 'newfile', label: 'New file', icon: <Icon name="add" size={14} /> }], onClick: () => startCreate(cur.dir) }}>
      <div title={cur.dir} style={{ display: 'flex', alignItems: 'center', gap: 7, margin: '0 6px 6px', padding: '5px 10px', fontSize: 12, fontFamily: MONO, color: T.mute, background: T.muted, border: '1px solid ' + T.border, borderRadius: 8 }}>
        <FolderFill size={16} open />
        {/* a long path is cut on the left: its end (the folder name) matters most */}
        <span style={{ ...ellipsis, flex: 1, minWidth: 0, direction: 'rtl', textAlign: 'left' }}>{'\u200E' + cur.dir}</span>
      </div>
      </ContextMenu>
      <div tabIndex={0} onKeyDown={treeKeys} style={{ outline: 'none' }}>{renderDir(cur.dir, 0)}</div>
    </div>
  ) : null
  const explorerActive = explorer && explorer.active
  const saveActive = () => {
    const p = explorer && explorer.active
    if (!p || !dirtyFiles[p] || editsRef.current[p] == null) return
    ctx.ipc.send('write-file', { path: p, content: editsRef.current[p] })
  }
  const closeExplorer = () => {
    const n = Object.keys(dirtyFiles).length
    const close = () => { setDirtyFiles({}); editsRef.current = {}; setExplorer(null) }
    if (!n) return close()
    Modal.confirm({ title: 'Discard unsaved changes?', content: n === 1 ? '1 file has changes that are not saved.' : n + ' files have changes that are not saved.', okText: 'Discard', cancelText: 'Keep editing', okButtonProps: { danger: true }, onOk: close })
  }

  useEffect(() => {
    if (!cur || cur.missing || !infoOpen || rightTab !== 'anatomy') return
    if (!anat || anat.cwd !== cur.cwd) setAnat(null)
    ctx.ipc.send('anatomy', { cwd: cur.cwd, force: true })
  }, [cur && cur.cwd, infoOpen, rightTab])

  const LANG = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx', json: 'json', md: 'markdown', mdx: 'markdown', html: 'html', css: 'css', scss: 'scss', py: 'python', sh: 'bash', zsh: 'bash', yml: 'yaml', yaml: 'yaml', toml: 'ini', go: 'go', rs: 'rust', sql: 'sql', xml: 'xml', swift: 'swift' }
  const langOf = (p) => LANG[(p.split('.').pop() || '').toLowerCase()] || 'plaintext'

  useEffect(() => {
    if (cur && infoOpen && rightTab === 'anatomy' && anatSub === 'prompt' && (!sysp || sysp.cwd !== cur.cwd)) ctx.ipc.send('system-prompt', { cwd: cur.cwd })
  }, [cur && cur.cwd, infoOpen, rightTab, anatSub])

  useEffect(() => { setFlowSel(null) }, [cur && cur.cwd])
  // popover height, measured before paint, so it can be centered on the node
  const popRef = useRef(null)
  const [popH, setPopH] = useState(0)
  useLayoutEffectR(() => { const h = popRef.current ? popRef.current.offsetHeight : 0; if (h !== popH) setPopH(h) })
  const offTools = new Set((cur && cur.disabledTools) || [])
  const offCount = flowSel && flowSel.kind === 'tools' ? flowSel.items.filter((t) => offTools.has(flowSel.prefix + t)).length : 0
  const toggleTools = (tools, off) => {
    if (!cur) return
    // optimistic: the backend saves it and sends the agent list back
    const n = new Set(offTools); tools.forEach((t) => (off ? n.add(t) : n.delete(t)))
    const nc = { ...cur, disabledTools: [...n].sort() }; curRef.current = nc; setCur(nc)
    ctx.ipc.send('tool-toggle', { cwd: cur.cwd, tools, off })
  }
  const selPanel = !flowSel ? null : (() => {
    const A = flowSel.anchor || { x: 0, y: 0, w: 0, h: 0, cw: 360, ch: 380 }
    const W = Math.min(flowSel.compact || flowSel.kind === 'tools' ? 420 : 340, A.cw - 16), H = Math.min(380, A.ch - 16)
    // where it opens: right of the node (centered on it), else left, else below, else above
    const cx = A.x + A.w / 2, center = A.y + A.h / 2, GAP = 10
    const ph = Math.min(popH || H, H)
    const side = A.x + A.w + GAP + W <= A.cw - 8 ? 'right' : A.x - GAP - W >= 8 ? 'left'
      : A.y + A.h + GAP + ph <= A.ch - 8 || A.y - GAP - ph < 8 && A.ch - (A.y + A.h) >= A.y ? 'bottom' : 'top'
    let left, top, maxH = H
    if (side === 'right' || side === 'left') {
      left = side === 'right' ? A.x + A.w + GAP : A.x - W - GAP
      top = Math.max(8, Math.min(center - ph / 2, A.ch - ph - 8))
    } else {
      left = Math.max(8, Math.min(cx - W / 2, A.cw - W - 8))
      maxH = Math.max(80, side === 'bottom' ? A.ch - (A.y + A.h + GAP) - 8 : A.y - GAP - 8)
      const h2 = Math.min(ph, maxH)
      top = side === 'bottom' ? A.y + A.h + GAP : A.y - GAP - h2
    }
    const arrowY = Math.max(14, Math.min(center - top, ph - 14))
    const arrowX = Math.max(16, Math.min(cx - left, W - 16))
    const B = '1px solid ' + T.border
    const arrow = side === 'right' ? { top: arrowY - 6, left: -6, borderLeft: B, borderBottom: B }
      : side === 'left' ? { top: arrowY - 6, right: -6, borderRight: B, borderTop: B }
      : side === 'bottom' ? { left: arrowX - 6, top: -6, borderLeft: B, borderTop: B }
      : { left: arrowX - 6, bottom: -6, borderRight: B, borderBottom: B }
    return (
    <div key={flowSel.key} ref={popRef} style={{ position: 'absolute', left, top, width: W, zIndex: 5 }}>
    <div style={{ position: 'relative', maxHeight: Math.min(H, maxH), display: 'flex', flexDirection: 'column',
      background: 'var(--background)', border: '1px solid ' + T.border, borderRadius: 12, boxShadow: '0 10px 30px rgba(16,24,40,.16), 0 2px 6px rgba(16,24,40,.08)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 6px 6px 12px', borderBottom: '1px solid ' + T.border, flexShrink: 0 }}>
        <span style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{flowSel.title}</span>
        <span style={{ fontSize: 11.5, color: T.mute, flexShrink: 0 }}>{flowSel.kind === 'tools' && offCount ? (flowSel.items.length - offCount) + '/' : ''}{flowSel.items.length}</span>
        {flowSel.status && flowSel.status !== 'connected' ? <span style={{ fontSize: 11, color: MCP_COLORS[flowSel.status] || T.mute, flexShrink: 0 }}>{flowSel.status}</span> : null}
        <span style={{ flex: 1 }} />
        <Button type="icon" size="small" aria-label="Close" icon={<Icon name="close" size={12} />} onClick={() => setFlowSel(null)} />
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 6 }}>
        {flowSel.kind === 'tools' && flowSel.items.length ? (() => {
          // devnonla-ui Tree: groups → tools, each row with its own switch (clicking a group row opens / closes it)
          const groups = groupTools(flowSel.items)
          const byKey = {}
          const treeData = groups.map(([g, list]) => {
            const full = list.map((t) => flowSel.prefix + t)
            byKey['g:' + g] = { group: true, name: g, full }
            return { key: 'g:' + g, title: g, children: list.map((t) => { byKey['t:' + t] = { name: t, full: [flowSel.prefix + t] }; return { key: 't:' + t, title: t } }) }
          })
          return (
            <div style={{ position: 'relative' }}>{/* each switch sits on its row's right edge (the Tree row is position: relative) */}
            <Tree key={flowSel.key} size="default" selectable={false} defaultExpandAll treeData={treeData} aria-label="Tools"
              titleRender={(node) => {
                const it = byKey[node.key]
                if (!it) return node.title
                const onN = it.full.filter((t) => !offTools.has(t)).length
                const on = onN > 0
                return (
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, paddingRight: 38 }}>
                    <span style={{ fontFamily: it.group ? undefined : 'ui-monospace, Menlo, monospace', fontSize: 13, fontWeight: it.group ? 600 : 400, color: on ? T.fg : T.mute, textDecoration: it.group || on ? 'none' : 'line-through', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{it.name}</span>
                    {it.group ? <span style={{ fontSize: 11, color: T.mute, flexShrink: 0 }}>{onN}/{it.full.length}</span> : null}
                    <span style={{ position: 'absolute', right: 4, display: 'flex' }}><Switch on={on} title={(on ? 'Turn off ' : 'Turn on ') + it.name} onChange={(v) => toggleTools(it.full, !v)} /></span>
                  </span>
                )
              }} />
            </div>
          )
        })() : flowSel.items.length ? flowSel.items.map((it) => {
          const o = typeof it === 'object' ? it : { name: it }
          return (
            <div key={o.name} className={o.file ? 'ca-row' : undefined} onClick={o.file ? () => openFile(o.file) : undefined} title={flowSel.compact ? o.desc : undefined}
              style={{ padding: flowSel.compact ? '0 8px' : '7px 8px', minHeight: flowSel.compact ? 32 : undefined, display: flowSel.compact ? 'flex' : undefined, alignItems: 'center', borderRadius: 8, cursor: o.file ? 'pointer' : 'default' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, flex: 1 }}>
                {flowSel.compact ? <span style={{ display: 'flex', color: '#db2777', flexShrink: 0, alignSelf: 'center' }}><FIcon name="skills" size={15} /></span> : null}
                <span style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: flowSel.compact ? 13 : 12, fontWeight: flowSel.compact ? 400 : 600, ...(flowSel.compact ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 } : { wordBreak: 'break-all' }) }}>{o.name}</span>
                {o.tag && !flowSel.compact ? <span style={{ marginLeft: 'auto', fontSize: 11, color: T.mute, flexShrink: 0 }}>{o.tag}</span> : null}
              </div>
              {o.desc && !flowSel.compact ? <div style={{ fontSize: 12, color: T.mute, marginTop: 2, fontFamily: o.mono ? 'ui-monospace, Menlo, monospace' : undefined, wordBreak: o.mono ? 'break-all' : undefined }}>{o.desc}</div> : null}
            </div>
          )
        }) : <div style={{ padding: 8, fontSize: 12, color: T.mute }}>{flowSel.status && flowSel.status !== 'connected' ? 'The server is not connected, so it has no tools.' : 'Nothing here.'}</div>}
      </div>
    </div>
    <div style={{ position: 'absolute', width: 12, height: 12, transform: 'rotate(45deg)', background: 'var(--background)', zIndex: 2, ...arrow }} />
    </div>
    )
  })()

  const ANAT_TABS = [
    { key: 'skills', label: 'Skills', emoji: '✨', hint: 'Skills Claude can load.' },
    { key: 'mcp', label: 'MCP', emoji: '🔌', hint: 'MCP servers and their tools.' },
    { key: 'memory', label: 'Memory', emoji: '🧠', hint: 'CLAUDE.md and auto memory loaded into the session.' },
    { key: 'agents', label: 'Subagents', emoji: '🤖', hint: 'Subagents Claude can hand work to.' },
    { key: 'tools', label: 'Tools', emoji: '🛠️', hint: 'Built-in tools, each with an on / off switch.' },
    { key: 'prompt', label: 'System prompt', emoji: '📜', hint: 'Exactly what Claude Code sent to the model on the latest turn of this session.' },
    { key: 'flow', label: 'Flow', emoji: '🗺️', hint: 'The path from when you type a prompt to when Claude replies.' },
  ]
  const countOf = (k) => !anat ? '' : k === 'flow' ? '' : k === 'prompt' ? '' : k === 'mcp' ? (anat.mcp || []).length : k === 'tools' ? (anat.tools || []).filter((t) => !t.startsWith('mcp__')).length : (anat[k] || []).length
  const aq = anatQ.toLowerCase()
  const match = (...xs) => !aq || xs.some((x) => String(x || '').toLowerCase().includes(aq))
  const card = { border: '1px solid ' + T.border, borderRadius: 12, padding: '10px 12px', display: 'flex', gap: 10, alignItems: 'flex-start' }
  const srcTag = (t) => <span style={{ marginLeft: 'auto', flexShrink: 0, fontSize: 11, color: T.mute }}>{t}</span>
  const MCP_COLOR = { connected: '#15803d', 'needs-auth': '#a16207', failed: '#b91c1c', pending: '#6b7280' }

  const anatBody = () => {
    if (!cur) return null
    if (!anat) return <div style={{ fontSize: 13, color: T.mute, padding: 4 }}>Reading Claude Code configuration…</div>
    if (anatSub === 'prompt') {
      if (!sysp || sysp.cwd !== cur.cwd) return <div style={{ fontSize: 13, color: T.mute }}>Reading session…</div>
      if (sysp.none) return <div style={{ fontSize: 13, color: T.mute }}>{sysp.none}</div>
      let pretty = sysp.raw
      try { pretty = JSON.stringify(JSON.parse(sysp.raw), null, 2) } catch (e) {}
      const show = () => setViewFile({ path: 'api-request-shape.json', virtual: true, monaco: true, title: 'api-request-shape.json', content: pretty })
      // in the panel: a code block filling it; full screen opens it in Monaco
      return (
        <div style={{ flex: 1, minHeight: 260, display: 'flex', flexDirection: 'column', border: '1px solid ' + T.border, borderRadius: 12, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '5px 6px 5px 12px', borderBottom: '1px solid ' + T.border, background: 'color-mix(in srgb, var(--muted) 45%, var(--background))', flexShrink: 0 }}>
            <FileGlyph name="api-request-shape.json" />
            <span style={{ fontSize: 13, fontWeight: 600 }}>api-request-shape.json</span>
            <span style={{ ...ellipsis, fontSize: 11.5, color: T.mute, minWidth: 0, flex: 1 }} title={'The last api-request-shape line of the session file (' + sysp.count + ' in the file): exactly what Claude Code sent on the latest turn'}>latest turn · {Math.round(sysp.raw.length / 1024)} KB</span>
            <Tooltip title="Copy"><Button type="icon" size="small" aria-label="Copy" icon={<Icon name="copy" size={13} />} onClick={() => copy(sysp.raw, 'Copied')} /></Tooltip>
            <Tooltip title="Reload"><Button type="icon" size="small" aria-label="Reload" icon={<Icon name="refresh" size={13} />} onClick={() => { setSysp(null); ctx.ipc.send('system-prompt', { cwd: cur.cwd }) }} /></Tooltip>
            <Tooltip title="Full screen"><Button type="icon" size="small" aria-label="Full screen" icon={<Icon name="maximize" size={13} />} onClick={show} /></Tooltip>
          </div>
          <style>{`.ca-sysp{border:none!important;border-radius:0!important}.ca-sysp .nonla-codeblock-body{max-height:none!important;flex:1 1 auto;min-height:0;overflow:auto}`}</style>
          <CodeBlock className="ca-sysp" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }} code={pretty} language="json" />
        </div>
      )
    }
    if (anatSub === 'flow') return (
      <div style={{ flex: 1, minHeight: 260, display: 'flex', flexDirection: 'column' }}>
        <div style={{ flex: 1, minHeight: 0, border: '1px solid ' + T.border, borderRadius: 12, overflow: 'hidden', position: 'relative' }}>
          <div style={{ position: 'absolute', top: 8, right: 8, zIndex: 4 }}><Tooltip title="Full screen"><Button type="icon" size="small" aria-label="Full screen" icon={<Icon name="maximize" size={13} />} onClick={() => { setFlowSel(null); setFlowBig(true) }} /></Tooltip></div>
          <AnatomyFlow anat={anat} off={cur.disabledTools} name={dName(cur)} sub={labelOf(ALL_MODELS, model) + ' · ' + labelOf(EFFORTS, effort)} onPick={setAnatSub} onSelect={(l, a) => setFlowSel(l ? { ...l, anchor: a } : null)} selected={flowSel && flowSel.key} phase={phases[cur.cwd]} />{selPanel}</div>
      </div>
    )
    // ── list tabs (Skills, MCP, Memory, Subagents, Tools): one look for all of them.
    // Level 1: section header (11.5 semibold, muted). Level 2: a row = marker in the tab's colour (same lightness everywhere),
    // name (system font 14, medium, full colour), one lighter line under it (12, muted and faded) and a small tag on the right (11).
    // No hover tooltips: click opens the file.
    const ACCENT = { skills: '#db2777', mcp: '#0891b2', memory: '#9333ea', agents: '#0d9488', tools: '#2563eb' }
    const nameSt = { fontSize: 14, fontWeight: 500, lineHeight: '20px', ...ellipsis, minWidth: 0 }
    const subSt = { fontSize: 12, lineHeight: '18px', color: 'color-mix(in srgb, var(--muted-foreground) 78%, var(--background))', ...ellipsis, minWidth: 0 }
    const tagSt = { fontSize: 11, lineHeight: '20px', color: T.mute, flexShrink: 0 }
    const marker = (color, dim) => (
      <span style={{ width: 16, height: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        <span style={{ width: 9, height: 9, borderRadius: 2.5, border: '1.5px solid ' + color, opacity: dim ? 0.3 : 0.6 }} />
      </span>
    )
    const empty = (t) => <div style={{ fontSize: 12, color: T.mute, padding: '0 4px' }}>{aq ? 'Nothing matches the filter.' : t}</div>
    // fold = a key in anatOpen: the section starts collapsed and its header toggles it
    const section = (title, n, kids, fold) => {
      const shut = !!fold && !anatOpen[fold]
      return (
        <div key={title} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div onClick={fold ? () => setAnatOpen((o) => ({ ...o, [fold]: !o[fold] })) : undefined}
            style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, fontWeight: 600, color: T.mute, padding: '0 4px', textTransform: 'capitalize', cursor: fold ? 'pointer' : 'default', userSelect: 'none' }}>
            {fold ? <span style={{ display: 'flex', transform: shut ? 'none' : 'rotate(90deg)', transition: 'transform .12s' }}><svg {...svgProps(12)} strokeWidth={2.2}><path d="m9 6 6 6-6 6" /></svg></span> : null}
            <span>{title} <span style={{ fontWeight: 400 }}>· {n}</span></span>
          </div>
          {shut ? null : <div style={{ border: '1px solid ' + T.border, borderRadius: 12, padding: 4, display: 'flex', flexDirection: 'column' }}>{kids}</div>}
        </div>
      )
    }
    const row = (key, { icon, name, tag, desc, file, off, right, onClick, indent }) => {
      const click = onClick || (file ? () => openFile(file) : undefined)
      return (
        <div key={key} className={click ? 'ca-row' : undefined} onClick={click}
          style={{ display: 'flex', gap: 10, alignItems: desc ? 'flex-start' : 'center', padding: '6px 8px 6px ' + (8 + (indent || 0)) + 'px', borderRadius: 8, cursor: click ? 'pointer' : 'default' }}>
          {icon}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <span style={{ ...nameSt, color: off ? T.mute : T.fg, textDecoration: off ? 'line-through' : 'none' }}>{name}</span>
              {tag ? <span style={{ ...tagSt, marginLeft: 'auto' }}>{tag}</span> : null}
            </div>
            {desc ? <div style={subSt}>{desc}</div> : null}
          </div>
          {right ? <span onClick={(e) => e.stopPropagation()} style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, alignSelf: 'center' }}>{right}</span> : null}
        </div>
      )
    }
    const toolSwitch = (full, label) => <Switch on={!full.every((t) => offTools.has(t))} title={(full.every((t) => offTools.has(t)) ? 'Turn on ' : 'Turn off ') + label} onChange={(v) => toggleTools(full, !v)} />
    const toolRow = (full, label, color, indent) => {
      const off = offTools.has(full)
      return row(full, { icon: marker(color, off), name: label, off, indent, right: toolSwitch([full], label) })
    }
    const kb = (n) => (n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B')
    const home = (p) => String(p || '').replace(/^\/Users\/[^/]+/, '~')

    if (anatSub === 'skills') {
      const all = (anat.skills || []).filter((k) => match(k.name, k.desc, k.source))
      if (!all.length) return empty('No skills.')
      return SKILL_GROUPS.map(([g, label]) => {
        const list = all.filter((k) => skillGroup(k.source, k.name) === g)
        if (!list.length) return null
        // the group header already says project / user / built-in; a plugin skill names its plugin
        return section(label, list.length, list.map((k) => row('k-' + g + k.name, {
          icon: marker(ACCENT.skills), name: '/' + k.name, tag: g === 'plugin' ? k.source : null, desc: k.desc || 'No description.', file: k.file,
        })), g === 'built-in' && all.some((k) => skillGroup(k.source, k.name) !== 'built-in') ? 'skills:built-in' : null) // built-in starts collapsed only when there are other skills to see first
      })
    }
    if (anatSub === 'mcp') {
      const servers = (anat.mcp || []).map((m) => {
        const pre = 'mcp__' + mcpKey(m.name) + '__'
        const tools = (anat.tools || []).filter((t) => t.startsWith(pre))
        const hit = match(m.name, m.status, m.source)
        return { m, pre, tools, shown: hit ? tools : tools.filter((t) => match(t.slice(pre.length))), hit }
      }).filter((x) => x.hit || x.shown.length)
      if (!servers.length) return empty('No MCP servers.')
      return section('Servers', servers.length, servers.map(({ m, pre, tools, shown }) => {
        const open = !!anatOpen[m.name] || (!!aq && shown.length > 0)
        const onN = tools.filter((t) => !offTools.has(t)).length
        const sc = MCP_COLORS[m.status] || '#64748b'
        const desc = (
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span style={{ width: 6, height: 6, borderRadius: 3, background: sc, flexShrink: 0 }} />
            <span style={{ color: sc, flexShrink: 0 }}>{m.status}</span>
            {tools.length ? <span style={{ flexShrink: 0 }}>· {onN === tools.length ? tools.length : onN + '/' + tools.length} tool{tools.length === 1 ? '' : 's'}</span> : null}
            {m.source ? <span style={{ ...ellipsis, minWidth: 0 }}>· {m.source}</span> : null}
          </span>
        )
        return (
          <div key={m.name}>
            {row('m-' + m.name, {
              icon: marker(ACCENT.mcp, m.status !== 'connected'), name: m.name, desc,
              onClick: tools.length ? () => setAnatOpen((o) => ({ ...o, [m.name]: !o[m.name] })) : undefined,
              right: tools.length ? <>{toolSwitch(tools, 'all ' + m.name + ' tools')}<span style={{ display: 'flex', color: T.mute, transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }}><svg {...svgProps(14)}><path d="m9 6 6 6-6 6" /></svg></span></> : null,
            })}
            {open ? shown.map((t) => toolRow(t, t.slice(pre.length), ACCENT.mcp, 26)) : null}
          </div>
        )
      }))
    }
    if (anatSub === 'memory') {
      const items = (anat.memory || []).filter((m) => match(m.path, m.scope))
      if (!items.length) return empty('No CLAUDE.md or memory yet.')
      const scopes = [...new Set(items.map((m) => m.scope || 'other'))]
      return scopes.map((sc) => {
        const list = items.filter((m) => (m.scope || 'other') === sc)
        // a small tree: one row per folder, its files under it by file name (MEMORY.md / CLAUDE.md first)
        const dirOf = (f) => f.slice(0, f.lastIndexOf('/'))
        const dirs = [...new Set(list.map((m) => dirOf(m.path)))]
        const first = (n) => (/^(MEMORY|CLAUDE)\.md$/i.test(n) ? 0 : 1)
        return section(sc, list.length, dirs.map((d) => (
          <div key={d}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px', minWidth: 0 }}>
              <span style={{ width: 16, height: 20, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><FolderFill size={15} open /></span>
              {/* the end of a long path matters most: cut it on the left */}
              <span style={{ ...subSt, flex: 1, direction: 'rtl', textAlign: 'left' }}>{'\u200E' + home(d)}</span>
            </div>
            {list.filter((m) => dirOf(m.path) === d).map((m) => m.path.split('/').pop()).sort((x, y) => first(x) - first(y) || x.localeCompare(y)).map((n) => row('f-' + d + '/' + n, {
              icon: marker(ACCENT.memory), name: n, tag: kb((list.find((m) => m.path === d + '/' + n) || {}).size || 0), file: d + '/' + n, indent: 26,
            }))}
          </div>
        )))
      })
    }
    if (anatSub === 'agents') {
      const all = (anat.agents || []).filter((a) => match(a.name, a.desc, a.source, a.tools))
      if (!all.length) return empty('No subagents.')
      const srcs = [...new Set(all.map((a) => a.source || 'other'))].sort((x, y) => (x === 'built-in') - (y === 'built-in') || (x === 'project' ? -1 : y === 'project' ? 1 : x === 'user' ? -1 : y === 'user' ? 1 : x.localeCompare(y)))
      return srcs.map((src) => {
        const list = all.filter((a) => (a.source || 'other') === src)
        return section(src, list.length, list.map((a) => row('a-' + src + a.name, {
          // the avatar is as tall as the two text lines, so an agent row is the same height as a skill row
          icon: <span style={{ width: 38, height: 38, borderRadius: 19, flexShrink: 0, background: tint(botColor(a.name), 0.14), display: 'flex', alignItems: 'center', justifyContent: 'center' }}><PixelBot name={a.name} size={24} ground={false} /></span>,
          name: a.name, desc: a.desc || 'No description.', file: a.file,
        })), src === 'built-in' && srcs.length > 1 ? 'agents:built-in' : null) // built-in starts collapsed only when there are other agents to see first
      })
    }
    if (anatSub === 'tools') {
      const tools = (anat.tools || []).filter((t) => !t.startsWith('mcp__'))
      const list = tools.filter((t) => match(t))
      if (!list.length) return empty('No built-in tools.')
      const onN = tools.filter((t) => !offTools.has(t)).length
      return section('Built-in tools', onN + '/' + tools.length + ' on', list.map((t) => toolRow(t, t, ACCENT.tools)))
    }
    return null
  }
  const anatomyEl = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, ...(anatSub === 'flow' || anatSub === 'prompt' ? { flex: 1, minHeight: 0 } : null) }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {ANAT_TABS.map((t) => {
          const on = anatSub === t.key
          return (
            <button key={t.key} type="button" onClick={() => setAnatSub(t.key)} style={{
              display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 10px', borderRadius: 9, border: 'none', cursor: 'pointer', fontSize: 13, fontFamily: 'inherit',
              background: on ? 'var(--foreground)' : T.muted, color: on ? 'var(--background)' : T.fg,
            }}>
              {t.label}{anat ? <span style={{ opacity: 0.6, fontSize: 12 }}>{countOf(t.key)}</span> : null}
            </button>
          )
        })}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...(anatSub === 'flow' || anatSub === 'prompt' ? { flex: 1, minHeight: 0 } : null) }}>{anatBody()}</div>
    </div>
  )

  // how a repo's branch stands against its upstream: badges for the header, most urgent first
  const syncOf = (r) => {
    const up = r.upstream || 'remote', out = []
    const n = (k, w) => k + ' ' + w + (k === 1 ? '' : 's')
    if (r.ahead) out.push({ key: 'ahead', label: '↑' + r.ahead, color: '#d97706', bg: 'rgba(217,119,6,.12)', tip: n(r.ahead, 'commit') + ' not pushed to ' + up, hint: 'Ask the agent to push' })
    if (r.behind) out.push({ key: 'behind', label: '↓' + r.behind, color: '#2563eb', bg: 'rgba(37,99,235,.12)', tip: n(r.behind, 'commit') + ' on ' + up + ' not pulled', ...(r.ahead ? { hint: 'Diverged from ' + up + ', ask the agent to merge or rebase' } : { pull: true }) })
    if (r.gone) out.push({ key: 'gone', label: 'gone', color: '#dc2626', bg: 'rgba(220,38,38,.12)', tip: up + ' no longer exists on the remote' })
    else if (!r.upstream && r.branch && !r.detached && 'upstream' in r) out.push({ key: 'local', label: 'local', color: '#d97706', bg: 'rgba(217,119,6,.12)', tip: 'Branch has no upstream (never pushed)', hint: 'Ask the agent to push' })
    return out
  }
  const changesEl = !git ? (
    <div style={{ padding: 8, fontSize: 13, color: T.mute }}>Scanning git…</div>
  ) : git.repos.length === 0 ? (
    <div style={{ padding: 8, fontSize: 13, color: T.mute }}>{git.error || 'No git repo found in this folder.'}</div>
  ) : (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {git.repos.map((r) => {
        const sync = syncOf(r)
        return (
        <div key={r.top} style={{ border: '1px solid ' + (sync.length ? sync[0].color : T.border), borderRadius: 14, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 12px', background: T.muted }}>
            <GitMark />
            <span title={r.top} style={{ ...ellipsis, fontWeight: 600, flex: 1, minWidth: 0 }}>{r.rel && r.rel !== '' ? r.rel : r.name}</span>
            {sync.map((b) => {
              const pill = { fontSize: 12, fontWeight: 600, color: b.color, background: b.bg, borderRadius: 999, padding: '1px 7px', flexShrink: 0, fontVariantNumeric: 'tabular-nums', border: 'none', fontFamily: 'inherit', lineHeight: '18px' }
              if (!b.pull) return <Tooltip key={b.key} title={b.hint ? b.tip + '. ' + b.hint + '.' : b.tip}><span style={pill}>{b.label}</span></Tooltip>
              const busy = !!pulling[r.top]
              return (
                <Tooltip key={b.key} title={busy ? 'Pulling…' : 'Pull ' + b.tip.replace(' not pulled', '') + ' (fast-forward only)'}>
                  <button type="button" disabled={busy} style={{ ...pill, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}
                    onClick={() => { setPulling((m) => ({ ...m, [r.top]: true })); ctx.ipc.send('git-pull', { cwd: cur.cwd, top: r.top }) }}>
                    {busy ? '…' : b.label}
                  </button>
                </Tooltip>
              )
            })}
            {r.branch ? <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: T.mute, flexShrink: 0 }}><BranchIcon size={13} />{r.branch}</span> : null}
          </div>
          <div style={{ padding: '6px 0' }}>
            {r.files.length === 0
              ? <div style={{ padding: '4px 12px', fontSize: 13, color: T.mute }}>No uncommitted changes</div>
              : <TreeNode node={buildTree(r.files)} depth={0} onOpen={(rel) => openFile(r.top + '/' + rel, undefined, true)} />}
          </div>
        </div>
        )
      })}
    </div>
  )

  useEffect(() => { if (cur && !cur.missing) ctx.ipc.send('list-commands', { cwd: cur.cwd }) }, [cur && cur.cwd, cur && cur.missing])

  const fmtT = (t) => (t ? new Date(t).toLocaleString() : '—')
  const fmtSize = (n) => (n == null ? '—' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB')
  const Row = ({ k, v, mono, onCopy }) => (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 13, minHeight: 22 }}>
      <span style={{ width: 118, flexShrink: 0, color: T.mute, whiteSpace: 'nowrap' }}>{k}</span>
      <span style={{ flex: 1, minWidth: 0, wordBreak: 'break-all', fontFamily: mono ? 'var(--font-mono, ui-monospace, Menlo, monospace)' : undefined, fontSize: mono ? 12 : 13 }}>{v}</span>
      {onCopy ? <Tooltip title="Copy"><Button type="icon" size="small" aria-label="Copy" icon={<Icon name="copy" size={12} />} onClick={onCopy} /></Tooltip> : null}
    </div>
  )
  const Section = ({ title, children }) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingTop: 12, borderTop: '1px solid ' + T.border }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: T.mute, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 2 }}>{title}</div>
      {children}
    </div>
  )
  // ── Dev Servers tab: each configuration of .claude/launch.json runs in its own tab of the bottom terminal dock ──
  const devTab = (cwd, name) => { const d = docks[cwd]; return d ? d.tabs.find((t) => t.server === name) : null }
  const showDevTab = (cwd, id) => setDocks((m) => { const d = m[cwd]; return d ? { ...m, [cwd]: { ...d, open: true, active: id, tick: (d.tick || 0) + 1 } } : m })
  const runDev = (cwd, c) => {
    const old = devTab(cwd, c.name)
    if (old) ctx.ipc.send('sh-close', { id: old.id })
    const id = 'dev-' + Math.random().toString(36).slice(2, 10)
    setDocks((m) => {
      const d = m[cwd] || { open: false, tabs: [], active: null, seq: 0, tick: 0 }
      const tabs = d.tabs.filter((t) => t.server !== c.name)
      return { ...m, [cwd]: { ...d, open: true, tabs: [...tabs, { id, title: c.name, run: c.script, server: c.name, url: c.url }], active: id, tick: (d.tick || 0) + 1 } }
    })
  }
  const devListen = (cwd, c) => { const d = devCfg[cwd], t = devTab(cwd, c.name); return !(t && !t.exited) && c.port && d && d.listen && d.listen[c.port] ? d.listen[c.port] : [] }
  // the same port held by a process of this project = this server, already running; held by one from another folder = another app, never stopped from here
  const devExt = (cwd, c) => { const l = devListen(cwd, c).filter((x) => x.mine); return l.length ? l : null }
  const devBusy = (cwd, c) => { const l = devListen(cwd, c).filter((x) => !x.mine); return l.length ? l : null }
  const killExt = (cwd, ext) => { ctx.ipc.send('dev-kill', { cwd, pids: ext.map((x) => x.pid) }); setTimeout(() => ctx.ipc.send('dev-servers', { cwd }), 1200) }
  const stopDev = (cwd, c) => {
    setDevStopping((m) => ({ ...m, [cwd + '|' + c.name]: Date.now() }))
    const ext = devExt(cwd, c); if (ext) return killExt(cwd, ext)
    const t = devTab(cwd, c.name); if (t && !t.exited) ctx.ipc.send('sh-stop', { id: t.id, port: c.port || 0 })
  }
  // Stopping: the row shows "Stopping…" (no Run button) until a fresh list says nothing of this project listens on its port any more and
  // its tab has ended. The list is asked for every 2 s meanwhile; after 20 s the row gives up and shows what the list says.
  const devIsStopping = (cwd, c) => !!devStopping[cwd + '|' + c.name]
  useEffect(() => {
    const keys = Object.keys(devStopping)
    if (!keys.length) return
    const now = Date.now(), done = []
    for (const k of keys) {
      const cwd = k.slice(0, k.indexOf('|')), name = k.slice(k.indexOf('|') + 1), since = devStopping[k], d = devCfg[cwd]
      const c = d && (d.configs || []).find((x) => x.name === name)
      const t = devTab(cwd, name), tabLive = !!(t && !t.exited)
      const held = !!(c && c.port && d.listen && (d.listen[c.port] || []).some((x) => x.mine))
      if (now - since > 20000 || !c || (!tabLive && d.at > since + 300 && !held)) done.push(k)
    }
    if (done.length) return setDevStopping((m) => { const n = { ...m }; for (const k of done) delete n[k]; return n })
    const cwds = [...new Set(keys.map((k) => k.slice(0, k.indexOf('|'))))]
    const iv = setInterval(() => { for (const cwd of cwds) ctx.ipc.send('dev-servers', { cwd }) }, 2000)
    return () => clearInterval(iv)
  }, [devStopping, devCfg, docks])

  const devEl = !cur || !devInfo ? null : (() => {
    const remote = /^ssh:\/\//.test(cur.cwd)
    const list = devInfo.configs || []
    const fw = remote ? fwd[cur.cwd] : null
    const fwOn = !!(fw && fw.on)
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 14, color: T.mute }}>Dev servers</span>
          <span style={{ flex: 1 }} />
          <a href="#" title="Open .claude/launch.json" onClick={(e) => { e.preventDefault(); setDevOpen(false); openFile(devInfo.file) }} style={{ color: T.mute, fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>launch.json</a>
        </div>
        {devInfo.error ? <div style={{ fontSize: 12.5, color: '#dc2626' }}>{devInfo.error}</div> : null}
        {!list.length && !devInfo.error ? <Empty description="No configurations in launch.json" /> : null}
        <style>{'.ad-dev-row{display:flex;align-items:center;gap:10px;padding:10px 10px 10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--background);transition:border-color .12s}.ad-dev-row:hover{border-color:color-mix(in srgb,var(--foreground) 22%,var(--border))}.ad-dev-ib{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--muted-foreground);cursor:pointer}.ad-dev-ib:hover{background:color-mix(in srgb,var(--foreground) 9%,transparent);color:var(--foreground)}.ad-dev-ib:disabled{opacity:.4;cursor:default}.ad-dev-ib.go{color:#16a34a}.ad-dev-ib.halt{color:#dc2626}@keyframes ad-dev-spin{to{transform:rotate(360deg)}}.ad-dev-spin{animation:ad-dev-spin .9s linear infinite}@keyframes ad-dev-blink{50%{opacity:.35}}.ad-dev-blink{animation:ad-dev-blink 1.2s ease-in-out infinite}.ad-dev-stopping{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;font-size:12px;color:#d97706;white-space:nowrap}.ad-dev-url{color:var(--muted-foreground);text-decoration:none}.ad-dev-url:hover{color:var(--foreground);text-decoration:underline}'}</style>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {list.map((c) => {
          const t = devTab(cur.cwd, c.name), ext = devExt(cur.cwd, c), busy = !ext && devBusy(cur.cwd, c), running = !!(t && !t.exited) || !!ext, stopping = devIsStopping(cur.cwd, c)
          const host = c.url ? c.url.replace(/^https?:\/\//, '').replace(/\/$/, '') : ''
          const tun = fwOn && c.port ? fw.ports[c.port] : null // the tunnel to this Mac, when Auto forward ports is on
          const linked = !remote || !!(tun && tun.state === 'on')
          // a forwarded server opens on this Mac's localhost, whatever host its url names on the SSH host
          const href = remote && c.url ? c.url.replace(/^(https?:\/\/)[^/]+/, '$1localhost:' + c.port) : c.url
          const note = tun && tun.state === 'error' ? { color: '#b45309', text: 'Not forwarded: ' + tun.error, tip: tun.error }
            : tun && tun.state === 'on' && !busy ? { color: '#16a34a', text: 'Forwarded to this Mac', tip: 'localhost:' + c.port + ' on this Mac opens the server on the SSH host' }
            : ext ? { color: T.mute, text: 'Started outside Agent Desk · pid ' + ext.map((x) => x.pid).join(', '), tip: ext.map((x) => x.pid + '  ' + x.cmd).join('\n') }
            : busy ? { color: '#b45309', text: 'Port ' + c.port + ' used by another app' + (busy[0].dir ? ' in ' + busy[0].dir.replace(/^\/(Users|home)\/[^/]+/, '~') : ''), tip: busy.map((x) => x.pid + '  ' + (x.dir || '?') + '\n' + x.cmd).join('\n\n') } : null
          const ib = (label, cls, onClick, icon, dis) => <Tooltip title={label}><button type="button" className={'ad-dev-ib' + (cls ? ' ' + cls : '')} aria-label={label} disabled={dis} onClick={onClick}>{icon}</button></Tooltip>
          return (
            <div key={c.key} className="ad-dev-row">
              <span title={stopping ? 'Stopping' : running ? 'Running' : 'Stopped'} className={stopping ? 'ad-dev-blink' : ''} style={{ width: 8, height: 8, borderRadius: 99, flexShrink: 0, background: stopping ? '#d97706' : running ? '#16a34a' : 'transparent', boxShadow: stopping ? '0 0 0 3px rgba(217,119,6,.15)' : running ? '0 0 0 3px rgba(22,163,74,.15)' : 'inset 0 0 0 1.5px #a3a3a3' }} />
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                <span title={(c.cwd ? c.cwd + ' $ ' : '$ ') + (c.command || '(no runtimeExecutable)')} style={{ fontWeight: 600, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                {host ? (!linked
                  ? <span title="Runs on the SSH host" style={{ fontSize: 12, color: T.mute, fontFamily: 'ui-monospace, Menlo, monospace' }}>{host}</span>
                  : <a href={href} className="ad-dev-url" title={'Open ' + href} onClick={(e) => { e.preventDefault(); ctx.ipc.send('open-url', { url: href }) }} style={{ fontSize: 12, fontFamily: 'ui-monospace, Menlo, monospace', alignSelf: 'flex-start' }}>{host}</a>) : null}
                {note ? <span title={note.tip} style={{ fontSize: 11.5, color: note.color, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{note.text}</span> : null}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                {t ? ib('Show output', '', () => { setDevOpen(false); showDevTab(cur.cwd, t.id) }, <DockIcon size={15} d={<><rect x="3" y="4" width="18" height="16" rx="3" /><path d="m7.5 10 2.5 2-2.5 2" /><path d="M12.5 15h4" /></>} />) : null}
                {stopping
                  ? <span className="ad-dev-stopping" title="Stopping the server and the processes that started it"><svg className="ad-dev-spin" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.56" /></svg>Stopping…</span>
                  : running
                  ? ib('Stop', 'halt', () => stopDev(cur.cwd, c), <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5" /></svg>)
                  : ib(c.script ? 'Run' : 'No runtimeExecutable in launch.json', 'go', () => runDev(cur.cwd, c), <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" /></svg>, !c.script)}
              </div>
            </div>
          )
        })}
        </div>
        {remote ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingTop: 2 }}>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 13, fontWeight: 500 }}>Auto forward ports</span>
              <span style={{ fontSize: 12, color: T.mute }}>{fwOn ? 'A port that listens on the SSH host opens as localhost on this Mac.' : 'These servers run on the SSH host. Turn this on to open them as localhost here.'}</span>
            </div>
            <Switch on={fwOn} title={fwOn ? 'Stop forwarding ports' : 'Forward listening ports to this Mac'} onChange={(v) => { setFwd((m) => ({ ...m, [cur.cwd]: { ...(m[cur.cwd] || { ports: {} }), on: v } })); ctx.ipc.send('port-forward-auto', { cwd: cur.cwd, on: v }) }} />
          </div>
        ) : null}
      </div>
    )
  })()
  const infoPanel = !cur ? null : (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div style={{ flexShrink: 0, padding: '12px 16px 8px', display: 'flex', alignItems: 'center', gap: 8 }}>
        <Tabs variant="pill" activeKey={rightTab} onChange={pickTab} items={[{ key: 'info', label: 'Info' }, { key: 'files', label: 'Files' }, { key: 'anatomy', label: 'Anatomy' }, ...(hasGit ? [{ key: 'git', label: 'Git changes' }] : [])]} />
        <span style={{ flex: 1 }} />
        {rightTab === 'git' ? <Tooltip title="Fetch remotes and rescan"><Button type="icon" size="small" aria-label="Rescan" icon={<Icon name="refresh" size={14} />} onClick={() => ctx.ipc.send('git-changes', { cwd: cur.cwd, fetch: true })} /></Tooltip> : null}
      </div>
      {/* Anatomy › Flow: the canvas fills the panel, so no scroll here */}
      <div style={{ flex: 1, minHeight: 0, overflowY: rightTab === 'anatomy' && (anatSub === 'flow' || anatSub === 'prompt') ? 'hidden' : 'auto', padding: '4px 16px 16px', display: 'flex', flexDirection: 'column' }}>
      {rightTab === 'git' ? changesEl : rightTab === 'files' ? filesEl : rightTab === 'anatomy' ? anatomyEl : (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <AgentAvatar p={cur} size={52} onClick={() => openEdit(cur)} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, fontSize: 15 }}>{dName(cur)}</div>
          <div style={{ fontSize: 13, color: T.mute }}>{(cur.profile && cur.profile.description) || 'No description'}</div>
        </div>
        <Tooltip title="Edit name, description & avatar"><Button type="icon" aria-label="Edit" icon={<Icon name="pen" size={14} />} onClick={() => openEdit(cur)} /></Tooltip>
      </div>

      <Section title="Folder">
        <Row k="Path" v={cur.dir} mono onCopy={() => copy(cur.dir, 'Path copied')} />
        {cur.remote ? <Row k="Host" v={cur.remote + (cur.offline ? ' (cannot connect)' : '')} mono /> : <div><Button size="small" icon={<FolderIcon size={14} />} onClick={() => ctx.ipc.send('open-folder', { cwd: cur.cwd })}>Open folder</Button></div>}
      </Section>

      {(() => {
        // the browser profiles added to this agent: it can use these and no others
        const me = people.find((p) => p.cwd === cur.cwd) || cur
        const mine = browsers.list.filter((b) => (me.browsers || []).includes(b.id))
        const others = browsers.list.filter((b) => !(me.browsers || []).includes(b.id))
        const set = (ids) => ctx.ipc.send('agent-browsers', { cwd: cur.cwd, ids })
        return (
          <Section title="Browsers">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 8, paddingBottom: 6 }}>
            {mine.map((b) => (
              <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 28 }}>
                <ChromeLogo size={20} />
                <span style={{ flex: 1, minWidth: 0, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</span>
                <Tooltip title="Remove from this agent"><Button type="icon" size="small" aria-label={'Remove ' + b.name} icon={<Icon name="close" size={12} />} onClick={() => set(mine.filter((x) => x.id !== b.id).map((x) => x.id))} /></Tooltip>
              </div>
            ))}
            {mine.length ? null : <div style={{ fontSize: 13, color: T.mute }}>None: this agent has no browser tools.</div>}
            <div style={{ marginTop: 2 }}>
              <Dropdown trigger={['click']} menu={{
                items: [...others.map((b) => ({ key: b.id, label: <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}><ChromeLogo size={15} />{b.name}</span> })), ...(others.length ? [{ type: 'divider' }] : []), { key: 'manage', label: 'Manage browsers…' }],
                onClick: ({ key }) => { if (key === 'manage') { setSchOpen(false); setAccOpen(false); setCcOpen(false); setBrOpen(true) } else set([...mine.map((x) => x.id), key]) },
              }}>
                <Button size="small" icon={<Icon name="add" size={14} />}>Add browser</Button>
              </Dropdown>
            </div>
            </div>
          </Section>
        )
      })()}

      {(() => {
        // this agent's scheduled tasks; editing happens on the Scheduled page
        const mine = sched.list.filter((t) => t.cwd === cur.cwd)
        const openSch = (req) => { setBrOpen(false); setAccOpen(false); setCcOpen(false); setSchOpen(true); setSchEdit(req) }
        return (
          <Section title="Scheduled">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 8, paddingBottom: 6 }}>
            {mine.map((t) => {
              const last = (t.runs || [])[0]
              const going = last && (last.status === 'running' || last.status === 'waiting')
              return (
                <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 28, opacity: t.enabled ? 1 : 0.6 }}>
                  <span style={{ color: going ? 'var(--nonla-brand)' : T.mute, display: 'flex', flexShrink: 0 }}><ClockIcon size={18} /></span>
                  <div role="button" tabIndex={0} title={t.crons.join('\n') + '\n\n' + t.prompt} onClick={() => openSch({ id: t.id })} onKeyDown={(e) => { if (e.key === 'Enter') openSch({ id: t.id }) }} style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}>
                    <div style={{ ...ellipsis, fontSize: 14 }}>{t.name}</div>
                    <div style={{ ...ellipsis, fontSize: 12, color: T.mute }}>
                      {going ? (last.status === 'running' ? 'Running now' : 'Waiting for the agent') : t.enabled && t.nextRun ? 'Next ' + whenText(t.nextRun) : t.enabled ? 'No upcoming run' : 'Off'}
                      {last && !going && (last.status === 'error' || last.status === 'missed') ? ' · last run ' + (last.status === 'error' ? 'failed' : 'missed') : ''}
                    </div>
                  </div>
                  <Switch on={!!t.enabled} onChange={(v) => ctx.ipc.send('schedule-toggle', { id: t.id, enabled: v })} title={t.enabled ? 'Turn off' : 'Turn on'} />
                </div>
              )
            })}
            {mine.length ? null : <div style={{ fontSize: 13, color: T.mute }}>None. Add one here, or ask the agent in chat, e.g. "every weekday at 9, check CI".</div>}
            <div style={{ marginTop: 2 }}>
              <Button size="small" icon={<Icon name="add" size={14} />} onClick={() => openSch({ cwd: cur.cwd })}>Add scheduled task</Button>
            </div>
            </div>
          </Section>
        )
      })()}

      {!cur.bound ? (
        <Section title="Session"><div style={{ fontSize: 13, color: T.mute }}>No session yet. Send the first message to create one.</div></Section>
      ) : (
        <>
          <Section title="Session">
            <Row k="Name" v={cur.bound.name} />
            <Row k="ID" v={cur.bound.sessionId} mono onCopy={() => copy(cur.bound.sessionId, 'Session ID copied')} />
            <Row k="Status" v={busy ? 'Replying…' : 'Idle'} />
            <Row k="Started" v={fmtT(info && info.startedAt)} />
            <Row k="Last active" v={fmtT(info && info.lastAt)} />
          </Section>
          {(() => {
            const rcs = rcMap[cur.cwd] || {}
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 12, borderTop: '1px solid ' + T.border }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 24 }} title={rcs.on ? 'On: control this session from the Claude app on your phone' : 'Control this session from the Claude app on your phone'}>
                  <svg {...svgProps(18)} style={{ color: T.mute, flexShrink: 0 }}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 14 }}>Remote Control</span>
                  {rcs.busy ? <span style={{ fontSize: 12, color: T.mute }}>Connecting…</span> : null}
                  <span style={{ opacity: rcs.busy ? 0.5 : 1, pointerEvents: rcs.busy ? 'none' : 'auto', display: 'flex' }}><Switch on={!!rcs.on} title={rcs.on ? 'Turn off Remote Control' : 'Turn on Remote Control'} onChange={(v) => rcSet(cur.cwd, v)} /></span>
                </div>
                {rcs.error ? <div style={{ fontSize: 12, color: '#b42318' }}>{rcs.error}</div> : null}
              </div>
            )
          })()}
          <Section title="Conversation">
            <Row k="Your messages" v={info ? info.userMsgs : '—'} />
            <Row k="Claude messages" v={info ? info.assistantMsgs : '—'} />
            <Row k="Tool calls" v={info ? info.toolCalls : '—'} />
          </Section>
          <Section title="Model">
            <Row k="Used" v={info && info.models && info.models.length ? info.models.join(', ') : '—'} mono />
            <Row k="Effort" v={(info && info.effort) || '—'} />
            <Row k="Claude Code" v={(info && info.version) || '—'} />
            <Row k="Git branch" v={(info && info.gitBranch) || '—'} />
          </Section>
          <Section title="Token">
            <Row k="Context" v={info ? fmtN(info.lastCtx) : '—'} />
            <Row k="Output" v={info ? fmtN(info.outTok) : '—'} />
            <Row k="Input" v={info ? fmtN(info.inTok) : '—'} />
            <Row k="Cache read" v={info ? fmtN(info.cacheRead) : '—'} />
            <Row k="Cache write" v={info ? fmtN(info.cacheWrite) : '—'} />
          </Section>
          <Section title="File">
            <Row k="Size" v={info ? fmtSize(info.size) : '—'} />
            <Row k="Path" v={(info && info.file) || '—'} mono onCopy={info && info.file ? () => copy(info.file, 'File path copied') : null} />
          </Section>
          <div><Button size="small" icon={<Icon name="refresh" size={14} />} onClick={() => ctx.ipc.send('session-info', { cwd: cur.cwd })}>Refresh</Button></div>
        </>
      )}
      </div>
      )}
      </div>
    </div>
  )
  const openSettings = () => { setSchOpen(false); setBrOpen(false); setAccOpen(false); setCcOpen(true); ctx.ipc.send('claude-update-check', {}) }
  const sidebarEl = (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, background: 'var(--sidebar)' }}>
      <style>{`.ca-tree,.ca-tree *,.ca-row,.ca-row *{user-select:none;-webkit-user-select:none}.ca-row{transition:background .12s}.ca-row:hover{background:var(--muted)}.ca-row.on:hover{filter:brightness(.98)}.ca-tree .ps-4{padding-inline-start:8px!important;padding-inline-end:8px!important;padding-block:8px!important}.ca-tree>div>.flex-col{gap:28px!important}.ca-tree>div>.flex-col>.relative{padding:0 0 8px 0;border:1.5px solid var(--border);border-radius:12px;overflow:hidden}.ca-tree .ps-4>.flex-col{gap:6px!important}.ca-tree>div>.flex-col>.relative>div>[data-tree-face]{padding:0!important}.ca-tree .min-h-8,[data-sortable-overlay] .min-h-8{padding:0!important}[data-sortable-overlay] .ps-4{padding:8px!important;display:flex;flex-direction:column;gap:6px}[data-sortable-overlay]>div:has(.ca-grp){padding:0 0 8px 0;border:1.5px solid var(--border);border-radius:12px;overflow:hidden}.ca-tree [data-tree-face]:has(.ca-sub):hover{background:transparent!important}.ca-sub:focus-visible{outline:2px solid var(--nonla-brand);outline-offset:-2px}@keyframes ca-blink{50%{opacity:.25}}.ca-busy{animation:ca-blink 1.2s ease-in-out infinite}.ca-grp .ca-grp-edit{opacity:0}.ca-grp:hover .ca-grp-edit{opacity:.7}.ca-grp-edit:hover{background:var(--muted)}.ca-side-scroll{scrollbar-width:thin;scrollbar-color:transparent transparent}.ca-side-scroll:hover{scrollbar-color:color-mix(in srgb, var(--muted-foreground) 45%, transparent) transparent}`}</style>
      <div style={{ flexShrink: 0, padding: '12px 10px 8px', display: 'flex', flexDirection: 'column', gap: 2, background: 'transparent', borderBottom: '1px solid var(--border-secondary)' }}>
        <div className="ca-row" onClick={() => ctx.ipc.send('add-folder', {})} style={navRow}>
          <Icon name="add" size={18} /><span>Add agent</span>
        </div>
        <div className="ca-row" onClick={openSsh} style={navRow}>
          <Icon name="globe" size={18} /><span>Add SSH agent</span>
        </div>
        <div className={'ca-row' + (brOpen ? ' on' : '')} onClick={() => { setSchOpen(false); setAccOpen(false); setCcOpen(false); setBrOpen(true) }} style={{ ...navRow, background: brOpen ? 'var(--ad-sel)' : undefined, fontWeight: brOpen ? 600 : undefined }}>
          <svg {...svgProps(18)}><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="4" /><path d="M10.88 21.94 15.46 14" /><path d="M21.17 8H12" /><path d="M3.95 6.06 8.54 14" /></svg><span>Browsers</span>
          {browsers.list.length ? <span style={{ marginLeft: 'auto', minWidth: 22, height: 22, padding: '0 7px', boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 11, fontSize: 12, fontWeight: 500, color: T.mute, background: 'color-mix(in srgb, var(--foreground) 7%, transparent)', fontVariantNumeric: 'tabular-nums' }}>{browsers.list.length}</span> : null}
        </div>
        <div className={'ca-row' + (schOpen ? ' on' : '')} onClick={() => { setBrOpen(false); setAccOpen(false); setCcOpen(false); setSchOpen(true); ctx.ipc.send('schedules-load', {}) }} style={{ ...navRow, background: schOpen ? 'var(--ad-sel)' : undefined, fontWeight: schOpen ? 600 : undefined }}>
          <ClockIcon size={18} /><span>Scheduled</span>
          {(() => {
            const n = sched.list.filter((t) => t.enabled).length
            const going = sched.list.some((t) => (t.runs || []).some((r) => r.status === 'running' || r.status === 'waiting'))
            return n ? <span style={{ marginLeft: 'auto', minWidth: 22, height: 22, padding: '0 7px', boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, borderRadius: 11, fontSize: 12, fontWeight: 500, color: T.mute, background: 'color-mix(in srgb, var(--foreground) 7%, transparent)', fontVariantNumeric: 'tabular-nums' }}>{going ? <span className="ca-busy" style={{ width: 6, height: 6, borderRadius: 3, background: 'var(--nonla-brand)' }} /> : null}{n}</span> : null
          })()}
        </div>
      </div>

      <div className="ca-side-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 2px 10px 10px' }}>
        {people.length === 0 && !Object.keys(teams).length ? (
          <div style={{ padding: '14px 12px', fontSize: 13, color: T.mute }}>No agents yet. Click "Add agent".</div>
        ) : (() => {
          const byOrder = (x, y) => ((x.order ?? 1e9) - (y.order ?? 1e9))
          const groups = [
            ...Object.entries(teams).sort((x, y) => ((x[1].order ?? 1e9) - (y[1].order ?? 1e9)) || ((x[1].created || 0) - (y[1].created || 0)))
              .map(([id, t]) => ({ id, team: t, list: people.filter((p) => p.team === id).sort(byOrder) })),
            { id: '_none', team: null, list: people.filter((p) => !p.team || !teams[p.team]).sort(byOrder) },
          ].filter((g) => g.team || g.list.length || draggingAgent)
          const items = groups.map((g) => ({ id: 'g:' + g.id, data: { kind: 'group', g }, children: folded[g.id] ? [] : g.list.map((p) => ({ id: 'a:' + p.cwd, data: { kind: 'agent', p, g } })) }))
          const onTree = (next) => {
            // an agent dropped on the upper half of the "No team" title lands just above it: it belongs in that box
            const at = next.findIndex((it, i) => it.id.startsWith('a:') && next[i + 1] && next[i + 1].id === 'g:_none')
            if (at >= 0) next = next.filter((it, i) => i !== at).map((it) => (it.id === 'g:_none' ? { ...it, children: [next[at], ...(it.children || [])] } : it))
            // top level must be groups; agents dropped onto agents get flattened into that group
            if (next.some((it) => !it.id.startsWith('g:'))) return
            const flat = (arr) => arr.flatMap((it) => [it, ...flat(it.children || [])])
            if (next.some((g) => flat(g.children || []).some((c) => c.id.startsWith('g:')))) return
            const teamOrder = next.map((g) => g.id.slice(2)).filter((id) => id !== '_none')
            const agents = []
            next.forEach((gi) => {
              const gid = gi.id.slice(2)
              const kids = folded[gid] ? groups.find((g) => g.id === gid).list.map((p) => 'a:' + p.cwd) : flat(gi.children || []).map((c) => c.id)
              kids.forEach((id, i) => agents.push({ cwd: id.slice(2), team: gid === '_none' ? null : gid, order: i }))
            })
            // optimistic update, backend persists and pushes the same back
            setPeople((list) => list.map((p) => { const a = agents.find((x) => x.cwd === p.cwd); return a ? { ...p, team: a.team, order: a.order } : p }))
            setTeams((ts) => { const n = { ...ts }; teamOrder.forEach((id, i) => { if (n[id]) n[id] = { ...n[id], order: i } }); return n })
            ctx.ipc.send('reorder', { teams: teamOrder, agents })
          }
          const renderGroup = (g) => {
            const color = (g.team && g.team.color) || '#94a3b8'
            const isFolded = !!folded[g.id]
            return (
              <div className="ca-grp" style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '6px 10px', margin: '0 0 4px', borderRadius: 0, border: 'none', fontSize: 13, color: T.mute, cursor: 'default', userSelect: 'none' }}>
                <span style={{ ...ellipsis, fontSize: 14, fontWeight: g.team ? 700 : 600, color: g.team ? T.fg : T.mute }} title={g.team && g.team.brief ? g.team.brief : ''}>{g.team ? g.team.name : (Object.keys(teams).length ? 'No team' : 'Agents')}</span>
                <span style={{ marginLeft: 'auto' }} />
                {g.team ? <span className="ca-grp-edit" onClick={(e) => { e.stopPropagation(); setTeamDlg({ id: g.id, name: g.team.name, brief: g.team.brief || '', color: g.team.color || TEAM_COLORS[0] }) }} title="Edit team" style={{ display: 'flex', padding: 2, borderRadius: 5 }}><Icon name="pen" size={12} /></span> : null}
              </div>
            )
          }
          const renderAgent = (p, g) => {
            const here = cur && cur.cwd === p.cwd && !brOpen && !accOpen && !ccOpen && !schOpen
            const shown = here && subOpen && subOpen.cwd === p.cwd ? subOpen.sub : null
            const active = here && !shown
            // the subagent on screen keeps its row after it finished, until you leave it
            const work = subs[p.cwd] || []
            const rows = shown && !work.some((s) => s.id === shown.id) ? work.concat([{ ...shown, over: true }]) : work
            const color = (g.team && g.team.color) || '#d97757'
            return (
              <div style={{ width: '100%', minWidth: 0 }}>
              <ContextMenu menu={rowMenu(p)}>
                <div className={'ca-row' + (active ? ' on' : '')} onPointerDown={(e) => pressRow(e, p)} title={p.missing ? 'Folder no longer exists: ' + p.dir : p.remote && p.offline ? 'Cannot connect to ' + p.remote : busyMap[p.cwd] && phases[p.cwd] ? phaseText(phases[p.cwd]) : ((p.profile && p.profile.description) || p.dir)} style={{
                  opacity: p.missing ? 0.5 : 1,
                  display: 'flex', alignItems: 'center', gap: 9, width: '100%', padding: '5px 8px', borderRadius: 9, cursor: 'pointer',
                  background: active ? 'var(--ad-sel)' : undefined,
                }}>
                  <AgentAvatar p={p} size={32} />
                  <div style={{ ...ellipsis, fontWeight: 500, flex: 1, minWidth: 0, textDecoration: p.missing ? 'line-through' : 'none' }}>{dName(p)}</div>
                  {p.missing ? <span style={{ fontSize: 10, fontWeight: 600, padding: '1px 5px', borderRadius: 5, background: 'rgba(185,28,28,.12)', color: '#b91c1c', flexShrink: 0 }}>deleted</span> : null}
                  {p.remote && !p.missing ? <span title={'SSH · ' + p.remote + (p.offline ? ' (cannot connect)' : '')} style={{ fontSize: 10, fontWeight: 600, padding: '1px 5px', borderRadius: 5, background: p.offline ? 'rgba(161,98,7,.14)' : 'rgba(37,99,235,.12)', color: p.offline ? '#a16207' : '#2563eb', flexShrink: 0 }}>{p.offline ? 'offline' : 'SSH'}</span> : null}
                  {busyMap[p.cwd] ? <span className="ca-busy" title="Replying" style={{ width: 7, height: 7, borderRadius: 4, background: 'var(--nonla-brand)', flexShrink: 0 }} /> : (bgTasks[p.cwd] || []).length ? <span title={(bgTasks[p.cwd] || []).length + ' running in background'} style={{ width: 7, height: 7, borderRadius: 4, background: '#a16207', flexShrink: 0 }} /> : null}
                </div>
              </ContextMenu>
              {rows.map((s) => {
                const on = !!shown && shown.id === s.id
                return (
                  // its own press, not a drag of the agent above
                  <button type="button" key={s.id} className={'ca-row ca-sub' + (on ? ' on' : '')} onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); openSub(p, s) }}
                    title={s.type + (s.description ? ' · ' + s.description : '') + (s.over ? '\nFinished' : s.doing ? '\n' + s.doing : '')}
                    style={{ display: 'flex', alignItems: 'center', gap: 7, width: 'calc(100% - 23px)', marginLeft: 23, marginTop: 1, padding: '4px 8px', border: 0, borderRadius: 7, background: on ? tint(color, 0.26) : 'transparent', color: on ? T.fg : T.mute, font: 'inherit', fontSize: 12.5, textAlign: 'left', cursor: 'pointer' }}>
                    <PixelBot name={s.type} size={18} ground={false} />
                    <span style={{ ...ellipsis, flex: 1, minWidth: 0 }}>{s.description || s.type}</span>
                    <span className={s.over ? undefined : 'ca-busy'} style={{ width: 6, height: 6, borderRadius: 3, background: s.over ? '#15803d' : 'var(--nonla-brand)', flexShrink: 0 }} />
                  </button>
                )
              })}
              </div>
            )
          }
          return (
            <div className="ca-tree">
              <SortableTree items={items} onChange={onTree}
                renderItem={(it) => (it.data.kind === 'group' ? renderGroup(it.data.g) : renderAgent(it.data.p, it.data.g))} />
            </div>
          )
        })()}
        <div className="ca-row" onClick={() => setTeamDlg({ name: '', brief: '', color: TEAM_COLORS[Object.keys(teams).length % TEAM_COLORS.length] })} style={{ ...navRow, marginTop: 6, color: T.mute }}>
          <svg {...svgProps(18)}><circle cx="9" cy="8" r="3" /><circle cx="17" cy="9.5" r="2.3" /><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5M15 14.2c2.6-.4 4.8 1.2 5.5 4.3" /></svg><span>New team</span>
        </div>
      </div>

      {cprof.dflt ? (() => {
        // the account every local agent runs under: its avatar, name and plan; a click lists the accounts to switch to
        const short = (x) => (x.id === 'default' ? (x.email || '').split('@')[0] || 'Account' : x.name)
        const all = [{ id: 'default', ...cprof.dflt }, ...cprof.list]
        const act = all.find((x) => x.id === curProf) || all[0]
        const nm = short(act)
        return (
          <div style={{ flexShrink: 0, borderTop: '1px solid ' + T.border, background: 'var(--background)' }}>
            <style>{'.ca-foot:hover,.ca-foot[aria-expanded=true]{background:var(--muted)!important}.ca-foot:focus-visible,.ca-update:focus-visible{outline:2px solid var(--nonla-brand);outline-offset:1px}.ca-spin{width:12px;height:12px;flex-shrink:0;border-radius:50%;border:2px solid var(--border);border-top-color:#d97706;animation:ca-rot .8s linear infinite}@keyframes ca-rot{to{transform:rotate(360deg)}}'}</style>
            {(() => {
              const busy = !!(ccRun && ccRun.running) || !!(cc && cc.updating)
              const failed = !busy && !!(ccRun && ccRun.error)
              if (ccOpen || !(busy || failed || (cc && cc.available))) return null
              const tone = failed ? { color: '#b42318', border: '1px solid rgba(180,35,24,.35)', background: 'rgba(180,35,24,.08)' } : { color: '#b45309', border: '1px solid rgba(217,119,6,.35)', background: 'rgba(217,119,6,.1)' }
              return (
                <button type="button" className="ca-update" onClick={() => { openSettings(); if (!busy && !failed) ctx.ipc.send('claude-update-run', {}) }} style={{ display: 'flex', alignItems: 'center', gap: 7, width: 'calc(100% - 16px)', margin: '6px 8px 0', padding: '5px 9px', borderRadius: 8, cursor: 'pointer', font: 'inherit', fontSize: 12, textAlign: 'left', ...tone }}>
                  {busy ? <span className="ca-spin" aria-hidden /> : <svg {...svgProps(13)} style={{ flexShrink: 0 }}><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" /></svg>}
                  <span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{busy ? 'Updating Claude Code…' : failed ? 'Claude Code update failed' : 'Claude Code ' + cc.latest}</span>
                  {busy ? null : <span style={{ flexShrink: 0, fontWeight: 600 }}>{failed ? 'Details' : 'Update'}</span>}
                </button>
              )
            })()}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 8px 6px' }}>
            <Dropdown trigger={['click']} placement="topLeft" menu={{
              items: [
                ...all.map((x) => ({ key: 'use:' + x.id, disabled: x.loggedIn === false, label: <MenuRow label={<span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><AccAvatar x={x} list={cprof.list} size={20} />{short(x) + (x.loggedIn === false ? ' (signed out)' : '')}</span>} right={x.id === curProf ? null : x.plan || ''} checked={x.id === curProf} /> })),
                { type: 'divider' },
                { key: 'manage', label: 'Manage accounts' },
                { key: 'settings', label: <MenuRow label="Settings" right={cc && cc.available ? 'Update' : ''} /> },
              ],
              onClick: ({ key }) => {
                if (key === 'settings') openSettings()
                else if (key === 'manage') { setSchOpen(false); setBrOpen(false); setCcOpen(false); setAccOpen(true); ctx.ipc.send('claude-profiles', { fresh: true }) }
                else if (key.startsWith('use:') && key.slice(4) !== curProf) { ctx.ipc.send('claude-profile-use', { id: key.slice(4) }); message.success('Now using ' + short(all.find((x) => x.id === key.slice(4)) || act)) }
              },
            }}>
              <button type="button" className="ca-foot" aria-label={'Claude account: ' + nm + '. Switch account'} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', border: 0, borderRadius: 8, background: accOpen || ccOpen ? 'var(--muted)' : 'transparent', cursor: 'pointer', color: T.fg, textAlign: 'left', font: 'inherit' }}>
                <AccAvatar x={act} list={cprof.list} size={22} />
                <span style={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'baseline', gap: 6 }}>
                  <span style={{ minWidth: 0, ...ellipsis, fontSize: 13, fontWeight: 500 }}>{nm}</span>
                  {act.plan ? <span style={{ flexShrink: 0, fontSize: 12, color: T.mute }}>· {act.plan}</span> : null}
                </span>
                <svg {...svgProps(14)} style={{ flexShrink: 0, color: T.mute }}><path d="m6 9 6 6 6-6" /></svg>
              </button>
            </Dropdown>
            <PlanUsage ctx={ctx} placement="topLeft" usage={planUsage && planUsage.by ? planUsage.by[curProf] || null : null} />
            </div>
          </div>
        )
      })() : null}
    </div>
  )
  const mainEl = (
      <div style={{ position: 'relative', flex: 1, height: '100%', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--card, #fff)' }}> {/* main chat column: white surface on the cream canvas */}
        {cur && !cur.missing && subOpen && subOpen.cwd === cur.cwd ? (
          <SubagentView key={subOpen.sub.sid} ctx={ctx} p={cur} sub={subOpen.sub} running={(subs[cur.cwd] || []).some((s) => s.id === subOpen.sub.id)} onBack={() => setSubOpen(null)} onLinkClick={onLinkClick} />
        ) : null}
        {!cur ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Empty bordered={false} title="Pick a folder to start chatting" description={null} />
          </div>
        ) : cur.missing ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
            <div style={{ maxWidth: 420, textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
              <AgentAvatar p={cur} size={56} />
              <div style={{ fontWeight: 600, fontSize: 16 }}>{dName(cur)}</div>
              <div style={{ fontSize: 14, color: T.mute }}>{cur.remote ? 'The folder of this agent no longer exists on ' + cur.remote + ', so chat, terminal and other features are disabled.' : 'The folder of this agent was deleted or moved, so chat, terminal and other features are disabled.'}</div>
              <div style={{ fontSize: 12, fontFamily: MONO, color: T.mute, wordBreak: 'break-all' }}>{cur.dir}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                {cur.remote ? <Button onClick={() => ctx.ipc.send('check-folder', { cwd: cur.cwd })}>Check again</Button> : null}
                <Button danger onClick={() => removeFolder(cur)}>Remove from list</Button>
              </div>
              <div style={{ fontSize: 12, color: T.mute }}>If you put the folder back where it was, the agent turns on again.</div>
            </div>
          </div>
        ) : (
          <>
            <div style={{ flexShrink: 0, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 12, borderBottom: '1px solid ' + T.border }}>
              <Tooltip title="Edit name, description & avatar"><span style={{ display: 'flex' }}><AgentAvatar p={cur} size={38} onClick={() => openEdit(cur)} /></span></Tooltip>
              <div style={{ minWidth: 140, flex: '1 1 0' }} title={cur.dir + (cur.bound ? '\nSession: ' + cur.bound.name : '') + (cur.profile && cur.profile.description ? '\n' + cur.profile.description : '')}>
                <div style={{ ...ellipsis, fontWeight: 600 }}>{dName(cur)}</div>
                <div style={{ ...ellipsis, fontSize: 12, color: T.mute, fontFamily: 'ui-monospace, Menlo, monospace', direction: 'rtl', textAlign: 'left' }}>{'\u200e' + cur.dir.replace(/^\/Users\/[^/]+/, '~')}</div>
              </div>
              {hasDev ? <DevPopover open={devOpen} setOpen={setDevOpen} running={devRunning}>{devEl}</DevPopover> : null}
              <Tooltip title={infoOpen ? 'Hide session info' : 'Session info'}>
                <Button type={infoOpen ? 'default' : 'icon'} aria-label="Session info" icon={<PanelRightIcon size={17} />} onClick={toggleInfo} />
              </Tooltip>
            </div>

            <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex' }}>
            <div ref={scrollRef} onScroll={onChatScroll} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '16px 24px 120px' }} onClickCapture={onLinkClick}>
              {/* the message column is always a little narrower than the input (700 vs 764, and 32px less on small widths); wide tables / code scroll inside it */}
              <style>{`.ca-msgs table{display:block;max-width:100%;overflow-x:auto}.ca-msgs pre{max-width:100%;overflow-x:auto}.ca-msgs img{max-width:100%}.ca-msgs :not(pre)>code{white-space:normal;overflow-wrap:break-word;word-break:normal}`}</style>
              <div className="ca-msgs" style={{ maxWidth: 760, width: 'calc(100% - 32px)', minWidth: 0, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
                {chat.length === 0 && !busy ? (
                  <Empty bordered={false} title={cur.bound ? 'No messages in this session' : 'No session yet'} description={cur.bound ? null : 'Send the first message to create a fixed session for this folder'} />
                ) : null}
                <ChatList chat={chat} limit={chatLimit} onMore={showMoreChat} />
                {taskList.length && (taskList.some((t) => t.status !== 'completed') || (busy && taskTouchedNow)) ? <TaskCard tasks={taskList} /> : null}
                {busy ? <StatusLine ctx={ctx} cwd={cur.cwd} chat={chat} phase={phases[cur.cwd]} /> : null}
                {(queues[cur.cwd] || []).map((q, i) => (
                  <QueuedMessage key={i} text={q.text} images={q.imgs ? q.imgs.map((x) => x.dataUrl) : []}
                    onSendNow={() => sendQueuedNow(cur.cwd, i)}
                    onCancel={() => cancelQueued(cur.cwd, i)} />
                ))}
                <div ref={endRef} />
              </div>
            </div>
            {showJump ? <button type="button" onClick={jumpBottom} aria-label="Scroll to bottom" title="Scroll to bottom" style={{ position: 'absolute', left: '50%', bottom: 12, transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', justifyContent: 'center', width: 32, height: 32, padding: 0, borderRadius: 999, border: '1px solid var(--border)', background: 'var(--background)', color: 'var(--foreground)', cursor: 'pointer', boxShadow: '0 2px 8px rgba(0,0,0,.12)' }}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M19 12l-7 7-7-7" /></svg></button> : null}
            </div>

            <div style={{ flexShrink: 0, padding: '8px 24px 12px', position: 'relative' }}>
              {(() => {
                const d = docks[cur.cwd], on = !!(d && d.open)
                return (
                  <div style={{ position: 'absolute', left: 24, right: 24, bottom: 0, pointerEvents: 'none' }}><div style={{ maxWidth: 764, margin: '0 auto' }}>{/* same frame as the input box, so the tab lines up with its left edge */}
                  <button type="button" className={'ad-term-tab' + (on ? ' on' : '')} onClick={toggleDock} aria-label={on ? 'Hide terminal' : 'Show terminal'} title={(on ? 'Hide terminal' : 'Show terminal') + ' · Ctrl+`'}>
                    <style>{'.ad-term-tab{position:relative;z-index:2;pointer-events:auto;display:flex;align-items:center;gap:5px;height:21px;padding:0 8px 0 7px;border:1px solid var(--border);border-bottom:none;border-radius:7px 7px 0 0;background:var(--muted);color:var(--muted-foreground);font:500 11px/1 system-ui,-apple-system,sans-serif;cursor:pointer;transition:color .15s,background .15s}.ad-term-tab:hover{color:var(--foreground)}.ad-term-tab.on{background:#1b1b1b;border-color:#2b2b2b;color:#a9a9b8}.ad-term-tab.on:hover{color:#e0def4}'}</style>
                    <DockIcon size={12} sw={2} d={<><rect x="3" y="4" width="18" height="16" rx="3" /><path d="m7.5 10 2.5 2-2.5 2" /><path d="M12.5 15h4" /></>} />
                    <span>Terminal</span>
                    <DockIcon size={11} sw={2.4} d={on ? <path d="m6 9 6 6 6-6" /> : <path d="m6 15 6-6 6 6" />} />
                  </button>
                  </div></div>
                )
              })()}
              <div style={{ maxWidth: 764, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <ActivityDock key={cur.cwd} bg={bgTasks[cur.cwd] || []} subs={subs[cur.cwd] || []} outputs={bgOut} onView={(s) => openSub(cur, s)}
                  onPoll={(taskId) => ctx.ipc.send('bg-output', { cwd: cur.cwd, taskId })} onStop={(taskId) => ctx.ipc.send('bg-stop', { cwd: cur.cwd, taskId })} />
                <div style={{ position: 'relative', zIndex: 1 }}
                  onPasteCapture={(e) => { const fs_ = e.clipboardData && e.clipboardData.files; if (fs_ && fs_.length && addImages(fs_)) e.preventDefault() }}
                  onDragOver={(e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault() }}
                  onDrop={(e) => { if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length && addImages(e.dataTransfer.files)) e.preventDefault() }}>
                  <Composer draftKey={cur.cwd} commands={commands} busy={busy}
                    placeholder={attach.length ? 'Add a message for the image…' : 'Message Claude… (/ for commands)'}
                    toolbar={toolbar} attach={attach} onRemoveAttach={composerRemoveAttach} onPickFiles={composerPick}
                    onSend={composerSend} onStop={composerStop} restore={restoreDraft} />
                </div>
              </div>
            </div>
          </>
        )}
        {cur && !cur.missing && docks[cur.cwd] && docks[cur.cwd].tabs.length ? (
          <ShellDock key={cur.cwd} ctx={ctx} cwd={cur.cwd} dock={docks[cur.cwd]} height={dockH} setHeight={setDockHeight}
            setDock={(fn) => setDocks((m) => ({ ...m, [cur.cwd]: fn(m[cur.cwd]) }))} />
        ) : null}
      </div>
  )
  // Fixed pixel widths (controlled `size`): maximizing the window must not rescale the side columns by percentage.
  // sidebar 200–360, right panel 260–700, and the middle column keeps at least ~340px.
  const [winW, setWinW] = useState(window.innerWidth || 1200)
  useEffect(() => { const f = () => setWinW(window.innerWidth || 1200); window.addEventListener('resize', f); return () => window.removeEventListener('resize', f) }, [])
  const sideEff = Math.max(200, Math.min(sideW || 288, 360, Math.floor(winW * 0.34)))
  // while a viewer dialog is open the layout underneath may be re-measured; never treat that as the user resizing a panel
  const modalOpen = !!explorer || !!viewFile || !!flowBig
  const rightEff = Math.max(260, Math.min(rightW, 700, winW - sideEff - 340))
  const chatEl = infoOpen && cur && !cur.missing ? (
    <Splitter style={{ height: '100%', width: '100%' }}
      onResize={(sizes) => { if (!modalOpen && sizes && sizes[1]) setRightW(Math.round(sizes[1])) }}
      onResizeEnd={(sizes) => { if (!modalOpen && sizes && sizes[1]) ctx.storage.set('rightWidth', String(Math.round(sizes[1]))) }}>
      <Splitter.Panel min={320}>{mainEl}</Splitter.Panel>
      <Splitter.Panel size={rightEff} min={260} max={700}>{infoPanel}</Splitter.Panel>
    </Splitter>
  ) : (
    <div style={{ height: '100%', display: 'flex', minWidth: 0 }}>{mainEl}</div>
  )

  // Browsers page: replaces the chat column while open; picking an agent in the sidebar goes back to it
  // one row per profile: its own colour while running, grey while stopped
  const BR_TINTS = [['#15803d', 'Green'], ['#2563eb', 'Blue'], ['#7c3aed', 'Purple'], ['#db2777', 'Pink'], ['#ea580c', 'Orange'], ['#0891b2', 'Teal']]
  const BR_OFF = '#8b8f98'
  const brMix = (c, pct, base) => 'color-mix(in srgb, ' + c + ' ' + pct + '%, ' + (base || 'var(--card)') + ')'
  const brIdle = browsers.idleMin === undefined ? 15 : browsers.idleMin
  const brDur = (s) => (s >= 86400 ? Math.floor(s / 86400) + 'd ' + Math.floor(s % 86400 / 3600) + 'h' : s >= 3600 ? Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm' : Math.max(1, Math.floor(s / 60)) + 'm')
  const brRam = (mb) => (mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : mb + ' MB')
  const brBlank = (u) => !u || /^(about:blank|chrome:\/\/newtab)/.test(u)
  const brAddress = (t) => { if (!t || brBlank(t.url)) return 'New tab'; try { const u = new URL(t.url); return u.host ? u.host + (u.pathname === '/' ? '' : u.pathname) : u.protocol } catch (e) { return t.url } }
  const brRunning = browsers.list.filter((b) => b.running)
  const brTotal = brRunning.reduce((n, b) => n + (b.ramMB || 0), 0)
  const brCancel = () => { setBrName(''); setBrAdding(false) }
  const brAdd = () => { ctx.ipc.send('browser-add', { name: brName }); brCancel() }
  const brRow = (b) => {
    const on = !!b.running, tint = b.tint || BR_TINTS[0][0]
    // tabs come in Chrome's strip order; show up to 8 of them, always including the one in front
    const tabs = on ? b.tabs || [] : []
    const front = tabs.find((t) => t.active)
    const from = Math.max(0, Math.min(tabs.indexOf(front) - 7, tabs.length - 8))
    const shown = tabs.slice(from, from + 8), extra = Math.max(0, (b.tabCount || 0) - shown.length)
    const favicon = (t) => (
      <span key={t.icon || ''} style={{ width: 14, height: 14, flexShrink: 0, display: 'flex' }}>
        {t.icon ? <img src={t.icon} alt="" width={14} height={14} referrerPolicy="no-referrer" style={{ borderRadius: 3 }} onError={(e) => { e.currentTarget.style.display = 'none'; e.currentTarget.nextSibling.style.display = 'block' }} /> : null}
        <svg {...svgProps(14)} style={{ display: t.icon ? 'none' : 'block', opacity: .65 }}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18" /></svg>
      </span>
    )
    const tabName = (t) => (brBlank(t.url) ? 'New tab' : t.title)
    const meta = on ? [b.tabCount != null ? b.tabCount + (b.tabCount === 1 ? ' tab' : ' tabs') : null, b.ramMB != null ? brRam(b.ramMB) : null, b.upSec ? 'up ' + brDur(b.upSec) : null].filter(Boolean).join(' · ') : ''
    return (
      <div key={b.id} className="adb-card" style={{ borderRadius: 14, background: T.card, border: '1px solid ' + (on ? brMix(tint, 45, 'var(--border)') : T.border), boxShadow: on ? '0 0 0 3px ' + brMix(tint, 9, 'transparent') : 'none', padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <button type="button" title="Change color" aria-label="Change color" aria-expanded={brPaint === b.id} onClick={() => setBrPaint(brPaint === b.id ? null : b.id)}
            style={{ position: 'relative', width: 42, height: 42, flexShrink: 0, padding: 0, border: 0, borderRadius: 21, background: 'none', cursor: 'pointer' }}>
            <span className={on ? 'adb-live' : undefined} aria-hidden style={{ width: 42, height: 42, borderRadius: 21, display: 'flex', alignItems: 'center', justifyContent: 'center', background: tint, color: '#fff', fontSize: 18, fontWeight: 600, opacity: on ? 1 : 0.5, transition: 'opacity .2s', animation: on ? 'adb-pulse 2s ease-out infinite' : 'none' }}>
              {(b.name || '?').trim().charAt(0).toUpperCase()}
            </span>
            <span aria-hidden style={{ position: 'absolute', right: -4, bottom: -4, width: 20, height: 20, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--card)', boxShadow: '0 0 0 1px ' + T.border }}><ChromeLogo size={14} /></span>
          </button>
          <div style={{ flex: 1, minWidth: 200, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ display: 'inline-grid', minWidth: 0, maxWidth: 360, fontSize: 15, fontWeight: 600 }}>
              <span aria-hidden style={{ gridArea: '1 / 1', visibility: 'hidden', whiteSpace: 'pre', overflow: 'hidden', height: 22 }}>{b.name + ' '}</span>
              <input key={b.id + ':' + b.name} defaultValue={b.name} aria-label="Browser name" title="Click to rename" size={1} maxLength={40} style={{ gridArea: '1 / 1', width: '100%', minWidth: 0, border: 0, padding: 0, background: 'transparent', color: T.fg, font: 'inherit', outline: 'none' }}
                onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== b.name) ctx.ipc.send('browser-rename', { id: b.id, name: v }); else e.target.value = b.name }}
                onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); else if (e.key === 'Escape') { e.target.value = b.name; e.target.blur() } }} />
            </span>
            <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 2, fontSize: 13, color: T.mute }}>
              <span>{on ? <><span style={{ color: '#15803d', fontWeight: 500 }}>Running</span>{meta ? ' · ' + meta : ''}</> : 'Stopped'}</span>
              {b.google && b.google.in !== null && b.google.in !== undefined ? (
                <span title={b.google.in ? 'Signed in to Google in this browser' : 'Not signed in to Google in this browser'} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, color: b.google.in ? T.fg : T.mute }}>
                  <span aria-hidden>·</span><GoogleG on={b.google.in} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.google.in ? b.google.email || 'Signed in' : 'Not signed in'}</span>
                </span>
              ) : null}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {on
              ? <Button size="small" onClick={() => ctx.ipc.send('browser-stop', { id: b.id })}>Stop</Button>
              : <Button size="small" disabled={!browsers.chrome} onClick={() => ctx.ipc.send('browser-open', { id: b.id })}>Open browser</Button>}
            <Dropdown trigger={['click']} placement="bottomRight" menu={{
              items: [
                { key: 'color', label: 'Change color', icon: <Icon name="pen" size={14} /> },
                { key: 'reveal', label: 'Show in Finder', icon: <FolderIcon size={14} /> },
                { key: 'path', label: 'Copy folder path', icon: <Icon name="copy" size={14} /> },
                { type: 'divider' },
                { key: 'delete', label: 'Delete browser', icon: <Icon name="trash" size={14} />, danger: true },
              ],
              onClick: ({ key }) => {
                if (key === 'color') setBrPaint(brPaint === b.id ? null : b.id)
                else if (key === 'reveal') ctx.ipc.send('browser-reveal', { id: b.id })
                else if (key === 'path') copy(b.folder, 'Path copied')
                else if (key === 'delete') Modal.confirm({ title: 'Delete "' + b.name + '"?', content: 'Its logins, cookies and history are removed from this Mac.', okText: 'Delete', cancelText: 'Cancel', okButtonProps: { danger: true }, onOk: () => ctx.ipc.send('browser-delete', { id: b.id }) })
              },
            }}>
              <button type="button" className="adb-iconbtn" aria-label={'More actions for ' + b.name} style={{ width: 30, height: 30, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0, border: 0, borderRadius: 8, background: 'transparent', color: T.mute, cursor: 'pointer' }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
              </button>
            </Dropdown>
          </div>
        </div>
        {brPaint === b.id ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingLeft: 54 }}>
            {BR_TINTS.map(([hex, label]) => (
              <button key={hex} type="button" title={label} aria-label={label} aria-pressed={hex === tint} onClick={() => { setBrPaint(null); ctx.ipc.send('browser-rename', { id: b.id, tint: hex }) }}
                style={{ width: 20, height: 20, padding: 0, borderRadius: 10, background: hex, cursor: 'pointer', border: '2px solid var(--card)', boxShadow: hex === tint ? '0 0 0 2px ' + hex : 'none' }} />
            ))}
          </div>
        ) : null}
        {shown.length ? (
          <div style={{ borderTop: '1px solid ' + T.border, paddingTop: 12, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {shown.map((t, k) => (
              <span key={from + k} title={tabName(t) + '\n' + t.url} style={{ maxWidth: 210, display: 'inline-flex', alignItems: 'center', gap: 7, padding: '4px 10px', borderRadius: 8, fontSize: 12, fontWeight: t.active ? 600 : 400, background: t.active ? brMix(tint, 10) : T.muted, color: T.fg }}>
                {favicon(t)}
                <span style={{ minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{tabName(t)}</span>
              </span>
            ))}
            {extra ? <span title={tabs.filter((t) => !shown.includes(t)).map(tabName).join('\n')} style={{ padding: '4px 8px', fontSize: 12, fontWeight: 600, color: T.mute }}>+{extra}</span> : null}
          </div>
        ) : null}
      </div>
    )
  }
  const settingsPage = <SettingsPage ctx={ctx} settings={settings} cc={cc} run={ccRun} />
  const accountsPage = <ClaudeAccountsPage ctx={ctx} cprof={cprof} usage={(planUsage && planUsage.by) || {}} run={claudeRun} onSignIn={(id) => { setClaudeRun({ kind: 'login', profile: id, running: true, text: '', error: '' }); ctx.ipc.send('claude-fix', { kind: 'login', profile: id }) }} />
  const schedPage = <SchedulePage ctx={ctx} sched={sched} people={people} modelOf={modelOf} onOpenAgent={pick} editReq={schEdit} onEditReq={setSchEdit} />
  const browsersPage = (
    <div style={{ height: '100%', overflowY: 'auto', background: T.bg }}>
      <style>{'@keyframes adb-pulse{0%{box-shadow:0 0 0 0 rgba(34,197,94,.55)}70%,100%{box-shadow:0 0 0 6px rgba(34,197,94,0)}}@media (prefers-reduced-motion:reduce){.adb-live{animation:none!important}}.adb-iconbtn:hover{background:var(--muted)!important;color:var(--foreground)!important}.adb-iconbtn:focus-visible{outline:2px solid var(--nonla-brand);outline-offset:2px}'}</style>
      <div style={{ maxWidth: 760, margin: '0 auto', padding: '36px 32px 48px', display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: '-.01em' }}>Browsers</h1>
          {brRunning.length ? <span style={{ fontSize: 12, fontWeight: 600, padding: '2px 10px', borderRadius: 999, background: 'rgba(34,197,94,.14)', color: '#15803d' }}>{brRunning.length} running{brTotal ? ' · ' + brRam(brTotal) : ''}</span> : null}
          <span style={{ flex: 1 }} />
          <Tooltip title="Close a window after this long without activity; logins stay">
            <span style={{ fontSize: 13, color: T.mute, whiteSpace: 'nowrap' }}>Auto-close</span>
          </Tooltip>
          <div style={{ width: 96 }}>
            <Select size="small" aria-label="Auto-close" value={brIdle} onChange={(v) => ctx.ipc.send('browser-idle', { min: v })}
              options={[{ value: 1, label: '1 min' }, { value: 5, label: '5 min' }, { value: 10, label: '10 min' }, { value: 15, label: '15 min' }, { value: 30, label: '30 min' }, { value: 60, label: '1 hour' }, { value: 0, label: 'Never' }]} />
          </div>
          <Button type="primary" disabled={brAdding} icon={<Icon name="add" size={14} />} onClick={() => setBrAdding(true)}>Add browser</Button>
        </div>

        {!browsers.chrome ? <div style={{ fontSize: 13, color: '#a16207' }}>Google Chrome was not found on this Mac.</div> : null}

        {brAdding ? (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Input autoFocus aria-label="Browser name" maxLength={40} value={brName} placeholder="Browser name, such as Work" onChange={(e) => setBrName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') brAdd(); else if (e.key === 'Escape') brCancel() }} />
            </div>
            <Button onClick={brCancel}>Cancel</Button>
            <Button type="primary" onClick={brAdd}>Add</Button>
          </div>
        ) : null}

        {browsers.list.map((b) => brRow(b))}
        {!browsers.list.length && !brAdding ? <div style={{ fontSize: 13.5, color: T.mute }}>No browsers yet.</div> : null}
      </div>
    </div>
  )

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: T.bg, color: T.fg }}>
      <ClaudeSetup ctx={ctx} status={claude} run={claudeRun} profile={curProf} profileName={(cprof.list.find((x) => x.id === curProf) || {}).name || ''} onStart={(kind) => setClaudeRun({ kind, profile: curProf, running: true, text: '', error: '' })} onCopy={(c) => copy(c, 'Command copied')} />
      {sideW === null ? null : (
        <Splitter style={{ flex: 1, minWidth: 0, minHeight: 0 }}
          onResize={(sizes) => { if (!modalOpen && sizes && sizes[0]) setSideW(Math.round(sizes[0])) }}
          onResizeEnd={(sizes) => { if (!modalOpen && sizes && sizes[0]) ctx.storage.set('sidebarWidth', String(Math.round(sizes[0]))) }}>
          <Splitter.Panel size={sideEff} min={200} max={360}>{sidebarEl}</Splitter.Panel>
          <Splitter.Panel min={320}>{schOpen ? schedPage : brOpen ? browsersPage : accOpen ? accountsPage : ccOpen ? settingsPage : chatEl}</Splitter.Panel>
        </Splitter>
      )}

      <Modal open={flowBig && !!anat} centered width="calc(100vw - 48px)" title={'Anatomy · ' + (cur ? dName(cur) : '')} footer={null} onCancel={() => setFlowBig(false)}
        styles={{ body: { overflow: 'hidden' }, content: { overflow: 'hidden' } }}>
        {flowBig && anat ? <div style={{ height: 'calc(100vh - 170px)', display: 'flex', flexDirection: 'column', gap: 8 }}><div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden' }}><AnatomyFlow anat={anat} off={cur ? cur.disabledTools : null} name={cur ? dName(cur) : 'Claude'} sub={labelOf(ALL_MODELS, model) + ' · ' + labelOf(EFFORTS, effort)} big phase={cur ? phases[cur.cwd] : null} onSelect={(l, a) => setFlowSel(l ? { ...l, anchor: a } : null)} selected={flowSel && flowSel.key} onPick={(k) => { setFlowBig(false); setAnatSub(k) }} />{selPanel}</div></div> : null}
      </Modal>

      <Modal open={!!explorer} footer={null} maskClosable={false} width="100vw" onCancel={closeExplorer} title={cur ? (() => { const rt = explorer && explorer.solo ? explorer.active.slice(0, explorer.active.lastIndexOf('/')).replace(/^\/Users\/[^/]+/, '~') : !explorer || !explorer.root || explorer.root === cur.dir ? dName(cur) : explorer.root.replace(/^\/Users\/[^/]+/, '~'); return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, userSelect: 'none' }}>
            <FolderFill size={20} name={rt} open />
            <span style={{ fontSize: 15, fontWeight: 600, letterSpacing: '-.01em' }}>{rt}</span>
            <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.05em', textTransform: 'uppercase', color: T.mute, background: 'var(--muted)', border: '1px solid ' + T.border, borderRadius: 999, padding: '1px 9px' }}>Files</span>
          </span>) })() : 'Files'}
        style={{ top: 10, left: 10, transform: 'none', animation: 'none', width: 'calc(100vw - 20px)', maxWidth: 'calc(100vw - 20px)', height: 'calc(100vh - 20px)', maxHeight: 'calc(100vh - 20px)', borderRadius: 12, border: '1px solid #8c959f', boxShadow: '0 8px 28px rgba(31,35,40,.18)', overflow: 'hidden', boxSizing: 'border-box' }}
        styles={{ body: { padding: 0, overflow: 'hidden' }, header: { padding: '8px 14px', background: '#dde4ec', borderBottom: '1px solid #8c959f' } }}>
        {explorer && cur ? (
          <div style={{ display: 'flex', height: 'calc(100vh - 68px)' }}>
            {explorer.solo ? null : (<>
            <div style={{ width: explorerW, flexShrink: 0, overflowY: 'auto', borderRight: '1px solid ' + T.border, padding: '0 4px 6px', background: 'color-mix(in srgb, var(--muted) 45%, var(--background))' }}>
              {/* sidebar tabs, like VS Code's Explorer / Search */}
              <div style={{ position: 'sticky', top: 0, zIndex: 2, margin: '0 -4px 6px', padding: '8px 8px 6px', background: 'color-mix(in srgb, var(--muted) 45%, var(--background))' }}>
                <Tabs variant="pill" activeKey={explorerView} onChange={setExplorerView} items={[{ key: 'files', label: 'Files' }, { key: 'search', label: 'Search' }]} />
              </div>
              {explorerView === 'search' ? null : <div style={{ padding: '0 10px 6px', fontSize: 11, fontWeight: 600, color: T.mute, letterSpacing: '.04em', textTransform: 'uppercase' }}>{!explorer.root || explorer.root === cur.dir ? dName(cur) : explorer.root.split('/').pop()}</div>}
              {/* kept mounted while on Files, so the query and results are still there when you come back */}
              <div style={{ display: explorerView === 'search' ? 'block' : 'none' }}>
                <SearchPanel ctx={ctx} root={explorer.root || cur.dir} active={searchReveal && searchReveal.path === explorer.active ? searchReveal : null} onOpen={openSearchHit} />
              </div>
              {explorerView === 'search' ? null : <div tabIndex={0} onKeyDown={treeKeys} style={{ outline: 'none' }}>{renderDir(explorer.root || cur.dir, 0, (f) => openFile(f, explorer.root || cur.dir), explorer.active)}</div>}
            </div>
            <div role="separator" aria-orientation="vertical" aria-label="Resize sidebar" title="Drag to resize" onMouseDown={dragExplorer} className="ad-ex-resize"
              style={{ width: 7, margin: '0 -4px 0 -3px', flexShrink: 0, cursor: 'col-resize', position: 'relative', zIndex: 3 }} />
            <style>{'.ad-ex-resize:hover{background:linear-gradient(90deg,transparent 2px,var(--nonla-brand) 2px,var(--nonla-brand) 4px,transparent 4px)}'}</style>
            </>)}
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              {explorer.active ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 16px', borderBottom: '1px solid ' + T.border, background: 'color-mix(in srgb, var(--muted) 45%, var(--background))' }}>
                  <FileGlyph name={explorer.active.split('/').pop()} />
                  <span style={{ ...ellipsis, fontFamily: MONO, fontSize: 13, fontWeight: 500, minWidth: 0, flex: 1, direction: 'rtl', textAlign: 'left' }} title={explorer.active}>{'\u200E' + explorer.active.replace(/^\/Users\/[^/]+/, '~')}</span>
                  {dirtyFiles[explorer.active] ? <span style={{ fontSize: 12, color: '#a16207', flexShrink: 0 }}>● Unsaved</span> : null}
                  {MD_RE.test(explorer.active) ? <Tooltip title={mdPreview[explorer.active] ? 'Back to the editor' : 'Show the rendered Markdown'}><Button size="small" type={mdPreview[explorer.active] ? 'primary' : 'default'} onClick={() => setMdPreview((m) => ({ ...m, [explorer.active]: !m[explorer.active] }))}>Preview</Button></Tooltip> : null}
                  {baseData[explorer.active] != null && !mdPreview[explorer.active] ? <Tooltip title={diffOff[explorer.active] ? 'Show changes vs. last commit' : 'Hide diff, plain editor'}><Button size="small" type={diffOff[explorer.active] ? 'default' : 'primary'} onClick={() => setDiffOff((m) => ({ ...m, [explorer.active]: !m[explorer.active] }))}>Diff</Button></Tooltip> : null}
                  <Tooltip title="Copy path"><Button type="icon" size="small" aria-label="Copy path" icon={<Icon name="copy" size={13} />} onClick={() => copy(explorer.active, 'Path copied')} /></Tooltip>
                  <Tooltip title="Save (⌘S)"><Button type="primary" size="small" disabled={!dirtyFiles[explorer.active]} onClick={saveActive}>Save</Button></Tooltip>
                </div>
              ) : null}
              <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
                {/* one Monaco instance for the whole dialog: switching files only swaps its model (no remount, no flicker) */}
                {/* hidden (not unmounted) under a Markdown preview: Monaco's scrollbar and overview ruler sit above other layers */}
                <div style={{ position: 'absolute', inset: 0, visibility: explorer.active && !(MD_RE.test(explorer.active) && mdPreview[explorer.active]) ? 'visible' : 'hidden' }}>
                  <MonacoView path={explorer.active || ''} content={explorer.active && fileData[explorer.active] ? fileData[explorer.active].content : null}
                    original={explorer.active && !diffOff[explorer.active] && baseData[explorer.active] != null ? baseData[explorer.active] : null}
                    onEdit={(p, v, dirty) => { editsRef.current[p] = v; setDirtyFiles((m) => (!!m[p] === dirty ? m : dirty ? { ...m, [p]: true } : (() => { const n = { ...m }; delete n[p]; return n })())) }}
                    onSave={saveActive} reveal={searchReveal} />
                </div>
                {explorer.active && MD_RE.test(explorer.active) && mdPreview[explorer.active] && fileData[explorer.active] && fileData[explorer.active].content != null ? (
                  // rendered with the unsaved edits, if any; the editor underneath keeps them
                  <div style={{ position: 'absolute', inset: 0, overflowY: 'auto', background: 'var(--background)', zIndex: 1 }}>
                    <div style={{ maxWidth: 900, margin: '0 auto', padding: '24px 32px 48px' }}>
                      <MdPreview path={explorer.active} value={editsRef.current[explorer.active] != null ? editsRef.current[explorer.active] : fileData[explorer.active].content} />
                    </div>
                  </div>
                ) : null}
                {explorer.active && IMG_RE.test(explorer.active) ? <ExplorerImage path={explorer.active} /> : (() => {
                  const d = explorer.active ? fileData[explorer.active] : null
                  const msg = !explorer.active ? ['Pick a file in the tree on the left', T.mute] : d && d.error ? [d.error, '#b91c1c'] : !d || d.content == null ? [null, T.mute] : null
                  if (!msg) return null
                  return <div style={{ position: 'absolute', inset: 0, background: 'var(--background)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: msg[1], fontSize: 13, opacity: msg[0] ? 1 : 0, transition: 'opacity .15s .12s' }}>{msg[0] || 'Reading file…'}</div>
                })()}
              </div>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal open={!!viewFile} centered width={viewFile && viewFile.monaco ? 'calc(100vw - 48px)' : 'min(960px, calc(100vw - 48px))'} onCancel={() => setViewFile(null)}
        title={viewFile ? <span title={viewFile.path}>{viewFile.title || viewFile.path.split('/').pop()}</span> : ''}
        footer={viewFile ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
            <span style={{ ...ellipsis, flex: 1, minWidth: 0, fontSize: 12, color: T.mute, fontFamily: 'ui-monospace, Menlo, monospace' }}>{viewFile.virtual ? (viewFile.content || '').length.toLocaleString() + ' chars' : viewFile.path}</span>
            {viewFile.virtual ? <Button size="small" icon={<Icon name="copy" size={13} />} onClick={() => copy(viewFile.content || '', 'Content copied')}>Copy content</Button> : <>
            <Button size="small" icon={<Icon name="copy" size={13} />} onClick={() => copy(viewFile.path, 'Path copied')}>Copy path</Button>
            <Button size="small" onClick={() => ctx.ipc.send('open-path', { path: viewFile.path })}>Open with app</Button></>}
            <Button size="small" type="primary" onClick={() => setViewFile(null)}>Close</Button>
          </div>
        ) : null}>
        {!viewFile ? null : (
          <div style={{ height: viewFile.monaco ? 'calc(100vh - 220px)' : 'min(620px, calc(100vh - 240px))', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            <style>{`.ca-fullcode .nonla-codeblock-body{max-height:none!important;flex:1 1 auto;min-height:0;overflow:auto}`}</style>
            {viewFile.error ? (
              <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--destructive, #b91c1c)', fontSize: 13 }}>{viewFile.error}</div>
            ) : viewFile.content == null ? (
              <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: T.mute, fontSize: 13 }}>Reading file…</div>
            ) : viewFile.monaco ? (
              <div style={{ flex: 1, minHeight: 0, border: '1px solid ' + T.border, borderRadius: 12, overflow: 'hidden' }}><MonacoView path={'/__view__/' + viewFile.path} content={viewFile.content} readOnly /></div>
            ) : viewFile.json ? (
              <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 12, border: '1px solid ' + T.border, borderRadius: 12 }}>
                {(() => { try { return <JsonTree value={JSON.parse(viewFile.content)} openDepth={Infinity} /> } catch (e) { return <pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{viewFile.content}</pre> } })()}
              </div>
            ) : (
              <CodeBlock className="ca-fullcode" style={{ flex: 1, minHeight: 0 }} code={viewFile.content} language={langOf(viewFile.path)} title={viewFile.title || viewFile.path.split('/').pop()} lineNumbers wordWrap={!!viewFile.virtual} />
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!teamDlg} width={640} title={teamDlg && teamDlg.id ? 'Edit team' : 'New team'} onCancel={() => { setTeamDlg(null) }}
        footer={teamDlg ? (
          <div style={{ display: 'flex', gap: 8, width: '100%' }}>
            {teamDlg.id ? <Button danger onClick={() => Modal.confirm({ title: 'Delete team "' + teamDlg.name + '"?', content: 'The agents stay, they are only removed from the team.', okText: 'Delete', cancelText: 'Cancel', okButtonProps: { danger: true }, onOk: () => { ctx.ipc.send('team-delete', { id: teamDlg.id }); setTeamDlg(null) } })}>Delete team</Button> : null}
            <span style={{ flex: 1 }} />
            <Button onClick={() => { setTeamDlg(null) }}>Cancel</Button>
            <Button type="primary" disabled={!teamDlg.name.trim()} onClick={() => ctx.ipc.send('team-save', { id: teamDlg.id, name: teamDlg.name, brief: teamDlg.brief, color: teamDlg.color })}>Save</Button>
          </div>
        ) : null}>
        {teamDlg ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <div style={{ flex: 1 }}><Input autoFocus value={teamDlg.name} placeholder="Team name, e.g. Backend Squad" onChange={(e) => setTeamDlg({ ...teamDlg, name: e.target.value })} /></div>
              <div style={{ display: 'flex', gap: 5 }}>
                {TEAM_COLORS.map((c) => <span key={c} onClick={() => setTeamDlg({ ...teamDlg, color: c })} style={{ width: 18, height: 18, borderRadius: 5, background: c, cursor: 'pointer', boxShadow: teamDlg.color === c ? '0 0 0 2px var(--background), 0 0 0 4px ' + c : 'none' }} />)}
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 13, fontWeight: 500 }}>Team brief</span>
              <TextArea rows={12} value={teamDlg.brief} placeholder={'Like a CLAUDE.md for the whole team, for example:\n- The team builds a web app in TypeScript + Bun.\n- Keep answers short.\n- Never deploy to production without asking.'} onChange={(e) => setTeamDlg({ ...teamDlg, brief: e.target.value })} />
              <span style={{ fontSize: 12, color: T.mute }}>Stored in this mini app. Every agent in the team receives this on each turn, along with the member list, the same way CLAUDE.md is always loaded.</span>
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal open={sshDlg} footer={null} width={640} onCancel={() => setSshDlg(false)}
        title={sshStep === 'folder' ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span onClick={() => setSshStep('host')} style={{ display: 'flex', cursor: 'pointer', padding: 2, borderRadius: 6 }} title="Back to hosts"><Icon name="arrow-left" size={16} /></span>
            {(sshHosts.find((h) => h.host === sshHost) || {}).name || sshHost}
          </span>
        ) : 'Add SSH agent'}>
        {sshStep !== 'folder' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingTop: 4 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 10, background: tok && tok.set ? 'rgba(22,163,74,.08)' : 'rgba(217,119,6,.10)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>Claude login {tok && tok.set ? <span style={{ fontWeight: 500, color: '#15803d', fontSize: 13 }}>· set up</span> : <span style={{ fontWeight: 500, color: '#a16207', fontSize: 13 }}>· not set</span>}</div>
              {tok && tok.set ? <Button size="small" danger onClick={() => ctx.ipc.send('token-clear', {})}>Remove</Button> : null}
            </div>
            {tok && tok.set && !setup ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#15803d' }}>
                <Icon name="check" size={16} /><span style={{ flex: 1 }}>Set up. SSH agents sign in on their hosts automatically.</span>
                <span onClick={() => { setSetup({ running: true, text: '' }); ctx.ipc.send('token-setup', {}) }} style={{ fontSize: 12, color: T.mute, cursor: 'pointer', textDecoration: 'underline' }}>Set up again</span>
              </div>
            ) : (<>
            <div style={{ fontSize: 12, color: T.mute }}>Like Claude Desktop, nothing is signed in on the hosts: every run gets your login pushed over SSH. Press ▶ once and approve in the browser, the rest is automatic.</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '6px 6px 6px 14px', borderRadius: 10, border: '1px solid ' + T.border, background: 'var(--background)' }}>
              <code style={{ flex: 1, fontFamily: MONO, fontSize: 14 }}><span style={{ color: '#2563eb' }}>claude</span> <span style={{ color: '#15803d' }}>setup-token</span></code>
              <Tooltip title={setup && setup.running ? 'Running…' : 'Run on this Mac: approve in the browser, the token is saved automatically'}>
                <Button type="icon" aria-label="Run" disabled={!!(setup && setup.running)} onClick={() => { setSetup({ running: true, text: '' }); ctx.ipc.send('token-setup', {}) }}
                  icon={<svg {...svgProps(18)}><path d="M7 5.5v13l11-6.5z" /></svg>} />
              </Tooltip>
              <Tooltip title="Copy"><Button type="icon" aria-label="Copy" icon={<Icon name="copy" size={16} />} onClick={() => copy('claude setup-token', 'Command copied')} /></Tooltip>
            </div>
            {setup ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <pre style={{ margin: 0, maxHeight: 170, overflow: 'auto', padding: 10, borderRadius: 8, background: '#111827', color: '#e5e7eb', fontFamily: MONO, fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{(setup.text || 'Starting claude setup-token…').trim() || 'Starting…'}</pre>
                {setup.error ? <div style={{ fontSize: 12, color: '#b91c1c' }}>{setup.error}</div> : null}
                {setup.running ? (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <div style={{ flex: 1, minWidth: 0 }}><Input size="small" value={setupIn} onChange={(e) => setSetupIn(e.target.value)} placeholder="If it asks for a code, paste it here" onPressEnter={() => { ctx.ipc.send('token-setup-input', { data: setupIn + '\r' }); setSetupIn('') }} /></div>
                    <Button size="small" onClick={() => { ctx.ipc.send('token-setup-input', { data: setupIn + '\r' }); setSetupIn('') }}>Send ⏎</Button>
                    <Button size="small" onClick={() => ctx.ipc.send('token-setup-cancel', {})}>Cancel</Button>
                  </div>
                ) : null}
              </div>
            ) : null}
            </>)}
          </div>
          <SshHosts ctx={ctx} hosts={sshHosts} onPick={pickSshHost} copy={copy} />
        </div>
        ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 4 }}>
          <Input value={sshDir} onChange={(e) => setSshDir(e.target.value)} onPressEnter={() => browseSsh(sshDir)} placeholder="/path/on/host" style={{ fontFamily: MONO }} />
          {(() => {
            const dir = (sshBrowse && sshBrowse.dir) || ''
            const home = (sshBrowse && sshBrowse.home) || ''
            const inHome = home && (dir === home || dir.startsWith(home.replace(/\/$/, '') + '/'))
            const rest = inHome ? dir.slice(home.length) : dir
            const parts = rest.split('/').filter(Boolean)
            const base = inHome ? home.replace(/\/$/, '') : ''
            return (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 14, color: T.mute, minHeight: 22 }}>
                <span onClick={() => browseSsh('~')} style={{ display: 'flex', cursor: 'pointer' }} title="Home"><svg {...svgProps(17)}><path d="M4 11l8-6.5 8 6.5M6.5 9.5V19h11V9.5" /></svg></span>
                {inHome ? <span onClick={() => browseSsh('~')} style={{ cursor: 'pointer' }}>{home.split('/').filter(Boolean).pop() || '/'}</span> : <span onClick={() => browseSsh('/')} style={{ cursor: 'pointer' }}>/</span>}
                {parts.map((x, i) => (
                  <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ opacity: 0.5 }}>›</span>
                    <span onClick={() => browseSsh(base + '/' + parts.slice(0, i + 1).join('/'))} style={{ cursor: 'pointer', color: i === parts.length - 1 ? T.fg : undefined }}>{x}</span>
                  </span>
                ))}
                {sshBusy ? <span style={{ fontSize: 12, marginLeft: 6 }}>Loading…</span> : null}
              </div>
            )
          })()}
          <div style={{ border: '1px solid ' + T.border, borderRadius: 12, overflow: 'hidden' }}>
            <div style={{ padding: 8, borderBottom: '1px solid ' + T.border }}>
              <Input value={sshQ} onChange={(e) => setSshQ(e.target.value)} placeholder="Filter folders" />
            </div>
            <div style={{ height: 300, overflowY: 'auto', padding: 4 }}>
              {sshBrowse && sshBrowse.error ? <div style={{ padding: 12, fontSize: 13, color: '#b91c1c' }}>{sshBrowse.error}</div> : !sshBrowse ? <div style={{ padding: 12, fontSize: 13, color: T.mute }}>Connecting…</div> : (
                <>
                  {sshBrowse.dir !== '/' && !sshQ ? (
                    <div className="ca-row" onClick={() => browseSsh(sshBrowse.dir.replace(/\/[^/]+\/?$/, '') || '/')} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 15 }}><FolderIcon size={18} /><span>..</span></div>
                  ) : null}
                  {(sshBrowse.dirs || []).filter((d) => !sshQ || d.toLowerCase().includes(sshQ.toLowerCase())).map((d) => (
                    <div key={d} className="ca-row" onClick={() => browseSsh(sshBrowse.dir.replace(/\/$/, '') + '/' + d)} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 12px', borderRadius: 8, cursor: 'pointer', fontSize: 15 }}>
                      <FolderIcon size={18} /><span style={ellipsis}>{d}</span>
                    </div>
                  ))}
                  {!(sshBrowse.dirs || []).length ? <div style={{ padding: '8px 12px', fontSize: 13, color: T.mute }}>No subfolders</div> : null}
                </>
              )}
            </div>
          </div>
          {sshAdding && sshInstall ? <SshInstall text={sshInstall.text} label={'Installing Claude Code on ' + sshInstall.dest + ' (first time only)…'} /> : null}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={() => setSshDlg(false)}>Cancel</Button>
            <Button type="primary" loading={sshAdding} disabled={!sshBrowse || !!sshBrowse.error || sshBusy || sshAdding} onClick={() => { setSshAdding(true); ctx.ipc.send('ssh-add', { dest: sshHost, dir: sshBrowse.dir }) }}>Select folder</Button>
          </div>
        </div>
        )}
      </Modal>

      <Modal open={!!edit} title="Edit name, description & avatar" okText="Save" cancelText="Cancel" width={540} onOk={saveEdit} onCancel={() => setEdit(null)}>
        {edit ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingTop: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
              <NiceAvatar style={{ width: 104, height: 104, flexShrink: 0 }} {...edit.avatar} />
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder={'Agent name (default: ' + edit.base + ')'} />
                <Input value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} placeholder="Description, e.g. Team lead" />
                <Button icon={<Icon name="refresh" size={14} />} onClick={() => setEdit({ ...edit, avatar: genConfig() })}>Randomize</Button>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {AV_OPTS.map(([k, label, vals]) => (
                <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ width: 72, flexShrink: 0, fontSize: 13, color: T.mute }}>{label}</span>
                  <div style={{ flex: 1, minWidth: 0 }}><Select size="small" value={edit.avatar[k]} onChange={(v) => setAv(k, v)} options={vals.map((v) => ({ value: v, label: v }))} /></div>
                </div>
              ))}
              {AV_COLORS.map(([k, label]) => (
                <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ width: 72, flexShrink: 0, fontSize: 13, color: T.mute }}>{label}</span>
                  <ColorPicker size="small" value={edit.avatar[k]} onChange={(c) => setAv(k, c.toHexString())} />
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  )
}

// ── Warm theme: Nonla UI reads its palette from --nonla-* on the .nonla-ui host, so overriding them there recolors the whole app,
// popups and modals included (they portal into the host). Light: soft off-white and light gray; dark: warm charcoal. Accent: clay.
const WARM_CSS = '.nonla-ui.ad-warm{--ad-sel:rgba(217,119,87,.22);--nonla-brand:#d97757;--nonla-focus-ring:#d97757;--nonla-bg:#262624;--nonla-sidebar:#1f1e1c;--nonla-surface:#2c2b28;--nonla-bar:#353330;--nonla-fill:#33312d;--nonla-text-main:#f2efe8;--nonla-text-secondary:#b4afa4;--nonla-text-tertiary:#9d988d;--nonla-text-quaternary:#6f6b63;--nonla-border:rgba(255,244,222,.10);--nonla-border-secondary:rgba(255,244,222,.06);--nonla-input:rgba(255,244,222,.14);--nonla-link:#e5a083}'
  + '.nonla-ui.ad-warm.light{--ad-sel:#f6dcd2;--nonla-bg:#fafaf9;--nonla-sidebar:#f3f3f2;--nonla-surface:#ffffff;--nonla-bar:#f0f0ee;--nonla-fill:#efefed;--nonla-text-main:#1f1f1e;--nonla-text-secondary:#6b6b68;--nonla-text-tertiary:#787874;--nonla-text-quaternary:#a6a6a1;--nonla-border:#e8e8e5;--nonla-border-secondary:#ededeb;--nonla-input:#dededa;--nonla-link:#a9502f;--mask:#fafaf9b8;--nonla-shadow:0 10px 24px -6px rgba(0,0,0,.10),0 4px 8px -4px rgba(0,0,0,.06);--nonla-card-shadow:0 0 0 1px var(--nonla-border),0 1px 2px rgba(0,0,0,.04);--nonla-btn-shadow:0 1px 2px rgba(0,0,0,.05);--nonla-tooltip-border:#e8e8e5}'
  + '.nonla-ui.ad-warm{-webkit-font-smoothing:antialiased}'

module.exports = function ClaudeAgents({ ctx }) {
  window.__caOn = (c, h) => ctx.ipc.on(c, h)
  window.__caSend = (c, d) => ctx.ipc.send(c, d)
  return (
    <App className="h-full ad-warm">
      <style>{WARM_CSS}</style>
      <div style={{ height: '100%' }}>
        <Inner ctx={ctx} />
      </div>
    </App>
  )
}
