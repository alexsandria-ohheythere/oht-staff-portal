'use client'
export const dynamic = 'force-dynamic'
import { useState, useEffect, useMemo } from 'react'
import PortalShell from '../../../components/PortalShell'
import { createClient } from '../../../lib/supabase'

// My 13th Month — staff's own copy of the Command Center's 13th Month calculator
// (Payroll → 🎁 13th Month). Same math: adds up this year's past payslips + payroll saved in
// the app, using the pay components the admin ticked (saved in settings key
// `thirteenth_month_components`), then ÷ 12. Read-only.

const r2 = n => Math.round((Number(n) || 0) * 100) / 100
const num = v => parseFloat(v) || 0
const peso = n => '₱' + (parseFloat(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

// Kept in sync with CUTOFF_PERIODS in the Command Center's lib/payroll.js (used to project the rest of the year).
const CUTOFF_PERIODS = [
  { id: 1,  label: 'Mar 31 – Apr 14', start: '2026-03-31', end: '2026-04-14' },
  { id: 2,  label: 'Apr 15 – Apr 30', start: '2026-04-15', end: '2026-04-30' },
  { id: 3,  label: 'May 1 – May 14',  start: '2026-05-01', end: '2026-05-14' },
  { id: 4,  label: 'May 15 – May 30', start: '2026-05-15', end: '2026-05-30' },
  { id: 5,  label: 'May 31 – Jun 14', start: '2026-05-31', end: '2026-06-14' },
  { id: 6,  label: 'Jun 15 – Jun 29', start: '2026-06-15', end: '2026-06-29' },
  { id: 7,  label: 'Jun 30 – Jul 14', start: '2026-06-30', end: '2026-07-14' },
  { id: 8,  label: 'Jul 15 – Jul 30', start: '2026-07-15', end: '2026-07-30' },
  { id: 9,  label: 'Jul 31 – Aug 14', start: '2026-07-31', end: '2026-08-14' },
  { id: 10, label: 'Aug 15 – Aug 29', start: '2026-08-15', end: '2026-08-29' },
  { id: 11, label: 'Aug 30 – Sep 14', start: '2026-08-30', end: '2026-09-14' },
  { id: 12, label: 'Sep 15 – Sep 29', start: '2026-09-15', end: '2026-09-29' },
  { id: 13, label: 'Sep 30 – Oct 14', start: '2026-09-30', end: '2026-10-14' },
  { id: 14, label: 'Oct 15 – Oct 30', start: '2026-10-15', end: '2026-10-30' },
  { id: 15, label: 'Oct 31 – Nov 14', start: '2026-10-31', end: '2026-11-14' },
  { id: 16, label: 'Nov 15 – Nov 29', start: '2026-11-15', end: '2026-11-29' },
  { id: 17, label: 'Nov 30 – Dec 14', start: '2026-11-30', end: '2026-12-14' },
  { id: 18, label: 'Dec 15 – Dec 30', start: '2026-12-15', end: '2026-12-30' },
]
// Same as the Command Center: cutoffs whose timesheet was never uploaded count as a full cutoff for Full-time.
const ASSUME_FULL_FT_CUTOFFS = { '2026-05-30': 'May 15 – 30 counted as a full cutoff (timesheet not uploaded)' }

// Must match ADD_COMPONENTS / LESS_COMPONENTS in the Command Center's components/ThirteenthMonthTab.js
const ADD_COMPONENTS = [
  { key: 'basic',      label: 'Basic Pay',          past: 'basic_pay',          run: 'gross' },
  { key: 'additional', label: 'Additional Payment', past: 'additional_payment', run: 'additional_payment' },
  { key: 'holiday',    label: 'Holiday Pay',        past: 'holiday_pay',        run: 'holiday_pay' },
  { key: 'overtime',   label: 'Overtime',           past: 'overtime',           run: 'overtime' },
  { key: 'incentives', label: 'Incentives',         past: 'incentives',         run: 'incentives' },
  { key: 'sc',         label: 'Service Charge',     past: 'service_charge',     run: 'service_charge' },
]
const LESS_COMPONENTS = [
  { key: 'late',      label: 'Late',      past: 'late_deduction', run: 'late_deduction' },
  { key: 'undertime', label: 'Undertime', past: 'undertime',      run: 'undertime' },
]
const DEFAULT_INCLUDE = { basic: true, additional: false, holiday: false, overtime: false, incentives: false, sc: false, late: true, undertime: true }

// Only pay on/after the staff member's Starting Date counts (same rule as the Command Center).
const countsFrom = (startDate, periodEnd) => !startDate || !periodEnd || periodEnd >= startDate
function monthsInYear(startDate, separationDate, year) {
  const yStart = `${year}-01-01`, yEnd = `${year}-12-31`
  const today = new Date().toISOString().slice(0, 10)
  const from = startDate && startDate > yStart ? startDate : yStart
  let to = today < yEnd ? today : yEnd
  if (separationDate && separationDate < to) to = separationDate
  if (to < from) return 0
  return Math.round((((new Date(to) - new Date(from)) / 86400000 + 1) / 30.4375) * 10) / 10
}

const fmtDate = iso => {
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' })
}

export default function MyThirteenthMonth() {
  const [staff, setStaff]       = useState(null)
  const [pastSlips, setPast]    = useState([])
  const [runs, setRuns]         = useState([])
  const [include, setInclude]   = useState(DEFAULT_INCLUDE)
  const [year, setYear]         = useState(String(new Date().getFullYear()))
  const [loading, setLoading]   = useState(true)
  const [error, setError]       = useState('')
  const [hist, setHist]         = useState([])

  useEffect(() => { fetchData() }, [])

  async function fetchData() {
    const supabase = createClient()
    const { data: { session } } = await supabase.auth.getSession(); if (!session) return
    const { data: s } = await supabase.from('staff').select('*').eq('email', session.user.email).single()
    if (!s) { setLoading(false); return }
    setStaff(s)
    // Self-scope: only this staff member's own rows
    const [pastRes, runRes, setRes, histRes] = await Promise.allSettled([
      supabase.from('past_payslips').select('*').eq('staff_id', s.id).order('period_start', { ascending: true }),
      supabase.from('payroll_runs').select('*').eq('staff_id', s.id).order('cutoff_start', { ascending: true }),
      supabase.from('settings').select('value').eq('key', 'thirteenth_month_components').maybeSingle(),
      supabase.from('staff_employment_history').select('start_date,end_date,employment_type,rate').eq('staff_id', s.id).order('start_date'),
    ])
    if (histRes.status === 'fulfilled') setHist(histRes.value.data || [])
    if (pastRes.status === 'fulfilled') {
      if (pastRes.value.error) setError('Past payslips: ' + pastRes.value.error.message)
      setPast(pastRes.value.data || [])
    }
    if (runRes.status === 'fulfilled') setRuns(runRes.value.data || [])
    if (setRes.status === 'fulfilled' && setRes.value.data?.value) {
      try { const v = JSON.parse(setRes.value.data.value); if (v && typeof v === 'object') setInclude({ ...DEFAULT_INCLUDE, ...v }) } catch (e) {}
    }
    setLoading(false)
  }

  const activeAdd  = ADD_COMPONENTS.filter(c => include[c.key])
  const activeLess = LESS_COMPONENTS.filter(c => include[c.key])

  const years = useMemo(() => Array.from(new Set([
    String(new Date().getFullYear()),
    ...pastSlips.map(p => (p.period_end || '').slice(0, 4)),
    ...runs.map(r => (r.cutoff_end || '').slice(0, 4)),
  ].filter(Boolean))).sort().reverse(), [pastSlips, runs])

  // Same rule as the Command Center: synced with Employment History — counts from the first
  // position (or the profile Starting Date, whichever is earlier); ends when every row has ended.
  const tenure = useMemo(() => {
    const starts = [hist[0]?.start_date, staff?.start_date].filter(Boolean).sort()
    let end = staff?.separation_date || null
    if (hist.length) end = hist.some(h => !h.end_date) ? null : hist.map(h => h.end_date).sort().pop()
    return { start: starts[0] || null, end }
  }, [hist, staff])

  // Employment type / monthly salary on a date — Employment History first, else the profile
  const histAt = d => hist.filter(h => (h.start_date || '') <= d && (!h.end_date || h.end_date >= d)).sort((a, b) => b.start_date.localeCompare(a.start_date))[0]
  const typeAt = d => histAt(d)?.employment_type || staff?.employment_type || 'Full-time'
  const monthlyAt = d => { const h = histAt(d); if (h) return h.employment_type === 'Full-time' ? (num(h.rate) || num(staff?.monthly_pay)) : 0; return (staff?.employment_type || 'Full-time') === 'Full-time' ? num(staff?.monthly_pay) : 0 }

  const rows = useMemo(() => {
    const list = []
    const start = tenure.start
    pastSlips.filter(p => (p.period_end || '').slice(0, 4) === year && countsFrom(start, p.period_end)).forEach(p => list.push({
      id: 'p' + p.id, src: 'past', label: p.period_label || `${fmtDate(p.period_start)} – ${fmtDate(p.period_end)}`,
      start: p.period_start, row: p,
    }))
    runs.filter(r => (r.cutoff_end || '').slice(0, 4) === year && countsFrom(start, r.cutoff_end)).forEach(r => list.push({
      id: 'r' + r.id, src: 'run', label: r.cutoff_label || `${fmtDate(r.cutoff_start)} – ${fmtDate(r.cutoff_end)}`,
      start: r.cutoff_start, row: r,
    }))
    const actual = list.map(x => {
      let counted = 0
      activeAdd.forEach(c => { counted += num(x.row[c[x.src]]) })
      activeLess.forEach(c => { counted -= num(x.row[c[x.src]]) })
      let note = ''
      if (x.src === 'run' && ASSUME_FULL_FT_CUTOFFS[x.row.cutoff_end] && typeAt(x.row.cutoff_end) === 'Full-time') {
        const fullAmt = monthlyAt(x.row.cutoff_end) / 2
        if (fullAmt > counted) { counted = fullAmt; note = ASSUME_FULL_FT_CUTOFFS[x.row.cutoff_end] }
      }
      return { ...x, counted: r2(counted), note }
    }).sort((a, b) => (a.start || '').localeCompare(b.start || ''))
    // Project the rest of the year (active staff, current year) so the 13th Month covers all of it
    const isActive = (staff?.status || 'active').toLowerCase() !== 'former'
    const lastEnd = runs.reduce((m, r) => (r.cutoff_end > m ? r.cutoff_end : m), '')
    const recent = actual.filter(x => x.src === 'run').slice(-4).map(x => x.counted)
    const proj = (!isActive || !lastEnd || year !== String(new Date().getFullYear())) ? [] : CUTOFF_PERIODS
      .filter(c => c.end.slice(0, 4) === year && c.end > lastEnd && countsFrom(tenure.start, c.end))
      .map(c => {
        const amt = typeAt(c.start) === 'Full-time' ? monthlyAt(c.start) / 2 : (recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : 0)
        return { id: 'x' + c.id, src: 'proj', label: c.label, start: c.start, row: {}, counted: r2(amt), note: '' }
      }).filter(x => x.counted > 0)
    return [...actual, ...proj]
  }, [pastSlips, runs, year, include, tenure, hist])

  const basis   = Math.max(0, r2(rows.reduce((s, x) => s + x.counted, 0)))
  const full    = r2(basis / 12)
  const paid    = r2(runs.filter(r => (r.cutoff_end || '').slice(0, 4) === year).reduce((s, r) => s + num(r.thirteenth_month), 0))
  const balance = Math.max(0, r2(full - paid))
  const paidOn  = runs.filter(r => (r.cutoff_end || '').slice(0, 4) === year && num(r.thirteenth_month) > 0)
  const isCurrentYear = year === String(new Date().getFullYear())

  const card = { background: 'var(--white)', border: '1px solid var(--border)', borderRadius: 13, padding: 20, marginBottom: 16 }
  const mono = { fontFamily: "'DM Mono',monospace" }
  const th = { padding: '9px 10px', textAlign: 'right', fontSize: 9, fontWeight: 700, letterSpacing: 1.2, textTransform: 'uppercase', color: 'var(--matcha-light)', whiteSpace: 'nowrap' }
  const td = { padding: '8px 10px', fontSize: 12, borderBottom: '1px solid var(--border)', textAlign: 'right', ...mono, whiteSpace: 'nowrap' }

  return (
    <PortalShell>
      <div style={{ background: 'var(--white)', borderBottom: '1px solid var(--border)', padding: '0 24px', height: 56, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
        <div style={{ fontFamily: "'Montserrat',sans-serif", fontSize: 17, fontWeight: 700 }}>My 13th Month</div>
        {!loading && (
          <select value={year} onChange={e => setYear(e.target.value)}
            style={{ border: '1.5px solid var(--border)', borderRadius: 8, padding: '6px 10px', fontSize: 12, fontFamily: "'DM Sans',sans-serif", background: 'white' }}>
            {years.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        )}
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '22px 24px' }}>
        {loading ? <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>Loading…</div> : (
          <>
            {error && <div style={{ ...card, background: '#fdeaea', color: '#c0392b', fontSize: 12 }}>⚠️ {error}</div>}

            {/* Summary */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 12, marginBottom: 16 }}>
              <Stat label={`Total counted (${year})`} value={peso(basis)} sub={`${rows.filter(x => x.src !== 'proj').length} payslip(s)${rows.some(x => x.src === 'proj') ? ` + ${rows.filter(x => x.src === 'proj').length} projected` : ''}`} />
              <Stat label="13th Month (÷ 12)" value={peso(full)} sub={isCurrentYear ? 'so far this year' : 'for the year'} />
              <Stat label="Already paid" value={paid ? peso(paid) : '—'} sub={paidOn.length ? paidOn.map(r => r.cutoff_label).join(', ') : 'not yet released'} />
              <Stat label="Remaining" value={peso(balance)} highlight />
            </div>

            {/* How it's computed */}
            <div style={{ ...card, background: 'var(--matcha-pale)', border: '1px solid var(--matcha)' }}>
              <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--matcha-dark)', marginBottom: 6 }}>🎁 How your 13th Month is computed</div>
              <div style={{ fontSize: 12, color: 'var(--espresso)', lineHeight: 1.6 }}>
                {tenure.start && <>Counted from <b>{fmtDate(tenure.start)}</b>{tenure.end ? <> to <b>{fmtDate(tenure.end)}</b></> : null}, per your employment history ({monthsInYear(tenure.start, tenure.end, year)} month(s) of service in {year}).<br /></>}
                Per the company memo: <b>{typeAt(new Date().toISOString().slice(0, 10)) === 'Full-time' ? 'total basic salary earned' : typeAt(new Date().toISOString().slice(0, 10)) === 'Freelancer' ? 'approved service hours × agreed rate (company-granted benefit)' : 'compensable hours × basic hourly rate'}</b> for {year}, ÷ 12.
                Counted per payslip: ( {activeAdd.map(c => c.label).join(' + ') || '—'}{activeLess.length ? ` − ${activeLess.map(c => c.label).join(' − ')}` : ''} ). The rest of the year is projected until those payrolls are saved.
                <br />
                <span style={{ ...mono }}>{peso(basis)} ÷ 12 = <b>{peso(full)}</b></span>
                {paid > 0 && <span style={{ ...mono }}> &nbsp;·&nbsp; {peso(full)} − {peso(paid)} paid = <b>{peso(balance)}</b></span>}
              </div>
              {isCurrentYear && <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 8 }}>This grows every cutoff until the year ends. The final amount is released by HR/Payroll and shows on your payslip as "13th Month Pay".</div>}
            </div>

            {/* Breakdown */}
            <div style={card}>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 12 }}>Breakdown per payslip</div>
              {rows.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '30px 0', color: 'var(--text-muted)', fontSize: 12 }}>No payslips found for {year} yet.</div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead style={{ background: 'var(--espresso)' }}>
                      <tr>
                        <th style={{ ...th, textAlign: 'left' }}>Period</th>
                        {activeAdd.map(c => <th key={c.key} style={th}>{c.label}</th>)}
                        {activeLess.map(c => <th key={c.key} style={th}>− {c.label}</th>)}
                        <th style={th}>Counted</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(x => (
                        <tr key={x.id}>
                          <td style={{ ...td, textAlign: 'left', fontFamily: "'DM Sans',sans-serif" }}>
                            <div style={{ fontWeight: 600 }}>{x.label}</div>
                            <div style={{ fontSize: 9, color: x.src === 'proj' ? '#a06000' : 'var(--text-muted)' }}>{x.src === 'past' ? 'Past payslip' : x.src === 'proj' ? 'Projected — not yet paid' : 'Payroll'}{x.note ? ` · ${x.note}` : ''}</div>
                          </td>
                          {activeAdd.map(c => <td key={c.key} style={td}>{x.src === 'proj' ? '—' : peso(x.row[c[x.src]])}</td>)}
                          {activeLess.map(c => <td key={c.key} style={{ ...td, color: num(x.row[c[x.src]]) ? '#c0392b' : 'var(--text-muted)' }}>{num(x.row[c[x.src]]) ? '−' + peso(x.row[c[x.src]]) : '—'}</td>)}
                          <td style={{ ...td, fontWeight: 700, color: 'var(--matcha-dark)' }}>{peso(x.counted)}</td>
                        </tr>
                      ))}
                      <tr style={{ background: 'var(--surface)' }}>
                        <td style={{ ...td, textAlign: 'left', fontWeight: 700, fontFamily: "'DM Sans',sans-serif" }}>TOTAL</td>
                        {activeAdd.map(c => <td key={c.key} style={{ ...td, fontWeight: 700 }}>{peso(rows.reduce((s, x) => s + (x.src === 'proj' ? 0 : num(x.row[c[x.src]])), 0))}</td>)}
                        {activeLess.map(c => <td key={c.key} style={{ ...td, fontWeight: 700, color: '#c0392b' }}>−{peso(rows.reduce((s, x) => s + num(x.row[c[x.src]]), 0))}</td>)}
                        <td style={{ ...td, fontWeight: 700, color: 'var(--matcha-dark)' }}>{peso(basis)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
              <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 10 }}>
                Something missing or wrong? Message HR — payslips from before the portal are entered by HR as "Past payslips".
              </div>
            </div>
          </>
        )}
      </div>
    </PortalShell>
  )
}

function Stat({ label, value, sub, highlight }) {
  return (
    <div style={{ background: highlight ? 'var(--matcha)' : 'var(--white)', border: `1px solid ${highlight ? 'var(--matcha)' : 'var(--border)'}`, borderRadius: 13, padding: '14px 16px' }}>
      <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: 1.2, textTransform: 'uppercase', color: highlight ? 'rgba(255,255,255,.8)' : 'var(--text-muted)' }}>{label}</div>
      <div style={{ fontFamily: "'DM Mono',monospace", fontSize: 18, fontWeight: 700, marginTop: 4, color: highlight ? 'white' : 'var(--espresso)' }}>{value}</div>
      {sub && <div style={{ fontSize: 10, marginTop: 2, color: highlight ? 'rgba(255,255,255,.8)' : 'var(--text-muted)' }}>{sub}</div>}
    </div>
  )
}
