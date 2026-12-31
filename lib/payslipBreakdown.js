// Works out everything My Payslip shows from the saved payslip (payroll_runs) plus the staff
// member's own timesheet, schedule, adjustments, overtime and holidays. Display only: nothing here
// changes pay. Every "how it was computed" note is shown only when it reproduces the saved amount.

const num = v => parseFloat(v) || 0
export const round2 = n => Math.round((n + Number.EPSILON) * 100) / 100
const same = (a, b) => Math.abs(a - b) < 0.011
export const peso = n => '₱' + num(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const fmtDay = iso => iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }) : ''
export const fmtWeekday = iso => iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-PH', { weekday: 'short' }) : ''
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`

// ── Mirrors the Command Center's lib/payroll.js ──
const FULL_TIME_SHIFTS_PER_CUTOFF = 10
const HOLIDAY_PAY_EFFECTIVE_FROM = '2026-10-31'
const HOLIDAY_PREMIUM = { regular: 1, special: 0.3 }
const SHIFT_TYPE_STARTS = { am: 390, ops: 480, mid: 660, pm: 840 }
const SHIFT_LABEL = { am: 'AM', ops: 'OPS', mid: 'MID', pm: 'PM' }

const toISO = d => { const [m, dd, y] = (d || '').split('/'); return m && dd && y ? `${y}-${m.padStart(2, '0')}-${dd.padStart(2, '0')}` : '' }
const clock = str => (str || '').trim().split(' ')[2] || ''            // "12/15/2026 Tuesday 6:27" → "6:27"
const mins = hhmm => { const [h, m] = (hhmm || '').split(':').map(Number); return h * 60 + (m || 0) }
const fmtTime = hhmm => {
  if (!hhmm) return '—'
  const t = mins(hhmm), h = Math.floor(t / 60)
  return `${h % 12 || 12}:${String(t % 60).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`
}
const lateFor = (hhmm, type) => type === 'excused' || !hhmm || SHIFT_TYPE_STARTS[type] == null ? 0 : Math.max(0, mins(hhmm) - SHIFT_TYPE_STARTS[type])
const capHours = raw => raw > 9 ? 8 : Math.max(0, raw - 1)

// Position and employment type this payslip was paid under (Employment History first, else profile)
export function positionFor(run, staff, history) {
  const h = (history || [])
    .filter(x => x.start_date <= run.cutoff_end && (!x.end_date || x.end_date >= run.cutoff_start))
    .sort((a, b) => b.start_date.localeCompare(a.start_date))[0]
  return {
    role: h?.role || staff?.role || '',
    type: h?.employment_type || staff?.employment_type || 'Full-time',
    historyRate: num(h?.rate),
  }
}

export function buildBreakdown({ run, staff, history = [], sheet = null, schedules = [], leaves = [], dayOffs = [], adjustments = [], overtime = [], holidays = [], fallbackDaily = 0 }) {
  const { role, type, historyRate } = positionFor(run, staff, history)
  const isFT = type === 'Full-time', isContract = type === 'Contract'
  const start = run.cutoff_start || '', end = run.cutoff_end || ''
  const inCutoff = d => d >= start && d <= end
  const cutoffId = String(run.cutoff_id)

  const basic = num(run.gross), additional = num(run.additional_payment)
  const daysWorked = num(run.days_worked), paidHours = num(run.paid_hours)
  const unworkedHolidays = num(run.holiday_unworked_days)
  const paidDays = daysWorked + unworkedHolidays

  // ── Rate: taken from the payslip itself, so a later raise never changes an old payslip ──
  let daily = 0, hourly = 0, fromSlip = false
  if (isContract) {
    hourly = paidHours > 0 ? round2(basic / paidHours) : (historyRate || 70)
    fromSlip = paidHours > 0 && same(round2(hourly * paidHours), basic)
  } else {
    const d = paidDays > 0 ? round2((basic + additional) / paidDays) : 0
    fromSlip = d > 0 && same(d * paidDays, basic + additional)
    daily = fromSlip ? d : (historyRate ? (isFT ? historyRate / 20 : historyRate) : fallbackDaily)
    hourly = daily / 8
  }
  const basicDays = fromSlip && !isContract ? Math.round((basic / daily) * 100) / 100 : 0
  const extraDays = fromSlip && !isContract ? Math.round((additional / daily) * 100) / 100 : 0

  // ── Day by day ──
  const shiftTypeByDate = {}
  schedules.forEach(s => { shiftTypeByDate[s.shift_date] = s.shift_type })
  const byDate = {}
  ;(sheet?.entry?.shifts || []).forEach(sh => {
    const iso = toISO(sh.date)
    if (!iso || !inCutoff(iso)) return
    const t = shiftTypeByDate[iso]
    byDate[iso] = { iso, kind: 'work', shift: SHIFT_LABEL[t] || '', in: fmtTime(clock(sh.timeIn)), out: fmtTime(clock(sh.timeOut)), hours: num(sh.paidHours), late: t && SHIFT_TYPE_STARTS[t] != null ? lateFor(clock(sh.timeIn), t) : num(sh.lateMinutes) }
  })
  // Approved corrections, same rule as payroll (cutoffCorrectionsFor)
  if (sheet) adjustments.forEach(a => {
    if (String(a.cutoff_id) !== cutoffId || a.status !== 'approved' || !a.claimed_time_in || !a.claimed_time_out || !inCutoff(a.shift_date)) return
    if (a.resolution !== 'timesheet_correction' && !(a.resolution === 'refund' && a.applied && !a.paid && String(a.applied_cutoff_id) === cutoffId)) return
    let raw = (mins(a.claimed_time_out) - mins(a.claimed_time_in)) / 60
    if (raw <= 0) raw += 24
    byDate[a.shift_date] = { iso: a.shift_date, kind: 'work', corrected: true, shift: SHIFT_LABEL[a.shift_type] || '', in: fmtTime(a.claimed_time_in), out: fmtTime(a.claimed_time_out), hours: capHours(raw), late: lateFor(a.claimed_time_in, a.shift_type) }
  })
  const workedRows = Object.values(byDate)
  const lateRows = workedRows.filter(d => d.late > 0).sort((a, b) => a.iso.localeCompare(b.iso))
  const lateFromSheet = lateRows.reduce((t, d) => t + d.late, 0)

  const leaveDetails = Array.isArray(run.leave_details) ? run.leave_details : []
  leaveDetails.forEach(d => { if (d.date && !byDate[d.date]) byDate[d.date] = { iso: d.date, kind: 'leave', label: `${d.type} · paid leave` } })

  const cutoffHolidays = isFT ? holidays
    .map(h => ({ ...h, date: String(h.date).slice(0, 10) }))
    .filter(h => inCutoff(h.date) && h.date >= HOLIDAY_PAY_EFFECTIVE_FROM && HOLIDAY_PREMIUM[h.type]) : []
  const workedHolidays = sheet ? cutoffHolidays.filter(h => byDate[h.date]?.kind === 'work') : []
  const restedHolidays = sheet ? cutoffHolidays.filter(h => h.type === 'regular' && byDate[h.date]?.kind !== 'work') : []
  const restedMatch = restedHolidays.length > 0 && restedHolidays.length === unworkedHolidays
  if (restedMatch) restedHolidays.forEach(h => { byDate[h.date] = { iso: h.date, kind: 'holiday', label: `${h.name} · paid holiday` } })
  workedHolidays.forEach(h => { byDate[h.date].holiday = h.name })

  const excused = d => leaves.some(l => d >= l.date_from && d <= l.date_to) || dayOffs.some(o => d >= o.date_from && d <= o.date_to)
  if (sheet) [...new Set(schedules.map(s => s.shift_date))].filter(d => inCutoff(d) && !byDate[d] && !excused(d))
    .forEach(d => { byDate[d] = { iso: d, kind: 'absent', label: 'Scheduled, no clock-in · not paid' } })
  const days = Object.values(byDate).sort((a, b) => a.iso.localeCompare(b.iso))

  // ── Earnings ──
  const earnings = []
  const add = (label, amount, note = '', always = false) => { if (always || amount > 0) earnings.push({ label, amount, note }) }
  add('Basic Pay', basic,
    fromSlip ? (isContract ? `${paidHours} hours × ${peso(hourly)}` : `${plural(basicDays, 'day')} × ${peso(daily)}`) : '', true)
  add(unworkedHolidays > 0 ? 'Additional Payment (days above 10)' : 'Additional Payment (Extra Shifts)', additional, extraDays > 0 ? `${plural(extraDays, unworkedHolidays > 0 ? 'day' : 'extra shift')} × ${peso(daily)}` : '')
  const holidayPay = num(run.holiday_pay)
  const premium = workedHolidays.reduce((t, h) => t + round2(daily * HOLIDAY_PREMIUM[h.type]), 0)
  add('Holiday Pay', holidayPay, holidayPay > 0 && same(premium, holidayPay)
    ? workedHolidays.map(h => `${fmtDay(h.date)} ${h.name}: +${HOLIDAY_PREMIUM[h.type] * 100}% (${peso(daily * HOLIDAY_PREMIUM[h.type])})`).join('\n') : 'Extra pay for working on a holiday')
  add('Paid Leave', num(run.leave_pay), leaveDetails.map(d => `${d.type} ${fmtDay(d.date)}`).join(', '))
  add('Allowance', num(run.allowance), 'Fixed amount per cutoff')
  const incentives = num(run.incentives), commission = Math.min(num(run.commission), incentives)
  add('Incentives', incentives, commission > 0 ? `Includes ${peso(commission)} sales commission` : '')
  const otPay = num(run.overtime)
  const ot = overtime.filter(o => o.status === 'approved' && String(o.applied_cutoff_id ?? o.cutoff_id) === cutoffId)
  add('Overtime', otPay, ot.length && same(ot.reduce((t, o) => t + num(o.amount), 0), otPay)
    ? ot.map(o => `${fmtDay(o.shift_date)}: ${num(o.actual_hours)} hrs (${peso(o.amount)})`).join('\n') : '')
  const refundDays = adjustments.filter(a => a.status === 'approved' && a.resolution === 'refund' && a.applied && !a.paid && String(a.applied_cutoff_id) === cutoffId)
  add('Refund', num(run.refund), refundDays.length ? `Timesheet correction for ${refundDays.map(a => fmtDay(a.shift_date)).join(', ')}` : 'Timesheet correction')
  add('13th Month Pay', num(run.thirteenth_month))
  add('Service Charge', num(run.service_charge))
  const grossPay = round2(earnings.reduce((t, e) => t + e.amount, 0))

  // Why paid days can be more than days worked
  let paidDaysNote = ''
  if (fromSlip && isFT && unworkedHolidays > 0) {
    const names = restedMatch ? ` (${restedHolidays.map(h => `${fmtDay(h.date)} ${h.name}`).join(', ')})` : ''
    paidDaysNote = `${plural(daysWorked, 'day')} worked + ${plural(unworkedHolidays, 'regular holiday')} you were off but still paid${names} = ${plural(paidDays, 'paid day')}.`
    if (extraDays > 0) paidDaysNote += ` The first ${FULL_TIME_SHIFTS_PER_CUTOFF} are your Basic Pay, the other ${extraDays} ${extraDays === 1 ? 'is' : 'are'} Additional Payment.`
  } else if (fromSlip && isFT && extraDays > 0) {
    paidDaysNote = `Full-time Basic Pay covers ${FULL_TIME_SHIFTS_PER_CUTOFF} shifts per cutoff. Shifts above that are paid as Additional Payment.`
  }

  // ── Deductions ──
  const gov = [['SSS', num(run.sss)], ['PhilHealth', num(run.philhealth)], ['Pag-IBIG', num(run.pagibig)], ['Withholding Tax', num(run.tax)]].map(([label, amount]) => ({ label, amount }))
  const govTotal = round2(gov.reduce((t, g) => t + g.amount, 0))
  const secondCutoff = parseInt(end.slice(8, 10), 10) > 15
  const govNote = govTotal > 0 ? '' : isFT && secondCutoff
    ? 'None on this payslip. These are deducted on the first payslip of the month.' : 'None on this payslip.'
  const lateMins = num(run.total_late_mins), late = num(run.late_deduction), undertime = num(run.undertime)
  const perMin = hourly / 60
  const lateNote = late > 0 && same(round2(lateMins * perMin), late) ? `${plural(lateMins, 'min')} × ${peso(perMin)} per minute` : lateMins > 0 ? plural(lateMins, 'min') : ''
  const attendanceTotal = round2(late + undertime)
  const totalDeductions = round2(govTotal + attendanceTotal)

  // The saved net_pay is the official figure. If the lines above don't add up to it, say so
  // rather than showing a breakdown that quietly doesn't match.
  const netPay = Math.max(0, num(run.net_pay))
  const other = round2(netPay - Math.max(0, grossPay - totalDeductions))

  return {
    role, type, isContract, daily: round2(daily), hourly: round2(hourly), daysWorked, paidHours, paidDaysNote,
    earnings, grossPay, gov, govTotal, govNote, late, lateMins, lateNote, lateRows, undertime, attendanceTotal, totalDeductions,
    lateMismatch: !!sheet && late > 0 && lateFromSheet !== lateMins, lateFromSheet,
    other: Math.abs(other) >= 0.02 ? other : 0, netPay, serviceCharge: num(run.service_charge), days, hasSheet: !!sheet,
    absentCount: days.filter(d => d.kind === 'absent').length,
  }
}
