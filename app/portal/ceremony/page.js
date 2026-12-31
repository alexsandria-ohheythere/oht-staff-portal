'use client'
export const dynamic = 'force-dynamic'
// ─────────────────────────────────────────────
// OHT Staff Portal — Ceremony Sales
// Place at: app/portal/ceremony/page.js
//
// Staff type in each Ceremony sale; the commission shows right away from the items and rates set
// in the Command Center (Payroll → Incentives). Management approves it, and it is paid on the
// end-of-month payslip.
// ─────────────────────────────────────────────
import { useState, useEffect } from 'react'
import PortalShell from '../../../components/PortalShell'
import { createClient } from '../../../lib/supabase'
import { notifyAdmins } from '../../../lib/notify'
import { CUTOFFS_2027 } from '../../../lib/cutoffs2027'

const FIRST_DAY = '2026-12-31'   // sales before this were already counted by hand
const MODES = ['GCASH', 'CASH', 'BANK TRANSFER']
const num = v => parseFloat(v) || 0
const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100
const peso = n => '₱' + num(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const fmtDate = iso => new Date(iso + 'T00:00:00').toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' })
const todayManila = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
// Same maths as the Command Center's lib/incentives.js
const commissionFor = (x, qty) => r2((x.commission_type === 'percent' ? num(x.price) * num(x.commission_value) / 100 : num(x.commission_value)) * num(qty))
const entryCommission = e => r2((e.ceremony_sales_items || []).reduce((t, x) => t + commissionFor(x, x.qty), 0))
// Paid on the last cutoff of the month the sale's cutoff ends in
function payCutoffFor(date) {
  const own = CUTOFFS_2027.find(c => date >= c.start && date <= c.end)
  return own ? CUTOFFS_2027.filter(c => c.end.slice(0, 7) === own.end.slice(0, 7)).pop() : null
}
const newLine = () => ({ key: Math.random(), product_id: '', qty: '1' })
const emptyForm = () => ({ id: null, date: todayManila(), mode: '', txn: '', lines: [newLine()] })

export default function CeremonySalesPage() {
  const [firstName, setFirstName] = useState('')
  const [staffId, setStaffId]     = useState(null)
  const [products, setProducts]   = useState([])
  const [entries, setEntries]     = useState([])
  const [loading, setLoading]     = useState(true)
  const [loadError, setLoadError] = useState('')
  const [form, setForm]           = useState(emptyForm)
  const [saving, setSaving]       = useState(false)
  const [toast, setToast]         = useState(null)

  useEffect(() => {
    const sb = createClient()
    sb.auth.getSession().then(async ({ data: { session } }) => {
      if (!session) return
      const { data: staff } = await sb.from('staff').select('id, first_name').eq('email', session.user.email).single()
      if (!staff) { setLoadError('Your login is not linked to a staff profile. Tell management.'); setLoading(false); return }
      setStaffId(staff.id); setFirstName(staff.first_name || '')
      const { data, error } = await sb.from('incentive_products').select('*').order('name')
      if (error) setLoadError(error.message)
      setProducts(data || [])
      await loadEntries(staff.id)
      setLoading(false)
    })
  }, [])

  async function loadEntries(id) {
    const { data, error } = await createClient().from('ceremony_sales_entries').select('*, ceremony_sales_items(*)').eq('staff_id', id).order('sale_date', { ascending: false }).order('created_at', { ascending: false })
    if (error) { setLoadError(error.message); return }
    setEntries(data || [])
  }

  function showToast(icon, msg) { setToast({ icon, msg }); setTimeout(() => setToast(null), 4000) }
  const setLine = (key, patch) => setForm(f => ({ ...f, lines: f.lines.map(l => l.key === key ? { ...l, ...patch } : l) }))
  const productById = id => products.find(p => p.id === id)
  const active = products.filter(p => p.is_active)

  const formTotal = r2(form.lines.reduce((t, l) => t + (productById(l.product_id) ? commissionFor(productById(l.product_id), l.qty) : 0), 0))
  const formPay = payCutoffFor(form.date)

  async function submit() {
    const today = todayManila()
    if (!form.date) { showToast('⚠️', 'Choose the sale date'); return }
    if (form.date < FIRST_DAY) { showToast('⚠️', `Entries start from ${fmtDate(FIRST_DAY)}. Earlier sales were already counted.`); return }
    if (form.date > today) { showToast('⚠️', "The sale date can't be in the future"); return }
    if (!form.mode) { showToast('⚠️', 'Choose the mode of payment'); return }
    if (!form.txn.trim()) { showToast('⚠️', 'Type the transaction number'); return }
    const lines = form.lines.filter(l => l.product_id)
    if (!lines.length) { showToast('⚠️', 'Choose at least one item'); return }
    if (lines.some(l => !/^\d+$/.test(String(l.qty)) || Number(l.qty) < 1 || Number(l.qty) > 999)) { showToast('⚠️', 'Quantity must be a whole number, 1 or more'); return }
    setSaving(true)
    const { error } = await createClient().rpc('save_ceremony_sale', {
      p_id: form.id, p_date: form.date, p_mode: form.mode, p_txn: form.txn.trim(),
      p_items: lines.map(l => ({ product_id: l.product_id, qty: Number(l.qty) })),
    })
    if (error) { setSaving(false); showToast('❌', error.message); return }
    showToast('✅', form.id ? 'Entry updated' : 'Sent for approval')
    if (!form.id) notifyAdmins({ type: 'general', title: `🍵 ${firstName} entered a Ceremony sale`, message: `${fmtDate(form.date)}, ${form.mode} ${form.txn.trim()}: ${peso(formTotal)} commission. Check it in Payroll → Incentives.` }).catch(() => {})
    setForm(emptyForm())
    await loadEntries(staffId)
    setSaving(false)
  }

  function edit(e) {
    setForm({ id: e.id, date: e.sale_date, mode: e.payment_mode, txn: e.transaction_no, lines: e.ceremony_sales_items.map(x => ({ key: x.id, product_id: x.product_id, qty: String(x.qty) })) })
    document.getElementById('ceremony-form')?.scrollIntoView({ behavior: 'smooth' })
  }

  async function remove(e) {
    if (!confirm(`Delete this ${fmtDate(e.sale_date)} entry?`)) return
    const { data, error } = await createClient().from('ceremony_sales_entries').delete().eq('id', e.id).select('id')
    if (error || !data?.length) showToast('❌', error?.message || "This entry was already reviewed, so it can't be deleted")
    else showToast('🗑️', 'Entry deleted')
    if (form.id === e.id) setForm(emptyForm())
    loadEntries(staffId)
  }

  // Commission by payout
  const payId = e => e.pay_cutoff_id || payCutoffFor(e.sale_date)?.id
  const nextPay = payCutoffFor(todayManila() < FIRST_DAY ? FIRST_DAY : todayManila())
  const forNext = entries.filter(e => e.status !== 'rejected' && payId(e) === nextPay?.id)
  const sum = list => r2(list.reduce((t, e) => t + entryCommission(e), 0))
  const labelOf = id => CUTOFFS_2027.find(c => c.id === id)?.label || ''

  const pill = (bg, color, text) => <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 10, background: bg, color, whiteSpace: 'nowrap' }}>{text}</span>
  const statusPill = e => e.status === 'approved' ? pill('#eef7e4', '#4a7a1e', '✓ Approved') : e.status === 'rejected' ? pill('#fdeaea', '#c0392b', '✗ Not approved') : pill('#fef3e2', '#a06000', '⏳ Waiting for approval')

  return (
    <PortalShell>
      <div style={{ flex: 1, overflowY: 'auto', background: '#f5f0e8' }}>
        <div style={{ background: 'white', borderBottom: '1px solid #e5e7eb', padding: '16px 20px' }}>
          <div style={{ fontFamily: "'Montserrat',sans-serif", fontSize: 17, fontWeight: 800, color: '#1f2937' }}>Ceremony Sales</div>
          <div style={{ fontSize: 12, color: '#6b7280', marginTop: 2 }}>Enter each Ceremony sale you made. Approved commission is added to your end-of-month payslip.</div>
        </div>

        <div style={{ padding: 20, maxWidth: 640 }}>
          {loading ? <div style={{ textAlign: 'center', padding: 40, color: '#6b7280', fontSize: 13 }}>Loading…</div>
          : loadError ? <div style={{ ...card, padding: 18, fontSize: 13, color: '#c0392b' }}>Ceremony Sales couldn&apos;t load. {loadError}</div>
          : (
            <>
              {nextPay && (
                <div style={{ ...card, padding: '14px 18px' }}>
                  <div style={{ fontSize: 12, color: '#6b7280' }}>Your commission for the {nextPay.label} payslip</div>
                  <div style={{ display: 'flex', gap: 24, marginTop: 8, flexWrap: 'wrap' }}>
                    <div><div style={{ fontSize: 20, fontWeight: 800, color: '#4a7a1e' }}>{peso(sum(forNext.filter(e => e.status === 'approved')))}</div><div style={{ fontSize: 11, color: '#6b7280' }}>Approved</div></div>
                    <div><div style={{ fontSize: 20, fontWeight: 800, color: '#a06000' }}>{peso(sum(forNext.filter(e => e.status === 'pending')))}</div><div style={{ fontSize: 11, color: '#6b7280' }}>Waiting for approval</div></div>
                  </div>
                </div>
              )}

              <div id="ceremony-form" style={card}>
                <div style={cardHead}><p style={cardTitle}>{form.id ? 'Edit sale' : 'New sale'}</p></div>
                <div style={{ padding: '14px 18px' }}>
                  <label style={label} htmlFor="cs-date">Date of sale</label>
                  <input id="cs-date" type="date" min={FIRST_DAY} max={todayManila()} value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} style={input} />

                  <div style={{ ...label, marginTop: 14 }} id="cs-mode">Mode of payment</div>
                  <div role="radiogroup" aria-labelledby="cs-mode" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.4fr', gap: 8 }}>
                    {MODES.map(m => (
                      <button key={m} type="button" role="radio" aria-checked={form.mode === m} onClick={() => setForm({ ...form, mode: m })}
                        style={{ padding: '11px 4px', borderRadius: 9, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: font, border: `1px solid ${form.mode === m ? '#EF4576' : '#e5e7eb'}`, background: form.mode === m ? '#EF4576' : '#f9fafb', color: form.mode === m ? 'white' : '#374151' }}>{m}</button>
                    ))}
                  </div>

                  <label style={{ ...label, marginTop: 14 }} htmlFor="cs-txn">Transaction number</label>
                  <input id="cs-txn" value={form.txn} maxLength={80} onChange={e => setForm({ ...form, txn: e.target.value })} style={input} />
                  {form.mode === 'CASH' && <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>For cash, use the number on the receipt.</div>}

                  <div style={{ ...label, marginTop: 14 }}>Items sold</div>
                  {form.lines.map((l, i) => {
                    const p = productById(l.product_id)
                    return (
                      <div key={l.key} style={{ marginBottom: 10 }}>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <select aria-label={`Item ${i + 1}`} value={l.product_id} onChange={e => setLine(l.key, { product_id: e.target.value })} style={{ ...input, flex: 1, minWidth: 0 }}>
                            <option value="">Choose an item</option>
                            {products.filter(x => x.is_active || x.id === l.product_id).filter(x => x.id === l.product_id || !form.lines.some(o => o.product_id === x.id)).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                          </select>
                          <input aria-label={`Quantity ${i + 1}`} type="number" min="1" step="1" inputMode="numeric" value={l.qty} onChange={e => setLine(l.key, { qty: e.target.value })} style={{ ...input, width: 66, textAlign: 'center' }} />
                          {form.lines.length > 1 && <button type="button" aria-label={`Remove item ${i + 1}`} onClick={() => setForm(f => ({ ...f, lines: f.lines.filter(x => x.key !== l.key) }))} style={{ ...ghost, width: 40, padding: 0 }}>✕</button>}
                        </div>
                        {p && <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#6b7280', marginTop: 4 }}><span>{peso(commissionFor(p, 1))} commission each</span><b style={{ color: '#4a7a1e' }}>{peso(commissionFor(p, l.qty))}</b></div>}
                      </div>
                    )
                  })}
                  {form.lines.length < active.length && <button type="button" onClick={() => setForm(f => ({ ...f, lines: [...f.lines, newLine()] }))} style={ghost}>+ Add another item</button>}

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#eef7e4', borderRadius: 10, padding: '11px 14px', marginTop: 14 }}>
                    <div><div style={{ fontSize: 12, fontWeight: 700, color: '#374151' }}>Your commission</div>{formPay && <div style={{ fontSize: 11, color: '#6b7280' }}>Pays on {formPay.label}</div>}</div>
                    <div style={{ fontSize: 20, fontWeight: 800, color: '#4a7a1e' }}>{peso(formTotal)}</div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                    {form.id && <button type="button" onClick={() => setForm(emptyForm())} style={{ ...ghost, flex: 1 }}>Cancel</button>}
                    <button type="button" onClick={submit} disabled={saving} style={{ flex: 2, background: '#EF4576', color: 'white', border: 'none', borderRadius: 9, padding: 12, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: font, opacity: saving ? 0.6 : 1 }}>{saving ? 'Saving…' : form.id ? 'Save changes' : 'Submit sale'}</button>
                  </div>
                </div>
              </div>

              <div style={card}>
                <div style={cardHead}><p style={cardTitle}>My entries</p></div>
                {!entries.length && <div style={{ padding: 30, textAlign: 'center', color: '#6b7280', fontSize: 12 }}>No sales entered yet.</div>}
                {entries.map(e => (
                  <div key={e.id} style={{ padding: '14px 18px', borderTop: '1px solid #f3f4f6' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: '#111' }}>{fmtDate(e.sale_date)} · {peso(entryCommission(e))}</div>{statusPill(e)}
                    </div>
                    <div style={{ fontSize: 11, color: '#6b7280', marginTop: 3 }}>{e.payment_mode} · No. {e.transaction_no}</div>
                    {e.ceremony_sales_items.map(x => <div key={x.id} style={{ fontSize: 12, color: '#374151', marginTop: 3 }}>{x.qty} × {productById(x.product_id)?.name || 'Item'}</div>)}
                    {e.status === 'approved' && <div style={{ fontSize: 11, color: '#4a7a1e', marginTop: 5 }}>Pays on {labelOf(e.pay_cutoff_id)}</div>}
                    {e.status === 'rejected' && e.review_note && <div style={{ fontSize: 11, color: '#c0392b', marginTop: 5 }}>Reason: {e.review_note}</div>}
                    {e.status === 'pending' && <div style={{ display: 'flex', gap: 8, marginTop: 9 }}><button type="button" onClick={() => edit(e)} style={ghost}>Edit</button><button type="button" onClick={() => remove(e)} style={ghost}>Delete</button></div>}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {toast && (
        <div role="status" style={{ position: 'fixed', bottom: 78, left: 20, right: 20, maxWidth: 420, margin: '0 auto', background: '#1f2937', color: 'white', borderRadius: 12, padding: '12px 16px', fontSize: 12, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 9, boxShadow: '0 8px 28px rgba(0,0,0,.2)', zIndex: 1000 }}>
          <span>{toast.icon}</span><span>{toast.msg}</span>
        </div>
      )}
    </PortalShell>
  )
}

const font = "'DM Sans',sans-serif"
const card = { background: 'white', borderRadius: 16, border: '1px solid #e5e7eb', overflow: 'hidden', marginBottom: 20 }
const cardHead = { padding: '12px 18px', borderBottom: '1px solid #f3f4f6', background: '#f9fafb' }
const cardTitle = { fontSize: 13, fontWeight: 700, color: '#374151', margin: 0 }
const label = { display: 'block', fontSize: 12, fontWeight: 700, color: '#374151', marginBottom: 6 }
const input = { width: '100%', background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: 9, padding: '10px 12px', fontSize: 16, outline: 'none', fontFamily: font, color: '#111', boxSizing: 'border-box' }
const ghost = { background: 'white', border: '1px solid #e5e7eb', color: '#374151', borderRadius: 9, padding: '9px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: font }
