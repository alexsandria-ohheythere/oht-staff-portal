'use client'
export const dynamic = 'force-dynamic'
import { useState, useEffect, useMemo } from 'react'
import PortalShell from '../../../components/PortalShell'
import { createClient } from '../../../lib/supabase'
import { generatePayslipPDF, buildPayslipRun } from '../../../lib/payslipPdf'
import { buildBreakdown, peso, fmtDay, fmtWeekday } from '../../../lib/payslipBreakdown'

// ── Inlined rate logic (mirrors Command Center lib/payroll.js) so the portal
//    has no cross-file dependency on lib/payroll. Reads Settings overrides too.
const RATES = {
  'Full-time': {
    'Senior Barista':{monthly:17000},'Executive Chef':{monthly:17000},
    'Junior Barista - Milk Station':{monthly:14000},'Junior Barista - Cashier':{monthly:14000},
    'Sous Chef':{monthly:15000},'R&D Specialist':{daily:23000}
  },
  'Part-time': {
    'Senior Barista':{daily:850},'Executive Chef':{daily:850},
    'Junior Barista - Milk Station':{daily:700},'Junior Barista - Cashier':{daily:700},
    'Sous Chef':{daily:700},'Kitchen Staff':{daily:700},'R&D Specialist':{daily:1150}
  },
  'Freelancer': {
    'Cafe Supervisor':{daily:1150},'Cafe Operations Support':{daily:750},
    'Senior Barista':{daily:850},'Executive Chef':{daily:850},
    'Junior Barista - Milk Station':{daily:700},'Junior Barista - Cashier':{daily:700},
    'Sous Chef':{daily:700},'Kitchen Staff':{daily:700},'R&D Specialist':{daily:1150}
  },
}
function getBaseRate(employment_type, role, overrideRates=null){
  const source = overrideRates || RATES
  const entry = source[employment_type]?.[role]
  if(!entry) return null
  if(entry.type==='monthly') return {monthly:entry.amount}
  if(entry.type==='daily')   return {daily:entry.amount}
  if(entry.monthly!=null) return {monthly:entry.monthly}
  if(entry.daily!=null) return {daily:entry.daily}
  // Saved rate is missing its type tag — infer from employment type instead of paying ₱0.
  if(entry.amount!=null) return employment_type==='Full-time' ? {monthly:entry.amount} : {daily:entry.amount}
  return entry
}
function getDailyRate(employment_type, role, overrideRates=null){
  const rate = getBaseRate(employment_type, role, overrideRates)
  if(!rate) return 0
  if(rate.daily) return rate.daily
  if(rate.monthly) return Math.round(rate.monthly/20)
  return 0
}

export default function MyPayslip() {
  const [staff, setStaff]       = useState(null)
  const [payRuns, setPayRuns]   = useState([])
  const [selected, setSelected] = useState(null)
  const [extras, setExtras]     = useState({ sheets:[], history:[], adjustments:[], overtime:[], holidays:[] })
  const [schedules, setSchedules] = useState([])
  const [leaves, setLeaves]     = useState([])
  const [dayOffs, setDayOffs]   = useState([])
  const [rateOverrides, setRateOverrides] = useState(null)
  const [loading, setLoading]   = useState(true)

  useEffect(()=>{ fetchData() },[])

  async function fetchData() {
    const supabase=createClient()
    const {data:{session}}=await supabase.auth.getSession(); if(!session) return
    // Self-scope: only this staff member's own record and runs
    const {data:s}=await supabase.from('staff').select('*').eq('email',session.user.email).single()
    if(!s){setLoading(false);return}
    setStaff(s)
    const {data:runs}=await supabase.from('payroll_runs').select('*').eq('staff_id',s.id).order('cutoff_start',{ascending:false})
    setPayRuns(runs||[])
    if(runs&&runs.length>0) setSelected(runs[0])
    // Everything behind the breakdown (own rows only). Each one is optional: if a read fails the
    // payslip still shows, just without that detail.
    const res=await Promise.allSettled([
      supabase.from('schedules').select('staff_id,shift_date,shift_type,published').eq('staff_id',s.id).eq('published',true),
      supabase.from('leave_requests').select('staff_id,date_from,date_to').eq('staff_id',s.id).eq('status','approved'),
      supabase.from('day_offs').select('staff_id,date_from,date_to').eq('staff_id',s.id),
      supabase.rpc('my_timesheets'),
      supabase.from('staff_employment_history').select('start_date,end_date,employment_type,role,rate').eq('staff_id',s.id),
      supabase.from('timesheet_adjustments').select('*').eq('staff_id',s.id).eq('status','approved'),
      supabase.from('overtime_requests').select('*').eq('staff_id',s.id).eq('status','approved'),
      supabase.from('holidays').select('date,name,type'),
    ])
    const [sch,lv,doff,sheets,history,adjustments,overtime,holidays]=res.map(r=>r.status==='fulfilled'&&!r.value?.error?(r.value.data||[]):[])
    setSchedules(sch); setLeaves(lv); setDayOffs(doff)
    setExtras({ sheets, history, adjustments, overtime, holidays })
    // Rate overrides from Settings (same source the Command Center uses)
    try {
      const {data:rt}=await supabase.from('settings').select('value').eq('key','payroll_rates').single()
      if(rt?.value){ try{ setRateOverrides(JSON.parse(rt.value)) }catch(_){} }
    } catch(e) {}
    setLoading(false)
  }

  const b = useMemo(()=>selected&&staff ? buildBreakdown({
    run:selected, staff, history:extras.history, schedules, leaves, dayOffs,
    sheet:extras.sheets.find(t=>String(t.cutoff_id)===String(selected.cutoff_id))||null,
    adjustments:extras.adjustments, overtime:extras.overtime, holidays:extras.holidays,
    fallbackDaily: staff.monthly_pay&&(staff.employment_type||'Full-time')==='Full-time' ? staff.monthly_pay/20 : getDailyRate(staff.employment_type||'Full-time',staff.role,rateOverrides),
  }) : null, [selected,staff,extras,schedules,leaves,dayOffs,rateOverrides])

  async function downloadPDF() {
    if(!selected||!staff||!b) return
    // Absence is already reflected in saved gross (rate × days worked); not subtracted again.
    const run=buildPayslipRun({ saved:selected, dailyRate:b.daily, absenceDays:0, periodLabel:selected.cutoff_label })
    try { await generatePayslipPDF({ staff:{...staff, role:b.role, employment_type:b.type}, run, periodStart:selected.cutoff_start, periodEnd:selected.cutoff_end, company:selected.company }) }
    catch(e){ alert('PDF failed: '+e.message) }
  }

  const idx = payRuns.findIndex(r=>r.id===selected?.id)   // newest first
  const latest = idx===0

  return (
    <PortalShell>
      <style dangerouslySetInnerHTML={{__html:CSS}} />
      <div className="pay-head">My Payslip</div>
      <div className="pay-scroll">
        {loading?<div style={{textAlign:'center',padding:40,color:'var(--text-muted)'}}>Loading…</div>:payRuns.length===0?(
          <div className="pay-card" style={{textAlign:'center',padding:'60px 20px'}}>
            <div style={{fontSize:40,marginBottom:12}}>💸</div>
            <div className="pay-title">No payslips yet</div>
            <div className="pay-note">Your payslip will appear here after payroll is processed</div>
          </div>
        ):(
          <div className="pay-grid">
            {/* Computer: pay periods on the left. Phone: the picker below instead. */}
            <div className="pay-card pay-list">
              <div className="pay-label" style={{padding:'12px 16px',borderBottom:'1px solid var(--border)'}}>Pay Periods</div>
              {payRuns.map(r=>(
                <button key={r.id} onClick={()=>setSelected(r)} className={'pay-list-item'+(selected?.id===r.id?' on':'')}>
                  <span style={{display:'block',fontSize:13,fontWeight:600}}>{r.cutoff_label}</span>
                  <span className="pay-num" style={{display:'block',fontSize:13,color:'var(--matcha-dark)',marginTop:2}}>{peso(r.net_pay)}</span>
                </button>
              ))}
            </div>

            {selected&&b&&(
              <div className="pay-main">
                <div className="pay-picker">
                  <button aria-label="Older payslip" disabled={idx>=payRuns.length-1} onClick={()=>setSelected(payRuns[idx+1])}>‹</button>
                  <select aria-label="Pay period" value={selected.id} onChange={e=>setSelected(payRuns.find(r=>String(r.id)===e.target.value))}>
                    {payRuns.map(r=><option key={r.id} value={r.id}>{r.cutoff_label}{r.cutoff_end?`, ${r.cutoff_end.slice(0,4)}`:''}</option>)}
                  </select>
                  <button aria-label="Newer payslip" disabled={latest} onClick={()=>setSelected(payRuns[idx-1])}>›</button>
                </div>

                {/* Net pay first */}
                <div className="pay-card pay-pad">
                  <div className="pay-label">Net Pay</div>
                  <div className="pay-net">{peso(b.netPay)}</div>
                  <div className="pay-note">{selected.cutoff_label}{selected.company||staff?.company?` · ${selected.company||staff.company}`:''}</div>
                  <div className="pay-sum">
                    <div><span>Gross Pay</span><b className="pay-num">{peso(b.grossPay)}</b></div>
                    <div><span>Deductions</span><b className="pay-num" style={{color:b.totalDeductions>0?'#c0392b':'inherit'}}>{b.totalDeductions>0?'−':''}{peso(b.totalDeductions)}</b></div>
                  </div>
                  <button className="pay-btn" onClick={downloadPDF}>↓ Download PDF</button>
                </div>

                {/* Earnings */}
                <div className="pay-card pay-pad">
                  <div className="pay-title">Earnings</div>
                  {b.earnings.map(e=><Row key={e.label} label={e.label} note={e.note} value={peso(e.amount)} />)}
                  {b.paidDaysNote&&<div className="pay-info">{b.paidDaysNote}</div>}
                  <Row label="Gross Pay" value={peso(b.grossPay)} total />
                  {b.serviceCharge<=0&&<div className="pay-note" style={{marginTop:8}}>No Service Charge on this payslip.</div>}
                </div>

                {/* Deductions */}
                <div className="pay-card pay-pad">
                  <div className="pay-title">Deductions</div>
                  <div className="pay-label" style={{marginTop:12}}>Government</div>
                  {b.govTotal>0 ? b.gov.map(g=><Row key={g.label} label={g.label} value={g.amount>0?`−${peso(g.amount)}`:peso(0)} red={g.amount>0} />)
                    : <div className="pay-note" style={{padding:'8px 0'}}>{b.govNote}</div>}
                  <div className="pay-label" style={{marginTop:14}}>Attendance</div>
                  <Row label="Late" note={b.lateNote} value={b.late>0?`−${peso(b.late)}`:peso(0)} red={b.late>0} />
                  {b.late>0&&b.lateRows.length>0&&(
                    <div className="pay-info">
                      {b.lateRows.map(d=><div key={d.iso} style={{display:'flex',justifyContent:'space-between',gap:12}}><span>{fmtWeekday(d.iso)}, {fmtDay(d.iso)} · in at {d.in}</span><b>{d.late} min{d.late===1?'':'s'}</b></div>)}
                      {b.lateMismatch&&<div style={{marginTop:6}}>Your timesheet shows {b.lateFromSheet} mins but this payslip counted {b.lateMins}. Please ask HR to check.</div>}
                    </div>
                  )}
                  <Row label="Undertime" value={b.undertime>0?`−${peso(b.undertime)}`:peso(0)} red={b.undertime>0} />
                  <Row label="Total Deductions" value={b.totalDeductions>0?`−${peso(b.totalDeductions)}`:peso(0)} total />
                </div>

                {/* How it adds up */}
                <div className="pay-card pay-pad">
                  <Row label="Gross Pay" value={peso(b.grossPay)} />
                  <Row label="Total Deductions" value={b.totalDeductions>0?`−${peso(b.totalDeductions)}`:peso(0)} red={b.totalDeductions>0} />
                  {b.other!==0&&<Row label="Other adjustment" note="Not itemised on this payslip. Please ask HR for details." value={`${b.other<0?'−':'+'}${peso(Math.abs(b.other))}`} red={b.other<0} />}
                  <Row label="NET PAY" value={peso(b.netPay)} total big />
                </div>

                {/* Day by day */}
                <div className="pay-card pay-pad">
                  <div className="pay-title">Day by day</div>
                  <div className="pay-note">{b.daysWorked} day{b.daysWorked===1?'':'s'} worked{b.paidHours>0?` · ${b.paidHours} paid hours`:''}{b.absentCount>0?` · ${b.absentCount} without a clock-in`:''}</div>
                  {!b.hasSheet&&<div className="pay-info">Your daily time records aren't available for this cutoff.</div>}
                  {b.days.map(d=>(
                    <div key={d.iso} className="pay-day">
                      <div className="pay-date"><b>{fmtDay(d.iso)}</b><span>{fmtWeekday(d.iso)}</span></div>
                      {d.kind==='work' ? (
                        <>
                          <div style={{flex:1,minWidth:0}}>
                            <div>{d.in} – {d.out}</div>
                            <div className="pay-note">{[d.shift&&`${d.shift} shift`,d.holiday,d.corrected&&'corrected'].filter(Boolean).join(' · ')}</div>
                          </div>
                          <div style={{textAlign:'right',whiteSpace:'nowrap'}}>
                            <div className="pay-num">{d.hours.toFixed(1)}h</div>
                            {d.late>0&&<div className="pay-note" style={{color:'#c0392b'}}>{d.late}m late</div>}
                          </div>
                        </>
                      ) : <div style={{flex:1,color:d.kind==='absent'?'#c0392b':'var(--matcha-dark)'}}>{d.label}</div>}
                    </div>
                  ))}
                  <div className="pay-links">
                    <a href="/portal/timesheet">Open My Timesheet</a>
                    <a href="/portal/adjustments">Something wrong? Request an adjustment</a>
                  </div>
                </div>

                {/* Employee info */}
                <div className="pay-card pay-pad">
                  <div className="pay-title">Details</div>
                  <Row label="Name" value={`${staff?.first_name||''} ${staff?.last_name||''}`} text />
                  <Row label="Position" value={b.role} text />
                  <Row label="Employment" value={b.type} text />
                  <Row label="Rate" value={b.isContract?`${peso(b.hourly)}/hr`:`${peso(b.daily)}/day · ${peso(b.hourly)}/hr`} text />
                  {(selected.company||staff?.company)&&<Row label="Paid by" value={selected.company||staff.company} text />}
                  {(staff?.bank_name||staff?.bank_account_no)&&<Row label="Deposit to" value={`${staff?.bank_name||''} ${staff?.bank_account_no||''}`} text />}
                  {staff?.gdrive&&<div className="pay-links"><a href={staff.gdrive} target="_blank" rel="noreferrer">📁 View Payslip Documents on Google Drive</a></div>}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </PortalShell>
  )
}

function Row({label,note,value,total,big,red,text}){
  return(
    <div className={'pay-row'+(total?' total':'')+(big?' big':'')}>
      <div style={{minWidth:0}}>
        <div>{label}</div>
        {note&&<div className="pay-note" style={{whiteSpace:'pre-line'}}>{note}</div>}
      </div>
      <div className={text?'pay-text':'pay-num'} style={red?{color:'#c0392b'}:undefined}>{value}</div>
    </div>
  )
}

const CSS = `
.pay-head{background:var(--white);border-bottom:1px solid var(--border);padding:0 24px;height:56px;display:flex;align-items:center;flex-shrink:0;font-family:'Montserrat',sans-serif;font-size:17px;font-weight:700}
.pay-scroll{flex:1;overflow-y:auto;overflow-x:hidden;padding:22px 24px;-webkit-overflow-scrolling:touch}
.pay-grid{display:grid;grid-template-columns:220px minmax(0,640px);gap:16px;align-items:start}
.pay-main{display:flex;flex-direction:column;gap:12px;min-width:0}
.pay-card{background:var(--white);border:1px solid var(--border);border-radius:13px}
.pay-pad{padding:18px 20px}
.pay-list{overflow:hidden}
.pay-list-item{display:block;width:100%;text-align:left;padding:12px 16px;border:none;border-bottom:1px solid var(--cream-dark);background:transparent;color:var(--text-primary);cursor:pointer;font-family:inherit}
.pay-list-item.on{background:var(--matcha-pale)}
.pay-picker{display:none}
.pay-title{font-family:'Montserrat',sans-serif;font-size:15px;font-weight:700}
.pay-label{font-size:12px;font-weight:700;color:var(--text-muted)}
.pay-note{font-size:12.5px;line-height:1.45;color:var(--text-muted)}
.pay-num{font-family:'DM Mono',monospace;font-weight:500;white-space:nowrap}
.pay-text{font-weight:600;text-align:right;overflow-wrap:anywhere}
.pay-net{font-family:'Montserrat',sans-serif;font-size:36px;font-weight:700;line-height:1.2;color:var(--espresso);margin:2px 0}
.pay-sum{display:flex;gap:10px;margin:14px 0}
.pay-sum>div{flex:1;min-width:0;background:var(--surface);border-radius:9px;padding:10px 12px;font-size:12.5px;color:var(--text-muted)}
.pay-sum b{display:block;font-size:15px;color:var(--text-primary);margin-top:2px}
.pay-btn{width:100%;min-height:44px;background:var(--matcha-dark);color:white;border:none;border-radius:9px;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit}
.pay-row{display:flex;justify-content:space-between;gap:16px;padding:10px 0;border-bottom:1px solid var(--cream-dark);font-size:14px;line-height:1.4}
.pay-row:last-child{border-bottom:none;padding-bottom:0}
.pay-row.total{font-weight:700}
.pay-row.total .pay-num{font-weight:700}
.pay-row.big{font-size:18px}
.pay-row.big .pay-num{color:var(--espresso)}
.pay-info{background:var(--surface);border-radius:9px;padding:10px 12px;margin:8px 0;font-size:12.5px;line-height:1.55;color:var(--text-primary)}
.pay-day{display:flex;gap:12px;padding:10px 0;border-bottom:1px solid var(--cream-dark);font-size:14px;line-height:1.4}
.pay-date{width:52px;flex-shrink:0}
.pay-date b{display:block;font-weight:600;white-space:nowrap}
.pay-date span{font-size:12.5px;color:var(--text-muted)}
.pay-links{display:flex;flex-direction:column;margin-top:8px}
.pay-links a{padding:9px 0;font-size:13.5px;font-weight:600;color:var(--matcha-dark)}
@media (max-width:900px){
  .pay-scroll{padding:12px}
  .pay-head{padding:0 16px;height:48px}
  .pay-grid{grid-template-columns:minmax(0,1fr)}
  .pay-list{display:none}
  .pay-pad{padding:16px}
  .pay-picker{display:flex;gap:8px}
  .pay-picker select{flex:1;min-width:0;height:46px;border:1px solid var(--border);border-radius:11px;background:white;padding:0 12px;font-weight:700;color:var(--text-primary);font-family:inherit}
  .pay-picker button{width:46px;height:46px;flex-shrink:0;border:1px solid var(--border);border-radius:11px;background:white;font-size:24px;line-height:1;color:var(--espresso);cursor:pointer}
  .pay-picker button:disabled{opacity:.35;cursor:default}
}
`
