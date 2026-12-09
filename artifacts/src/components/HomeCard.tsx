import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useAttendance, getSGTKey, getAcademicAttendanceKey, getWardAttendanceKey, type SelectionType } from '@/contexts/AttendanceContext';
import { useCustomData } from '@/contexts/CustomDataContext';
import { cn, getCurrentDateStr, getSubjectColor, pctColor, getAttendanceStatus, getPresetWardSessionId, formatPercentage } from '@/lib/utils';
import { motion, AnimatePresence } from 'framer-motion';
import { CheckCircle2, Undo2 } from 'lucide-react';
import { triggerConfirmationFeedback } from '@/lib/feedback';
import { formatAttendanceActivity, recordDashboardActivity } from '@/lib/activity';

interface HomeCardProps {
  subject: string; time: string; isWard?: boolean; title?: string; subtitle?: string;
  tag?: string; tagColor?: string; sessionId?: string; dateStr?: string;
  mode?: 'today' | 'past' | 'future'; pastSelection?: string; isSGT?: boolean; sgtId?: string; readOnly?: boolean;
}

const cls = (n: number) => (n === 1 ? 'Class' : 'Classes');
const DAY_ABBRS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const toStr = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d: Date, n: number) => { const r = new Date(d); r.setDate(r.getDate() + n); return r; };
export const shortenSubject = (name: string) => ({
  'Surgery': 'Surg.', 'Obstetrics & Gynaecology': 'Obs & Gyn.', 'Pediatrics': 'Peds.',
  'Orthopedics': 'Ortho.', 'Ophthalmology': 'Ophtha.', 'Otolaryngology': 'ENT',
  'Dermatology': 'Derm.', 'Psychiatry': 'Psych.', 'Physical Medicine': 'PMR',
  'Radiology': 'Radio.', 'Radiotherapy': 'RadioT.', 'Nuclear Medicine': 'Nuc Med.',
  'Neurosurgery': 'NeuroS.', 'Pediatric Surgery': 'Peds Surg.', 'Burn & Plastic Surgery': 'Plastic S.',
  'Internal Medicine': 'Medicine', 'Phase Integrated Teaching': 'Phase Integrated',
  'Departmental Integrated Teaching': 'Dept. Integrated',
} as Record<string, string>)[name] || name;

const ThreeDContainer = ({ children, className = '' }: { children: React.ReactNode; className?: string }) => (
  <div className={cn('percentage-3d-container flex rounded-xl border border-border/70 bg-background/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_5px_rgba(0,0,0,0.18)]', className)}>{children}</div>
);

const TypedLine = ({ selection, classNumber, planned, animate, onStatusTap, interactive = true }: {
  selection: string; classNumber: number; planned: number | undefined; animate: boolean; onStatusTap: () => void; interactive?: boolean;
}) => {
  const word = selection === 'attended' ? 'Attended' : selection === 'missed' ? 'Bunked' : 'Holiday';
  const wordC = selection === 'attended' ? 'text-emerald-500' : selection === 'missed' ? 'text-rose-500' : 'text-amber-500';
  const showClass = selection !== 'off';
  const tail = showClass ? [
    { t: ' (Class - ', c: 'text-muted-foreground' },
    { t: String(classNumber), c: wordC },
    { t: '/' + (planned ?? classNumber) + ')', c: 'text-foreground/80' },
  ] : [];
  const full = word + tail.map(s => s.t).join('');
  const [n, setN] = useState(animate ? 0 : full.length);
  useEffect(() => {
    if (!animate) { setN(full.length); return; }
    let i = 0;
    const id = setInterval(() => { i++; setN(i); if (i >= full.length) clearInterval(id); }, 50);
    return () => clearInterval(id);
  }, [full, animate]);
  let rem = n;
  const wordShown = word.slice(0, Math.min(word.length, rem));
  rem -= wordShown.length;
  const tailOut: React.ReactNode[] = [];
  tail.forEach((s, idx) => {
    const take = Math.max(0, Math.min(s.t.length, rem));
    if (take > 0) tailOut.push(<span key={idx} className={cn('font-extrabold', s.c)}>{s.t.slice(0, take)}</span>);
    rem -= take;
  });
  return (
    <p className="text-[11px] font-extrabold leading-tight mt-1">
      <button type="button" onClick={onStatusTap} disabled={!interactive} className={cn(interactive ? 'cursor-pointer' : 'cursor-default', 'text-xs disabled:opacity-100', wordC)}>{wordShown}</button>
      {tailOut}
    </p>
  );
};

export const HomeCard = ({ subject, time, isWard = false, subtitle, tag, sessionId, dateStr, mode, isSGT = false, sgtId, readOnly = false }: HomeCardProps) => {
  const { subjects, wards, homeSelections, finishedMap, updateHomeSelection, preferredPercentage, getHomeSelection } = useAttendance();
  const { subjectMode, customSubjects, customWards, userAddedSubjects, presetTimetable, presetWardSchedule, getCurrentPresetWard, getSubjectPlannedTotal, getPresetWardTotalPlanned, getCustomWardTotalPlanned, getSubjectIdByName } = useCustomData();
  const activeDateStr = dateStr || getCurrentDateStr();
  const cardRef = useRef<HTMLDivElement>(null);
  const ecgTimeoutRef = useRef<number | null>(null);

  const [pendingSelection, setPendingSelection] = useState<'off' | 'missed' | 'attended' | null>(null);
  const [ecgPhase, setEcgPhase] = useState<'off' | 'missed' | 'attended' | null>(null);
  const [ecgCount, setEcgCount] = useState(0);
  const [markCount, setMarkCount] = useState(0);
  const [undoPending, setUndoPending] = useState(false);

  useEffect(() => {
    setPendingSelection(null);
    setEcgPhase(null);
    setUndoPending(false);
  }, [activeDateStr]);
  useEffect(() => () => {
    if (ecgTimeoutRef.current !== null) window.clearTimeout(ecgTimeoutRef.current);
  }, []);

  const resolvedId = getSubjectIdByName(subject, isWard ? 'clinical' : 'academic');
  const attendanceKey: string | null = isSGT && sgtId
    ? getSGTKey(sgtId)
    : resolvedId
      ? (isWard ? getWardAttendanceKey(resolvedId) : getAcademicAttendanceKey(resolvedId))
      : null;
  const data = attendanceKey ? (isWard ? wards[attendanceKey] : subjects[attendanceKey]) : undefined;
  const attended = data?.attended || 0;
  const missed = data?.missed || 0;
  const total = attended + missed;

  let originalPlannedClasses: number | undefined;
  if (isWard) {
    if (subjectMode === 'custom') {
      const cWard = customWards?.find(w => w.name.toLowerCase() === subject.toLowerCase());
      originalPlannedClasses = cWard
        ? getCustomWardTotalPlanned(cWard.startDate, cWard.endDate, cWard.vacationPeriods)
        : 0;
    } else {
      originalPlannedClasses = getPresetWardTotalPlanned(subject);
    }
  } else if (isSGT && sgtId) {
    const s = subjectMode === 'preloaded' ? userAddedSubjects?.find(x => x.id === sgtId) : customSubjects?.find(x => x.id === sgtId);
    originalPlannedClasses = s ? s.plannedClasses : getSubjectPlannedTotal(subject);
  } else if (subjectMode === 'preloaded') {
    const ua = userAddedSubjects?.find(x => x.name.toLowerCase() === subject.toLowerCase() && !(x.subjectType === 'allied' && x.parentName === 'Small Group Teaching'));
    originalPlannedClasses = ua ? ua.plannedClasses : getSubjectPlannedTotal(subject);
  } else {
    const cs = customSubjects?.find(x => x.name.toLowerCase() === subject.toLowerCase() && !(x.subjectType === 'allied' && x.parentName === 'Small Group Teaching'));
    originalPlannedClasses = cs ? cs.plannedClasses : getSubjectPlannedTotal(subject);
  }
  const isFinishedMarked = attendanceKey ? finishedMap?.[attendanceKey] || false : false;
  const totalPlannedClasses = isFinishedMarked ? (total > 0 ? total : originalPlannedClasses) : originalPlannedClasses;
  const remainingClasses = totalPlannedClasses !== undefined ? Math.max(0, totalPlannedClasses - total) : undefined;
  const isFinished = isFinishedMarked || (totalPlannedClasses !== undefined && totalPlannedClasses > 0 && remainingClasses === 0);

  // Clinical display numbering follows conducted attendance: attended/missed
  // sessions count, while sessions marked Off are excluded from the sequence.
  // The attendance totals and status/color calculations below remain unchanged.
  const clinicalOccurrenceNumber = useMemo(() => {
    if (!isWard || !attendanceKey) return total;
    const isExcluded = (date: Date, vacations: Array<{ start?: string; end?: string }> = [], includePresetHolidays = false) => {
      if (date.getDay() === 5) return true;
      const dateStr = toStr(date);
      if (vacations.some(v => v.start && v.end && dateStr >= v.start && dateStr <= v.end)) return true;
      if (includePresetHolidays && presetWardSchedule.some(entry => entry.ward === 'Holiday' && dateStr >= entry.start && dateStr <= entry.end)) return true;
      return false;
    };
    let startStr = '';
    let endStr = '';
    let vacations: Array<{ start?: string; end?: string }> = [];
    if (subjectMode === 'custom') {
      const ward = customWards?.find(w => w.name.toLowerCase() === subject.toLowerCase());
      if (!ward) return total;
      startStr = ward.startDate;
      endStr = ward.endDate;
      vacations = ward.vacationPeriods || [];
    } else {
      const schedules = presetWardSchedule.filter(entry => entry.ward === subject);
      if (schedules.length === 0) return total;
      startStr = schedules.map(entry => entry.start).sort()[0];
      endStr = schedules.map(entry => entry.end).sort().at(-1) || '';
      vacations = schedules.flatMap(entry => entry.vacationPeriods || []);
    }
    if (!startStr || !endStr || activeDateStr < startStr) return total;
    const end = new Date(endStr + 'T12:00:00');
    const activeDate = new Date(activeDateStr + 'T12:00:00');
    let laterConducted = 0;
    const countIfConducted = (dateStr: string, session: string) => {
      const selection = getHomeSelection(dateStr, attendanceKey, session, true);
      if (selection === 'attended' || selection === 'missed') laterConducted += 1;
    };
    for (let date = addDays(activeDate, 1); date <= end; date = addDays(date, 1)) {
      const dateStr = toStr(date);
      if (isExcluded(date, vacations, subjectMode === 'preloaded')) continue;
      if (subjectMode === 'custom') {
        countIfConducted(dateStr, 'custom-ward-am');
        countIfConducted(dateStr, 'custom-ward-pm');
        continue;
      }
      if (getCurrentPresetWard(date)?.ward !== subject) continue;
      const slots = (presetTimetable as any)?.[date.getDay()] || [];
      slots.forEach((slot: any, index: number) => {
        if (slot.type === 'ward' || slot.type === 'ward_replacement') {
          countIfConducted(dateStr, getPresetWardSessionId(index));
        }
      });
    }
    if (activeDateStr >= startStr && activeDateStr <= endStr && !isExcluded(activeDate, vacations, subjectMode === 'preloaded')) {
      if (subjectMode === 'custom') {
        if (sessionId === 'custom-ward-am') countIfConducted(activeDateStr, 'custom-ward-pm');
      } else if (getCurrentPresetWard(activeDate)?.ward === subject) {
        const slots = (presetTimetable as any)?.[activeDate.getDay()] || [];
        let currentFound = false;
        for (let index = 0; index < slots.length; index += 1) {
          const slot = slots[index];
          if (slot.type !== 'ward' && slot.type !== 'ward_replacement') continue;
          const currentSession = getPresetWardSessionId(index);
          if (currentFound) countIfConducted(activeDateStr, currentSession);
          if (currentSession === sessionId) currentFound = true;
        }
      }
    }
    return Math.max(1, total - laterConducted);
  }, [isWard, total, subjectMode, customWards, presetWardSchedule, presetTimetable, subject, activeDateStr, getCurrentPresetWard, getHomeSelection, attendanceKey, sessionId]);
  const displayClassNumber = isWard ? clinicalOccurrenceNumber : total;

  const selectionKey = attendanceKey ? (sessionId ? `${activeDateStr}-${attendanceKey}-${sessionId}` : `${activeDateStr}-${attendanceKey}`) : '';
  const effectiveMode = mode || (dateStr && dateStr !== getCurrentDateStr() ? 'past' : 'today');

  const isVacationOrExamPeriod = useMemo(() => {
    const includesDate = (periods?: Array<{ start: string; end: string }>) =>
      Boolean(periods?.some(period => activeDateStr >= period.start && activeDateStr <= period.end));
    if (isWard) {
      if (subjectMode === 'custom') {
        const ward = customWards?.find(item => item.name.toLowerCase() === subject.toLowerCase());
        return includesDate(ward?.vacationPeriods);
      }
      return presetWardSchedule
        .filter(entry => entry.ward === subject)
        .some(entry => includesDate(entry.vacationPeriods));
    }
    if (isSGT && sgtId) {
      const source = subjectMode === 'preloaded' ? userAddedSubjects : customSubjects;
      return includesDate(source?.find(item => item.id === sgtId)?.vacationPeriods);
    }
    return false;
  }, [activeDateStr, customSubjects, customWards, isSGT, isWard, presetWardSchedule, sgtId, subject, subjectMode, userAddedSubjects]);

  const getPastAttendance = (): SelectionType | undefined => {
    return attendanceKey ? getHomeSelection(activeDateStr, attendanceKey, sessionId, isWard) : undefined;
  };
  const currentSelection = effectiveMode === 'past' ? getPastAttendance() : homeSelections[selectionKey];
  const percentage = total === 0 ? 100 : (attended / total) * 100;

  const todayStr = getCurrentDateStr();
  const tomorrowDate = addDays(new Date(todayStr + 'T12:00:00'), 1);
  const daysFromToday = Math.round((new Date(activeDateStr + 'T12:00:00').getTime() - new Date(todayStr + 'T12:00:00').getTime()) / 86400000);
  const showVacationPeriodPercentage = effectiveMode !== 'future' || daysFromToday <= 1;

  const isScheduledOn = useCallback((d: Date): boolean => {
    const ds = toStr(d); const abbr = DAY_ABBRS[d.getDay()]; const dow = d.getDay();
    if (isWard) {
      if (subjectMode === 'custom') {
        const cw = customWards?.find(w => ds >= w.startDate && ds <= w.endDate);
        return !!cw && cw.name.toLowerCase() === subject.toLowerCase();
      }
      const pw = getCurrentPresetWard(d);
      return !!pw && pw.ward === subject && pw.ward !== 'Holiday';
    }
    if (isSGT && sgtId) {
      const s: any = subjectMode === 'preloaded' ? userAddedSubjects?.find(x => x.id === sgtId) : customSubjects?.find(x => x.id === sgtId);
      if (!s) return false;
      if ((s.startDate && ds < s.startDate) || (s.endDate && ds > s.endDate)) return false;
      if ((s.schedules || []).some((x: any) => x.day === abbr)) return true;
      if (s.days && s.days.split(',').map((t: string) => t.trim()).includes(abbr)) return true;
      return false;
    }
    if (subjectMode === 'preloaded') {
      const slots = (presetTimetable as any)?.[dow] || [];
      return slots.some((sl: any) => sl.type !== 'ward' && sl.type !== 'ward_replacement' && (sl.subjects || []).includes(subject));
    }
    const cs: any = customSubjects?.find(x => x.name.toLowerCase() === subject.toLowerCase() && !(x.subjectType === 'allied' && x.parentName === 'Small Group Teaching'));
    if (!cs) return false;
    if ((cs.schedules || []).some((x: any) => x.day === abbr)) return true;
    if (cs.days && cs.days.split(',').map((t: string) => t.trim()).includes(abbr)) return true;
    return false;
  }, [isWard, subjectMode, customWards, getCurrentPresetWard, isSGT, sgtId, userAddedSubjects, customSubjects, presetTimetable, subject]);
  const isRoutineHoliday = useCallback((d: Date): boolean => {
    if (d.getDay() === 0 || d.getDay() === 6) return false;
    if (subjectMode === 'preloaded') return d.getDay() === 5 || getCurrentPresetWard(d)?.ward === 'Holiday';
    const day = DAY_ABBRS[d.getDay()];
    const hasSubject = customSubjects?.some((item: any) => {
      if ((item.startDate && toStr(d) < item.startDate) || (item.endDate && toStr(d) > item.endDate)) return false;
      return (item.schedules || []).some((schedule: any) => schedule.day === day)
        || (item.days && item.days.split(',').map((value: string) => value.trim()).includes(day));
    });
    const hasWard = customWards?.some(ward => toStr(d) >= ward.startDate && toStr(d) <= ward.endDate);
    const hasHolidayWard = customWards?.some(ward => ward.name.toLowerCase() === 'holiday' && toStr(d) >= ward.startDate && toStr(d) <= ward.endDate);
    return Boolean(hasHolidayWard || (!hasSubject && !hasWard));
  }, [subjectMode, getCurrentPresetWard, customSubjects, customWards]);
  const holidaySkipDate = isRoutineHoliday(tomorrowDate) ? addDays(tomorrowDate, 1) : null;
  const isHolidaySkippedPrediction = Boolean(holidaySkipDate && toStr(holidaySkipDate) === activeDateStr);
  const isTomorrow = daysFromToday === 1 || isHolidaySkippedPrediction;
  const predictionClassLabel = isHolidaySkippedPrediction
    ? `${holidaySkipDate!.toLocaleDateString('en-US', { weekday: 'long' })}'s class`
    : 'this Class';
  const k = useMemo(() => {
    if (effectiveMode !== 'future') return 1;
    let count = 0;
    for (let d = addDays(new Date(todayStr + 'T12:00:00'), 1); d <= new Date(activeDateStr + 'T12:00:00'); d = addDays(d, 1)) {
      if (isScheduledOn(d)) count++;
    }
    return Math.max(1, count);
  }, [effectiveMode, todayStr, activeDateStr, isScheduledOn]);

  const canMissCount = Math.max(0, Math.floor((attended * 100) / preferredPercentage - total));
  const needToAttend = preferredPercentage >= 100
    ? Math.max(0, total - attended)
    : Math.max(1, Math.ceil((preferredPercentage * total - 100 * attended) / (100 - preferredPercentage)));
  const futureMsg = (() => {
    if (percentage < preferredPercentage) {
      const N = needToAttend;
      if (k < N) return { sev: 'must' as const, jsx: <span className="text-rose-500 font-semibold">Must attend this <span className="whitespace-nowrap">(+{N - k}) more {cls(N - k)}!!</span></span> };
      if (k === N) {
        if (isHolidaySkippedPrediction) return { sev: 'must' as const, jsx: <span className="text-rose-500 font-semibold">Must attend {predictionClassLabel}!!</span> };
        return { sev: 'must' as const, jsx: <span className="text-rose-500 font-semibold">Must attend this Class!!</span> };
      }
      return { sev: 'safe' as const, jsx: <span className="text-emerald-500 font-semibold">On track</span> };
    }
    if (canMissCount > 0) {
      const M = canMissCount;
      if (k < M) return { sev: ((M - k) >= 2 ? 'safe' : 'can') as 'safe' | 'can', jsx: <span className={cn('font-semibold', (M - k) >= 2 ? 'text-emerald-500' : 'text-amber-500')}>On track.. Can bunk this <span className="whitespace-nowrap">(+{M - k}) {cls(M - k)}!!</span></span> };
      if (k === M) {
        if (isHolidaySkippedPrediction) return { sev: 'can' as const, jsx: <span className="text-amber-500 font-semibold">Can bunk {predictionClassLabel}</span> };
        return { sev: 'can' as const, jsx: <span className="text-amber-500 font-semibold">Can bunk this Class</span> };
      }
      return { sev: 'safe' as const, jsx: <span className="text-emerald-500 font-semibold">On track</span> };
    }
    if (k === 1) {
      if (isHolidaySkippedPrediction) return { sev: 'must' as const, jsx: <span className="text-rose-500 font-semibold">On target, DO NOT bunk {predictionClassLabel}</span> };
      return { sev: 'must' as const, jsx: <span className="text-rose-500 font-semibold">On target, DO NOT bunk this Class</span> };
    }
    return { sev: 'must' as const, jsx: <span className="text-rose-500 font-semibold">On target, DO NOT bunk this <span className="whitespace-nowrap">(+{k - 1}) {cls(k - 1)}</span></span> };
  })();
  const futureTag = (() => {
    if (isFinished) return { text: 'No more Scheduled/Planned Class', color: 'text-muted-foreground' };
    const onlyClassLabel = isHolidaySkippedPrediction
      ? `${holidaySkipDate!.toLocaleDateString('en-US', { weekday: 'long' })}'s class Only`
      : 'Tomorrow’s Class Only';
    if (futureMsg.sev === 'must') return { text: needToAttend === 1 ? onlyClassLabel : `Attend = ${needToAttend} ${cls(needToAttend)}`, color: 'text-rose-500' };
    if (futureMsg.sev === 'can') return { text: canMissCount === 1 ? onlyClassLabel : `Bunkable Class = ${canMissCount} ${cls(canMissCount)}`, color: 'text-amber-500' };
    return { text: canMissCount === 1 ? onlyClassLabel : `Safely Bunkable = ${canMissCount} ${cls(canMissCount)}`, color: 'text-emerald-500' };
  })();
  const futureStatusText = isTomorrow ? futureTag.text : isFinished ? 'No more Scheduled/Planned Class' : 'Yet to be Conducted';

  const getPercentageColor = (pct: number) => {
    const hasPlannedClasses = totalPlannedClasses !== undefined && totalPlannedClasses > 0;
    const status = getAttendanceStatus(pct, preferredPercentage, { isFinished, hasPlannedClasses });
    return status === 'green' ? 'text-success' : status === 'yellow' ? 'text-warning' : status === 'neutral' ? 'text-muted-foreground' : 'text-destructive';
  };
  const ecgColor = pctColor(percentage, preferredPercentage, {
    isFinished,
    hasPlannedClasses: totalPlannedClasses !== undefined && totalPlannedClasses > 0,
  });
  const subjectColor = getSubjectColor(subject);

  const getFinishedMessage = () => {
    const targetNeeded = totalPlannedClasses !== undefined ? Math.ceil(totalPlannedClasses * (preferredPercentage / 100)) : Math.ceil(total * (preferredPercentage / 100));
    if (attended >= targetNeeded) return `Congrats! Achieved Target`;
    const classesShort = Math.max(1, targetNeeded - attended);
    if (classesShort === 1) return `Ooops!! For 1 more class, you would have been a legend!`;
    if (classesShort % 2 === 0) return `Ooops!! Just ${classesShort} classes short! Even a med student with no sleep could have done that!`;
    return `Ooops!! ${classesShort} more classes and you could have flexed on your batchmates!`;
  };

  const renderTodayAdvisory = () => {
    if (isFinished) return <span className={cn('font-bold', getPercentageColor(percentage))}>{getFinishedMessage()}</span>;
    if (total === 0) return <span>No Classes conducted yet</span>;
    if (percentage < preferredPercentage) {
      const targetAttendanceCount = totalPlannedClasses === undefined
        ? undefined
        : Math.ceil(totalPlannedClasses * (preferredPercentage / 100));
      const maximumAchievableAttendance = attended + (remainingClasses ?? 0);
      const recoveryIsImpossible = targetAttendanceCount !== undefined
        && maximumAchievableAttendance < targetAttendanceCount;
      if (recoveryIsImpossible) {
        return <span className="font-semibold text-rose-500 text-[11px]">Attendance advised unless contraindicated!!</span>;
      }
      return <span className="font-semibold text-rose-500 text-[11px]">DO NOT bunk this Class!!</span>;
    }
    if (canMissCount > 0) return <span className="text-emerald-500 font-semibold text-[11px]">On track, CAN bunk this Class!!</span>;
    return <span className="text-rose-500 font-semibold text-[11px]">At target limit, DO NOT bunk this Class!!</span>;
  };

  const handleSelection = (sel: 'off' | 'missed' | 'attended') => {
    if (readOnly || effectiveMode !== 'today' || !attendanceKey || isVacationOrExamPeriod) return;
    if (isFinished && !currentSelection) return;
    setPendingSelection(sel);
  };
  const handleConfirmSelection = () => {
    if (readOnly || !pendingSelection || !attendanceKey) return;
    const sel = pendingSelection;
    setPendingSelection(null);
    setEcgPhase(sel);
    setEcgCount(c => c + 1);
    setMarkCount(c => c + 1);
    setUndoPending(false);
    updateHomeSelection(selectionKey, attendanceKey, sel, isWard);
    void recordDashboardActivity(formatAttendanceActivity(displaySubject, isWard ? 'Ward' : isSGT ? 'SGT' : 'Lecture', sel === 'off' ? 'Off' : sel === 'missed' ? 'Bunked' : 'Attended'), sel === 'missed' ? 'missed' : 'attendance');
    triggerConfirmationFeedback(sel === 'off' ? 'info' : sel === 'missed' ? 'danger' : 'success');
    if (ecgTimeoutRef.current !== null) window.clearTimeout(ecgTimeoutRef.current);
    ecgTimeoutRef.current = window.setTimeout(() => { setEcgPhase(null); ecgTimeoutRef.current = null; }, 1500);
  };
  const handleUndoTap = () => {
    if (readOnly || !attendanceKey) return;
    if (!undoPending) { setUndoPending(true); return; }
    setUndoPending(false);
    if (currentSelection) {
      updateHomeSelection(selectionKey, attendanceKey, currentSelection, isWard);
      void recordDashboardActivity(`Unmarked ${displaySubject} (${isWard ? 'Ward' : isSGT ? 'SGT' : 'Lecture'})`, 'edit');
    }
  };

  useEffect(() => {
    if (!pendingSelection && !undoPending) return;
    const onDown = (e: PointerEvent) => {
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        setPendingSelection(null);
        setUndoPending(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [pendingSelection, undoPending]);

  const finishedTargetMet = totalPlannedClasses ? attended >= Math.ceil(totalPlannedClasses * (preferredPercentage / 100)) : true;
  const markTint = currentSelection === 'attended' ? 'bg-emerald-500/15' : currentSelection === 'missed' ? 'bg-rose-500/15' : currentSelection === 'off' ? 'bg-amber-500/15' : '';
  const borderCls = effectiveMode !== 'today' && isFinished
    ? (finishedTargetMet ? 'border-emerald-500/60' : 'border-rose-500/60')
    : currentSelection === 'attended' ? 'border-emerald-500/60'
    : currentSelection === 'missed' ? 'border-rose-500/60'
    : currentSelection === 'off' ? 'border-amber-500/60'
    : (effectiveMode === 'today' && isFinished && !currentSelection)
      ? (finishedTargetMet ? 'border-emerald-500/60' : 'border-rose-500/60')
      : 'border-card-border';
  const selColor = (s: string) => s === 'attended' ? 'text-emerald-500' : s === 'missed' ? 'text-rose-500' : 'text-amber-500';
  const selBg = (s: string) => s === 'attended' ? 'bg-emerald-500/25 border-emerald-500/60' : s === 'missed' ? 'bg-rose-500/25 border-rose-500/60' : 'bg-amber-500/25 border-amber-500/60';
  const selWord = (s: string) => s === 'attended' ? 'Attended' : s === 'missed' ? 'Bunked' : 'Holiday';
  const subjectName = isWard ? (subtitle || subject) : subject;
  const displaySubject = subjectName.length > 20 ? shortenSubject(subjectName) : subjectName;
  const displayTag = isWard
    ? (tag === 'Morning' || tag === 'Ward Morning' ? 'Clinical Morning' : tag === 'Evening' || tag === 'Ward Evening' ? 'Clinical Evening' : tag ? `Clinical (${tag})` : null)
    : (isSGT ? 'SGT' : tag);
  const tagEl = displayTag ? <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">{displayTag}</span> : null;
  const pastStatus = currentSelection === 'attended' ? 'Attended' : currentSelection === 'missed' ? 'Bunked' : currentSelection === 'off' ? 'Holiday' : isFinished ? 'No Planned Class' : 'Not Marked';
  const pastStatusClass = currentSelection === 'attended' ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' : currentSelection === 'missed' ? 'bg-rose-500/10 text-rose-500 border-rose-500/20' : currentSelection === 'off' ? 'bg-amber-500/10 text-amber-500 border-amber-500/20' : 'bg-muted/30 text-muted-foreground border-border/50';
  const pastIsMarked = currentSelection === 'attended' || currentSelection === 'missed';

  const todayBottom = isVacationOrExamPeriod ? (
    <ThreeDContainer className="h-11 w-full items-center justify-center border-warning/35 bg-warning/8 text-xs font-extrabold text-warning">
      Vacation / Exam Period
    </ThreeDContainer>
  ) : readOnly ? (
    <div className="flex h-11 w-full items-center justify-center rounded-xl border border-border/60 bg-muted/25 px-2 text-center text-[10px] font-bold text-muted-foreground">Read-only while Logbook is on</div>
  ) : ecgPhase ? (
    <div className={cn('w-full h-12 rounded-xl border relative overflow-hidden flex items-center justify-center gap-2', selBg(ecgPhase), selColor(ecgPhase))}>
      <svg className="absolute inset-0 w-full h-full opacity-40" preserveAspectRatio="none" viewBox="0 0 100 40">
        <motion.path d="M 0 20 L 10 20 L 12 14 L 15 26 L 18 4 L 21 36 L 24 20 L 40 20 L 42 14 L 45 26 L 48 4 L 51 36 L 54 20 L 70 20 L 72 14 L 75 26 L 78 4 L 81 36 L 84 20 L 100 20" fill="none" stroke={ecgColor} strokeWidth="2" strokeLinecap="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.2, ease: 'easeInOut' }} />
      </svg>
      <CheckCircle2 className="w-4 h-4 relative z-10" />
      <span className="text-xs font-extrabold capitalize relative z-10">{selWord(ecgPhase)}</span>
    </div>
  ) : !currentSelection && !isFinished ? (
      <div className="space-y-2">
      <div className="flex gap-2">
        {(['attended', 'missed', 'off'] as const).map(s => pendingSelection === s ? (
          <button key={s} type="button" onClick={handleConfirmSelection} className={cn('attendance-confirm-button flex-1 h-11 rounded-2xl text-xs sm:text-sm font-extrabold', `attendance-confirm-button--${s}`)}>
            Confirm
          </button>
        ) : (
          <button key={s} type="button" onClick={() => handleSelection(s)}
            className={cn('attendance-option-button flex-1 h-11 rounded-2xl text-xs sm:text-sm font-extrabold border transition-all bg-background/70 text-muted-foreground',
              s === 'attended' && 'hover:bg-emerald-500/10 hover:text-emerald-600', s === 'missed' && 'hover:bg-rose-500/10 hover:text-rose-600', s === 'off' && 'hover:bg-amber-500/10 hover:text-amber-600')}>
            {s === 'off' ? 'Holiday' : s === 'attended' ? 'Attended' : 'Missed'}
          </button>
        ))}
      </div>
    </div>
  ) : null;

  return (
    <div ref={cardRef} className={cn('relative rounded-2xl border overflow-hidden select-none mb-4 bg-card', borderCls)}
      style={effectiveMode !== 'today' && !isFinished && !currentSelection ? { borderColor: subjectColor } : undefined}>
      <div className={cn('p-5', effectiveMode === 'today' ? markTint : '')}>
        {isVacationOrExamPeriod ? (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              {tagEl && <div className="flex items-center">{tagEl}</div>}
              <h3 className="min-w-0 truncate text-xl font-bold leading-tight" style={{ color: subjectColor }}>{displaySubject}</h3>
              <div className="text-sm leading-tight text-muted-foreground">{time}</div>
              <span className="inline-flex rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-warning">Vacation / Exam Period</span>
            </div>
            {showVacationPeriodPercentage && <div className={cn('shrink-0 rounded-full border px-3 py-1 text-sm font-bold', total === 0 ? 'border-border/50 bg-muted/30 text-muted-foreground' : percentage >= preferredPercentage ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500' : 'border-rose-500/30 bg-rose-500/10 text-rose-500')}>{total === 0 ? '--' : formatPercentage(percentage)}</div>}
          </div>
        ) : effectiveMode === 'past' ? (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-0.5">
              {tagEl && <div className="flex items-center">{tagEl}</div>}
              <h3 className="min-w-0 truncate text-xl font-bold leading-tight" style={{ color: subjectColor }}>{displaySubject}</h3>
              <div className="flex min-w-0 items-center gap-2 text-sm leading-tight text-muted-foreground">
                <span className="shrink-0 whitespace-nowrap">{time}</span>
              </div>
            </div>
              <div className="h-16 w-28 shrink-0">
              <ThreeDContainer className="h-full w-full flex-col items-center justify-center gap-0.5 px-1 py-1">
                <span className={cn('max-w-full text-center font-bold uppercase tracking-wide', pastIsMarked ? 'whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[9px]' : 'whitespace-normal break-words text-[9px] leading-tight', pastIsMarked ? pastStatusClass : 'text-muted-foreground')}>{pastStatus}</span>
                {pastIsMarked && <span className="whitespace-nowrap text-[10px] font-extrabold text-foreground">(Class - <span className={selColor(currentSelection)}>{displayClassNumber}</span>/{totalPlannedClasses ?? total})</span>}
              </ThreeDContainer>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-0.5">
              {tagEl && <div className="flex items-center">{tagEl}</div>}
              <h3 className="min-w-0 truncate text-xl font-bold leading-tight" style={{ color: subjectColor }}>{displaySubject}</h3>
              <div className="flex min-w-0 items-center gap-2 text-sm leading-tight text-muted-foreground">
                <span className="shrink-0 whitespace-nowrap">{time}</span>
              </div>
              {effectiveMode === 'future' && (isVacationOrExamPeriod ? <div className="mt-1 flex items-center"><span className="rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-warning">Vacation / Exam Period</span></div> : <div className="mt-1 flex items-center"><span className={cn('shrink-0 rounded-full border bg-muted/30 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider', isTomorrow ? futureTag.color : 'border-border/50 text-muted-foreground')}>{futureStatusText}</span></div>)}
              {effectiveMode === 'today' && isVacationOrExamPeriod ? (
                <div className="mt-1 text-[11px] font-extrabold text-warning">Vacation / Exam Period</div>
              ) : effectiveMode === 'today' && currentSelection && !ecgPhase && (
                undoPending ? (
                  <button type="button" onClick={handleUndoTap} className="text-[11px] font-extrabold text-rose-500 leading-tight mt-1 animate-pulse cursor-pointer">Confirm Undo?</button>
                ) : (
                  <TypedLine key={`${activeDateStr}-${markCount}`} selection={currentSelection} classNumber={displayClassNumber} planned={totalPlannedClasses} animate onStatusTap={handleUndoTap} interactive={!readOnly} />
                )
              )}
              {effectiveMode === 'today' && !currentSelection && (
                <div className="leading-tight mt-1">
                  {!isFinished && renderTodayAdvisory()}
                </div>
              )}
            </div>
            <div className="shrink-0 self-center">
              {effectiveMode === 'future' && !isFinished ? (
                isTomorrow ? <ThreeDContainer className="min-h-14 min-w-24 max-w-[11rem] items-center justify-center px-1 text-center"><span className={cn('text-[10px] font-extrabold uppercase', futureMsg.sev === 'must' ? 'text-rose-500' : futureMsg.sev === 'can' ? 'text-amber-500' : 'text-emerald-500')}>{futureMsg.sev === 'must' ? 'Must Attend' : futureMsg.sev === 'can' ? 'Can Bunk' : 'Safe Bunk'}</span></ThreeDContainer> : <div className="w-14 h-14" aria-hidden="true" />
              ) : effectiveMode === 'future' && isFinished ? (
                isTomorrow ? <ThreeDContainer className="min-h-14 min-w-24 max-w-[11rem] items-center justify-center"><span className={cn('text-lg font-bold', getPercentageColor(percentage))}>{formatPercentage(percentage)}</span></ThreeDContainer> : <div className="w-14 h-14" aria-hidden="true" />
              ) : effectiveMode === 'today' && currentSelection ? (
                <ThreeDContainer className="h-14 w-24 items-center justify-center"><span className={cn('text-lg font-bold', getPercentageColor(percentage))}>{total === 0 ? '--' : formatPercentage(percentage)}</span></ThreeDContainer>
              ) : effectiveMode === 'today' && isFinished ? (
                <ThreeDContainer className="min-h-14 min-w-24 max-w-[10rem] items-center justify-center px-2"><span className={cn('text-lg font-bold', getPercentageColor(percentage))}>{total === 0 ? '--' : formatPercentage(percentage)}</span></ThreeDContainer>
              ) : effectiveMode === 'today' && !currentSelection && total > 0 ? (
                <div className={cn('min-w-0 text-lg font-bold', getPercentageColor(percentage))}>{formatPercentage(percentage)}</div>
              ) : null}
            </div>
          </div>
        )}

        {/* ── BOTTOM (today) ── */}
        {!isVacationOrExamPeriod && effectiveMode === 'today' && (
          <AnimatePresence initial={false}>
            {todayBottom && (
              <motion.div key={`tb-${ecgCount}`} initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25, ease: 'easeInOut' }} className="overflow-hidden">
                <div className="mt-3 space-y-1 px-0.5">{todayBottom}</div>
              </motion.div>
            )}
          </AnimatePresence>
        )}

      </div>
    </div>
  );
};

export interface BlockAttendanceCardProps {
  department: string;
  sessionLabel: string;
  dateStr: string;
  value?: 'attended' | 'missed' | 'off';
  currentPercentage: number;
  preferredPercentage: number;
  disabled?: boolean;
  onChange: (value: 'attended' | 'missed' | 'off' | null) => void;
}

/** Block Posting's independent mark card, styled and confirmed like HomeCard. */
export const BlockAttendanceCard = ({ department, sessionLabel, dateStr, value, currentPercentage, preferredPercentage, disabled = false, onChange }: BlockAttendanceCardProps) => {
  const [pendingSelection, setPendingSelection] = useState<'off' | 'missed' | 'attended' | null>(null);
  const [ecgPhase, setEcgPhase] = useState<'off' | 'missed' | 'attended' | null>(null);
  const [animationCount, setAnimationCount] = useState(0);
  const timerRef = useRef<number | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setPendingSelection(null);
    setEcgPhase(null);
  }, [dateStr]);
  useEffect(() => () => { if (timerRef.current !== null) window.clearTimeout(timerRef.current); }, []);
  useEffect(() => {
    if (!pendingSelection) return;
    const onDown = (event: PointerEvent) => {
      if (cardRef.current && !cardRef.current.contains(event.target as Node)) {
        setPendingSelection(null);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [pendingSelection]);

  const tint = value === 'attended' ? 'bg-emerald-500/10' : value === 'missed' ? 'bg-rose-500/10' : value === 'off' ? 'bg-amber-500/10' : '';
  const border = value === 'attended' ? 'border-emerald-500/60' : value === 'missed' ? 'border-rose-500/60' : value === 'off' ? 'border-amber-500/60' : 'border-card-border';
  const statusColor = value === 'attended' ? 'text-emerald-500' : value === 'missed' ? 'text-rose-500' : 'text-amber-500';
  const statusLabel = value === 'attended' ? 'Attended' : value === 'missed' ? 'Bunked' : 'Holiday';
  const actionBottom = disabled ? (
    <ThreeDContainer className="h-11 w-full items-center justify-center text-[11px] font-extrabold text-muted-foreground">Future placement · not markable yet</ThreeDContainer>
  ) : ecgPhase ? (
    <div className={cn('relative flex h-12 w-full items-center justify-center gap-2 overflow-hidden rounded-xl border', ecgPhase === 'attended' ? 'bg-emerald-500/25 border-emerald-500/60 text-emerald-500' : ecgPhase === 'missed' ? 'bg-rose-500/25 border-rose-500/60 text-rose-500' : 'bg-amber-500/25 border-amber-500/60 text-amber-500')}>
      <svg className="absolute inset-0 h-full w-full opacity-40" preserveAspectRatio="none" viewBox="0 0 100 40"><motion.path d="M 0 20 L 10 20 L 12 14 L 15 26 L 18 4 L 21 36 L 24 20 L 40 20 L 42 14 L 45 26 L 48 4 L 51 36 L 54 20 L 70 20 L 72 14 L 75 26 L 78 4 L 81 36 L 84 20 L 100 20" fill="none" stroke={pctColor(currentPercentage, preferredPercentage)} strokeWidth="2" strokeLinecap="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.2, ease: 'easeInOut' }} /></svg>
      <CheckCircle2 className="relative z-10 h-4 w-4" /><span className="relative z-10 text-xs font-extrabold capitalize">{ecgPhase === 'off' ? 'Holiday' : ecgPhase === 'missed' ? 'Missed' : 'Attended'}</span>
    </div>
  ) : value ? (
    <div role="status" className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-border/70 bg-background/40 text-xs font-extrabold">
      <CheckCircle2 className={cn('h-4 w-4', statusColor)} />
      <span className={statusColor}>{statusLabel}</span>
    </div>
  ) : (
    <div className="flex gap-2">{(['attended', 'missed', 'off'] as const).map(status => pendingSelection === status ? (
      <button key={status} type="button" onClick={() => { setPendingSelection(null); setEcgPhase(status); setAnimationCount(count => count + 1); onChange(status); triggerConfirmationFeedback(status === 'off' ? 'info' : status === 'missed' ? 'danger' : 'success'); if (timerRef.current !== null) window.clearTimeout(timerRef.current); timerRef.current = window.setTimeout(() => { setEcgPhase(null); timerRef.current = null; }, 1500); }} className={cn('attendance-confirm-button h-11 flex-1 rounded-2xl text-xs font-extrabold sm:text-sm', `attendance-confirm-button--${status}`)}>Confirm</button>
    ) : <button key={status} type="button" onClick={() => setPendingSelection(status)} className={cn('attendance-option-button h-11 flex-1 rounded-2xl border bg-background/70 text-xs font-extrabold text-muted-foreground transition-all sm:text-sm', status === 'attended' && 'hover:bg-emerald-500/10 hover:text-emerald-600', status === 'missed' && 'hover:bg-rose-500/10 hover:text-rose-600', status === 'off' && 'hover:bg-amber-500/10 hover:text-amber-600')}>{status === 'off' ? 'Holiday' : status === 'attended' ? 'Attended' : 'Missed'}</button>)}</div>
  );

  return <motion.article ref={cardRef} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22 }} className={cn('relative mb-3 overflow-hidden rounded-2xl border bg-card', border)}>
    <div className={cn('p-5', tint)}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <span className="mb-1 inline-flex rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-primary">Block</span>
          <h3 className="truncate text-xl font-bold leading-tight text-foreground">{department}</h3>
          <p className="text-sm leading-tight text-muted-foreground">{sessionLabel}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {value && !disabled && <button type="button" aria-label={`Undo ${statusLabel} mark for ${department}, ${sessionLabel}`} onClick={() => { setPendingSelection(null); setEcgPhase(null); onChange(null); triggerConfirmationFeedback('info'); }} className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background/80 px-2 py-1 text-[9px] font-extrabold text-muted-foreground shadow-sm transition-colors hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-500 active:scale-95"><Undo2 className="h-3 w-3" />Undo</button>}
          <ThreeDContainer className="h-14 w-24 shrink-0 items-center justify-center"><span className={cn('text-lg font-bold', currentPercentage >= preferredPercentage ? 'text-success' : 'text-destructive')}>{Math.round(currentPercentage)}%</span></ThreeDContainer>
        </div>
      </div>
      <AnimatePresence initial={false}><motion.div key={`${value || 'unmarked'}-${animationCount}-${disabled}`} initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25, ease: 'easeInOut' }} className="mt-3 overflow-hidden">{actionBottom}</motion.div></AnimatePresence>
    </div>
  </motion.article>;
};
