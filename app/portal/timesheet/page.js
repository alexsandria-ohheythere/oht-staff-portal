'use client'
export const dynamic = 'force-dynamic'
import { useState, useEffect, useMemo } from 'react'
import PortalShell from '../../../components/PortalShell'
import { createClient } from '../../../lib/supabase'

// My Timesheet — staff's own copy of the Command Center's Payroll → 📋 Timesheets view.
// Reads ONLY this staff member's entry from each saved timesheet via the my_timesheets()
// database function (timesheet_uploads holds everyone's shifts, so staff never read it directly).
// Late minutes are re-checked against the published schedule, same as payroll does.

// Mirrors SHIFT_TYPE_STARTS / getLateMinutes in the Command Center's lib/payroll.js
const SHIFT_TYPE_STARTS = { am: 6 * 60 + 30, ops: 8 * 60, mid: 11 * 60, pm: 14 * 60 }
const SHIFT_LABEL = { am: 'AM', ops: 'OPS', mid: 'MID', pm: 'PM' }
function getLateMinutes(timeInStr, shiftType = null) {
  if (!timeInStr) return 0
  const parts = timeInStr.trim().split(' ')
  if (parts.length < 3) return 0
  const [h, m] = parts[2].split(':').map(Number)
  const total = h * 60 + m
  if (shiftType && SHIFT_TYPE_STARTS[shiftType] != null) return Math.max(0, total - SHIFT_TYPE_STARTS[shiftType])
  if (total >= 13 * 60) return 0
  if (total >= SHIFT_TYPE_STARTS.mid) return Math.max(0, total - SHIFT_TYPE_STARTS.mid)
  return Math.max(0, total - SHIFT_TYPE_STARTS.am)
}
const toISO = mmddyyyy => {
  const [mm, dd, yyyy] = (mmddyyyy || '').split('/')
  if (!mm || !dd || !yyyy) return ''
  return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`
}
// "11/03/2026 Monday 6:27" → "6:27 AM"
const fmtTime = str => {
  const t = (str || '').trim().split(' ')[2]
  if (!t) return '—'
  let [h, m] = t.split(':').map(Number)
  const ap = h >= 12 ? 'PM' : 'AM'
  h = h % 12 || 12
  return `${h}:${String(m).padStart(2, '0')} ${ap}`
}
// Date of the time-out, shown only when it differs from the shift date (forgotten clock-out)
const outDate = (sh) => { const d = (sh.timeOut || '').trim().split(' ')[0]; return d && d !== sh.date ? d : '' }
const fmtDay = iso => {
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-PH', { weekday: 'short', month: 'short', day: 'numeric' })
}

export default function MyTimesheet() {
  const [staff, setStaff]         = useState(null)
  const [sheets, setSheets]       = useState([])
  const [selectedId, setSelected] = useState('')
  const [schedules, setSchedules] = useState([])
  const [leaves, setLeaves]       = useState([])
  const [dayOffs, setDayOffs]     = useState([])
  const [runs, setRuns]           = useState([])
  const [loading, setLoading]     = useState(true)
  const [error, setError]         = useState('')

  useEffect(() => { fetchData() }, [])

  async function fetchData() {
    const supabase = createClient()
    const { data: { session } } = await supabase.auth.getSession(); if (!session) return
    const { data: s } = await supabase.from('staff').select('*').eq('email', session.user.email).single()
    if (!s) { setLoading(false); return }
    setStaff(s)
    const [tsRes, schRes, lvRes, doRes, runRes] = await Promise.allSettled([
      supabase.rpc('my_timesheets'),
      supabase.from('schedules').select('staff_id,shift_date,shift_type,published').eq('staff_id', s.id).eq('published', true),
      supabase.from('leave_requests').select('staff_id,date_from,date_to').eq('staff_id', s.id).eq('status', 'approved'),
      supabase.from('day_offs').select('staff_id,date_from,date_to').eq('staff_id', s.id),
      supabase.from('payroll_runs').select('cutoff_id,cutoff_label,cutoff_start,cutoff_end,days_worked,total_late_mins,late_deduction,paid_hours').eq('staff_id', s.id),
    ])
    if (tsRes.status === 'fulfilled') {
      if (tsRes.value.error) setError(tsRes.value.error.message)
      const list = tsRes.value.data || []
      setSheets(list)
      if (list.length) setSelected(String(list[0].cutoff_id))
    }
    if (schRes.status === 'fulfilled') setSchedules(schRes.value.data || [])
    if (lvRes.status === 'fulfilled') setLeaves(lvRes.value.data || [])
    if (doRes.status === 'fulfilled') setDayOffs(doRes.value.data || [])
    if (runRes.status === 'fulfilled') setRuns(runRes.value.data || [])
    setLoading(false)
  }

  const sheet = sheets.find(x => String(x.cutoff_id) === selectedId)
  const run   = runs.find(r => String(r.cutoff_id) === selectedId)
  const start = sheet?.cutoff_start || run?.cutoff_start || ''
  const end   = sheet?.cutoff_end || run?.cutoff_end || ''

  const view = useMemo(() => {
    if (!sheet) return null
    const shiftTypeByDate = {}
    schedules.forEach(s => { shiftTypeByDate[s.shift_date] = s.shift_type })
    const shifts = (sheet.entry?.shifts || [])
      .map(sh => ({ ...sh, iso: toISO(sh.date) }))
      .filter(sh => sh.iso && (!start || sh.iso >= start) && (!end || sh.iso <= end))
      .map(sh => {
        const type = shiftTypeByDate[sh.iso] || null
        return { ...sh, type, lateMinutes: type ? getLateMinutes(sh.timeIn, type) : (sh.lateMinutes || 0) }
      })
      .sort((a, b) => a.iso.localeCompare(b.iso))
    // No-shows: published schedule days in this cutoff with no clock-in and no approved leave/day-off
    const worked = new Set(shifts.map(s => s.iso))
    const scheduled = start && end ? [...new Set(schedules.filter(s => s.shift_date >= start && s.shift_date <= end).map(s => s.shift_date))] : []
    const isExcused = d => leaves.some(l => d >= l.date_from && d <= l.date_to) || dayOffs.some(o => d >= o.date_from && d <= o.date_to)
    const noShow = scheduled.filter(d => !worked.has(d) && !isExcused(d)).sort()
    const excused = scheduled.filter(d => !worked.has(d) && isExcused(d)).sort()
    return {
      shifts, noShow, excused,
      raw: shifts.reduce((s, x) => s + (x.rawHours || 0), 0),
      paid: shifts.reduce((s, x) => s + (x.paidHours || 0), 0),
      late: shifts.reduce((s, x) => s + (x.lateMinutes || 0), 0),
    }
  }, [sheet, schedules, leaves, dayOffs, start, end])

  const mono = { fontFamily: "'DM Mono',monospace" }
  const th = { padding: '8px 10px', textAlign: 'left', fontSize: 9, fontWeight: 700, letterSpacing: 1.2, textTransform: 'uppercase', color: 'var(--matcha-light)', whiteSpace: 'nowrap' }
  const td = { padding: '8px 10px', fontSize: 12, borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' }

  return (
    <PortalShell>
      <div style={{ background: 'var(--white)', borderBottom: '1px solid var(--border)', padding: '0 24px', height: 56, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexShrink: 0 }}>
        <div style={{ fontFamily: "'Montserrat',sans-serif", fontSize: 17, fontWeight: 700 }}>My Timesheet</div>
        {sheets.length > 0 && (
          <select value={selectedId} onChange={e => setSelected(e.target.value)}
            style={{ border: '1.5px solid var(--border)', borderRadius: 8, padding: '6px 10px', fontSize: 12, fontFamily: "'DM Sans',sans-serif", background: 'white', maxWidth: 220 }}>
            {sheets.map(x => <option key={x.cutoff_id} value={String(x.cutoff_id)}>{x.cutoff_label || x.cutoff_id}</option>)}
          </select>
        )}
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '22px 24px' }}>
        {loading ? <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)' }}>Loading…</div>
        : error ? (
          <div style={{ background: '#fdeaea', color: '#c0392b', borderRadius: 13, padding: 16, fontSize: 12 }}>⚠️ Couldn't load your timesheet: {error}</div>
        ) : !sheet ? (
          <div style={{ textAlign: 'center', padding: 60, background: 'var(--white)', border: '1px solid var(--border)', borderRadius: 13 }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>📋</div>
            <div style={{ fontFamily: "'Montserrat',sans-serif", fontSize: 15, fontWeight: 700, marginBottom: 6 }}>No timesheets yet</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Your timesheet appears here once payroll for a cutoff is saved</div>
          </div>
        ) : (
          <>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 12 }}>
              {sheet.cutoff_label}{start && end ? ` · ${fmtDay(start)} – ${fmtDay(end)}` : ''}{sheet.uploaded_at ? ` · saved ${new Date(sheet.uploaded_at).toLocaleDateString('en-PH')}` : ''}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 12, marginBottom: 16 }}>
              <Stat label="Shifts" value={view.shifts.length} sub={run ? `${run.days_worked} day(s) paid` : ''} />
              <Stat label="Paid hours" value={`${view.paid.toFixed(1)}h`} sub={`${view.raw.toFixed(1)}h clocked`} />
              <Stat label="Late" value={view.late > 0 ? `${view.late}m` : '—'} red={view.late > 0} sub={run && run.total_late_mins != null ? `${run.total_late_mins}m on payslip` : ''} />
              <Stat label="No-shows" value={view.noShow.length || '—'} red={view.noShow.length > 0} sub={view.excused.length ? `${view.excused.length} excused` : ''} />
            </div>

            {(view.noShow.length > 0 || view.excused.length > 0) && (
              <div style={{ background: 'var(--white)', border: '1px solid var(--border)', borderRadius: 13, padding: '12px 16px', marginBottom: 16, fontSize: 11 }}>
                {view.noShow.length > 0 && <div style={{ color: '#c0392b', fontWeight: 600, marginBottom: 3 }}>⚠️ Scheduled but no clock-in: {view.noShow.map(fmtDay).join(', ')}</div>}
                {view.excused.length > 0 && <div style={{ color: 'var(--text-muted)' }}>✓ Excused (approved leave / day-off): {view.excused.map(fmtDay).join(', ')}</div>}
              </div>
            )}

            <div style={{ background: 'var(--white)', border: '1px solid var(--border)', borderRadius: 13, overflow: 'hidden' }}>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead style={{ background: 'var(--espresso)' }}>
                    <tr>
                      <th style={th}>Date</th>
                      <th style={th}>Shift</th>
                      <th style={th}>Time In</th>
                      <th style={th}>Time Out</th>
                      <th style={{ ...th, textAlign: 'right' }}>Clocked</th>
                      <th style={{ ...th, textAlign: 'right' }}>Paid</th>
                      <th style={{ ...th, textAlign: 'right' }}>Late</th>
                    </tr>
                  </thead>
                  <tbody>
                    {view.shifts.length === 0 ? (
                      <tr><td colSpan={7} style={{ ...td, color: 'var(--text-muted)', fontStyle: 'italic', textAlign: 'center' }}>No shifts in this cutoff.</td></tr>
                    ) : view.shifts.map(sh => (
                      <tr key={sh.iso}>
                        <td style={{ ...td, fontWeight: 600 }}>{fmtDay(sh.iso)}</td>
                        <td style={{ ...td, fontSize: 10, color: 'var(--text-muted)' }}>{sh.type ? SHIFT_LABEL[sh.type] || sh.type.toUpperCase() : '—'}</td>
                        <td style={{ ...td, ...mono }}>{fmtTime(sh.timeIn)}</td>
                        <td style={{ ...td, ...mono }}>{fmtTime(sh.timeOut)}{outDate(sh) && <span style={{ fontSize: 9, color: '#a06000' }}> ({fmtDay(toISO(outDate(sh)))})</span>}</td>
                        <td style={{ ...td, ...mono, textAlign: 'right', color: 'var(--text-muted)' }}>{(sh.rawHours || 0).toFixed(1)}h</td>
                        <td style={{ ...td, ...mono, textAlign: 'right', fontWeight: 600, color: 'var(--matcha-dark)' }}>{(sh.paidHours || 0).toFixed(1)}h</td>
                        <td style={{ ...td, ...mono, textAlign: 'right', color: sh.lateMinutes > 0 ? '#c0392b' : 'var(--text-muted)' }}>{sh.lateMinutes > 0 ? `${sh.lateMinutes}m` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 12 }}>
              Paid hours = clocked time minus the 1-hour unpaid break (max 8 per shift). See a wrong time or a missed clock-in?{' '}
              <a href="/portal/adjustments" style={{ color: 'var(--matcha-dark)', fontWeight: 700 }}>Request a Timesheet Adjustment →</a>
            </div>
          </>
        )}
      </div>
    </PortalShell>
  )
}

function Stat({ label, value, sub, red }) {
  return (
    <div style={{ background: 'var(--white)', border: '1px solid var(--border)', borderRadius: 13, padding: '12px 14px' }}>
      <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: 1.2, textTransform: 'uppercase', color: 'var(--text-muted)' }}>{label}</div>
      <div style={{ fontFamily: "'DM Mono',monospace", fontSize: 18, fontWeight: 700, marginTop: 4, color: red ? '#c0392b' : 'var(--espresso)' }}>{value}</div>
      {sub && <div style={{ fontSize: 10, marginTop: 2, color: 'var(--text-muted)' }}>{sub}</div>}
    </div>
  )
}
