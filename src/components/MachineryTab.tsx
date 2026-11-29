import React, { useEffect, useState, useMemo } from 'react';
import type { Employee, Machinery, MachineryHours } from '../lib/types';
import {
  getMachinery,
  getMachineryHours,
  getEmployees,
  updateEmployee,
  addMachinery,
  updateMachinery,
  deactivateMachinery,
  deleteMachineryHard,
  clearAllMachinery,
  saveMachineryHours,
  refreshMachinery,
  getSettings,
} from '../lib/db';
import { downloadCsv } from '../lib/exportCsv';
import {
  exportWeeklyMachineryExcel,
  exportMonthlyMachineryExcel,
  exportDailyMachineryExcel,
  exportOwnersMachineryExcel,
  exportSingleOwnerMachineryExcel,
  getArabicDayName,
  getSaturdayOfWeek,
  getWeekDays,
  getDaysInRange,
  formatYMD,
  parseYMD,
  shiftDateDays,
} from '../lib/exportMachineryWeekly';
import {
  printMachineryWeeklyReport,
  printMachineryMonthlyGrid,
  printMachineryOwnerSheet,
} from '../lib/printMachineryWeekly';

const KINDS = ['لودر', 'عربية قلاب', 'عربية مية', 'حفار', 'أخرى'];

// 📊 التجميع: اللودرات تحت بعض، ثم العربيات، ثم الحفارات — وأي إضافة جديدة تقع في مجموعتها تلقائيًا
const GROUP_ORDER = ['لودر', 'عربية قلاب', 'عربية مية', 'حفار', 'أخرى'];
const GROUP_LABEL: Record<string, string> = {
  'لودر': '🚜 اللودرات',
  'عربية قلاب': '🚚 العربيات',
  'عربية مية': '🚰 عربيات المية',
  'حفار': '⛏️ الحفارات',
  'أخرى': '🔧 أخرى',
};
function groupOf(m: Machinery): string {
  return GROUP_ORDER.includes(m.kind) ? m.kind : 'أخرى';
}
function byGroup(ms: Machinery[]): { label: string; items: Machinery[] }[] {
  return GROUP_ORDER
    .map(k => ({ label: GROUP_LABEL[k], items: ms.filter(m => groupOf(m) === k) }))
    .filter(g => g.items.length > 0);
}

function mLabel(m: Machinery): string {
  return `${m.kind}${m.size ? ` ${m.size}` : ''} ${m.owner}`.trim();
}

/** هل المعدة عربية نقل / قلاب / مية تقبل خانة النقلات؟ */
function isTruck(m: Machinery): boolean {
  const k = (m.kind || '').trim();
  return (
    k === 'عربية قلاب' ||
    k === 'عربية مية' ||
    k.includes('عربية') ||
    k.includes('قلاب') ||
    k.includes('نقل') ||
    k.includes('تريلا') ||
    k.includes('مياه') ||
    k.includes('مية')
  );
}

function MName({ m }: { m: Machinery }) {
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-1.5 font-black text-slate-900">
        <span className="text-base">{m.kind === 'لودر' ? '🚜' : m.kind === 'حفار' ? '⛏️' : isTruck(m) ? '🚚' : '⚙️'}</span>
        <span>{[m.kind, m.size].filter(Boolean).join(' ')}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-500">
        <span>👤 {m.owner}</span>
        {m.driver && <span className="text-blue-700">🚛 {m.driver}</span>}
      </div>
    </div>
  );
}

interface Props {
  user: Employee;
}

export default function MachineryTab({ user }: Props) {
  const isOwnerUser = Boolean((user as any).isOwner || user.role === 'admin');
  const canManage = user.role === 'admin' || user.role === 'manager' || Boolean((user as any).canEditAttendance);
  const canAddMach = isOwnerUser || user.role === 'manager';
  const canEditLockedDays = isOwnerUser || user.role === 'manager' || Boolean((user as any).canEditPastMachinery);
  
  const today = formatYMD(new Date());
  const monthNow = today.slice(0, 7);

  const [machinery, setMachinery] = useState<Machinery[]>([]);
  const [employeesList, setEmployeesList] = useState<Employee[]>([]);
  const [selectedEmpId, setSelectedEmpId] = useState<number | null>(null);
  const [empToggling, setEmpToggling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dayDate, setDayDate] = useState(today);
  const [month, setMonth] = useState(monthNow);
  const [draft, setDraft] = useState<Record<number, string>>({});
  const [draftTrips, setDraftTrips] = useState<Record<number, string>>({});
  const [draftNotes, setDraftNotes] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState('');
  const [form, setForm] = useState<{ id: number | null; kind: string; custom: string; owner: string; size: string; driver: string; notes: string }>({ id: null, kind: 'لودر', custom: '', owner: '', size: '', driver: '', notes: '' });
  const [deptName, setDeptName] = useState('قسم المساحة');
  const [printOwner, setPrintOwner] = useState<string | null>(null);
  const [printGrid, setPrintGrid] = useState(false);
  const [showMonthExportModal, setShowMonthExportModal] = useState(false);

  // 📅 تقرير تشغيل وتتبع المعدات الشامل: يدعم التحديد المانيوال من .. إلى .. والأسابيع
  const [showWeeklyModal, setShowWeeklyModal] = useState(false);
  const [rangeStartDate, setRangeStartDate] = useState(() => getSaturdayOfWeek(today));
  const [rangeEndDate, setRangeEndDate] = useState(() => shiftDateDays(getSaturdayOfWeek(today), 6));
  const [weeklyKindFilter, setWeeklyKindFilter] = useState('all');
  const [weeklyOwnerFilter, setWeeklyOwnerFilter] = useState('all');
  const [weeklySearch, setWeeklySearch] = useState('');
  const [weeklyTab, setWeeklyTab] = useState<'matrix' | 'logs'>('matrix');

  // قائمة الأسابيع المنسقة (من السبت إلى الجمعة) للاختيار السريع
  const currentSaturday = useMemo(() => getSaturdayOfWeek(today), [today]);
  const recentWeeksList = useMemo(() => {
    const list: { sat: string; fri: string; label: string }[] = [];
    for (let i = 0; i < 24; i++) {
      const satStr = shiftDateDays(currentSaturday, -i * 7);
      const friStr = shiftDateDays(satStr, 6);
      const isCurrent = i === 0;
      list.push({
        sat: satStr,
        fri: friStr,
        label: `${satStr} (السبت) ⬅ إلى ➡ ${friStr} (الجمعة)${isCurrent ? ' 🌟 [الأسبوع الحالي]' : ''}`,
      });
    }
    return list;
  }, [currentSaturday]);

  function flash(text: string) {
    setMsg(text);
    window.setTimeout(() => setMsg(''), 4000);
  }

  function load() {
    setMachinery(getMachinery());
    setDeptName(getSettings().department_name || 'قسم المساحة');
    const emps = getEmployees().filter(e => e.active && !e.isOwner);
    setEmployeesList(emps);
    if (emps.length > 0) {
      setSelectedEmpId(prev => (prev && emps.some(e => e.id === prev) ? prev : emps[0].id));
    }
  }

  async function togglePastMachineryPermission(empId: number, currentVal: boolean) {
    if (!isOwnerUser) return;
    const target = employeesList.find(e => e.id === empId);
    if (!target) return;
    setEmpToggling(true);
    try {
      const newVal = !currentVal;
      await updateEmployee(empId, { canEditPastMachinery: newVal });
      setEmployeesList(prev => prev.map(e => e.id === empId ? { ...e, canEditPastMachinery: newVal } : e));
      flash(newVal ? `🔓 تم فتح تسجيل الأيام السابقة لـ (${target.name}) بنجاح` : `🔒 تم قفل تسجيل الأيام السابقة لـ (${target.name})`);
    } catch (err: any) {
      flash('❌ فشل تغيير الإذن: ' + (err?.message || 'خطأ غير معروف'));
    } finally {
      setEmpToggling(false);
    }
  }

  function draftFor(date: string): Record<number, string> {
    const d: Record<number, string> = {};
    const dt = String(date).slice(0, 10);
    for (const h of getMachineryHours()) {
      if (String(h.date).slice(0, 10) === dt && h.hours > 0) d[h.machineryId] = String(h.hours);
    }
    return d;
  }

  function draftTripsFor(date: string): Record<number, string> {
    const d: Record<number, string> = {};
    const dt = String(date).slice(0, 10);
    for (const h of getMachineryHours()) {
      if (String(h.date).slice(0, 10) === dt && (h.trips ?? 0) > 0) d[h.machineryId] = String(h.trips);
    }
    return d;
  }

  function notesFor(date: string): Record<number, string> {
    const d: Record<number, string> = {};
    const dt = String(date).slice(0, 10);
    for (const h of getMachineryHours()) {
      if (String(h.date).slice(0, 10) === dt && h.notes) d[h.machineryId] = h.notes || '';
    }
    return d;
  }

  function getLogInfo(mId: number, day: string) {
    const dt = String(day).slice(0, 10);
    const h = getMachineryHours().find(x => x.machineryId === mId && String(x.date).slice(0, 10) === dt);
    if (!h) return null;
    const hoursUser = h.hoursByName || (h.hoursBy ? getEmployees().find(e => e.id === h.hoursBy)?.name : null);
    const tripsUser = h.tripsByName || (h.tripsBy ? getEmployees().find(e => e.id === h.tripsBy)?.name : null);
    const notesUser = h.notesByName || (h.notesBy ? getEmployees().find(e => e.id === h.notesBy)?.name : null);
    const createdUser = h.createdBy ? getEmployees().find(e => e.id === h.createdBy)?.name : null;
    const hUser = hoursUser || (h.hours > 0 ? createdUser : null);
    const tUser = tripsUser || ((h.trips ?? 0) > 0 ? createdUser : null);
    const nUser = notesUser || (h.notes ? createdUser : null);
    if (!hUser && !tUser && !nUser) return null;
    const users = [hUser, tUser, nUser].filter(Boolean);
    const allSame = users.length > 0 && users.every(u => u === users[0]);
    return {
      hoursUser: hUser,
      tripsUser: tUser,
      notesUser: nUser,
      allSame: Boolean(allSame),
      mainUser: users[0] || null,
    };
  }

  useEffect(() => {
    load();
    setDraft(draftFor(dayDate));
    setDraftTrips(draftTripsFor(dayDate));
    setDraftNotes(notesFor(dayDate));
    refreshMachinery();
    const t1 = window.setTimeout(() => { load(); setDraft(draftFor(dayDate)); setDraftTrips(draftTripsFor(dayDate)); setDraftNotes(notesFor(dayDate)); }, 1500);
    const t2 = window.setTimeout(() => { load(); setDraft(draftFor(dayDate)); setDraftTrips(draftTripsFor(dayDate)); setDraftNotes(notesFor(dayDate)); }, 4000);
    const syncNow = () => { if (document.visibilityState === 'visible') { refreshMachinery(); window.setTimeout(() => { load(); }, 900); } };
    const live = window.setInterval(syncNow, 900000);
    const onVisible = () => { if (document.visibilityState === 'visible') syncNow(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => { window.clearTimeout(t1); window.clearTimeout(t2); window.clearInterval(live); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function manualRefresh() {
    flash('🔄 بجيب آخر بيانات من السيرفر...');
    const userHadEdits = JSON.stringify(draft) !== JSON.stringify(draftFor(dayDate)) ||
                         JSON.stringify(draftTrips) !== JSON.stringify(draftTripsFor(dayDate)) ||
                         JSON.stringify(draftNotes) !== JSON.stringify(notesFor(dayDate));
    refreshMachinery();
    window.setTimeout(() => {
      load();
      if (!userHadEdits) {
        setDraft(draftFor(dayDate));
        setDraftTrips(draftTripsFor(dayDate));
        setDraftNotes(notesFor(dayDate));
      }
      flash(userHadEdits ? '🔄 اتحطّت آخر بيانات — والساعات والنقلات اللي كتبتها للنهارده محفوظة زي ما هي' : '✅ اتحطّت آخر بيانات من السيرفر');
    }, 1200);
  }

  useEffect(() => {
    setDraft(draftFor(dayDate));
    setDraftTrips(draftTripsFor(dayDate));
    setDraftNotes(notesFor(dayDate));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayDate]);

  const active = machinery.filter(m => m.active);
  const dayLocked = dayDate < today && !canEditLockedDays;
  const dayFuture = dayDate > today;
  // 📊 نطاق التراكمي/الشيتات: غير المحذوفة (أو اللي ليها ساعات قديمة) — وَ (شغالة دلوقتي أو ليها شغل في المعروض)
  // المعدة الموقوفة اللي ملهاش ولا ساعة/نقلة/تقرير في الشهر المعروض مش بتظهر في الجدول ولا الإكسيل ولا الطباعة،
  // ولو اتشغلت تاني بترجع تلقائيًا بكل تاريخها · ولو وقفتت في نص الشهر عمودها يفضل ظاهر بساعاتها اللي اتعملت
  const histList = (() => {
    const allH = getMachineryHours();
    const busyInMonth = new Set(allH
      .filter(h => String(h.date).startsWith(month) && (h.hours > 0 || ((h as any).trips || 0) > 0 || String((h as any).notes || '').trim().length > 0))
      .map(h => h.machineryId));
    return machinery.filter(m => (!m.deleted || allH.some(h => h.machineryId === m.id)) && (m.active || busyInMonth.has(m.id)));
  })();
  const daySum = active.reduce((s, m) => s + (parseFloat(draft[m.id] || '') || 0), 0);
  const dayTripsSum = active.reduce((s, m) => s + (parseFloat(draftTrips[m.id] || '') || 0), 0);

  async function saveDay() {
    if (dayFuture) { flash('⏳ مينفعش تسجل ساعات أو نقلات ليوم لسه جاي'); return; }
    if (dayLocked) { flash(`🔒 يوم ${dayDate} مقفول — التعديل من الإدارة بس`); return; }
    try {
      const entries = active.map(m => ({
        machineryId: m.id,
        hours: parseFloat(draft[m.id] || '') || 0,
        trips: parseFloat(draftTrips[m.id] || '') || 0,
        notes: (draftNotes[m.id] || '').trim(),
      }));
      await saveMachineryHours(dayDate, entries);
      flash(`💾 اتحفظت ساعات ونقلات يوم ${dayDate} على السيرفر`);
      load();
    } catch (err: any) {
      flash('⛔ ما اتحفظتش على السيرفر: ' + (err?.message || 'حصل خطأ'));
    }
  }

  function startEdit(m: Machinery) {
    setForm({
      id: m.id,
      kind: KINDS.includes(m.kind) ? m.kind : 'أخرى',
      custom: KINDS.includes(m.kind) ? '' : m.kind,
      owner: m.owner,
      size: m.size || '',
      driver: m.driver || '',
      notes: m.notes || '',
    });
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
  }

  async function submitMachinery(e: React.FormEvent) {
    e.preventDefault();
    const kind = (form.kind === 'أخرى' ? form.custom : form.kind).trim();
    if (!kind) { flash('اكتب نوع المعدة'); return; }
    if (!form.owner.trim()) { flash('اكتب اسم المالك'); return; }
    setBusy(true);
    try {
      if (form.id) {
        await updateMachinery(form.id, {
          kind,
          owner: form.owner.trim(),
          size: form.size.trim(),
          driver: form.driver.trim(),
          notes: form.notes || null,
        });
        flash('✏️ اتعدلت المعدة واتحفظت على السيرفر');
      } else {
        await addMachinery({ kind, owner: form.owner.trim(), size: form.size.trim(), driver: form.driver.trim(), notes: form.notes || null, active: true });
        flash('🚜 اتضافت المعدة على السيرفر — هيظهر للكل');
      }
      setForm({ id: null, kind: 'لودر', custom: '', owner: '', size: '', driver: '', notes: '' });
      load();
    } catch (err: any) {
      flash('⛔ ماتحفظتش على السيرفر: ' + (err?.message || 'حصل خطأ'));
    } finally {
      setBusy(false);
    }
  }

  const monthDaysCount = (() => { const [y, mo] = month.split('-').map(Number); return y && mo ? new Date(y, mo, 0).getDate() : 30; })();
  const monthDays = Array.from({ length: monthDaysCount }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const hoursGrid = new Map<number, Map<string, number>>();
  const tripsGrid = new Map<number, Map<string, number>>();
  for (const h of getMachineryHours()) {
    const dStr = String(h.date).slice(0, 10);
    if (!dStr.startsWith(month)) continue;
    if (h.hours > 0) {
      if (!hoursGrid.has(h.machineryId)) hoursGrid.set(h.machineryId, new Map());
      const g = hoursGrid.get(h.machineryId)!;
      g.set(dStr, (g.get(dStr) || 0) + h.hours);
    }
    if ((h.trips ?? 0) > 0) {
      if (!tripsGrid.has(h.machineryId)) tripsGrid.set(h.machineryId, new Map());
      const tg = tripsGrid.get(h.machineryId)!;
      tg.set(dStr, (tg.get(dStr) || 0) + (h.trips || 0));
    }
  }
  const hoursOf = (mid: number, d: string) => hoursGrid.get(mid)?.get(d) || 0;
  const tripsOf = (mid: number, d: string) => tripsGrid.get(mid)?.get(d) || 0;
  const monthGridTotal = (mid: number) => { let t = 0; hoursGrid.get(mid)?.forEach(v => t += v); return t; };
  const monthGridTotalTrips = (mid: number) => { let t = 0; tripsGrid.get(mid)?.forEach(v => t += v); return t; };
  const dayGridTotal = (d: string) => { let t = 0; hoursGrid.forEach(gm => t += gm.get(d) || 0); return t; };
  const dayGridTotalTrips = (d: string) => { let t = 0; tripsGrid.forEach(gm => t += gm.get(d) || 0); return t; };
  const monthGridGrand = histList.reduce((s, m) => s + monthGridTotal(m.id), 0);
  const monthGridGrandTrips = histList.reduce((s, m) => s + monthGridTotalTrips(m.id), 0);

  const notesGrid = new Map<number, Map<string, string>>();
  for (const h of getMachineryHours()) {
    const dStr = String(h.date).slice(0, 10);
    if (!dStr.startsWith(month)) continue;
    if (!h.notes) continue;
    if (!notesGrid.has(h.machineryId)) notesGrid.set(h.machineryId, new Map());
    const g = notesGrid.get(h.machineryId)!;
    g.set(dStr, h.notes || '');
  }
  const notesOf = (mid: number, d: string) => notesGrid.get(mid)?.get(d) || '';

  // 🔍 دوال عامة لأي تاريخ (بما فيها تقرير الأسبوع العابر للشهور)
  const allHoursData = getMachineryHours();
  const getEntryAny = (mid: number, d: string) =>
    allHoursData.find(h => Number(h.machineryId) === Number(mid) && String(h.date || '').slice(0, 10) === String(d).slice(0, 10));
  const hoursAny = (mid: number, d: string) => getEntryAny(mid, d)?.hours || 0;
  const tripsAny = (mid: number, d: string) => getEntryAny(mid, d)?.trips || 0;
  const notesAny = (mid: number, d: string) => (getEntryAny(mid, d)?.notes || '').trim();

  function totalsFor(m: Machinery) {
    const all = getMachineryHours().filter(h => h.machineryId === m.id);
    const day = all.filter(h => String(h.date).slice(0, 10) === dayDate).reduce((s, h) => s + h.hours, 0);
    const dayTrips = all.filter(h => String(h.date).slice(0, 10) === dayDate).reduce((s, h) => s + (h.trips || 0), 0);
    const mon = all.filter(h => String(h.date).slice(0, 7) === month).reduce((s, h) => s + h.hours, 0);
    const monTrips = all.filter(h => String(h.date).slice(0, 7) === month).reduce((s, h) => s + (h.trips || 0), 0);
    const total = all.reduce((s, h) => s + h.hours, 0);
    const totalTrips = all.reduce((s, h) => s + (h.trips || 0), 0);
    return { day, dayTrips, mon, monTrips, total, totalTrips };
  }

  function workDays(m: Machinery): number {
    return getMachineryHours().filter(h => h.machineryId === m.id && String(h.date).slice(0, 7) === month && (h.hours > 0 || (h.trips ?? 0) > 0)).length;
  }

  const ownersList = [...new Set(histList.map(m => m.owner.trim()).filter(Boolean))]
    .map(owner => {
      const machines = histList.filter(m => m.owner.trim() === owner);
      const mon = machines.reduce((s2, m) => s2 + totalsFor(m).mon, 0);
      const monTrips = machines.reduce((s2, m) => s2 + totalsFor(m).monTrips, 0);
      const total = machines.reduce((s2, m) => s2 + totalsFor(m).total, 0);
      const totalTrips = machines.reduce((s2, m) => s2 + totalsFor(m).totalTrips, 0);
      return { owner, machines, mon, monTrips, total, totalTrips };
    })
    .sort((a, b) => b.mon - a.mon || b.monTrips - a.monTrips || a.owner.localeCompare(b.owner, 'ar'));

  function exportOwners() {
    exportOwnersMachineryExcel(month, ownersList, deptName);
    flash(`📥 تم تصدير كشف الملاك لشهر ${month} بصيغة Excel الملونة بنجاح!`);
  }

  function exportDay() {
    exportDailyMachineryExcel(dayDate, active, draft, draftTrips, draftNotes, deptName);
    flash(`📥 تم تصدير كشف يوم ${dayDate} بصيغة Excel الملونة بنجاح!`);
  }

  function exportMonth() {
    setShowMonthExportModal(true);
  }

  function exportMonthType(type: 'all' | 'hours' | 'trips' | 'combined') {
    exportMonthlyMachineryExcel(
      month,
      histList,
      getMachineryHours(),
      deptName,
      getEmployees(),
      type
    );
    const label = type === 'hours' ? 'ساعات فقط' : type === 'trips' ? 'نقلات فقط' : type === 'combined' ? 'ساعات ونقلات' : 'الشامل الكل';
    flash(`📥 تم تصدير شيت شهر ${month} (${label}) بصيغة Excel بنجاح!`);
    setShowMonthExportModal(false);
  }

  function exportSingleOwner(ownerName: string) {
    exportSingleOwnerMachineryExcel(
      month,
      ownerName,
      histList,
      getMachineryHours(),
      deptName,
      getEmployees()
    );
    flash(`📥 تم تصدير كشف معدات المالك (${ownerName}) لشهر ${month} بصيغة Excel بنجاح!`);
    setShowMonthExportModal(false);
  }

  // 📅 بيانات التقرير الشامل: يدعم التحديد المانيوال من .. إلى .. أو الأسابيع
  const weekDays = useMemo(() => {
    return getDaysInRange(rangeStartDate, rangeEndDate, 60);
  }, [rangeStartDate, rangeEndDate]);
  const weekStartDate = weekDays[0] || rangeStartDate;
  const weekEndDate = weekDays[weekDays.length - 1] || rangeEndDate;
  const startDayName = useMemo(() => getArabicDayName(weekStartDate), [weekStartDate]);
  const endDayName = useMemo(() => getArabicDayName(weekEndDate), [weekEndDate]);

  const setThisMonthPreset = () => {
    const d = parseYMD(today);
    const y = d.getFullYear();
    const m = d.getMonth();
    const s = formatYMD(new Date(y, m, 1, 12, 0, 0));
    const e = formatYMD(new Date(y, m + 1, 0, 12, 0, 0));
    setRangeStartDate(s);
    setRangeEndDate(e);
  };

  const shiftCurrentRange = (deltaDays: number) => {
    setRangeStartDate(prev => shiftDateDays(prev, deltaDays));
    setRangeEndDate(prev => shiftDateDays(prev, deltaDays));
  };

  const weeklyMachineryList = useMemo(() => {
    return histList.filter(m => {
      const matchKind = weeklyKindFilter === 'all' || m.kind === weeklyKindFilter;
      const matchOwner = weeklyOwnerFilter === 'all' || m.owner.trim() === weeklyOwnerFilter;
      const q = weeklySearch.trim().toLowerCase();
      const matchSearch =
        !q ||
        [m.kind, m.size, m.owner, m.driver].filter(Boolean).some(s => s!.toLowerCase().includes(q)) ||
        weekDays.some(d => (notesAny(m.id, d) || '').toLowerCase().includes(q));
      return matchKind && matchOwner && matchSearch;
    });
  }, [histList, weeklyKindFilter, weeklyOwnerFilter, weeklySearch, weekDays, allHoursData]);

  const weeklyStats = useMemo(() => {
    let totalHours = 0;
    let totalTrips = 0;
    let activeMachines = 0;
    let totalLogs = 0;

    weeklyMachineryList.forEach(m => {
      let machActive = false;
      weekDays.forEach(d => {
        const h = hoursAny(m.id, d);
        const t = tripsAny(m.id, d);
        const n = notesAny(m.id, d);
        totalHours += h;
        totalTrips += t;
        if (h > 0 || t > 0) machActive = true;
        if (h > 0 || t > 0 || n) totalLogs++;
      });
      if (machActive) activeMachines++;
    });

    return { totalHours, totalTrips, activeMachines, totalLogs };
  }, [weeklyMachineryList, weekDays, allHoursData]);

  function exportWeeklyExcelAction() {
    exportWeeklyMachineryExcel(
      weekDays,
      weeklyMachineryList,
      getMachineryHours(),
      `تقرير تشغيل وتتبع المعدات (${weekStartDate} إلى ${weekEndDate}) - ${deptName}`,
      getEmployees()
    );
    flash('📥 تم تصدير تقرير المعدات بصيغة Excel بنجاح!');
  }

  return (
    <div className="space-y-5">
      {msg && (
        <div className="fixed bottom-4 left-1/2 z-[500] -translate-x-1/2 rounded-2xl bg-slate-900 px-6 py-3 text-sm font-black text-white shadow-2xl">
          {msg}
        </div>
      )}

      {/* محتوى الشاشة الرئيسي (يختفي عند الطباعة إذا كان هناك أي مودال طباعة مفتوح) */}
      <div className={`space-y-5 ${showWeeklyModal || printGrid || printOwner ? 'print:hidden' : ''}`}>
        {/* ===== 🌟 شريط العمليات والتقرير الأسبوعي السريع ===== */}
        <div className="rounded-[2rem] border border-slate-200 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 p-5 text-white shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/10 text-2xl shadow-inner backdrop-blur-xs">
            🚜
          </div>
          <div>
            <h2 className="text-lg font-black text-white">تتبع وتشغيل المعدات الثقيلة</h2>
            <p className="text-xs font-bold text-slate-300 mt-0.5">تسجيل يومي · تقارير أسبوعية (من السبت إلى الجمعة) وشهرية شاملة · كشوفات تفصيلية وإكسيل</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isOwnerUser && (
            <>
              <button
                type="button"
                onClick={() => setShowWeeklyModal(true)}
                className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-4 py-2.5 text-xs md:text-sm font-black text-white shadow-lg shadow-emerald-950/40 transition-all hover:scale-105 hover:from-emerald-600 hover:to-teal-700 active:scale-95 cursor-pointer"
              >
                <span>📊</span>
                <span>التقرير الأسبوعي للأكسيل والطباعة (السبت - الجمعة)</span>
                <span className="rounded-md bg-white/20 px-1.5 py-0.5 text-[10px] font-black tracking-wide">جديد</span>
              </button>

              <button
                type="button"
                onClick={exportMonth}
                className="rounded-xl border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-black text-white hover:bg-white/20 transition-all"
              >
                📤 كشف الشهر Excel
              </button>
            </>
          )}

          <button
            type="button"
            onClick={manualRefresh}
            title="تحديث فوري من السيرفر"
            className="rounded-xl border border-white/20 bg-white/10 px-3 py-2 text-xs font-black text-white hover:bg-white/20 transition-all"
          >
            🔄 تحديث
          </button>
        </div>
      </div>

      {/* ===== 👑 تحكم المالك في فتح/قفل التعديل للمساحين ===== */}
      {isOwnerUser && (
        <section className="rounded-[2rem] border-2 border-indigo-200 bg-gradient-to-br from-indigo-50/90 via-white to-blue-50/80 p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-600 text-xl text-white shadow-md">
                👑
              </span>
              <div>
                <h4 className="text-base font-black text-indigo-950">تحكم المالك: فك / قفل تسجيل الأيام السابقة</h4>
                <p className="text-xs font-bold text-indigo-700">تحكم فوري في مين مسموح له يعدل الأيام اللي فاتت ومين مقفول عليه (النهارده بس)</p>
              </div>
            </div>
            {(() => {
              const unlockedCount = employeesList.filter(e => e.canEditPastMachinery).length;
              return (
                <span className={`rounded-xl px-3 py-1.5 text-xs font-black shadow-sm ${
                  unlockedCount > 0 ? 'bg-amber-100 text-amber-900 border border-amber-300' : 'bg-slate-100 text-slate-700 border border-slate-200'
                }`}>
                  {unlockedCount > 0 ? `⚠️ مفتوح حالياً لـ ${unlockedCount} موظف` : '🔒 الكل مقفول (الوضع الطبيعي: النهارده بس)'}
                </span>
              );
            })()}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center bg-white p-4 rounded-2xl border border-indigo-100 shadow-sm">
            <div className="md:col-span-6">
              <label className="block text-xs font-black text-slate-700 mb-1">اختر المساح أو المساعد:</label>
              <select
                value={selectedEmpId ?? ''}
                onChange={e => setSelectedEmpId(Number(e.target.value))}
                className="w-full rounded-xl border-2 border-indigo-200 bg-indigo-50/30 px-3 py-2 text-sm font-black text-slate-800 outline-none focus:border-indigo-600"
              >
                {employeesList.map(e => (
                  <option key={e.id} value={e.id}>
                    {e.canEditPastMachinery ? '🔓 ' : '🔒 '} {e.name} ({e.jobTitle || 'موظف'}) {e.canEditPastMachinery ? '— مفتوح' : '— مقفول'}
                  </option>
                ))}
              </select>
            </div>

            {(() => {
              const currentEmp = employeesList.find(e => e.id === selectedEmpId);
              if (!currentEmp) return null;
              const isUnlocked = Boolean(currentEmp.canEditPastMachinery);
              return (
                <div className="md:col-span-6 flex flex-wrap items-center justify-between gap-3 pt-2 md:pt-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-500">الحالة:</span>
                    <span className={`inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-xs font-black ${
                      isUnlocked ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-slate-100 text-slate-700 border border-slate-300'
                    }`}>
                      {isUnlocked ? '🔓 مسموح بتعديل الأيام السابقة' : '🔒 مقفول (النهارده بس)'}
                    </span>
                  </div>

                  <button
                    type="button"
                    disabled={empToggling}
                    onClick={() => togglePastMachineryPermission(currentEmp.id, isUnlocked)}
                    className={`rounded-xl px-4 py-2 text-xs font-black text-white shadow-md transition-all active:scale-95 disabled:opacity-50 ${
                      isUnlocked ? 'bg-amber-600 hover:bg-amber-700' : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                  >
                    {empToggling ? 'جاري التعديل...' : isUnlocked ? '🔒 إعادة القفل (النهارده بس)' : '🔓 فتح التعديل للأيام السابقة'}
                  </button>
                </div>
              );
            })()}
          </div>

          {(() => {
            const unlockedList = employeesList.filter(e => e.canEditPastMachinery);
            if (unlockedList.length === 0) return null;
            return (
              <div className="mt-3 flex flex-wrap items-center gap-2 pt-2 border-t border-indigo-100 text-xs font-bold text-slate-700">
                <span className="text-amber-800 font-black">المسموح لهم حالياً:</span>
                {unlockedList.map(e => (
                  <span key={e.id} className="inline-flex items-center gap-1.5 rounded-xl bg-amber-50 border border-amber-300 px-2.5 py-1 text-xs font-black text-amber-900 shadow-sm">
                    <span>🔓 {e.name}</span>
                    <button
                      type="button"
                      title="قفل التعديل فوراً"
                      onClick={() => togglePastMachineryPermission(e.id, true)}
                      className="text-red-600 hover:text-red-800 font-black px-1 text-sm leading-none"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            );
          })()}
        </section>
      )}

      {/* ===== ورقة اليوم ===== */}
      <section className="rounded-[2rem] border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xl font-black text-slate-900">🚜 ساعات المعدات — ورقة اليوم</h3>
            <p className="mt-1 text-xs font-bold text-slate-500">اكتب ساعات شغل كل معدة وسيب الفاضي لو مش شغالة — وحفظ مرة واحدة · المعدة المسجلة بتفضل موجودة: أي يوم شغل جديد اختار اليوم واكتب ساعاته — وساعات باقي الأيام محفوظة زي ما هي</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setDayDate(shiftDateDays(dayDate, -1))} title="اليوم اللي قبله"
              className="rounded-xl border-2 border-slate-300 bg-white px-3 py-2 text-sm font-black text-slate-700 hover:bg-slate-100">◀</button>
            <input type="date" value={dayDate} onChange={e => setDayDate(e.target.value)}
              className="rounded-xl border-2 border-slate-300 px-3 py-2 text-sm font-black outline-none focus:border-slate-900" />
            <button type="button" onClick={() => setDayDate(shiftDateDays(dayDate, 1))} title="اليوم اللي بعده"
              className="rounded-xl border-2 border-slate-300 bg-white px-3 py-2 text-sm font-black text-slate-700 hover:bg-slate-100">▶</button>
            {dayDate !== today && (
              <button type="button" onClick={() => setDayDate(today)} className="rounded-xl bg-slate-900 px-3 py-2 text-xs font-black text-white hover:bg-slate-700">النهارده</button>
            )}
            {isOwnerUser && (
              <button type="button" onClick={() => setShowWeeklyModal(true)} className="rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-black text-white shadow-sm hover:bg-emerald-700">📊 التقرير الأسبوعي</button>
            )}
            <button type="button" onClick={manualRefresh} title="تحديث فوري من السيرفر" className="rounded-xl border-2 border-slate-300 bg-white px-3 py-1.5 text-xs font-black text-slate-700 hover:bg-slate-50">🔄 تحديث</button>
            {isOwnerUser && (
              <button type="button" onClick={exportDay} className="rounded-xl border-2 border-emerald-500 bg-white px-3 py-1.5 text-xs font-black text-emerald-700 hover:bg-emerald-50">📤 Excel يوم</button>
            )}
          </div>
        </div>

        {dayLocked && (
          <div className="mb-3 rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 text-center">
            <span className="text-2xl">🔒</span>
            <div className="text-sm font-black text-amber-800">يوم {dayDate} اتقفل — تسجيل/تعديل ساعات الأيام اللي فاتت من المالك أو المدير بس</div>
          </div>
        )}
        {dayDate < today && !isOwnerUser && Boolean((user as any).canEditPastMachinery) && (
          <div className="mb-3 rounded-2xl border-2 border-blue-300 bg-blue-50 p-3 text-center">
            <span className="text-xl">🔓</span>
            <div className="text-xs font-black text-blue-900">مسموح لك بتسجيل وتعديل ساعات الأيام السابقة (إذن خاص من الإدارة)</div>
          </div>
        )}
        {dayFuture && (
          <div className="mb-3 rounded-2xl border-2 border-slate-300 bg-slate-50 p-4 text-center">
            <span className="text-2xl">⏳</span>
            <div className="text-sm font-black text-slate-600">مينفعش تسجل ساعات ليوم لسه جاي — استنى لما ييجي اليوم</div>
          </div>
        )}
        {active.length === 0 ? (
          <div className="rounded-2xl bg-slate-50 p-6 text-center font-bold text-slate-500">لسه مفيش معدات — ضيف أول معدة من قسم ⚙️ المعدات تحت 👇</div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-right text-sm">
                <thead>
                  <tr className="border-b-2 border-slate-200 text-xs font-black text-slate-500">
                    <th className="p-3">المعدة</th>
                    <th className="p-3 w-32">⏱️ الساعات</th>
                    <th className="p-3 w-32">🚛 النقلات</th>
                    <th className="p-3">📝 تقرير الشغل</th>
                  </tr>
                </thead>
                <tbody>
                  {byGroup(active).map(g => (
                    <React.Fragment key={g.label}>
                      <tr className="bg-slate-50/80">
                        <td colSpan={4} className="p-2 text-xs font-black text-slate-500">{g.label} ({g.items.length})</td>
                      </tr>
                      {g.items.map(m => (
                        <tr key={m.id} className="border-b border-slate-100 font-bold text-slate-800">
                          <td className="p-3">
                            <MName m={m} />
                            {isOwnerUser && (() => {
                              const log = getLogInfo(m.id, dayDate);
                              if (!log) return null;
                              return (
                                <div className="mt-1.5 inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/90 px-2 py-0.5 text-[11px] font-bold text-indigo-950 shadow-xs">
                                  {log.allSame ? (
                                    <span>✍️ المسجل: <b className="font-black text-indigo-900">{log.mainUser}</b></span>
                                  ) : (
                                    <>
                                      {log.hoursUser && <span>⏱️ الساعات: <b className="font-black text-indigo-900">{log.hoursUser}</b></span>}
                                      {log.hoursUser && (log.tripsUser || log.notesUser) && <span className="text-indigo-300">|</span>}
                                      {log.tripsUser && <span>🚛 النقلات: <b className="font-black text-indigo-900">{log.tripsUser}</b></span>}
                                      {log.tripsUser && log.notesUser && <span className="text-indigo-300">|</span>}
                                      {log.notesUser && <span>📝 التقرير: <b className="font-black text-indigo-900">{log.notesUser}</b></span>}
                                    </>
                                  )}
                                </div>
                              );
                            })()}
                          </td>
                          <td className="p-3">
                            <input type="number" step="0.5" min="0" value={draft[m.id] ?? ''} onChange={e => setDraft(d => ({ ...d, [m.id]: e.target.value }))}
                              readOnly={dayLocked || dayFuture} disabled={dayLocked || dayFuture}
                              placeholder="—" className="w-full rounded-xl border-2 border-slate-300 px-3 py-2 text-center text-sm font-black outline-none focus:border-slate-900 disabled:bg-slate-100 disabled:text-slate-400" />
                          </td>
                          <td className="p-3">
                            {isTruck(m) ? (
                              <input type="number" step="0.5" min="0" value={draftTrips[m.id] ?? ''} onChange={e => setDraftTrips(d => ({ ...d, [m.id]: e.target.value }))}
                                readOnly={dayLocked || dayFuture} disabled={dayLocked || dayFuture}
                                placeholder="—" className="w-full rounded-xl border-2 border-amber-300 bg-amber-50/30 px-3 py-2 text-center text-sm font-black outline-none focus:border-amber-600 disabled:bg-slate-100 disabled:text-slate-400" />
                            ) : (
                              <div className="text-center text-xs font-bold text-slate-300 select-none py-2">—</div>
                            )}
                          </td>
                          <td className="p-3">
                            <input type="text" value={draftNotes[m.id] ?? ''} onChange={e => setDraftNotes(d => ({ ...d, [m.id]: e.target.value }))}
                              readOnly={dayLocked || dayFuture} disabled={dayLocked || dayFuture}
                              placeholder="اتعمل إيه؟ (حفر، نقل ردم...)" className="w-full rounded-xl border-2 border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold outline-none focus:border-slate-900 disabled:bg-slate-100 disabled:text-slate-400" />
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-200 font-black text-slate-900">
                    <td className="p-3">الإجمالي ({active.length} معدة)</td>
                    <td className="p-3 text-center text-blue-700">{daySum}</td>
                    <td className="p-3 text-center text-amber-700">{dayTripsSum > 0 ? `${dayTripsSum}ن` : '—'}</td>
                    <td className="p-3 text-xs text-slate-500">{active.filter(m => parseFloat(draft[m.id] || '') > 0 || parseFloat(draftTrips[m.id] || '') > 0).length} شغالة النهارده</td>
                  </tr>
                </tfoot>
              </table>
            </div>

            <div className="space-y-3 md:hidden">
              {byGroup(active).map(g => (
                <div key={g.label}>
                  <div className="mb-2 text-xs font-black text-slate-500">{g.label} ({g.items.length})</div>
                  <div className="space-y-3">
                    {g.items.map(m => (
                      <div key={m.id} className="rounded-2xl border-2 border-slate-200 bg-white p-4">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex-1">
                            <MName m={m} />
                            {isOwnerUser && (() => {
                              const log = getLogInfo(m.id, dayDate);
                              if (!log) return null;
                              return (
                                <div className="mt-2 inline-flex flex-wrap items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-950 shadow-xs">
                                  {log.allSame ? (
                                    <span>✍️ المسجل: <b className="font-black text-indigo-900">{log.mainUser}</b></span>
                                  ) : (
                                    <>
                                      {log.hoursUser && <span>⏱️ الساعات: <b className="font-black text-indigo-900">{log.hoursUser}</b></span>}
                                      {log.tripsUser && <span>🚛 النقلات: <b className="font-black text-indigo-900">{log.tripsUser}</b></span>}
                                      {log.notesUser && <span>📝 التقرير: <b className="font-black text-indigo-900">{log.notesUser}</b></span>}
                                    </>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                        </div>

                        {isTruck(m) ? (
                          <div className="grid grid-cols-2 gap-2 mt-3">
                            <div className="text-center bg-blue-50/60 p-2 rounded-xl border border-blue-100">
                              <div className="mb-1 text-[11px] font-bold text-blue-900">⏱️ الساعات</div>
                              <input type="number" step="0.5" min="0" value={draft[m.id] ?? ''} onChange={e => setDraft(d => ({ ...d, [m.id]: e.target.value }))}
                                readOnly={dayLocked || dayFuture} disabled={dayLocked || dayFuture}
                                placeholder="—" className="w-full rounded-xl border-2 border-slate-300 px-2 py-2 text-center text-lg font-black outline-none focus:border-slate-900 disabled:bg-slate-100 disabled:text-slate-400" />
                            </div>

                            <div className="text-center bg-amber-50/60 p-2 rounded-xl border border-amber-100">
                              <div className="mb-1 text-[11px] font-bold text-amber-900">🚛 النقلات</div>
                              <input type="number" step="0.5" min="0" value={draftTrips[m.id] ?? ''} onChange={e => setDraftTrips(d => ({ ...d, [m.id]: e.target.value }))}
                                readOnly={dayLocked || dayFuture} disabled={dayLocked || dayFuture}
                                placeholder="—" className="w-full rounded-xl border-2 border-amber-300 px-2 py-2 text-center text-lg font-black outline-none focus:border-amber-600 disabled:bg-slate-100 disabled:text-slate-400" />
                            </div>
                          </div>
                        ) : (
                          <div className="mt-3">
                            <div className="text-center bg-blue-50/60 p-2 rounded-xl border border-blue-100">
                              <div className="mb-1 text-[11px] font-bold text-blue-900">⏱️ الساعات</div>
                              <input type="number" step="0.5" min="0" value={draft[m.id] ?? ''} onChange={e => setDraft(d => ({ ...d, [m.id]: e.target.value }))}
                                readOnly={dayLocked || dayFuture} disabled={dayLocked || dayFuture}
                                placeholder="—" className="w-full rounded-xl border-2 border-slate-300 px-3 py-2 text-center text-lg font-black outline-none focus:border-slate-900 disabled:bg-slate-100 disabled:text-slate-400" />
                            </div>
                          </div>
                        )}

                        <div className="mt-3">
                          <div className="mb-1 text-xs font-bold text-slate-500">📝 تقرير الشغل</div>
                          <textarea rows={3} value={draftNotes[m.id] ?? ''} onChange={e => setDraftNotes(d => ({ ...d, [m.id]: e.target.value }))}
                            readOnly={dayLocked || dayFuture} disabled={dayLocked || dayFuture}
                            placeholder="اتعمل إيه؟ (حفر، نقل ردم...)"
                            className="w-full resize-y rounded-xl border-2 border-slate-200 bg-slate-50 px-3 py-2.5 text-base font-bold outline-none focus:border-slate-900 disabled:bg-slate-100 disabled:text-slate-400" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <button type="button" onClick={saveDay} disabled={dayLocked || dayFuture}
              className="mt-4 w-full rounded-xl bg-slate-900 px-5 py-3 text-sm font-black text-white hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-slate-900 cursor-pointer">
              {dayLocked ? `🔒 يوم ${dayDate} مقفول — للإدارة بس` : dayFuture ? '⏳ استنى اليوم ييجي' : `💾 حفظ ساعات اليوم (${dayDate})`}
            </button>
          </>
        )}
      </section>

      {/* ===== 📊 التراكمي — شيت شهري شبكي (المعدات × أيام الشهر) ===== */}
      {histList.length > 0 && (
        <section className="rounded-[2rem] border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xl font-black text-slate-900">📊 التراكمي — شيت شهر {month}</h3>
              <p className="text-xs font-bold text-slate-400 mt-1">المساح يسجل ساعات اليوم من فورم التسجيل فوق ⬆️ — بتنزل هنا تلقائي. اضغط على أي يوم لتعديله</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input type="month" value={month} onChange={e => setMonth(e.target.value)}
                className="rounded-xl border-2 border-slate-300 px-3 py-2 text-sm font-black outline-none focus:border-slate-900" />
              {isOwnerUser && (
                <>
                  <button type="button" onClick={() => setShowWeeklyModal(true)} className="rounded-xl border-2 border-teal-500 bg-white px-3 py-1.5 text-xs font-black text-teal-700 hover:bg-teal-50">📊 التقرير الأسبوعي</button>
                  <button type="button" onClick={exportMonth} className="rounded-xl border-2 border-emerald-500 bg-white px-3 py-1.5 text-xs font-black text-emerald-700 hover:bg-emerald-50">📤 كشف الشهر Excel</button>
                  <button type="button" onClick={() => setPrintGrid(true)} className="rounded-xl border-2 border-blue-500 bg-white px-3 py-1.5 text-xs font-black text-blue-700 hover:bg-blue-50">🖨️ طباعة الشيت (رأسي)</button>
                </>
              )}
            </div>
          </div>
          <div className="overflow-x-auto rounded-2xl border border-slate-200">
            <table className="text-center text-xs" style={{ minWidth: `${160 + monthDaysCount * 52 + 90}px` }}>
              <thead>
                <tr className="bg-slate-900 text-white">
                  <th className="sticky right-0 z-10 bg-slate-900 p-2 text-right min-w-[150px]">المعدة</th>
                  {monthDays.map(d => {
                    const dayNum = Number(d.slice(-2));
                    const isToday = d === today;
                    const wd = ['أحد', 'اتنين', 'تلات', 'أربع', 'خميس', 'جمعة', 'سبت'][new Date(d + 'T00:00:00').getDay()];
                    return (
                      <th key={d} title={`${wd} ${d}`}
                        className={`p-1 min-w-[46px] ${isToday ? 'bg-blue-600' : (dayNum % 2 ? 'bg-slate-800/40' : '')}`}
                        style={isToday ? { boxShadow: 'inset 0 0 0 2px #3b82f6' } : undefined}>
                        <div className="font-black">{dayNum}</div>
                        <div className="text-[9px] font-bold opacity-70">{wd.slice(0, 4)}</div>
                      </th>
                    );
                  })}
                  <th className="p-2 bg-blue-700 font-black min-w-[70px]">📅 الشهر</th>
                </tr>
              </thead>
              <tbody>
                {byGroup(histList).map(g => (
                  <React.Fragment key={g.label}>
                    <tr className="bg-slate-100">
                      <td colSpan={monthDaysCount + 2} className="p-1.5 text-right text-[11px] font-black text-slate-500">{g.label} ({g.items.length})</td>
                    </tr>
                    {g.items.map(m => {
                      const grandH = monthGridTotal(m.id);
                      const grandT = monthGridTotalTrips(m.id);
                      return (
                        <tr key={m.id} className="border-b border-slate-100 hover:bg-blue-50/40">
                          <td className="sticky right-0 z-10 bg-white p-2 text-right font-black text-slate-800 shadow-[inset_-8px_0_8px_-6px_rgba(0,0,0,0.08)]"><MName m={m} /></td>
                          {monthDays.map(d => {
                            const v = hoursOf(m.id, d);
                            const tv = tripsOf(m.id, d);
                            const hasVal = v > 0 || tv > 0;
                            const isToday = d === today;
                            const log = isOwnerUser ? getLogInfo(m.id, d) : null;
                            const tooltip = `${v > 0 ? `${v} ساعة` : ''}${v > 0 && tv > 0 ? ' و ' : ''}${tv > 0 ? `${tv} نقلة` : ''}${log ? ` (${log.mainUser})` : ''} — اضغط للتسجيل/التعديل`;
                            return (
                              <td key={d}
                                onClick={() => { setDayDate(d); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                                title={hasVal ? tooltip : 'اضغط للتسجيل لهذا اليوم'}
                                className={`p-1 cursor-pointer font-bold transition-colors ${hasVal ? 'text-emerald-800 bg-emerald-50/70 hover:bg-emerald-100' : 'text-slate-300 hover:bg-slate-100'} ${isToday ? 'ring-2 ring-inset ring-blue-400' : ''}`}>
                                {hasVal ? (
                                  <div className="text-[11px] leading-tight font-black">
                                    {v > 0 && <span>{v}</span>}
                                    {v > 0 && tv > 0 && <span className="opacity-40"> / </span>}
                                    {tv > 0 && <span className="text-amber-800 font-black">{tv}ن</span>}
                                  </div>
                                ) : '·'}
                              </td>
                            );
                          })}
                          <td className={`p-1 font-black ${grandH || grandT ? 'text-blue-700 bg-blue-50' : 'text-slate-300'}`}>
                            {grandH > 0 && <div>{grandH}</div>}
                            {grandT > 0 && <div className="text-[10px] text-amber-700 font-black">{grandT}ن</div>}
                            {!grandH && !grandT && '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </React.Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-900 text-white font-black">
                  <td className="sticky right-0 z-10 bg-slate-900 p-2 text-right">الإجمالي</td>
                  {monthDays.map(d => {
                    const ht = dayGridTotal(d);
                    const tt = dayGridTotalTrips(d);
                    return (
                      <td key={d} className={`p-1 ${ht || tt ? 'text-emerald-300' : 'opacity-40'}`}>
                        {ht > 0 && <div>{ht}</div>}
                        {tt > 0 && <div className="text-[9px] text-amber-300">{tt}ن</div>}
                        {!ht && !tt && '·'}
                      </td>
                    );
                  })}
                  <td className="p-1 bg-blue-700">
                    <div>{monthGridGrand}</div>
                    {monthGridGrandTrips > 0 && <div className="text-[10px] text-amber-200">{monthGridGrandTrips}ن</div>}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="mt-3 flex flex-wrap gap-4 text-[11px] font-bold text-slate-500">
            <span>🟩 خلية خضرا = فيها ساعات أو نقلات (ن)</span>
            <span>🔵 إطار أزرق = النهارده</span>
            <span>👆 اضغط أي خلية لتروح ليومها وتعدلها</span>
          </div>
        </section>
      )}

      {/* ===== 👤 كشف الملاك ===== */}
      {histList.length > 0 && (
        <section className="rounded-[2rem] border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xl font-black text-slate-900">👤 كشف الملاك — شهر {month}</h3>
            {isOwnerUser && (
              <div className="flex gap-2">
                <button type="button" onClick={exportOwners} className="rounded-xl border-2 border-emerald-500 bg-white px-3 py-1.5 text-xs font-black text-emerald-700 hover:bg-emerald-50">📤 Excel</button>
              </div>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead>
                <tr className="border-b-2 border-slate-200 text-xs font-black text-slate-500">
                  <th className="p-3">المالك</th>
                  <th className="p-3">معداته</th>
                  <th className="p-3">ساعات الشهر</th>
                  <th className="p-3">نقلات الشهر</th>
                  <th className="p-3">إجمالي الساعات</th>
                  <th className="p-3">إجمالي النقلات</th>
                  <th className="p-3"></th>
                </tr>
              </thead>
              <tbody>
                {ownersList.map(o => (
                  <tr key={o.owner} className="border-b border-slate-100 font-bold text-slate-800">
                    <td className="p-3 font-black">👤 {o.owner}</td>
                    <td className="p-3 text-xs text-slate-500">{o.machines.length} معدة — {o.machines.map(mLabel).join('، ')}</td>
                    <td className="p-3 font-black text-blue-700">{o.mon ? `${o.mon} س` : '—'}</td>
                    <td className="p-3 font-black text-amber-700">{o.monTrips ? `${o.monTrips} نقلة` : '—'}</td>
                    <td className="p-3 font-bold">{o.total ? `${o.total} س` : '—'}</td>
                    <td className="p-3 font-bold text-amber-800">{o.totalTrips ? `${o.totalTrips} نقلة` : '—'}</td>
                    <td className="p-3">
                      {isOwnerUser && (
                        <div className="flex items-center gap-1.5 justify-end">
                          <button
                            type="button"
                            onClick={() => exportSingleOwner(o.owner)}
                            className="rounded-lg border border-emerald-500/30 bg-emerald-50 px-2.5 py-1 text-xs font-black text-emerald-700 hover:bg-emerald-600 hover:text-white transition cursor-pointer"
                            title={`تحميل شيت إكسيل ملون لمعدات المالك (${o.owner})`}
                          >
                            📥 Excel المالك
                          </button>
                          <button
                            type="button"
                            onClick={() => setPrintOwner(o.owner)}
                            className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-black text-slate-700 hover:bg-slate-200 transition cursor-pointer"
                          >
                            🖨️ كشف للتوقيع
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-200 font-black text-slate-900">
                  <td className="p-3">الإجمالي</td>
                  <td className="p-3"></td>
                  <td className="p-3 text-blue-700">{ownersList.reduce((s2, o) => s2 + o.mon, 0) || '—'} س</td>
                  <td className="p-3 text-amber-700">{ownersList.reduce((s2, o) => s2 + o.monTrips, 0) || '—'} نقلة</td>
                  <td className="p-3">{ownersList.reduce((s2, o) => s2 + o.total, 0) || '—'} س</td>
                  <td className="p-3 text-amber-800">{ownersList.reduce((s2, o) => s2 + o.totalTrips, 0) || '—'} نقلة</td>
                  <td className="p-3"></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}

      {/* ===== إدارة المعدات ===== */}
      {canManage && (
        <section className="rounded-[2rem] border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xl font-black text-slate-900">⚙️ المعدات ({machinery.filter(m => m.active).length})</h3>
            {machinery.length > 0 && isOwnerUser && (
              <button type="button" onClick={async () => { if (!window.confirm('🧹 هتمسح كل المعدات وكل الساعات المسجلة وتبدأ من الصفر — متأكد؟ (مفيش رجوع)')) return; try { await clearAllMachinery(); flash('🧹 اتفضرت كل المعدات من السيرفر — ابدأ من الأول'); load(); setDraft({}); setDraftNotes({}); } catch (err: any) { flash('⛔ ماتفضرتش: ' + (err?.message || 'حصل خطأ')); } }}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-black text-white hover:bg-red-700">🧹 تفريغ كل المعدات</button>
            )}
          </div>
          <p className="mb-4 text-xs font-bold text-slate-500">النوع + المقاس + المالك + السواق — الاسم بيتكون تلقائي زي: لودر 66 زياد</p>
          {canAddMach && (
          <form onSubmit={submitMachinery} className="mb-4 grid gap-3 md:grid-cols-6">
            <label className="text-sm font-black text-slate-700">
              النوع
              <select value={form.kind} onChange={e => setForm(f => ({ ...f, kind: e.target.value }))}
                className="mt-1 w-full rounded-xl border-2 border-blue-400 px-3 py-3 text-sm font-bold outline-none focus:border-blue-600">
                {KINDS.map(k => <option key={k} value={k}>{k}</option>)}
              </select>
            </label>
            {form.kind === 'أخرى' && (
              <label className="text-sm font-black text-slate-700">
                ✍️ اسم المعدة
                <input value={form.custom} onChange={e => setForm(f => ({ ...f, custom: e.target.value }))} placeholder="عربية مية، جرار، كارنية..."
                  list="vsys-custom-kinds"
                  className="mt-1 w-full rounded-xl border-2 border-blue-400 px-3 py-3 text-sm font-bold outline-none focus:border-blue-600" />
                <datalist id="vsys-custom-kinds">
                  {[...new Set(machinery.map(m => m.kind.trim()).filter(k => k && !KINDS.includes(k)))].map(k => <option key={k} value={k} />)}
                </datalist>
              </label>
            )}
            <label className="text-sm font-black text-slate-700">
              المالك
              <input value={form.owner} onChange={e => setForm(f => ({ ...f, owner: e.target.value }))} placeholder="زياد، سلومة..." list="vsys-owners"
                className="mt-1 w-full rounded-xl border-2 border-blue-400 px-3 py-3 text-sm font-bold outline-none focus:border-blue-600" />
              <datalist id="vsys-owners">
                {[...new Set(machinery.filter(m => m.owner.trim()).map(m => m.owner.trim()))].map(o => <option key={o} value={o} />)}
              </datalist>
            </label>
            <label className="text-sm font-black text-slate-700">
              المقاس/الوصف
              <input value={form.size} onChange={e => setForm(f => ({ ...f, size: e.target.value }))} placeholder="10 متر، 66، 100..."
                className="mt-1 w-full rounded-xl border-2 border-blue-400 px-3 py-3 text-sm font-bold outline-none focus:border-blue-600" />
            </label>
            <label className="text-sm font-black text-slate-700">
              🚛 السواق
              <input value={form.driver} onChange={e => setForm(f => ({ ...f, driver: e.target.value }))} placeholder="اسم السواق (اختياري)" list="vsys-drivers"
                className="mt-1 w-full rounded-xl border-2 border-blue-400 px-3 py-3 text-sm font-bold outline-none focus:border-blue-600" />
              <datalist id="vsys-drivers">
                {[...new Set(machinery.filter(m => m.driver.trim()).map(m => m.driver.trim()))].map(d => <option key={d} value={d} />)}
              </datalist>
            </label>
            <label className="text-sm font-black text-slate-700">
              ملاحظات
              <input value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} placeholder="اختياري"
                className="mt-1 w-full rounded-xl border-2 border-blue-400 px-3 py-3 text-sm font-bold outline-none focus:border-blue-600" />
            </label>
            <button type="submit" disabled={busy} className="mt-6 rounded-xl bg-slate-900 px-4 py-3 text-sm font-black text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer">
              {busy ? '⏳ جاري الحفظ على السيرفر...' : form.id ? '✏️ حفظ التعديل' : '➕ إضافة معدة'}
            </button>
          </form>
          )}

          {machinery.length === 0 ? (
            <div className="rounded-2xl bg-slate-50 p-4 text-center text-sm font-bold text-slate-500">مفيش معدات — ضيف أول معدة من الفورم فوق 👇</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-sm">
                <thead>
                  <tr className="border-b-2 border-slate-200 text-xs font-black text-slate-500">
                    <th className="p-2">المعدة</th>
                    <th className="p-2">النوع</th>
                    <th className="p-2">المقاس</th>
                    <th className="p-2">المالك</th>
                    <th className="p-2">السواق</th>
                    <th className="p-2">ملاحظات</th>
                    <th className="p-2">الحالة</th>
                    {isOwnerUser && <th className="p-2">تحكم</th>}
                  </tr>
                </thead>
                <tbody>
                  {machinery.map(m => (
                    <tr key={m.id} className={`border-b border-slate-100 font-bold ${m.active ? 'text-slate-800' : 'text-slate-400 bg-slate-50'}`}>
                      <td className="p-2"><MName m={m} /></td>
                      <td className="p-2">{m.kind}</td>
                      <td className="p-2">{m.size || '—'}</td>
                      <td className="p-2">{m.owner}</td>
                      <td className="p-2">{m.driver || '—'}</td>
                      <td className="p-2 text-xs text-slate-500">{m.notes || '—'}</td>
                      <td className="p-2">
                        <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-black ${m.active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>
                          {m.active ? 'شغالة' : 'موقوفة'}
                        </span>
                      </td>
                      {isOwnerUser && (
                        <td className="p-2">
                          <div className="flex gap-1">
                            <button type="button" onClick={() => startEdit(m)} className="rounded-lg bg-blue-100 px-2 py-1 text-xs font-black text-blue-800 hover:bg-blue-200">تعديل</button>
                            <button type="button" onClick={async () => { await deactivateMachinery(m.id, !m.active); flash(m.active ? '⏸️ اتوقفت المعدة' : '▶️ اشتغلت المعدة'); load(); }}
                              className="rounded-lg bg-amber-100 px-2 py-1 text-xs font-black text-amber-800 hover:bg-amber-200">
                              {m.active ? 'إيقاف' : 'تشغيل'}
                            </button>
                            <button type="button" onClick={async () => { if (!window.confirm(`مسح ${mLabel(m)} نهائي؟ (ساعات الشغل القديمة هتفضل محفوظة في التراكمي)`)) return; await deleteMachineryHard(m.id); flash('🗑️ اتمسحت المعدة من السيرفر'); load(); }}
                              className="rounded-lg bg-red-100 px-2 py-1 text-xs font-black text-red-800 hover:bg-red-200">مسح</button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      </div>

      {/* ===== 📅 المودال التفاعلي للتقرير الأسبوعي الشامل (من السبت إلى الجمعة) ===== */}
      {showWeeklyModal && isOwnerUser && (
        <div className="fixed inset-0 z-[450] overflow-y-auto bg-slate-950/80 p-2 md:p-6 backdrop-blur-xs print:static print:p-0 print:m-0 print:bg-white print:overflow-visible" onClick={() => setShowWeeklyModal(false)}>
          <div className="print-sheet mx-auto max-w-7xl rounded-3xl bg-white text-slate-900 shadow-2xl overflow-hidden border border-slate-200 print:border-none print:shadow-none print:rounded-none print:p-0 print:m-0 print:max-w-none print:w-full" onClick={e => e.stopPropagation()} dir="rtl">
            
            {/* ترويسة خاصة بالطباعة الرسمية الورقية و PDF */}
            <div className="hidden print:block border-b-2 border-slate-900 pb-2 mb-3 text-center">
              <div className="text-xs font-black text-slate-700">{deptName}</div>
              <h2 className="text-base font-black text-slate-900 mt-0.5">🚜 تقرير تشغيل وتتبع المعدات</h2>
              <div className="mt-1 flex justify-between text-[10px] font-black text-slate-700 border-t border-slate-300 pt-1">
                <span>الفترة: من <b>{startDayName} ({weekStartDate})</b> إلى <b>{endDayName} ({weekEndDate})</b> [{weekDays.length} يوم]</span>
                <span>إجمالي الساعات: <b className="text-blue-900">{weeklyStats.totalHours} س</b> | إجمالي النقلات: <b className="text-amber-900">{weeklyStats.totalTrips} ن</b></span>
                <span>تاريخ التقرير: {today}</span>
              </div>
            </div>

            {/* رأس المودال على الشاشة */}
            <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 p-5 text-white flex flex-wrap items-center justify-between gap-3 print:hidden">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-500 text-2xl shadow-lg">
                  📊
                </div>
                <div>
                  <h3 className="text-lg md:text-xl font-black text-white">تقرير تشغيل وتتبع المعدات الشامل</h3>
                  <p className="text-xs font-bold text-slate-300 mt-0.5">
                    الفترة: من <b>{startDayName} {weekStartDate}</b> إلى <b>{endDayName} {weekEndDate}</b> ({weekDays.length} {weekDays.length === 1 ? 'يوم' : weekDays.length === 2 ? 'يومان' : 'أيام'})
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={exportWeeklyExcelAction}
                  className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 px-4 py-2 text-xs md:text-sm font-black text-white shadow-md hover:from-emerald-600 hover:to-teal-700 active:scale-95 cursor-pointer"
                >
                  <span>📥</span>
                  <span>تحميل شيت إكسيل الفترة (.xls)</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="rounded-xl bg-blue-600 px-4 py-2 text-xs md:text-sm font-black text-white hover:bg-blue-700 cursor-pointer shadow-md active:scale-95"
                >
                  🖨️ طباعة / PDF
                </button>
                <button
                  type="button"
                  onClick={() => setShowWeeklyModal(false)}
                  className="rounded-xl bg-white/20 px-3.5 py-2 text-xs md:text-sm font-black text-white hover:bg-white/30 cursor-pointer"
                >
                  ✕ إغلاق
                </button>
              </div>
            </div>

            {/* شريط التحكم بالفترة والتواريخ مانيوال والفلاتر (مخفي عند الطباعة) */}
            <div className="p-4 md:p-5 border-b border-slate-200 bg-slate-50 print:hidden space-y-3.5">
              
              {/* 1. بوكس تحديد التواريخ مانيوال + اختصارات سريعة */}
              <div className="rounded-2xl bg-white border border-slate-200 p-3.5 shadow-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                  <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600 text-white text-xs font-black shadow-xs">📅</span>
                    <span className="text-xs md:text-sm font-black text-slate-900">تحديد الفترة بالتواريخ (مانيوال أو سريع):</span>
                    <span className="text-[11px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md px-2 py-0.5">
                      من {startDayName} ({weekStartDate}) إلى {endDayName} ({weekEndDate}) • {weekDays.length} {weekDays.length === 1 ? 'يوم' : weekDays.length === 2 ? 'يومان' : 'أيام'}
                    </span>
                  </div>

                  {/* أزرار سريعة للأسابيع والشهر */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const sat = getSaturdayOfWeek(today);
                        setRangeStartDate(sat);
                        setRangeEndDate(shiftDateDays(sat, 6));
                      }}
                      className="rounded-lg bg-indigo-50 border border-indigo-200 px-2.5 py-1 text-[11px] font-black text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                    >
                      🌟 هذا الأسبوع (السبت-الجمعة)
                    </button>
                    <button
                      type="button"
                      onClick={() => shiftCurrentRange(-7)}
                      className="rounded-lg bg-slate-100 border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-200 cursor-pointer"
                    >
                      ◀ 7 أيام للخلف
                    </button>
                    <button
                      type="button"
                      onClick={() => shiftCurrentRange(7)}
                      className="rounded-lg bg-slate-100 border border-slate-200 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-200 cursor-pointer"
                    >
                      7 أيام للأمام ▶
                    </button>
                    <button
                      type="button"
                      onClick={setThisMonthPreset}
                      className="rounded-lg bg-slate-100 border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-200 cursor-pointer"
                    >
                      📅 هذا الشهر
                    </button>
                  </div>
                </div>

                {/* إدخال التواريخ مانيوال (من تاريخ .. إلى تاريخ) + دروب داون الأسابيع */}
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-12 gap-2.5 items-center">
                  {/* من تاريخ مانيوال */}
                  <div className="md:col-span-3 flex items-center gap-2 bg-slate-50 border border-slate-300 rounded-xl px-3 py-1.5 focus-within:border-indigo-600 focus-within:bg-white transition-colors">
                    <label className="text-xs font-black text-slate-700 whitespace-nowrap">من تاريخ:</label>
                    <input
                      type="date"
                      value={rangeStartDate}
                      onChange={e => {
                        const val = e.target.value;
                        if (!val) return;
                        setRangeStartDate(val);
                        if (val > rangeEndDate) setRangeEndDate(val);
                      }}
                      className="bg-transparent text-xs font-black text-slate-900 outline-none w-full cursor-pointer font-mono"
                    />
                  </div>

                  {/* إلى تاريخ مانيوال */}
                  <div className="md:col-span-3 flex items-center gap-2 bg-slate-50 border border-slate-300 rounded-xl px-3 py-1.5 focus-within:border-indigo-600 focus-within:bg-white transition-colors">
                    <label className="text-xs font-black text-slate-700 whitespace-nowrap">إلى تاريخ:</label>
                    <input
                      type="date"
                      value={rangeEndDate}
                      min={rangeStartDate}
                      onChange={e => {
                        const val = e.target.value;
                        if (!val) return;
                        setRangeEndDate(val);
                        if (val < rangeStartDate) setRangeStartDate(val);
                      }}
                      className="bg-transparent text-xs font-black text-slate-900 outline-none w-full cursor-pointer font-mono"
                    />
                  </div>

                  {/* دروب داون الأسابيع الجاهزة */}
                  <div className="md:col-span-6 flex items-center gap-2">
                    <select
                      value={recentWeeksList.some(w => w.sat === rangeStartDate && w.fri === rangeEndDate) ? rangeStartDate : 'custom'}
                      onChange={e => {
                        if (e.target.value === 'custom') return;
                        setRangeStartDate(e.target.value);
                        setRangeEndDate(shiftDateDays(e.target.value, 6));
                      }}
                      className="rounded-xl border border-indigo-200 bg-indigo-50/50 px-3 py-2 text-xs font-bold text-indigo-950 outline-none focus:border-indigo-600 w-full cursor-pointer"
                    >
                      <option value="custom">📅 فترة مخصصة مانيوال: ({rangeStartDate} إلى {rangeEndDate}) [{weekDays.length} يوم]</option>
                      {recentWeeksList.map(w => (
                        <option key={w.sat} value={w.sat}>
                          {w.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* 2. فلتر النوع والمالك والبحث السريع */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                <div className="md:col-span-12 flex flex-wrap items-center gap-2 justify-start md:justify-end">
                  <select
                    value={weeklyKindFilter}
                    onChange={e => setWeeklyKindFilter(e.target.value)}
                    className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-black text-slate-800 outline-none focus:border-indigo-600"
                  >
                    <option value="all">🚜 كل أنواع المعدات</option>
                    {KINDS.map(k => (
                      <option key={k} value={k}>{k}</option>
                    ))}
                  </select>

                  <select
                    value={weeklyOwnerFilter}
                    onChange={e => setWeeklyOwnerFilter(e.target.value)}
                    className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-black text-slate-800 outline-none focus:border-indigo-600"
                  >
                    <option value="all">👤 كل الملاك</option>
                    {ownersList.map(o => (
                      <option key={o.owner} value={o.owner}>{o.owner}</option>
                    ))}
                  </select>

                  <input
                    type="text"
                    value={weeklySearch}
                    onChange={e => setWeeklySearch(e.target.value)}
                    placeholder="🔍 بحث سريع بالمعدة، السواق، الملاحظات..."
                    className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold outline-none focus:border-indigo-600 w-44 md:w-64"
                  />
                </div>
              </div>

              {/* أزرار التبديل بين شيت المصفوفة وسجل تقارير الشغل */}
              <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setWeeklyTab('matrix')}
                    className={`rounded-xl px-4 py-1.5 text-xs font-black transition-all cursor-pointer ${
                      weeklyTab === 'matrix'
                        ? 'bg-slate-900 text-white shadow-md'
                        : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    📊 شيت مصفوفة الفترة ({weekDays.length} يوم)
                  </button>

                  <button
                    type="button"
                    onClick={() => setWeeklyTab('logs')}
                    className={`rounded-xl px-4 py-1.5 text-xs font-black transition-all cursor-pointer ${
                      weeklyTab === 'logs'
                        ? 'bg-slate-900 text-white shadow-md'
                        : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    📝 سجل تقارير الشغل التفصيلية ({weeklyStats.totalLogs})
                  </button>
                </div>

                <div className="text-xs font-bold text-slate-500 hidden sm:block">
                  الفترة: <b>{startDayName} {weekStartDate}</b> ⬅ إلى ➡ <b>{endDayName} {weekEndDate}</b> 📊
                </div>
              </div>
            </div>

            {/* كروت الإحصائيات السريعة للأسبوع (مخفية في الطباعة لتوفير مساحة الصفحة الأولى) */}
            <div className="p-4 md:p-6 space-y-5">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 print:hidden">
                <div className="rounded-2xl border border-blue-200 bg-blue-50/80 p-3.5 text-center shadow-xs">
                  <div className="text-xs font-bold text-blue-700">⏱️ إجمالي ساعات الفترة</div>
                  <div className="mt-1 text-2xl font-black text-blue-950">{weeklyStats.totalHours} <span className="text-xs font-bold">ساعة</span></div>
                </div>

                <div className="rounded-2xl border border-amber-200 bg-amber-50/80 p-3.5 text-center shadow-xs">
                  <div className="text-xs font-bold text-amber-700">🚛 إجمالي نقلات الفترة</div>
                  <div className="mt-1 text-2xl font-black text-amber-950">{weeklyStats.totalTrips} <span className="text-xs font-bold">نقلة</span></div>
                </div>

                <div className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-3.5 text-center shadow-xs">
                  <div className="text-xs font-bold text-emerald-700">🚜 المعدات العاملة بالفترة</div>
                  <div className="mt-1 text-2xl font-black text-emerald-950">{weeklyStats.activeMachines} <span className="text-xs font-bold">من {weeklyMachineryList.length}</span></div>
                </div>

                <div className="rounded-2xl border border-purple-200 bg-purple-50/80 p-3.5 text-center shadow-xs">
                  <div className="text-xs font-bold text-purple-700">📝 تقارير الشغل المسجلة</div>
                  <div className="mt-1 text-2xl font-black text-purple-950">{weeklyStats.totalLogs} <span className="text-xs font-bold">تقرير</span></div>
                </div>
              </div>

              {/* 1️⃣ عرض شيت مصفوفة الأسبوع: السبت، الأحد، الاثنين، الثلاثاء، الأربعاء، الخميس، الجمعة */}
              {weeklyTab === 'matrix' && (
                <div className="overflow-x-auto rounded-2xl border border-slate-300 shadow-sm print:overflow-visible print:border-none print:shadow-none">
                  <table className="w-full border-collapse text-right text-xs print:text-[8px] print:leading-tight">
                    <thead>
                      <tr className="bg-slate-900 text-white">
                        <th rowSpan={2} className="border border-slate-700 p-2 text-center w-10">م</th>
                        <th rowSpan={2} className="border border-slate-700 p-2 min-w-[130px]">المعدة والمقاس</th>
                        <th rowSpan={2} className="border border-slate-700 p-2 min-w-[100px]">المالك</th>
                        <th rowSpan={2} className="border border-slate-700 p-2 min-w-[90px]">السائق</th>
                        {weekDays.map(d => {
                          const dayName = getArabicDayName(d);
                          return (
                            <th key={d} colSpan={3} className="border border-slate-700 p-1.5 text-center bg-blue-900 min-w-[180px]">
                              <div className="font-black text-white text-xs">{dayName}</div>
                              <div className="text-[10px] font-bold text-blue-200">{d}</div>
                            </th>
                          );
                        })}
                        <th colSpan={2} className="border border-slate-700 p-2 text-center bg-emerald-900 min-w-[130px]">
                          إجمالي الأسبوع
                        </th>
                      </tr>
                      <tr className="bg-slate-800 text-white text-[10px]">
                        {weekDays.flatMap(d => [
                          <th key={`${d}-h`} className="border border-slate-700 p-1 text-center bg-blue-800 text-blue-100 w-12 font-black">ساعة</th>,
                          <th key={`${d}-t`} className="border border-slate-700 p-1 text-center bg-sky-800 text-sky-100 w-12 font-black">نقلة</th>,
                          <th key={`${d}-n`} className="border border-slate-700 p-1 text-right bg-teal-800 text-teal-100 min-w-[100px] font-black">تقرير الشغل</th>,
                        ])}
                        <th className="border border-slate-700 p-1 text-center bg-emerald-800 text-emerald-100 w-16 font-black">ساعات</th>
                        <th className="border border-slate-700 p-1 text-center bg-emerald-800 text-emerald-100 w-16 font-black">نقلات</th>
                      </tr>
                    </thead>
                    <tbody>
                      {weeklyMachineryList.length === 0 ? (
                        <tr>
                          <td colSpan={4 + weekDays.length * 3 + 2} className="p-8 text-center text-sm font-bold text-slate-400">
                            لا توجد معدات مطابقة للفلتر المختار في هذه الفترة
                          </td>
                        </tr>
                      ) : (
                        weeklyMachineryList.map((m, idx) => {
                          let machTotalH = 0;
                          let machTotalT = 0;
                          return (
                            <tr key={m.id} className={`border-b border-slate-200 ${idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/80'} hover:bg-blue-50/40`}>
                              <td className="border border-slate-200 p-2 text-center font-bold text-slate-500">{idx + 1}</td>
                              <td className="border border-slate-200 p-2 font-black text-slate-900">
                                {[m.kind, m.size].filter(Boolean).join(' ')}
                              </td>
                              <td className="border border-slate-200 p-2 text-slate-700 font-bold">{m.owner || '—'}</td>
                              <td className="border border-slate-200 p-2 text-slate-600">{m.driver || '—'}</td>

                              {weekDays.map(d => {
                                const h = hoursAny(m.id, d);
                                const t = tripsAny(m.id, d);
                                const n = notesAny(m.id, d);
                                machTotalH += h;
                                machTotalT += t;

                                return (
                                  <React.Fragment key={d}>
                                    <td className={`border border-slate-200 p-1.5 text-center font-black ${h > 0 ? 'text-blue-900 bg-blue-50/70 font-black text-sm' : 'text-slate-300'}`}>
                                      {h > 0 ? h : '—'}
                                    </td>
                                    <td className={`border border-slate-200 p-1.5 text-center font-black ${t > 0 ? 'text-amber-800 bg-amber-50/70 font-black text-sm' : 'text-slate-300'}`}>
                                      {t > 0 ? `${t}ن` : '—'}
                                    </td>
                                    <td className="border border-slate-200 p-1.5 text-right text-[11px] min-w-[130px]">
                                      {n ? (
                                        <span className="inline-block rounded-lg bg-teal-50 border border-teal-200 px-2 py-0.5 text-teal-950 font-bold leading-snug">
                                          {n}
                                        </span>
                                      ) : (
                                        <span className="text-slate-300 select-none text-center block">—</span>
                                      )}
                                    </td>
                                  </React.Fragment>
                                );
                              })}

                              <td className="border border-slate-200 p-2 text-center font-black text-sm bg-emerald-50 text-emerald-950">
                                {machTotalH > 0 ? `${machTotalH} س` : '—'}
                              </td>
                              <td className="border border-slate-200 p-2 text-center font-black text-sm bg-emerald-50 text-emerald-950">
                                {machTotalT > 0 ? `${machTotalT} ن` : '—'}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-900 text-white font-black text-xs">
                        <td colSpan={4} className="border border-slate-700 p-2 text-center">
                          📊 الإجماليات اليومية والعامة
                        </td>
                        {weekDays.map(d => {
                          let dayH = 0;
                          let dayT = 0;
                          weeklyMachineryList.forEach(m => {
                            dayH += hoursAny(m.id, d);
                            dayT += tripsAny(m.id, d);
                          });
                          return (
                            <React.Fragment key={d}>
                              <td className="border border-slate-700 p-2 text-center text-blue-300 bg-slate-950 font-black">
                                {dayH > 0 ? dayH : 0}
                              </td>
                              <td className="border border-slate-700 p-2 text-center text-amber-300 bg-slate-950 font-black">
                                {dayT > 0 ? dayT : 0}
                              </td>
                              <td className="border border-slate-700 p-2 text-center text-slate-500 bg-slate-950 text-[10px]">
                                —
                              </td>
                            </React.Fragment>
                          );
                        })}
                        <td className="border border-slate-700 p-2 text-center text-emerald-300 bg-emerald-950 text-sm font-black">
                          {weeklyStats.totalHours} س
                        </td>
                        <td className="border border-slate-700 p-2 text-center text-emerald-300 bg-emerald-950 text-sm font-black">
                          {weeklyStats.totalTrips} ن
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}

              {/* 2️⃣ عرض سجل تقارير الشغل التفصيلية */}
              {weeklyTab === 'logs' && (
                <div className="overflow-x-auto rounded-2xl border border-slate-300 shadow-sm">
                  <table className="w-full border-collapse text-right text-xs">
                    <thead>
                      <tr className="bg-slate-900 text-white font-black">
                        <th className="border border-slate-700 p-2.5 text-center w-12">م</th>
                        <th className="border border-slate-700 p-2.5 text-center min-w-[90px]">التاريخ</th>
                        <th className="border border-slate-700 p-2.5 text-center min-w-[70px]">اليوم</th>
                        <th className="border border-slate-700 p-2.5 min-w-[130px]">المعدة</th>
                        <th className="border border-slate-700 p-2.5 min-w-[100px]">المالك</th>
                        <th className="border border-slate-700 p-2.5 min-w-[90px]">السائق</th>
                        <th className="border border-slate-700 p-2.5 text-center w-16">الساعات</th>
                        <th className="border border-slate-700 p-2.5 text-center w-16">النقلات</th>
                        <th className="border border-slate-700 p-2.5 min-w-[250px]">📝 تقرير الشغل والموقع المنفذ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(() => {
                        const logsList: {
                          date: string;
                          dayName: string;
                          machine: Machinery;
                          entry: MachineryHours;
                        }[] = [];

                        weekDays.forEach(d => {
                          const dayName = getArabicDayName(d);
                          weeklyMachineryList.forEach(m => {
                            const entry = getEntryAny(m.id, d);
                            if (entry && (Number(entry.hours) > 0 || Number(entry.trips ?? 0) > 0 || entry.notes)) {
                              logsList.push({
                                date: d,
                                dayName,
                                machine: m,
                                entry,
                              });
                            }
                          });
                        });

                        if (logsList.length === 0) {
                          return (
                            <tr>
                              <td colSpan={9} className="p-8 text-center text-sm font-bold text-slate-400">
                                لا توجد تقارير شغل أو حركات مسجلة في هذا الأسبوع
                              </td>
                            </tr>
                          );
                        }

                        return logsList.map((item, idx) => (
                          <tr key={`${item.machine.id}_${item.date}`} className={`border-b border-slate-200 ${idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/70'} hover:bg-indigo-50/40`}>
                            <td className="border border-slate-200 p-2.5 text-center font-bold text-slate-500">{idx + 1}</td>
                            <td className="border border-slate-200 p-2.5 text-center font-bold text-slate-700">{item.date}</td>
                            <td className="border border-slate-200 p-2.5 text-center font-bold text-indigo-900">{item.dayName}</td>
                            <td className="border border-slate-200 p-2.5 font-black text-slate-900">
                              {[item.machine.kind, item.machine.size].filter(Boolean).join(' ')}
                            </td>
                            <td className="border border-slate-200 p-2.5 text-slate-700">{item.machine.owner || '—'}</td>
                            <td className="border border-slate-200 p-2.5 text-slate-600">{item.machine.driver || '—'}</td>
                            <td className="border border-slate-200 p-2.5 text-center font-black text-blue-700 text-sm">
                              {item.entry.hours > 0 ? `${item.entry.hours} س` : '—'}
                            </td>
                            <td className="border border-slate-200 p-2.5 text-center font-black text-amber-700 text-sm">
                              {(item.entry.trips ?? 0) > 0 ? `${item.entry.trips} ن` : '—'}
                            </td>
                            <td className="border border-slate-200 p-2.5 text-slate-900 font-bold leading-relaxed">
                              {item.entry.notes ? (
                                <span className="inline-block rounded-xl bg-teal-50 border border-teal-200 px-3 py-1.5 text-teal-950 font-black">
                                  {item.entry.notes}
                                </span>
                              ) : (
                                <span className="text-slate-400 font-normal">لا توجد ملاحظات مكتوبة</span>
                              )}
                            </td>
                          </tr>
                        ));
                      })()}
                    </tbody>
                  </table>
                </div>
              )}

              {/* أزرار أسفل المودال على الشاشة */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200 print:hidden">
                <div className="text-xs font-bold text-slate-500">
                  📅 الفترة: <b>{startDayName} {weekStartDate}</b> إلى <b>{endDayName} {weekEndDate}</b> ({weekDays.length} يوم) • إجمالي الساعات: <b className="text-blue-900">{weeklyStats.totalHours}</b> • إجمالي النقلات: <b className="text-amber-900">{weeklyStats.totalTrips}</b>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="flex items-center gap-1.5 rounded-xl bg-blue-600 px-5 py-2.5 text-xs md:text-sm font-black text-white hover:bg-blue-700 active:scale-95 cursor-pointer shadow-md"
                  >
                    <span>🖨️</span>
                    <span>طباعة / حفظ PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={exportWeeklyExcelAction}
                    className="flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs md:text-sm font-black text-white shadow-md hover:bg-emerald-700 active:scale-95 cursor-pointer"
                  >
                    <span>📥</span>
                    <span>تحميل كشف Excel الفترة</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowWeeklyModal(false)}
                    className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs md:text-sm font-black text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    إغلاق
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== 🖨️ طباعة الشيت الشهري الرأسي ===== */}
      {printGrid && isOwnerUser && (
        <div className="fixed inset-0 z-[400] overflow-y-auto bg-slate-950/70 p-4 print:static print:p-0 print:m-0 print:bg-white print:overflow-visible" onClick={() => setPrintGrid(false)}>
          <div className="mx-auto max-w-4xl print:max-w-none print:m-0" onClick={e => e.stopPropagation()}>
            <div className="mb-3 flex gap-2 print:hidden">
              <button
                type="button"
                onClick={() => window.print()}
                className="rounded-xl bg-blue-600 px-5 py-3 text-sm font-black text-white hover:bg-blue-700 cursor-pointer shadow-md"
              >
                🖨️ طباعة / حفظ PDF
              </button>
              <button type="button" onClick={() => setPrintGrid(false)} className="rounded-xl bg-white px-5 py-3 text-sm font-black text-slate-700 hover:bg-slate-100 cursor-pointer">إغلاق</button>
            </div>
            <div className="print-sheet rounded-2xl bg-white p-6 text-slate-900 shadow-2xl print:shadow-none print:border-none print:rounded-none print:p-0" dir="rtl">
              <div className="border-b-4 border-double border-slate-900 pb-3 text-center">
                <div className="text-lg font-black">{deptName}</div>
                <div className="mt-1 text-2xl font-black">📊 شيت ساعات ونقلات المعدات — شهر {month}</div>
              </div>
              <table className="mt-4 w-full border-collapse text-[11px] print:text-[8px]">
                <thead>
                  <tr className="bg-slate-100">
                    <th className="border border-slate-400 p-1.5 w-24">📅 اليوم</th>
                    {histList.map(m => (
                      <th key={m.id} className="border border-slate-400 p-1.5">
                        <div>{[m.kind, m.size].filter(Boolean).join(' ')}</div>
                        <div className="text-[9px] font-normal text-slate-500">{m.owner}{m.driver ? ` — ${m.driver}` : ''}</div>
                      </th>
                    ))}
                    <th className="border border-slate-400 bg-slate-800 p-1.5 text-white w-20">اليومي</th>
                  </tr>
                </thead>
                <tbody>
                  {monthDays.map((d, i) => {
                    const wd = ['أحد', 'اتنين', 'تلات', 'أربع', 'خميس', 'جمعة', 'سبت'][new Date(d + 'T00:00:00').getDay()];
                    const dayT = dayGridTotal(d);
                    const dayTT = dayGridTotalTrips(d);
                    return (
                      <tr key={d} className={i % 2 ? 'bg-slate-50' : ''}>
                        <td className="border border-slate-300 p-1.5 font-black whitespace-nowrap">{d.slice(8)} — {wd}</td>
                        {histList.map(m => {
                          const v = hoursOf(m.id, d);
                          const tv = tripsOf(m.id, d);
                          return (
                            <td key={m.id} className={`border border-slate-300 p-1.5 text-center font-black ${v || tv ? 'text-slate-900' : 'text-slate-300'}`}>
                              {v > 0 && <span>{v}</span>}
                              {v > 0 && tv > 0 && <span> / </span>}
                              {tv > 0 && <span className="text-amber-800">{tv}ن</span>}
                              {!v && !tv && '—'}
                            </td>
                          );
                        })}
                        <td className={`border border-slate-300 p-1.5 text-center font-black ${dayT || dayTT ? 'bg-blue-50 text-blue-800' : 'text-slate-300'}`}>
                          {dayT > 0 && <span>{dayT}</span>}
                          {dayT > 0 && dayTT > 0 && <span> / </span>}
                          {dayTT > 0 && <span className="text-amber-800">{dayTT}ن</span>}
                          {!dayT && !dayTT && '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-900 text-white">
                    <td className="border border-slate-400 p-2 font-black">إجمالي الشهر</td>
                    {histList.map(m => {
                      const t = monthGridTotal(m.id);
                      const tt = monthGridTotalTrips(m.id);
                      return (
                        <td key={m.id} className={`border border-slate-400 p-2 text-center font-black ${t || tt ? 'text-emerald-300' : 'opacity-40'}`}>
                          {t > 0 && <div>{t}</div>}
                          {tt > 0 && <div className="text-[9px] text-amber-200">{tt}ن</div>}
                          {!t && !tt && '—'}
                        </td>
                      );
                    })}
                    <td className="border border-slate-400 bg-blue-700 p-2 text-center font-black">
                      <div>{monthGridGrand}</div>
                      {monthGridGrandTrips > 0 && <div className="text-[10px] text-amber-200">{monthGridGrandTrips}ن</div>}
                    </td>
                  </tr>
                </tfoot>
              </table>
              <div className="mt-4 flex justify-between text-[11px] font-bold text-slate-500">
                <span>إجمالي الشهر: <b className="text-slate-900">{monthGridGrand}</b> ساعة {monthGridGrandTrips > 0 && <>· <b className="text-amber-800">{monthGridGrandTrips}</b> نقلة</>}</span>
                <span>تاريخ الطباعة: {today}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== 🖨️ كشف مالك للتوقيع ===== */}
      {printOwner && isOwnerUser && (
        <div className="fixed inset-0 z-[400] overflow-y-auto bg-slate-950/70 p-4 print:static print:p-0 print:m-0 print:bg-white print:overflow-visible" onClick={() => setPrintOwner(null)}>
          <div className="mx-auto max-w-2xl print:max-w-none print:m-0" onClick={e => e.stopPropagation()}>
            <div className="mb-3 flex gap-2 print:hidden">
              <button
                type="button"
                onClick={() => window.print()}
                className="rounded-xl bg-blue-600 px-5 py-3 text-sm font-black text-white hover:bg-blue-700 cursor-pointer shadow-md"
              >
                🖨️ طباعة / حفظ PDF
              </button>
              <button type="button" onClick={() => setPrintOwner(null)} className="rounded-xl bg-white px-5 py-3 text-sm font-black text-slate-700 hover:bg-slate-100 cursor-pointer">إغلاق</button>
            </div>
            {(() => {
              const o = ownersList.find(x => x.owner === printOwner);
              if (!o) return null;
              return (
                <div className="print-sheet rounded-2xl bg-white p-8 text-slate-900 shadow-2xl print:shadow-none print:border-none print:rounded-none print:p-0" dir="rtl">
                  <div className="border-b-4 border-double border-slate-900 pb-3 text-center">
                    <div className="text-lg font-black">{deptName}</div>
                    <div className="mt-1 text-2xl font-black">كشف ساعات ونقلات معدات — شهر {month}</div>
                  </div>
                  <div className="mt-4 space-y-2 text-base font-bold">
                    <div>👤 المالك: <b className="text-lg">{o.owner}</b></div>
                    <div>🚜 عدد المعدات: <b>{o.machines.length}</b></div>
                    <div className="flex flex-wrap justify-between border-b border-dashed border-slate-300 pb-2 text-sm">
                      <span>ساعات الشهر: <b>{o.mon || 0} س</b></span>
                      <span>نقلات الشهر: <b>{o.monTrips || 0} نقلة</b></span>
                      <span>إجمالي الساعات: <b>{o.total || 0} س</b></span>
                      <span>إجمالي النقلات: <b>{o.totalTrips || 0} نقلة</b></span>
                    </div>
                  </div>
                  <table className="mt-4 w-full border-collapse text-sm">
                    <thead>
                      <tr className="bg-slate-100">
                        <th className="border border-slate-400 p-2">م</th>
                        <th className="border border-slate-400 p-2">المعدة</th>
                        <th className="border border-slate-400 p-2">السواق</th>
                        <th className="border border-slate-400 p-2">أيام الشغل</th>
                        <th className="border border-slate-400 p-2">ساعات الشهر</th>
                        <th className="border border-slate-400 p-2">نقلات الشهر</th>
                      </tr>
                    </thead>
                    <tbody>
                      {o.machines.map((m, i) => (
                        <tr key={m.id}>
                          <td className="border border-slate-400 p-2 text-center">{i + 1}</td>
                          <td className="border border-slate-400 p-2 font-black">{m.kind}{m.size ? ` ${m.size}` : ''}</td>
                          <td className="border border-slate-400 p-2">{m.driver || '—'}</td>
                          <td className="border border-slate-400 p-2 text-center">{workDays(m)}</td>
                          <td className="border border-slate-400 p-2 text-center font-black">{totalsFor(m).mon || '—'}</td>
                          <td className="border border-slate-400 p-2 text-center font-black text-amber-800">{totalsFor(m).monTrips || '—'}</td>
                        </tr>
                      ))}
                      <tr className="bg-slate-50">
                        <td className="border border-slate-400 p-2 text-center font-black" colSpan={4}>الإجمالي</td>
                        <td className="border border-slate-400 p-2 text-center font-black">{o.mon || '—'}</td>
                        <td className="border border-slate-400 p-2 text-center font-black text-amber-800">{o.monTrips || '—'}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div className="mt-10 grid grid-cols-3 gap-4 text-center text-sm font-black">
                    <div className="border-t border-slate-800 pt-2">مدير المعدات</div>
                    <div className="border-t border-slate-800 pt-2">السواق</div>
                    <div className="border-t border-slate-800 pt-2">المالك</div>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* ===== 📥 مودال خيارات تصدير شيت الشهر Excel ===== */}
      {showMonthExportModal && isOwnerUser && (
        <div className="fixed inset-0 z-[450] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xs" onClick={() => setShowMonthExportModal(false)}>
          <div className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl border border-slate-200 text-slate-900 animate-in fade-in zoom-in-95 duration-150" onClick={e => e.stopPropagation()} dir="rtl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 text-2xl font-black">
                  📥
                </div>
                <div>
                  <h3 className="text-lg font-black text-slate-900">تصدير شيت شهر {month} Excel</h3>
                  <p className="text-xs font-bold text-slate-500 mt-0.5">اختر نمط الشيت الذي ترغب في تحميله بصيغة Excel ملونة ومجهزة بالمعادلات:</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowMonthExportModal(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-800 transition-colors"
              >
                ✕
              </button>
            </div>

            <div className="mt-5 space-y-3">
              {/* خيار 1: الشامل الكل */}
              <button
                type="button"
                onClick={() => exportMonthType('all')}
                className="w-full text-right p-4 rounded-2xl border-2 border-emerald-500/40 bg-gradient-to-r from-emerald-50/80 via-white to-teal-50/60 hover:border-emerald-600 hover:shadow-md transition-all group cursor-pointer"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="text-2xl">📑</span>
                    <div>
                      <div className="font-black text-sm text-emerald-950 group-hover:text-emerald-700">شيت الشهر الشامل (كافة الشيتات معاً)</div>
                      <div className="text-xs font-medium text-slate-500 mt-0.5">ملف واحد مجمع يحتوي على: ساعات ونقلات، ساعات فقط، نقلات فقط، كشف الملاك، وسجل الحركات</div>
                    </div>
                  </div>
                  <span className="rounded-xl bg-emerald-600 text-white px-2.5 py-1 text-xs font-black shadow-xs">موصى به ⭐</span>
                </div>
              </button>

              {/* خيار 2: ساعات فقط */}
              <button
                type="button"
                onClick={() => exportMonthType('hours')}
                className="w-full text-right p-4 rounded-2xl border border-blue-200 bg-blue-50/40 hover:bg-blue-50 hover:border-blue-500 transition-all group cursor-pointer"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="text-2xl">⏱️</span>
                    <div>
                      <div className="font-black text-sm text-blue-950 group-hover:text-blue-700">شيت ساعات فقط (Hours Only)</div>
                      <div className="text-xs font-medium text-slate-500 mt-0.5">مصفوفة مخصصة لعمود الساعات وتقارير الشغل وإجمالي ساعات اليوم والشهر (لودرات وحفارات)</div>
                    </div>
                  </div>
                  <span className="text-blue-600 text-sm font-black">تحميل ⬅</span>
                </div>
              </button>

              {/* خيار 3: نقلات فقط */}
              <button
                type="button"
                onClick={() => exportMonthType('trips')}
                className="w-full text-right p-4 rounded-2xl border border-amber-200 bg-amber-50/40 hover:bg-amber-50 hover:border-amber-500 transition-all group cursor-pointer"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="text-2xl">🚚</span>
                    <div>
                      <div className="font-black text-sm text-amber-950 group-hover:text-amber-700">شيت نقلات فقط (Trips Only)</div>
                      <div className="text-xs font-medium text-slate-500 mt-0.5">مصفوفة مخصصة لعمود النقلات وتقارير الشغل وإجمالي نقلات اليوم والشهر (قلابات وسيارات نقل)</div>
                    </div>
                  </div>
                  <span className="text-amber-600 text-sm font-black">تحميل ⬅</span>
                </div>
              </button>

              {/* خيار 4: ساعات ونقلات معاً */}
              <button
                type="button"
                onClick={() => exportMonthType('combined')}
                className="w-full text-right p-4 rounded-2xl border border-slate-200 bg-slate-50/60 hover:bg-slate-100 hover:border-slate-400 transition-all group cursor-pointer"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <span className="text-2xl">📊</span>
                    <div>
                      <div className="font-black text-sm text-slate-900 group-hover:text-slate-700">شيت ساعات ونقلات معاً (Combined)</div>
                      <div className="text-xs font-medium text-slate-500 mt-0.5">مصفوفة ثنائية تجمع عمود الساعات وعمود النقلات لكل معدة في شيت واحد</div>
                    </div>
                  </div>
                  <span className="text-slate-700 text-sm font-black">تحميل ⬅</span>
                </div>
              </button>

              {/* خيار 5: شيت لكل مالك على حدة */}
              <div className="pt-2 border-t border-slate-200">
                <div className="text-xs font-black text-slate-700 mb-2 flex items-center gap-1.5">
                  <span>👤</span>
                  <span>تحميل كشف مخصص لمالك محدد (معداته وساعاته ونقلاته فقط):</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto p-1">
                  {ownersList.map(o => (
                    <button
                      key={o.owner}
                      type="button"
                      onClick={() => exportSingleOwner(o.owner)}
                      className="flex items-center justify-between p-2.5 rounded-xl border border-indigo-200 bg-indigo-50/50 hover:bg-indigo-100 hover:border-indigo-400 text-right transition cursor-pointer"
                    >
                      <div>
                        <div className="font-black text-xs text-indigo-950">👤 {o.owner}</div>
                        <div className="text-[10px] text-indigo-700 font-bold mt-0.5">
                          {o.machines.length} معدة • {o.mon || 0} س • {o.monTrips || 0} ن
                        </div>
                      </div>
                      <span className="rounded-lg bg-indigo-600 text-white px-2 py-0.5 text-[10px] font-black">تحميل 📥</span>
                    </button>
                  ))}
                  {ownersList.length === 0 && (
                    <div className="col-span-2 text-center text-xs text-slate-400 p-3">لا يوجد ملاك مسجلين في هذا الشهر</div>
                  )}
                </div>
              </div>
            </div>

            <div className="mt-6 flex justify-end">
              <button
                type="button"
                onClick={() => setShowMonthExportModal(false)}
                className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-black text-slate-600 hover:bg-slate-200"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
