'use client'
import { useState, useEffect, useMemo } from 'react'
import { createClient } from '../lib/supabase'

// Staff Portal → My Profile → Overview: the same Attendance + Employment History the
// Command Center shows on the admin staff profile (read-only here).
//  • Attendance: lates from own saved payslips; absences = published schedule vs. own saved
//    timesheet (via the my_timesheets() function) minus approved leave / day-offs;
//    violations = own sanctions in the last 12 months, except Lifted.
//  • Employment History: own rows from staff_employment_history (no rates shown).

const mmddToISO = d => { const [m, dd, y] = (d || '').split('/'); return m && dd && y ? `${y}-${m.padStart(2, '0')}-${dd.padStart(2, '0')}` : '' }
const fmtShort = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }) : ''
const fmtD = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' }) : ''
const localToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10) }
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10) }
function duration(start, end) {
  if (!start) return ''
  const days = (new Date((end || localToday()) + 'T00:00:00') - new Date(start + 'T00:00:00')) / 86400000 + 1
  const months = Math.round(days / 30.4375)
  if (months < 1) return 'less than a month'
  const y = Math.floor(months / 12), m = months % 12
  return [y ? `${y} yr${y > 1 ? 's' : ''}` : '', m ? `${m} mo${m > 1 ? 's' : ''}` : ''].filter(Boolean).join(' ')
}
const CHANGE_COLORS = { 'Hired':'#4a90c4', 'Promotion':'#7ab648', 'Change of status':'#b06af5', 'Transfer':'#d4a843', 'Salary adjustment':'#2d7a6a', 'Re-hired':'#4a90c4', 'Other':'#7a6a50' }

const box = { background: 'white', border: '1px solid #e8e0d5', borderRadius: 14, padding: '16px 18px', marginBottom: 12 }
const head = { fontSize: 10, fontWeight: 700, letterSpacing: 1.5, textTransform: 'uppercase', color: '#7a6a50', paddingBottom: 8, borderBottom: '1px solid #f0ede8', marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }

export function MyAttendance({ staff }) {
  const [period, setPeriod]     = useState('year')
  const [runs, setRuns]         = useState([])
  const [sheets, setSheets]     = useState({})
  const [schedules, setSched]   = useState([])
  const [leaves, setLeaves]     = useState([])
  const [dayOffs, setDayOffs]   = useState([])
  const [sanctions, setSanc]    = useState([])
  const [loading, setLoading]   = useState(true)
  const [open, setOpen]         = useState(false)
  const today = localToday(), year = today.slice(0, 4), month = today.slice(0, 7)

  useEffect(() => { load() }, [staff.id])
  async function load() {
    const supabase = createClient()
    const yearAgo = new Date(Date.now() - 365 * 86400000).toISOString()
    const res = await Promise.allSettled([
      supabase.from('payroll_runs').select('id,cutoff_id,cutoff_label,cutoff_start,cutoff_end,days_worked,late_count,total_late_mins').eq('staff_id', staff.id).gte('cutoff_end', `${year}-01-01`),
      supabase.rpc('my_timesheets'),
      supabase.from('schedules').select('shift_date').eq('staff_id', staff.id).eq('published', true).gte('shift_date', `${year}-01-01`).lte('shift_date', today),
      supabase.from('leave_requests').select('date_from,date_to').eq('staff_id', staff.id).eq('status', 'approved'),
      supabase.from('day_offs').select('date_from,date_to').eq('staff_id', staff.id),
      supabase.from('sanctions').select('id,status,created_at,violation_code,violation_title').eq('staff_id', staff.id).gte('created_at', yearAgo),
    ])
    const val = r => (r.status === 'fulfilled' && !r.value?.error ? r.value.data || [] : [])
    setRuns(val(res[0]))
    setSheets(Object.fromEntries(val(res[1]).map(t => [String(t.cutoff_id), t.entry])))
    setSched(val(res[2])); setLeaves(val(res[3])); setDayOffs(val(res[4]))
    setSanc(val(res[5]).filter(s => s.status !== 'Lifted'))
    setLoading(false)
  }

  const perCutoff = useMemo(() => {
    const excused = d => leaves.some(l => d >= l.date_from && d <= l.date_to) || dayOffs.some(o => d >= o.date_from && d <= o.date_to)
    return runs.filter(r => (r.cutoff_end || '').slice(0, 4) === year).map(r => {
      const entry = sheets[String(r.cutoff_id)]
      const worked = new Set((entry?.shifts || []).map(s => mmddToISO(s.date)).filter(Boolean))
      const sched = [...new Set(schedules.filter(s => s.shift_date >= r.cutoff_start && s.shift_date <= r.cutoff_end && (!staff.start_date || s.shift_date >= staff.start_date)).map(s => s.shift_date))]
      const noShow = entry ? sched.filter(d => !worked.has(d) && !excused(d)).sort() : []
      return { id: r.id, label: r.cutoff_label, start: r.cutoff_start, end: r.cutoff_end, days: Number(r.days_worked) || 0, lateCount: Number(r.late_count) || 0, lateMins: Number(r.total_late_mins) || 0, noShow, hasTs: !!entry }
    }).sort((a, b) => (b.start || '').localeCompare(a.start || ''))
  }, [runs, sheets, schedules, leaves, dayOffs, staff, year])

  const rows = period === 'month' ? perCutoff.filter(c => (c.end || '').slice(0, 7) === month) : perCutoff
  const sum = k => rows.reduce((s, c) => s + c[k], 0)
  const absent = rows.reduce((s, c) => s + c.noShow.length, 0)
  const chip = (label, value, sub, red) => (
    <div style={{ background: red ? '#fdeaea' : '#f8f5f0', borderRadius: 10, padding: '10px 12px' }}>
      <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase', color: red ? '#c0392b' : '#7a6a50' }}>{label}</div>
      <div style={{ fontFamily: "'Montserrat',sans-serif", fontSize: 18, fontWeight: 800, color: red ? '#c0392b' : '#1a1208', marginTop: 2 }}>{value}</div>
      {sub && <div style={{ fontSize: 9, color: '#7a6a50', marginTop: 2 }}>{sub}</div>}
    </div>
  )
  const tb = a => ({ padding: '3px 9px', fontSize: 10, fontWeight: 700, borderRadius: 6, border: '1px solid #e8e0d5', cursor: 'pointer', background: a ? '#EF4576' : 'white', color: a ? 'white' : '#7a6a50', fontFamily: "'DM Sans',sans-serif", letterSpacing: 0, textTransform: 'none' })

  return (
    <div style={box}>
      <div style={head}>
        <span>Attendance</span>
        <span style={{ display: 'flex', gap: 4 }}>
          <button style={tb(period === 'month')} onClick={() => setPeriod('month')}>This month</button>
          <button style={tb(period === 'year')} onClick={() => setPeriod('year')}>{year}</button>
        </span>
      </div>
      {loading ? <div style={{ fontSize: 12, color: '#7a6a50' }}>Loading…</div> : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,1fr)', gap: 8 }}>
            {chip('Late minutes', sum('lateMins') ? `${sum('lateMins')}m` : '0', null, sum('lateMins') > 0)}
            {chip('Late count', sum('lateCount'), `${rows.length} cutoff(s)`, sum('lateCount') > 0)}
            {chip('Absent days', absent, 'scheduled, no clock-in', absent > 0)}
            {chip('Violations', sanctions.length, 'last 12 months', sanctions.length > 0)}
          </div>
          <div style={{ fontSize: 10, color: '#7a6a50', marginTop: 8 }}>From saved payroll cutoffs. The current cutoff shows once payroll is saved.</div>
          {rows.length > 0 && (
            <button onClick={() => setOpen(o => !o)} style={{ marginTop: 8, padding: 0, background: 'none', border: 'none', color: '#EF4576', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
              {open ? '▼ Hide breakdown' : '▶ Show breakdown'}
            </button>
          )}
          {open && (
            <div style={{ marginTop: 8 }}>
              {rows.map(c => (
                <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 0', borderBottom: '1px solid #f0ede8', fontSize: 11 }}>
                  <span style={{ fontWeight: 600, color: '#1a1208' }}>{c.label}</span>
                  <span style={{ color: '#7a6a50', textAlign: 'right' }}>
                    {c.days}d · <span style={{ color: c.lateCount ? '#c0392b' : '#7a6a50' }}>{c.lateCount} late{c.lateMins ? ` (${c.lateMins}m)` : ''}</span>
                    {c.hasTs ? (c.noShow.length ? <span style={{ color: '#c0392b' }}> · absent {c.noShow.map(fmtShort).join(', ')}</span> : '') : <i> · no timesheet</i>}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

export function MyEmploymentHistory({ staff }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    createClient().from('staff_employment_history').select('id,role,employment_type,company,start_date,end_date,change_type,notes').eq('staff_id', staff.id).order('start_date', { ascending: false })
      .then(({ data }) => { setRows(data || []); setLoading(false) })
  }, [staff.id])

  const openRow = rows.find(r => !r.end_date)
  const lastEnded = rows.filter(r => r.end_date).sort((a, b) => b.end_date.localeCompare(a.end_date))[0]
  const current = openRow || { id: 'current', role: staff.role, employment_type: staff.employment_type, company: staff.company, start_date: openRow?.start_date || (lastEnded ? addDays(lastEnded.end_date, 1) : staff.start_date) }
  const list = [current, ...rows.filter(r => r.end_date)]

  return (
    <div style={box}>
      <div style={head}><span>📈 My Employment History</span></div>
      {loading ? <div style={{ fontSize: 12, color: '#7a6a50' }}>Loading…</div> : list.map((r, i) => {
        const color = CHANGE_COLORS[r.change_type] || '#7a6a50'
        return (
          <div key={r.id} style={{ display: 'flex', gap: 12, paddingBottom: 14 }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 12, flexShrink: 0 }}>
              <div style={{ width: 10, height: 10, borderRadius: '50%', background: i === 0 ? '#EF4576' : 'white', border: `2px solid ${i === 0 ? '#EF4576' : '#d8cebb'}`, marginTop: 3 }} />
              {i < list.length - 1 && <div style={{ flex: 1, width: 2, background: '#e8e0d5', marginTop: 2 }} />}
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#1a1208' }}>{r.role}</span>
                {r.employment_type && <span style={{ fontSize: 9, padding: '2px 7px', borderRadius: 6, background: '#f0ede8', color: '#7a6a50' }}>{r.employment_type}</span>}
                {i === 0 && <span style={{ fontSize: 9, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: '#fde8ef', color: '#EF4576' }}>Current</span>}
                {r.change_type && <span style={{ fontSize: 9, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: color + '1f', color }}>{r.change_type}</span>}
              </div>
              <div style={{ fontSize: 11, color: '#7a6a50', marginTop: 3 }}>
                {r.start_date ? fmtD(r.start_date) : '—'} – {r.end_date ? fmtD(r.end_date) : 'Present'}{r.start_date ? ` · ${duration(r.start_date, r.end_date)}` : ''}{r.company ? ` · ${r.company}` : ''}
              </div>
              {r.notes && <div style={{ fontSize: 11, color: '#1a1208', marginTop: 3 }}>{r.notes}</div>}
            </div>
          </div>
        )
      })}
    </div>
  )
}
