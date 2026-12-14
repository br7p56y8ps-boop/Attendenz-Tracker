import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BarChart3, CalendarDays, ClipboardCheck, Pencil, Settings2, Trash2 } from 'lucide-react';
import { Layout } from '@/components/Layout';
import { ModalSheet } from '@/components/ui/modal-sheet';
import { useBlockPosting, BLOCK_POSTING_DEPARTMENTS, blockAttendanceKey, calculateBlockProgress, createBlockPostingId, getRosterRulesForDate, placementIsActive, type AttendanceMark, type BlockPlacement, type BlockProgress } from '@/contexts/BlockPostingContext';
import { useAttendance } from '@/contexts/AttendanceContext';
import { useCustomData } from '@/contexts/CustomDataContext';
import { useLocation } from 'wouter';
import { recordDashboardActivity } from '@/lib/activity';
import { BlockAttendanceCard } from '@/components/HomeCard';
import { motion } from 'framer-motion';

const inputClass = 'block box-border h-12 min-w-0 w-full rounded-xl border border-border bg-background px-3 py-0 text-center text-sm font-semibold leading-normal text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20';
const cardClass = 'rounded-3xl border border-border/80 bg-card p-4 shadow-sm';
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const todayString = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};
const displayDate = (value: string) => value ? new Date(`${value}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const addCalendarDays = (value: string, amount: number) => {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + amount);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const carouselDateLabel = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
function blockProgressAdvisor(item: BlockProgress, target: number) {
  if (item.remaining <= 0) return { label: 'Complete', tone: 'border-border bg-muted/30 text-muted-foreground', message: 'No more scheduled or planned sessions for this department.', forecast: 'No future attendance required' };
  if (item.predictedMaximum < target) return { label: 'Must Attend', tone: 'border-rose-500/25 bg-rose-500/5 text-rose-600 dark:text-rose-300', message: 'Even attending every remaining planned session will not reach the target.', forecast: `Predicted maximum: ${item.predictedMaximum.toFixed(0)}%` };
  if (item.conducted === 0) return { label: 'Must Attend', tone: 'border-rose-500/25 bg-rose-500/5 text-rose-600 dark:text-rose-300', message: `Must attend the next session${item.remaining > 1 ? ` (+${item.remaining - 1} more)` : ''} to reach the target.`, forecast: `Attend = ${Math.min(item.remaining, 1)} session${item.remaining === 1 ? '' : 's'}` };
  if (item.currentPercentage < target) {
    const required = target >= 100 ? Math.max(1, item.conducted - item.attended) : Math.max(1, Math.ceil((target * item.conducted - 100 * item.attended) / (100 - target)));
    return { label: 'Must Attend', tone: 'border-rose-500/25 bg-rose-500/5 text-rose-600 dark:text-rose-300', message: `Must attend the next session${required > 1 ? ` (+${required - 1} more)` : ''} to reach the target.`, forecast: `Attend = ${required} session${required === 1 ? '' : 's'}` };
  }
  const canMiss = target > 0 ? Math.min(item.remaining, Math.max(0, Math.floor((item.attended * 100 / target) - item.conducted))) : item.remaining;
  if (canMiss <= 0) return { label: 'Must Attend', tone: 'border-rose-500/25 bg-rose-500/5 text-rose-600 dark:text-rose-300', message: 'You are on target. Do not miss the next planned session.', forecast: 'Safely missable sessions = 0' };
  const remainingMisses = canMiss - 1;
  const safe = remainingMisses >= 2;
  return {
    label: canMiss === 1 ? 'Can Miss' : safe ? 'Safe to Miss' : 'Can Miss',
    tone: safe ? 'border-emerald-500/25 bg-emerald-500/5 text-emerald-600 dark:text-emerald-300' : 'border-amber-500/25 bg-amber-500/5 text-amber-700 dark:text-amber-300',
    message: canMiss === 1 ? 'You can miss this next session and remain at target.' : `On track — you can miss this session (+${remainingMisses} more) and remain at target.`,
    forecast: `${safe ? 'Safely missable' : 'Bunkable'} sessions = ${canMiss}`,
  };
}
const dateOverlaps = (startA: string, endA: string, startB: string, endB: string) => startA <= endB && startB <= endA;

type RosterRuleDraft = { weekday: number; startTime: string; endTime: string };
type PlacementDraft = { departmentId: string; startDate: string; endDate: string; rosterDutyEnabled: boolean; rosterDutyEveryDay: boolean; rosterDutyDailyStartTime: string; rosterDutyDailyEndTime: string; rosterDutyRules: RosterRuleDraft[] };
const makeDraft = (): PlacementDraft => ({ departmentId: BLOCK_POSTING_DEPARTMENTS[0].id, startDate: '', endDate: '', rosterDutyEnabled: false, rosterDutyEveryDay: false, rosterDutyDailyStartTime: '', rosterDutyDailyEndTime: '', rosterDutyRules: [{ weekday: 1, startTime: '', endTime: '' }] });

function PlacementFields({ draft, onChange, idPrefix }: { draft: PlacementDraft; onChange: (next: PlacementDraft) => void; idPrefix: string }) {
  const addDutyDay = () => {
    const weekday = weekdays.findIndex((_, index) => !draft.rosterDutyRules.some(rule => rule.weekday === index));
    if (weekday >= 0) onChange({ ...draft, rosterDutyRules: [...draft.rosterDutyRules, { weekday, startTime: '', endTime: '' }] });
  };
  return <div className="space-y-3">
    <label className="block text-xs font-bold text-muted-foreground">Placement department<select value={draft.departmentId} onChange={event => onChange({ ...draft, departmentId: event.target.value })} className={`${inputClass} mt-1.5`}>{BLOCK_POSTING_DEPARTMENTS.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}</select></label>
    <div className="grid grid-cols-2 gap-2"><label className="block min-w-0 text-[10px] font-bold text-muted-foreground">Start date<input type="date" value={draft.startDate} onChange={event => onChange({ ...draft, startDate: event.target.value })} className={`${inputClass} block-posting-date mt-1`} /></label><label className="block min-w-0 text-[10px] font-bold text-muted-foreground">Finish date<input type="date" value={draft.endDate} onChange={event => onChange({ ...draft, endDate: event.target.value })} className={`${inputClass} block-posting-date mt-1`} /></label></div>
    <label className="flex items-center gap-3 rounded-xl border border-amber-500/25 bg-amber-500/5 p-3"><input type="checkbox" checked={draft.rosterDutyEnabled} onChange={event => onChange({ ...draft, rosterDutyEnabled: event.target.checked })} className="h-4 w-4 accent-primary" /><span><strong className="block text-xs text-foreground">Add Roster Duty Attendances</strong><span className="block text-[10px] text-muted-foreground">Optional second attendance for this department during the placement.</span></span></label>
    {draft.rosterDutyEnabled && <div className="space-y-2 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3"><label className="flex items-center gap-2 text-[10px] font-bold text-foreground"><input type="checkbox" checked={draft.rosterDutyEveryDay} onChange={event => onChange({ ...draft, rosterDutyEveryDay: event.target.checked })} className="h-4 w-4 accent-primary" />Every day during this placement</label>{draft.rosterDutyEveryDay ? <div className="space-y-2"><p className="text-[9px] leading-relaxed text-muted-foreground">One roster-duty attendance will be planned on every date from the placement start through finish.</p><div className="grid grid-cols-2 gap-2"><label className="min-w-0 text-[9px] font-bold text-muted-foreground">From<input type="time" value={draft.rosterDutyDailyStartTime} onChange={event => onChange({ ...draft, rosterDutyDailyStartTime: event.target.value })} className={`${inputClass} mt-1 px-2 text-[10px]`} /></label><label className="min-w-0 text-[9px] font-bold text-muted-foreground">To<input type="time" value={draft.rosterDutyDailyEndTime} onChange={event => onChange({ ...draft, rosterDutyDailyEndTime: event.target.value })} className={`${inputClass} mt-1 px-2 text-[10px]`} /></label></div></div> : <>{draft.rosterDutyRules.map((rule, ruleIndex) => <div key={`${idPrefix}-duty-${ruleIndex}`} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-1.5"><label className="min-w-0 text-[9px] font-bold text-muted-foreground">Duty day<select value={rule.weekday} onChange={event => onChange({ ...draft, rosterDutyRules: draft.rosterDutyRules.map((item, index) => index === ruleIndex ? { ...item, weekday: Number(event.target.value) } : item) })} className={`${inputClass} mt-1 px-1 text-[9px]`}>{weekdays.map((day, index) => <option key={`${idPrefix}-${day}`} value={index} disabled={draft.rosterDutyRules.some((item, otherIndex) => otherIndex !== ruleIndex && item.weekday === index)}>{day}</option>)}</select></label><label className="min-w-0 text-[9px] font-bold text-muted-foreground">From<input type="time" value={rule.startTime} onChange={event => onChange({ ...draft, rosterDutyRules: draft.rosterDutyRules.map((item, index) => index === ruleIndex ? { ...item, startTime: event.target.value } : item) })} className={`${inputClass} mt-1 px-1 text-[9px]`} /></label><label className="min-w-0 text-[9px] font-bold text-muted-foreground">To<input type="time" value={rule.endTime} onChange={event => onChange({ ...draft, rosterDutyRules: draft.rosterDutyRules.map((item, index) => index === ruleIndex ? { ...item, endTime: event.target.value } : item) })} className={`${inputClass} mt-1 px-1 text-[9px]`} /></label><button type="button" aria-label={`Remove ${weekdays[rule.weekday]} duty day`} disabled={draft.rosterDutyRules.length === 1} onClick={() => onChange({ ...draft, rosterDutyRules: draft.rosterDutyRules.filter((_, index) => index !== ruleIndex) })} className="mb-1 rounded-lg p-2 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-30"><Trash2 className="h-4 w-4" /></button></div>)}<button type="button" disabled={draft.rosterDutyRules.length >= weekdays.length} onClick={addDutyDay} className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[10px] font-extrabold text-amber-800 disabled:opacity-40 dark:text-amber-200">+ Add another duty day</button></>}</div>}
  </div>;
}

export default function BlockPosting() {
  const { config, attendance, hydrated, updateConfig, setAttendance } = useBlockPosting();
  const { preferredPercentage } = useAttendance();
  const { subjectMode } = useCustomData();
  const [location, setLocation] = useLocation();
  const [selectedDate, setSelectedDate] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('date');
    return requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : todayString();
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [placementToDelete, setPlacementToDelete] = useState<BlockPlacement | null>(null);
  const [progressOpen, setProgressOpen] = useState(false);
  const [draft, setDraft] = useState<PlacementDraft>(makeDraft);
  const [addPlacementOpen, setAddPlacementOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [overlapWarning, setOverlapWarning] = useState<string[]>([]);
  const [pendingPlacement, setPendingPlacement] = useState<BlockPlacement | null>(null);
  const [rosterDraft, setRosterDraft] = useState({ weekday: 1, startTime: '', endTime: '' });
  const [rosterMessage, setRosterMessage] = useState('');
  const [editingPeriodId, setEditingPeriodId] = useState<string | null>(null);
  const [periodDraft, setPeriodDraft] = useState({ departmentId: BLOCK_POSTING_DEPARTMENTS[0].id, startDate: '', endDate: '' });
  const [pendingPeriodEdit, setPendingPeriodEdit] = useState<{ placementId: string; departmentId: string; startDate: string; endDate: string; overlaps: string[] } | null>(null);
  const [editingRosterRule, setEditingRosterRule] = useState<{ placementId: string; ruleId: string; weekday: number; startTime: string; endTime: string } | null>(null);
  const [rosterSettingsPlacementId, setRosterSettingsPlacementId] = useState<string | null>(null);
  const carouselRef = useRef<HTMLDivElement>(null);
  const selectedDateCardRef = useRef<HTMLDivElement>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const settleScrollTimerRef = useRef<number | null>(null);
  const suppressAutoSelectUntilRef = useRef(0);
  const centerDateAfterChangeRef = useRef(false);
  const centeredInitialDateRef = useRef(false);
  const today = todayString();

  const lowerDateBound = config.placements.reduce((earliest, placement) => placement.startDate < earliest ? placement.startDate : earliest, addCalendarDays(today, -90));
  const upperDateBound = config.placements.reduce((latest, placement) => placement.endDate > latest ? placement.endDate : latest, addCalendarDays(today, 14));

  const changeSelectedDate = (nextDate: string, center = false) => {
    if (center) centerDateAfterChangeRef.current = true;
    if (nextDate === selectedDate) return;
    setSelectedDate(nextDate);
  };
  const centerSelectedCard = () => {
    const container = carouselRef.current;
    const selectedCard = selectedDateCardRef.current;
    if (!container || !selectedCard) return;
    const cardTop = selectedCard.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    const targetTop = Math.max(0, cardTop - (container.clientHeight - selectedCard.clientHeight) / 2);
    if (Math.abs(targetTop - container.scrollTop) < 2) return;
    suppressAutoSelectUntilRef.current = Date.now() + 1200;
    container.scrollTo({ top: targetTop, behavior: 'smooth' });
  };
  useEffect(() => () => {
    if (settleScrollTimerRef.current !== null) window.clearTimeout(settleScrollTimerRef.current);
  }, []);
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('date');
    if (requested && /^\d{4}-\d{2}-\d{2}$/.test(requested)) changeSelectedDate(requested, true);
  }, [location]);
  useEffect(() => {
    if (selectedDate === today) return;
    const resetOutsideCarousel = (event: PointerEvent) => {
      if (event.target instanceof Node && !carouselRef.current?.contains(event.target)) changeSelectedDate(today, true);
    };
    document.addEventListener('click', resetOutsideCarousel, true);
    return () => document.removeEventListener('click', resetOutsideCarousel, true);
  }, [selectedDate, today]);
  useEffect(() => {
    if (!hydrated || centeredInitialDateRef.current) return;
    centeredInitialDateRef.current = true;
    centerDateAfterChangeRef.current = true;
  }, [hydrated]);
  useEffect(() => {
    if (!centerDateAfterChangeRef.current) return;
    const frame = requestAnimationFrame(() => {
      centerSelectedCard();
      centerDateAfterChangeRef.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedDate, hydrated]);

  const dateCards = useMemo(() => {
    const dates: string[] = [];
    for (let date = lowerDateBound; date <= upperDateBound; date = addCalendarDays(date, 1)) dates.push(date);
    return dates;
  }, [lowerDateBound, upperDateBound]);
  const selectedDateIndex = dateCards.indexOf(selectedDate);

  const handleDateScrollerScroll = () => {
    if (settleScrollTimerRef.current !== null) window.clearTimeout(settleScrollTimerRef.current);
    settleScrollTimerRef.current = window.setTimeout(() => {
      settleScrollTimerRef.current = null;
      centerSelectedCard();
    }, 220);
    if (scrollFrameRef.current !== null) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      if (Date.now() < suppressAutoSelectUntilRef.current) return;
      const container = carouselRef.current;
      if (!container) return;
      const containerRect = container.getBoundingClientRect();
      const focusY = containerRect.top + container.clientHeight * 0.48;
      const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-logbook-date]'));
      const current = cards.find(card => card.dataset.logbookDate === selectedDate);
      const currentRect = current?.getBoundingClientRect();
      if (currentRect && focusY >= currentRect.top && focusY <= currentRect.bottom) return;
      const next = cards.reduce<HTMLElement | null>((nearest, card) => {
        if (card.dataset.logbookDate === selectedDate) return nearest;
        if (!nearest) return card;
        const distance = Math.abs((card.getBoundingClientRect().top + card.getBoundingClientRect().bottom) / 2 - focusY);
        const nearestRect = nearest.getBoundingClientRect();
        const nearestDistance = Math.abs((nearestRect.top + nearestRect.bottom) / 2 - focusY);
        return distance < nearestDistance ? card : nearest;
      }, null);
      const nextDate = next?.dataset.logbookDate;
      if (nextDate) changeSelectedDate(nextDate);
    });
  };

  const isFuture = selectedDate > today;
  const activePlacements = useMemo(() => config.placements.filter(placement => placementIsActive(placement, selectedDate)).map(placement => {
    const weekday = new Date(`${selectedDate}T12:00:00`).getDay();
    const postingScheduled = subjectMode === 'custom' || weekday !== 5;
    const rosterRules = getRosterRulesForDate(placement, selectedDate);
    return { placement, postingScheduled, rosterRules };
  }).filter(item => item.postingScheduled || item.rosterRules.length > 0), [config.placements, selectedDate, subjectMode]);
  const progress = useMemo(() => calculateBlockProgress(config, attendance, subjectMode), [config, attendance, subjectMode]);
  const rosterSettingsPlacement = config.placements.find(placement => placement.id === rosterSettingsPlacementId) || null;
  const rosterHistory = useMemo(() => Object.entries(attendance).flatMap(([key, mark]) => {
    const [placementId, date, kind] = key.split(':');
    if (kind !== 'roster-duty') return [];
    const placement = config.placements.find(item => item.id === placementId);
    if (!placement) return [];
    const departmentName = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === placement.departmentId)?.name || 'Department';
    return [{ key, date, departmentId: placement.departmentId, departmentName, status: mark.status }];
  }).sort((a, b) => b.date.localeCompare(a.date)), [attendance, config.placements]);

  const startPlacement = (next: PlacementDraft, initializing: boolean) => {
    if (!next.departmentId || !next.startDate || !next.endDate || next.startDate > next.endDate) {
      setMessage('Choose a department and enter a valid start and finish date.');
      return;
    }
    if (next.rosterDutyEnabled) {
      const validDailyRange = Boolean(next.rosterDutyDailyStartTime && next.rosterDutyDailyEndTime && next.rosterDutyDailyStartTime < next.rosterDutyDailyEndTime);
      const validRules = next.rosterDutyRules.length > 0
        && next.rosterDutyRules.every(rule => rule.startTime && rule.endTime && rule.startTime < rule.endTime)
        && new Set(next.rosterDutyRules.map(rule => rule.weekday)).size === next.rosterDutyRules.length;
      if (next.rosterDutyEveryDay && !validDailyRange) { setMessage('Set a valid daily Roster Duty start and finish time.'); return; }
      if (!next.rosterDutyEveryDay && !validRules) { setMessage('Set a valid, unique duty day and time period for each selected weekday.'); return; }
    }
    const overlaps = config.placements.filter(placement => dateOverlaps(next.startDate, next.endDate, placement.startDate, placement.endDate));
    if (overlaps.length > 0) {
      setOverlapWarning(overlaps.map(item => {
        const department = BLOCK_POSTING_DEPARTMENTS.find(candidate => candidate.id === item.departmentId)?.name || 'Department';
        return `${department} (${displayDate(item.startDate)}–${displayDate(item.endDate)})`;
      }));
      setPendingPlacement({
        id: createBlockPostingId('block-placement'),
        departmentId: next.departmentId,
        startDate: next.startDate,
        endDate: next.endDate,
        rosterDutyEnabled: next.rosterDutyEnabled,
        rosterDutyEveryDay: next.rosterDutyEveryDay,
        rosterDutyDailyStartTime: next.rosterDutyDailyStartTime,
        rosterDutyDailyEndTime: next.rosterDutyDailyEndTime,
        rosterDutyRules: next.rosterDutyEnabled && !next.rosterDutyEveryDay ? next.rosterDutyRules.map(rule => ({ id: createBlockPostingId('roster-rule'), ...rule })) : [],
      });
      setMessage('These dates overlap another placement. You can still add this department and track it independently.');
      return;
    }
    const placement: BlockPlacement = {
      id: createBlockPostingId('block-placement'),
      departmentId: next.departmentId,
      startDate: next.startDate,
      endDate: next.endDate,
      rosterDutyEnabled: next.rosterDutyEnabled,
      rosterDutyEveryDay: next.rosterDutyEveryDay,
      rosterDutyDailyStartTime: next.rosterDutyDailyStartTime,
      rosterDutyDailyEndTime: next.rosterDutyDailyEndTime,
      rosterDutyRules: next.rosterDutyEnabled && !next.rosterDutyEveryDay ? next.rosterDutyRules.map(rule => ({ id: createBlockPostingId('roster-rule'), ...rule })) : [],
    };
    commitPlacement(placement, initializing);
  };

  const commitPlacement = (placement: BlockPlacement, initializing = false) => {
    updateConfig(current => ({ ...current, initialized: true, placements: [...current.placements, placement].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate)) }));
    const department = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === placement.departmentId)?.name || 'Department';
    void recordDashboardActivity(`Added Block placement: ${department} (${displayDate(placement.startDate)}–${displayDate(placement.endDate)})`, 'edit');
    setPendingPlacement(null);
    setOverlapWarning([]);
    setMessage('');
    setDraft(makeDraft());
    setAddPlacementOpen(false);
    if (initializing) setSelectedDate(todayString());
  };

  const removePlacement = (placement: BlockPlacement) => {
    const department = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === placement.departmentId)?.name || 'Department';
    updateConfig(current => ({ ...current, placements: current.placements.filter(item => item.id !== placement.id) }));
    Object.keys(attendance).filter(key => key.startsWith(`${placement.id}:`)).forEach(key => setAttendance(key, null));
    void recordDashboardActivity(`Deleted Block placement: ${department}`, 'edit');
    setPlacementToDelete(null);
    if (editingPeriodId === placement.id) setEditingPeriodId(null);
    if (editingRosterRule?.placementId === placement.id) setEditingRosterRule(null);
  };

  const mark = (placementId: string, kind: 'posting' | 'roster-duty', status: AttendanceMark | null) => {
    if (!config.logbookEnabled || isFuture) return;
    const key = blockAttendanceKey(placementId, selectedDate, kind);
    const previous = attendance[key]?.status;
    if (previous === status) return;
    setAttendance(key, status ? { status, updatedAt: Date.now() } : null);
    const placement = config.placements.find(item => item.id === placementId);
    const department = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === placement?.departmentId)?.name || 'Department';
    const sessionLabel = kind === 'roster-duty' ? 'Roster Duty' : 'Department posting';
    const action = status ? `Marked ${department} (Block · ${sessionLabel}) as ${status === 'attended' ? 'Attended' : status === 'missed' ? 'Missed' : 'Off'}` : `Unmarked ${department} (Block · ${sessionLabel})`;
    void recordDashboardActivity(action, status === 'missed' ? 'missed' : status ? 'attendance' : 'edit');
  };

  const addRosterRule = (placementId: string) => {
    if (!rosterDraft.startTime || !rosterDraft.endTime || rosterDraft.startTime >= rosterDraft.endTime) {
      setRosterMessage('Choose a valid roster-duty period.');
      return;
    }
    const placement = config.placements.find(item => item.id === placementId);
    if (placement?.rosterDutyRules.some(rule => rule.weekday === rosterDraft.weekday)) {
      setRosterMessage('A roster-duty period is already set for that weekday in this placement.');
      return;
    }
    const newRule = { id: createBlockPostingId('roster-rule'), ...rosterDraft };
    updateConfig(current => ({ ...current, placements: current.placements.map(item => item.id === placementId ? {
      ...item,
      rosterDutyEnabled: true,
      rosterDutyRules: [...item.rosterDutyRules, newRule],
    } : item) }));
    const department = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === placement?.departmentId)?.name;
    void recordDashboardActivity(`Added ${weekdays[rosterDraft.weekday]} Roster Duty period${department ? ` for ${department}` : ''}`, 'edit');
    setRosterMessage('');
    const nextWeekday = weekdays.findIndex((_, index) => index !== rosterDraft.weekday && !placement?.rosterDutyRules.some(rule => rule.weekday === index));
    setRosterDraft({ weekday: nextWeekday >= 0 ? nextWeekday : rosterDraft.weekday, startTime: '', endTime: '' });
  };

  const setRosterEveryDay = (placementId: string, enabled: boolean) => {
    updateConfig(current => ({ ...current, placements: current.placements.map(item => item.id === placementId ? { ...item, rosterDutyEveryDay: enabled } : item) }));
    const placement = config.placements.find(item => item.id === placementId);
    const department = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === placement?.departmentId)?.name || 'Department';
    void recordDashboardActivity(`${enabled ? 'Set daily' : 'Set weekday'} Roster Duty for ${department}`, 'edit');
    setRosterMessage('');
  };

  const updateDailyRosterTime = (placementId: string, field: 'rosterDutyDailyStartTime' | 'rosterDutyDailyEndTime', value: string) => {
    updateConfig(current => ({ ...current, placements: current.placements.map(item => item.id === placementId ? { ...item, [field]: value } : item) }));
  };

  const savePlacementPeriod = (placement: BlockPlacement, forceOverlap = false) => {
    if (!BLOCK_POSTING_DEPARTMENTS.some(item => item.id === periodDraft.departmentId) || !periodDraft.startDate || !periodDraft.endDate || periodDraft.startDate > periodDraft.endDate) {
      setRosterMessage('Enter a valid placement start and finish date.');
      return;
    }
    const overlapping = config.placements.filter(item => item.id !== placement.id && dateOverlaps(periodDraft.startDate, periodDraft.endDate, item.startDate, item.endDate));
    if (overlapping.length && !forceOverlap) {
      setPendingPeriodEdit({
        placementId: placement.id,
        ...periodDraft,
        overlaps: overlapping.map(item => `${BLOCK_POSTING_DEPARTMENTS.find(department => department.id === item.departmentId)?.name || 'Department'} (${displayDate(item.startDate)}–${displayDate(item.endDate)})`),
      });
      setRosterMessage('These dates overlap another department. You can save them and keep both independently trackable.');
      return;
    }
    updateConfig(current => ({ ...current, placements: current.placements.map(item => item.id === placement.id ? { ...item, ...periodDraft } : item).sort((a, b) => a.startDate.localeCompare(b.startDate)) }));
    const department = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === periodDraft.departmentId)?.name || 'Department';
    void recordDashboardActivity(`Updated ${department} Block placement dates (${displayDate(periodDraft.startDate)}–${displayDate(periodDraft.endDate)})`, 'edit');
    setEditingPeriodId(null);
    setPendingPeriodEdit(null);
    setRosterMessage('');
  };

  const saveRosterRule = () => {
    if (!editingRosterRule || !editingRosterRule.startTime || !editingRosterRule.endTime || editingRosterRule.startTime >= editingRosterRule.endTime) {
      setRosterMessage('Choose a valid Roster Duty day and time period.');
      return;
    }
    const placement = config.placements.find(item => item.id === editingRosterRule.placementId);
    if (!placement) return;
    if (placement.rosterDutyRules.some(rule => rule.id !== editingRosterRule.ruleId && rule.weekday === editingRosterRule.weekday)) {
      setRosterMessage('This placement already has a Roster Duty period for that weekday.');
      return;
    }
    updateConfig(current => ({ ...current, placements: current.placements.map(item => item.id === placement.id ? { ...item, rosterDutyRules: item.rosterDutyRules.map(rule => rule.id === editingRosterRule.ruleId ? { ...rule, weekday: editingRosterRule.weekday, startTime: editingRosterRule.startTime, endTime: editingRosterRule.endTime } : rule) } : item) }));
    const department = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === placement.departmentId)?.name || 'Department';
    void recordDashboardActivity(`Updated ${department} Roster Duty day and time`, 'edit');
    setEditingRosterRule(null);
    setRosterMessage('');
  };

  const backToHome = <button type="button" onClick={() => setLocation('/')} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-[10px] font-extrabold text-foreground transition-colors hover:border-primary/40 hover:text-primary"><ArrowLeft className="h-4 w-4" />Home</button>;

  const renderNeighborDate = (date: string) => {
    const dateIndex = dateCards.indexOf(date);
    const distance = selectedDateIndex < 0 ? 0 : Math.abs(dateIndex - selectedDateIndex);
    const opacity = Math.max(0.42, 1 - distance * 0.15);
    const blur = Math.min(1.2, distance * 0.28);
    return <button key={date} type="button" data-logbook-date={date} aria-label={`Show attendance for ${displayDate(date)}`} onClick={() => changeSelectedDate(date, true)} style={{ opacity, filter: `blur(${blur}px)` }} className="mx-auto flex h-9 w-full shrink-0 items-center justify-center rounded-xl border border-border/70 bg-background/75 text-xs font-bold text-muted-foreground shadow-sm transition-[transform,border-color,color,opacity,filter] duration-300 ease-out hover:border-primary/35 hover:text-foreground active:scale-[0.99]">{carouselDateLabel(date)}</button>;
  };

  if (!hydrated) return <Layout headerTitle="Block Logbook" headerDescription="Loading"><div className="py-10 text-center text-sm text-muted-foreground">Loading logbook…</div></Layout>;

  if (!config.logbookEnabled) return <Layout headerTitle="Block Logbook" headerDescription="Turn on in App Settings"><div className="mx-auto max-w-xl py-8"><section className={`${cardClass} text-center`}><ClipboardCheck className="mx-auto h-8 w-8 text-primary" /><h2 className="mt-2 text-sm font-extrabold text-foreground">Logbook is off</h2><p className="mt-1 text-xs leading-relaxed text-muted-foreground">Turn on Logbook in Settings → App Settings to view or mark Block attendance. Your saved records are kept.</p><button type="button" onClick={() => setLocation('/account')} className="mt-4 rounded-xl bg-primary px-4 py-2.5 text-xs font-extrabold text-primary-foreground">Open App Settings</button></section></div></Layout>;

  if (!config.initialized || config.placements.length === 0) return <Layout headerTitle="Block Logbook" headerDescription="First placement"><div className="mx-auto max-w-xl space-y-4 pb-8"><section className={`${cardClass} relative overflow-hidden`}><div className="absolute -right-8 -top-8 h-28 w-28 rounded-full bg-primary/10 blur-2xl" /><div className="relative flex items-center gap-3"><span className="rounded-2xl border border-primary/20 bg-primary/10 p-3 text-primary"><ClipboardCheck className="h-6 w-6" /></span><div className="min-w-0 flex-1"><span className="text-[9px] font-black uppercase tracking-widest text-primary">Block Posting · Logbook</span><h2 className="mt-0.5 text-base font-extrabold text-foreground">Your rotation tracker</h2></div>{backToHome}</div><p className="relative mt-3 text-xs leading-relaxed text-muted-foreground">Set the current department and dates to start tracking attendance independently from Academic and Clinical totals.</p><div className="relative mt-4 flex items-start gap-3"><div><h3 className="text-sm font-extrabold text-foreground">Set up your first placement</h3><p className="mt-1 text-xs leading-relaxed text-muted-foreground">Choose a department and enter its placement dates. Overlaps are flagged, while each department remains separately trackable.</p></div></div><div className="mt-4"><PlacementFields draft={draft} onChange={value => { setDraft(value); setMessage(''); setOverlapWarning([]); }} idPrefix="first" /></div>{message && <p role="alert" className="mt-3 rounded-xl border border-amber-500/25 bg-amber-500/10 p-3 text-xs font-semibold text-amber-800 dark:text-amber-200">{message}{overlapWarning.length > 0 && <span className="mt-1 block">Overlapping: {overlapWarning.join('; ')}</span>}</p>}<button type="button" onClick={() => pendingPlacement ? commitPlacement(pendingPlacement, true) : startPlacement(draft, true)} className="mt-4 w-full rounded-xl bg-primary px-4 py-3 text-sm font-extrabold text-primary-foreground">{pendingPlacement ? 'Add placement anyway' : 'Save first placement'}</button></section><p className="px-2 text-center text-[10px] leading-relaxed text-muted-foreground">Roster duty is optional: set up one or more weekdays, or use a single time range for every day in the placement.</p></div></Layout>;

  return <Layout mainClassName="!overflow-hidden" contentClassName="flex h-full min-h-0 flex-col" headerTitle="Block Logbook" headerDescription="Daily attendance" headerRight={<div className="flex items-center gap-2"><button type="button" onClick={() => setProgressOpen(true)} aria-label="Open Block Posting progress" className="grid h-9 w-9 place-items-center rounded-xl border border-border bg-card text-primary"><BarChart3 className="h-4 w-4" /></button><button type="button" onClick={() => setSettingsOpen(true)} aria-label="Open Logbook Settings" className="grid h-9 w-9 place-items-center rounded-xl border border-border bg-card text-foreground"><Settings2 className="h-4 w-4" /></button></div>}>
    <div className="mx-auto flex h-full min-h-0 w-full max-w-xl flex-1 flex-col gap-3 pb-2">
      <section className="relative shrink-0 overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-br from-primary/10 via-card to-card p-4 shadow-sm"><div className="absolute -right-6 -top-8 h-28 w-28 rounded-full bg-primary/10 blur-2xl" /><div className="relative flex items-start gap-3"><span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl border border-primary/25 bg-primary/10 text-primary shadow-sm"><ClipboardCheck className="h-5 w-5" /></span><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-[9px] font-black uppercase tracking-widest text-primary">Block Logbook</span><span className="rounded-full border border-primary/20 bg-background/70 px-2 py-1 text-[9px] font-extrabold text-primary">{activePlacements.length} active {activePlacements.length === 1 ? 'placement' : 'placements'}</span></div><h2 className="mt-1 text-sm font-extrabold text-foreground">Your rotation, at a glance</h2><p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">Attendance and progress stay separate from Academic and Clinical totals. Each department is tracked on its own.</p></div></div></section>
      {overlapWarning.length > 0 && <div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200"><strong>Date overlap warning.</strong> {overlapWarning.join('; ')} overlaps the new placement. Both remain independently trackable.</div>}
      <div ref={carouselRef} onScroll={handleDateScrollerScroll} role="region" aria-roledescription="carousel" aria-label="Block attendance date cards" className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-3xl border border-border/80 bg-card p-4 shadow-sm" style={{ touchAction: 'pan-y', scrollbarGutter: 'stable', overscrollBehaviorY: 'contain' }}>
        <div className="mb-2 flex items-center gap-2"><span className="grid h-8 w-8 place-items-center rounded-xl bg-primary/10 text-primary"><CalendarDays className="h-4 w-4" /></span><div className="min-w-0"><span className="block text-[9px] font-black uppercase tracking-widest text-muted-foreground">Block Logbook</span><span className="text-xs font-extrabold text-foreground">{displayDate(selectedDate)}</span></div><span className="ml-auto rounded-full border border-primary/20 bg-primary/10 px-2.5 py-1 text-[9px] font-extrabold tracking-wide text-primary">{selectedDate === today ? 'TODAY' : isFuture ? 'UPCOMING' : 'PAST'}</span></div>
        <div className="space-y-1.5" aria-label="Attendance dates">{dateCards.map(date => date !== selectedDate ? renderNeighborDate(date) : <motion.div key={date} ref={selectedDateCardRef} data-logbook-date={date} initial={{ opacity: 0.9, scale: 0.99 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.18, ease: 'easeOut' }} className="relative z-10 my-2 min-h-[12rem] rounded-2xl border border-primary/45 bg-background/55 p-3 shadow-md shadow-primary/10">
            {isFuture && <p className="mb-2 rounded-lg border border-amber-500/20 bg-amber-500/5 px-2.5 py-2 text-[10px] font-semibold text-amber-700 dark:text-amber-300">Future placement preview only. Attendance can be marked on or after the date.</p>}
            {activePlacements.length === 0 ? <section className="flex min-h-[13rem] flex-col items-center justify-center rounded-xl border border-border/70 bg-card/70 p-4 text-center"><ClipboardCheck className="mx-auto h-7 w-7 text-primary" /><h2 className="mt-2 text-sm font-extrabold text-foreground">No Block Posting scheduled</h2><p className="mt-1 text-xs text-muted-foreground">No placement is assigned for {displayDate(selectedDate)}.</p><button type="button" onClick={() => setSettingsOpen(true)} className="mt-3 rounded-xl bg-primary px-4 py-2.5 text-xs font-extrabold text-primary-foreground">Open Logbook Settings</button></section> : activePlacements.map(({ placement, postingScheduled, rosterRules }) => {
              const department = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === placement.departmentId)!;
              const postingValue = attendance[blockAttendanceKey(placement.id, selectedDate, 'posting')]?.status;
              const rosterValue = attendance[blockAttendanceKey(placement.id, selectedDate, 'roster-duty')]?.status;
              const currentPercentage = progress.find(item => item.departmentId === placement.departmentId)?.currentPercentage ?? 0;
              return <div key={placement.id} className="space-y-2">
                {postingScheduled && <BlockAttendanceCard department={department.name} sessionLabel="Departmental posting" dateStr={selectedDate} value={postingValue} currentPercentage={currentPercentage} preferredPercentage={preferredPercentage} disabled={isFuture} onChange={value => mark(placement.id, 'posting', value)} />}
                {rosterRules.map(rule => <BlockAttendanceCard key={rule.id} department={department.name} sessionLabel="Roster Duty" dateStr={selectedDate} value={rosterValue} currentPercentage={currentPercentage} preferredPercentage={preferredPercentage} disabled={isFuture} onChange={value => mark(placement.id, 'roster-duty', value)} />)}
              </div>;
            })}
        </motion.div>)}</div>
        <p className="mt-2 text-center text-[9px] font-medium text-muted-foreground">Scroll to expand another date · Tap outside to return to today</p>
      </div>
    </div>
    <button type="button" onClick={() => setLocation('/')} aria-label="Back to Home" className="fixed left-1/2 z-30 inline-flex h-10 -translate-x-1/2 items-center gap-1.5 rounded-full border border-primary/30 bg-card/95 px-4 text-[10px] font-extrabold text-foreground shadow-lg shadow-black/10 backdrop-blur-md transition-transform active:scale-95" style={{ bottom: 'calc(var(--app-bottom-nav-height) + env(safe-area-inset-bottom) + 0.4rem)' }}><ArrowLeft className="h-4 w-4 text-primary" />Home</button>

    <ModalSheet open={settingsOpen} onClose={() => { setSettingsOpen(false); setMessage(''); setOverlapWarning([]); setPendingPlacement(null); setPlacementToDelete(null); }} ariaLabel="Logbook Settings" labelledBy="block-settings-title" maxWidth="max-w-xl" header={<div className="text-center"><h2 id="block-settings-title" className="text-sm font-extrabold text-foreground">Logbook Settings</h2><p className="mt-1 text-[10px] text-muted-foreground">Department placements and Roster Duty Attendances</p></div>} bodyClassName="space-y-4 p-4 text-left sm:p-5">
      <section className="space-y-2"><div className="flex items-center justify-between"><h3 className="text-xs font-extrabold text-foreground">Department placements</h3><span className="rounded-full bg-primary/10 px-2 py-1 text-[9px] font-extrabold text-primary">{config.placements.length}</span></div>{config.placements.map(placement => {
        const department = BLOCK_POSTING_DEPARTMENTS.find(item => item.id === placement.departmentId)!;
        const rosterSummary = !placement.rosterDutyEnabled ? 'Off' : placement.rosterDutyEveryDay ? 'Every day' : placement.rosterDutyRules.length ? placement.rosterDutyRules.map(rule => weekdays[rule.weekday].slice(0, 3)).join(', ') : 'Set days';
        return <div key={placement.id} className="rounded-xl border border-border/70 bg-background/60 p-3">
          <div className="flex items-start justify-between gap-3"><div><strong className="block text-xs text-foreground">{department.name}</strong><span className="text-[10px] text-muted-foreground">{displayDate(placement.startDate)} – {displayDate(placement.endDate)}</span></div><div className="flex shrink-0 items-center gap-1"><button type="button" aria-label={`Edit ${department.name} placement dates`} onClick={() => { setEditingPeriodId(editingPeriodId === placement.id ? null : placement.id); setPeriodDraft({ departmentId: placement.departmentId, startDate: placement.startDate, endDate: placement.endDate }); setPendingPeriodEdit(null); setRosterMessage(''); }} className="grid h-8 w-8 place-items-center rounded-lg border border-border text-muted-foreground hover:text-primary"><Pencil className="h-3.5 w-3.5" /></button><button type="button" aria-label={`Delete ${department.name} placement`} onClick={() => setPlacementToDelete(placement)} className="grid h-8 w-8 place-items-center rounded-lg border border-destructive/25 text-destructive hover:bg-destructive/10"><Trash2 className="h-3.5 w-3.5" /></button><span className="rounded-full bg-primary/10 px-2 py-1 text-[9px] font-extrabold uppercase text-primary">Block</span></div></div>
          {placementToDelete?.id === placement.id && <div role="group" aria-label={`Confirm deletion of ${department.name}`} className="mt-3 space-y-2 rounded-lg border border-destructive/25 bg-destructive/5 p-2.5"><p className="text-[10px] leading-relaxed text-foreground">Delete this placement, its Roster Duty schedule, and all attendance marks saved for it? Other placements and Academic/Clinical records will stay. This cannot be undone.</p><div className="flex gap-2"><button type="button" onClick={() => setPlacementToDelete(null)} className="flex-1 rounded-lg border border-border px-3 py-2 text-[10px] font-bold text-foreground">Keep placement</button><button type="button" onClick={() => removePlacement(placement)} className="flex-1 rounded-lg bg-destructive px-3 py-2 text-[10px] font-extrabold text-destructive-foreground">Delete placement</button></div></div>}
          {editingPeriodId === placement.id && <div className="mt-3 space-y-2 rounded-lg border border-primary/20 bg-primary/5 p-2.5"><label className="block text-[9px] font-bold text-muted-foreground">Department<select value={periodDraft.departmentId} onChange={event => setPeriodDraft(current => ({ ...current, departmentId: event.target.value }))} className={`${inputClass} block-posting-date mt-1`}>{BLOCK_POSTING_DEPARTMENTS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><div className="grid grid-cols-2 gap-2"><label className="block min-w-0 text-[9px] font-bold text-muted-foreground">Start date<input type="date" value={periodDraft.startDate} onChange={event => { setPeriodDraft(current => ({ ...current, startDate: event.target.value })); setPendingPeriodEdit(null); }} className={`${inputClass} block-posting-date mt-1`} /></label><label className="block min-w-0 text-[9px] font-bold text-muted-foreground">Finish date<input type="date" value={periodDraft.endDate} onChange={event => { setPeriodDraft(current => ({ ...current, endDate: event.target.value })); setPendingPeriodEdit(null); }} className={`${inputClass} block-posting-date mt-1`} /></label></div><div className="flex gap-2"><button type="button" onClick={() => savePlacementPeriod(placement)} className="flex-1 rounded-lg bg-primary px-3 py-2 text-[10px] font-extrabold text-primary-foreground">Save dates</button><button type="button" onClick={() => { setEditingPeriodId(null); setPendingPeriodEdit(null); setRosterMessage(''); }} className="rounded-lg border border-border px-3 py-2 text-[10px] font-bold">Cancel</button></div>{pendingPeriodEdit?.placementId === placement.id && <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 p-2 text-[9px] font-semibold text-amber-800 dark:text-amber-200">Overlap with: {pendingPeriodEdit.overlaps.join('; ')}<button type="button" onClick={() => savePlacementPeriod(placement, true)} className="mt-2 block w-full rounded-md bg-amber-600 px-2 py-1.5 font-extrabold text-white">Save overlapping dates anyway</button></div>}</div>}
          <details className="group mt-3 border-t border-border/60 pt-3">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg text-left [&::-webkit-details-marker]:hidden">
              <span className="min-w-0"><strong className="block text-[11px] text-foreground">Roster Duty Attendances</strong><span className="block text-[9px] text-muted-foreground">{rosterSummary}</span></span>
              <span aria-hidden="true" className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[9px] font-extrabold text-amber-800 dark:text-amber-200">{placement.rosterDutyEnabled ? 'Edit' : 'Set up'} <span className="ml-1 inline-block transition-transform group-open:rotate-180">⌄</span></span>
            </summary>
            <p className="mt-2 text-[9px] leading-relaxed text-muted-foreground">Roster Duty can be configured for this placement only.</p>
            <button type="button" onClick={() => { setRosterSettingsPlacementId(placement.id); setRosterMessage(''); setEditingRosterRule(null); }} className="mt-2 w-full rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[9px] font-extrabold text-amber-800 dark:text-amber-200">{placement.rosterDutyEnabled ? 'Edit Roster Duty schedule' : 'Set up Roster Duty schedule'}</button>
          </details>
        </div>;
      })}</section>
      {rosterMessage && <p role="alert" className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">{rosterMessage}</p>}
      <section className="rounded-xl border border-primary/20 bg-primary/5 p-3"><button type="button" onClick={() => { setAddPlacementOpen(open => !open); setMessage(''); setOverlapWarning([]); setPendingPlacement(null); }} className="w-full text-left text-xs font-extrabold text-primary">{addPlacementOpen ? '− Cancel adding placement' : '+ Add next department placement'}</button>{addPlacementOpen && <div className="mt-3"><PlacementFields draft={draft} onChange={value => { setDraft(value); setMessage(''); setOverlapWarning([]); setPendingPlacement(null); }} idPrefix="add" />{message && <p role="alert" className="mt-2 rounded-lg bg-amber-500/10 p-2 text-[10px] font-semibold text-amber-800 dark:text-amber-200">{message}{overlapWarning.length > 0 && <span className="mt-1 block">Overlapping placements: {overlapWarning.join('; ')}</span>}</p>}<button type="button" onClick={() => pendingPlacement ? commitPlacement(pendingPlacement) : startPlacement(draft, false)} className="mt-3 w-full rounded-xl bg-primary px-4 py-2.5 text-xs font-extrabold text-primary-foreground">{pendingPlacement ? 'Add despite overlap' : 'Save placement'}</button></div>}</section>
      <p className="text-[9px] leading-relaxed text-muted-foreground">Dates that overlap another department are allowed after warning. Each department’s attendance and progress remain independent.</p>
    </ModalSheet>

    <ModalSheet open={Boolean(rosterSettingsPlacement)} onClose={() => { setRosterSettingsPlacementId(null); setEditingRosterRule(null); setRosterMessage(''); }} ariaLabel="Edit Roster Duty schedule" maxWidth="max-w-lg" header={<div className="text-center"><h2 className="text-sm font-extrabold text-foreground">Roster Duty Attendances</h2><p className="mt-1 text-[10px] text-muted-foreground">{rosterSettingsPlacement ? BLOCK_POSTING_DEPARTMENTS.find(item => item.id === rosterSettingsPlacement.departmentId)?.name : ''}</p></div>} bodyClassName="space-y-3 p-4 text-left">
      {rosterSettingsPlacement && <>
        <label className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-background p-3"><span><strong className="block text-xs text-foreground">Enable Roster Duty</strong><span className="text-[10px] text-muted-foreground">Add a second attendance mark on configured days.</span></span><input type="checkbox" checked={rosterSettingsPlacement.rosterDutyEnabled} onChange={event => { const enabled = event.target.checked; updateConfig(current => ({ ...current, placements: current.placements.map(item => item.id === rosterSettingsPlacement.id ? { ...item, rosterDutyEnabled: enabled } : item) })); void recordDashboardActivity(`${enabled ? 'Enabled' : 'Disabled'} ${BLOCK_POSTING_DEPARTMENTS.find(item => item.id === rosterSettingsPlacement.departmentId)?.name || 'Department'} Roster Duty attendance`, 'edit'); }} className="h-4 w-4 accent-primary" /></label>
        {rosterSettingsPlacement.rosterDutyEnabled && <>
          <label className="flex items-center gap-2 rounded-lg border border-amber-500/20 bg-amber-500/5 px-2.5 py-2 text-[10px] font-bold text-foreground"><input type="checkbox" checked={rosterSettingsPlacement.rosterDutyEveryDay} onChange={event => setRosterEveryDay(rosterSettingsPlacement.id, event.target.checked)} className="h-4 w-4 accent-primary" />Every day during this placement</label>
          {rosterSettingsPlacement.rosterDutyEveryDay ? <div className="space-y-2 rounded-lg border border-amber-500/20 bg-amber-500/5 p-2.5"><p className="text-[9px] leading-relaxed text-muted-foreground">One Roster Duty attendance is planned on every date from {displayDate(rosterSettingsPlacement.startDate)} through {displayDate(rosterSettingsPlacement.endDate)}.</p><div className="grid grid-cols-2 gap-2"><label className="min-w-0 text-[9px] font-bold text-muted-foreground">From<input type="time" value={rosterSettingsPlacement.rosterDutyDailyStartTime} onChange={event => updateDailyRosterTime(rosterSettingsPlacement.id, 'rosterDutyDailyStartTime', event.target.value)} className={`${inputClass} mt-1 px-2 text-[10px]`} /></label><label className="min-w-0 text-[9px] font-bold text-muted-foreground">To<input type="time" value={rosterSettingsPlacement.rosterDutyDailyEndTime} onChange={event => updateDailyRosterTime(rosterSettingsPlacement.id, 'rosterDutyDailyEndTime', event.target.value)} className={`${inputClass} mt-1 px-2 text-[10px]`} /></label></div>{(!rosterSettingsPlacement.rosterDutyDailyStartTime || !rosterSettingsPlacement.rosterDutyDailyEndTime || rosterSettingsPlacement.rosterDutyDailyStartTime >= rosterSettingsPlacement.rosterDutyDailyEndTime) && <p className="text-[9px] font-semibold text-amber-700 dark:text-amber-300">Enter a valid time range to schedule daily attendance.</p>}</div> : <>
            {rosterSettingsPlacement.rosterDutyRules.map(rule => <div key={rule.id} className="rounded-lg border border-border/70 bg-background p-2"><div className="flex items-center gap-2"><span className="min-w-0 flex-1 text-[10px] font-semibold text-foreground">{weekdays[rule.weekday]} · {rule.startTime}–{rule.endTime}</span><button type="button" onClick={() => setEditingRosterRule({ placementId: rosterSettingsPlacement.id, ruleId: rule.id, weekday: rule.weekday, startTime: rule.startTime, endTime: rule.endTime })} className="rounded-md p-1 text-muted-foreground hover:text-primary" aria-label={`Edit ${weekdays[rule.weekday]} roster period`}><Pencil className="h-3.5 w-3.5" /></button><button type="button" onClick={() => { updateConfig(current => ({ ...current, placements: current.placements.map(item => item.id === rosterSettingsPlacement.id ? { ...item, rosterDutyRules: item.rosterDutyRules.filter(candidate => candidate.id !== rule.id) } : item) })); if (editingRosterRule?.ruleId === rule.id) setEditingRosterRule(null); }} className="rounded-md p-1 text-muted-foreground hover:text-destructive" aria-label={`Remove ${weekdays[rule.weekday]} roster period`}><Trash2 className="h-3.5 w-3.5" /></button></div>{editingRosterRule?.ruleId === rule.id && <div className="mt-2 grid grid-cols-[1.1fr_1fr_1fr] gap-2"><label className="min-w-0 text-[9px] font-bold text-muted-foreground">Day<select value={editingRosterRule.weekday} onChange={event => setEditingRosterRule(current => current ? { ...current, weekday: Number(event.target.value) } : current)} className={`${inputClass} mt-1 px-2 text-[10px]`}>{weekdays.map((day, index) => <option key={day} value={index} disabled={rosterSettingsPlacement.rosterDutyRules.some(item => item.id !== rule.id && item.weekday === index)}>{day}</option>)}</select></label><label className="min-w-0 text-[9px] font-bold text-muted-foreground">From<input type="time" value={editingRosterRule.startTime} onChange={event => setEditingRosterRule(current => current ? { ...current, startTime: event.target.value } : current)} className={`${inputClass} mt-1 px-2 text-[10px]`} /></label><label className="min-w-0 text-[9px] font-bold text-muted-foreground">To<input type="time" value={editingRosterRule.endTime} onChange={event => setEditingRosterRule(current => current ? { ...current, endTime: event.target.value } : current)} className={`${inputClass} mt-1 px-2 text-[10px]`} /></label><div className="col-span-3 flex gap-2"><button type="button" onClick={saveRosterRule} className="flex-1 rounded-lg bg-primary px-2 py-2 text-[10px] font-extrabold text-primary-foreground">Save duty period</button><button type="button" onClick={() => setEditingRosterRule(null)} className="rounded-lg border border-border px-3 py-2 text-[10px] font-bold">Cancel</button></div></div>}</div>)}
            <div className="grid grid-cols-3 gap-1.5"><label className="min-w-0 text-[9px] font-bold text-muted-foreground">Duty day<select value={rosterSettingsPlacement.rosterDutyRules.some(rule => rule.weekday === rosterDraft.weekday) ? Math.max(0, weekdays.findIndex((_, index) => !rosterSettingsPlacement.rosterDutyRules.some(rule => rule.weekday === index))) : rosterDraft.weekday} onChange={event => setRosterDraft(current => ({ ...current, weekday: Number(event.target.value) }))} className={`${inputClass} mt-1 !px-1 text-[9px]`}>{weekdays.map((day, index) => <option key={day} value={index} disabled={rosterSettingsPlacement.rosterDutyRules.some(rule => rule.weekday === index)}>{day}</option>)}</select></label><label className="min-w-0 text-[9px] font-bold text-muted-foreground">From<input type="time" value={rosterDraft.startTime} onChange={event => setRosterDraft(current => ({ ...current, startTime: event.target.value }))} className={`${inputClass} mt-1 !px-1 !py-0 text-[9px]`} /></label><label className="min-w-0 text-[9px] font-bold text-muted-foreground">To<input type="time" value={rosterDraft.endTime} onChange={event => setRosterDraft(current => ({ ...current, endTime: event.target.value }))} className={`${inputClass} mt-1 !px-1 !py-0 text-[9px]`} /></label></div>
            <button type="button" disabled={rosterSettingsPlacement.rosterDutyRules.length >= weekdays.length} onClick={() => addRosterRule(rosterSettingsPlacement.id)} className="w-full rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[10px] font-extrabold text-amber-800 disabled:opacity-40 dark:text-amber-200">+ Add another roster day and period</button>
          </>}
        </>}
        {rosterMessage && <p role="alert" className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">{rosterMessage}</p>}
        <button type="button" onClick={() => setRosterSettingsPlacementId(null)} className="action-button action-button--neutral w-full">Done</button>
      </>}
    </ModalSheet>

    <ModalSheet open={progressOpen} onClose={() => setProgressOpen(false)} ariaLabel="Block Posting Progress" labelledBy="block-progress-title" maxWidth="max-w-xl" header={<div className="text-center"><span className="mx-auto mb-1 grid h-8 w-8 place-items-center rounded-xl bg-primary/10 text-primary"><BarChart3 className="h-4 w-4" /></span><h2 id="block-progress-title" className="text-sm font-extrabold text-foreground">Block Progress</h2><p className="mt-1 text-[10px] text-muted-foreground">By department · attendance target {preferredPercentage}%</p></div>} bodyClassName="space-y-3 p-4 text-left sm:p-5">
      {progress.length === 0 ? <p className="py-6 text-center text-xs text-muted-foreground">Add a department placement to see its progress.</p> : [...progress].sort((a, b) => {
        const placementsFor = (departmentId: string) => config.placements.filter(placement => placement.departmentId === departmentId);
        const placementState = (departmentId: string) => {
          const related = placementsFor(departmentId);
          if (related.some(placement => placementIsActive(placement, today))) return { rank: 0, date: '' };
          const previous = related.filter(placement => placement.endDate < today).map(placement => placement.endDate).sort().at(-1);
          if (previous) return { rank: 1, date: previous };
          const next = related.filter(placement => placement.startDate > today).map(placement => placement.startDate).sort()[0] || '';
          return { rank: 2, date: next };
        };
        const left = placementState(a.departmentId); const right = placementState(b.departmentId);
        return left.rank - right.rank || (left.rank === 1 ? right.date.localeCompare(left.date) : left.date.localeCompare(right.date));
      }).map(item => {
        const relatedPlacements = config.placements.filter(placement => placement.departmentId === item.departmentId);
        const isActivePlacement = relatedPlacements.some(placement => placementIsActive(placement, today));
        const isFinishedPlacement = !isActivePlacement && relatedPlacements.length > 0 && relatedPlacements.every(placement => placement.endDate < today);
        const futureAdvisor = blockProgressAdvisor(item, preferredPercentage);
        const onTarget = item.currentPercentage >= preferredPercentage;
        const departmentRosterHistory = rosterHistory.filter(history => history.departmentId === item.departmentId);
        const rosterHistoryRows = departmentRosterHistory.map(history => <div key={history.key} className="flex items-center justify-between gap-2 text-[10px]"><span className="min-w-0 truncate font-semibold text-foreground">{displayDate(history.date)}</span><span className={history.status === 'attended' ? 'font-bold text-emerald-600 dark:text-emerald-300' : history.status === 'missed' ? 'font-bold text-rose-600 dark:text-rose-300' : 'font-bold text-amber-600 dark:text-amber-300'}>{history.status === 'attended' ? 'Attended' : history.status === 'missed' ? 'Missed' : 'Holiday'}</span></div>);
        return <section key={item.departmentId} className={`relative overflow-hidden rounded-2xl border border-border/80 bg-gradient-to-br from-card via-card to-primary/[0.04] shadow-sm ${isFinishedPlacement ? 'p-2.5' : 'p-3.5'}`}>
          <div className="flex items-start justify-between gap-3"><div className="min-w-0"><span className="mb-1 inline-flex rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-[8px] font-black uppercase tracking-wide text-primary">Block department</span><h3 className="break-words text-sm font-extrabold text-foreground">{item.departmentName}</h3></div><div className={`shrink-0 rounded-xl border text-right ${isFinishedPlacement ? 'px-2 py-1' : 'px-2.5 py-1.5'} ${onTarget ? 'border-emerald-500/25 bg-emerald-500/10' : 'border-rose-500/25 bg-rose-500/10'}`}><strong className={`block font-black ${isFinishedPlacement ? 'text-base' : 'text-lg'} ${onTarget ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'}`}>{item.currentPercentage.toFixed(0)}%</strong><span className="block text-[8px] font-bold uppercase tracking-wide text-muted-foreground">current</span></div></div>
          <div className={isFinishedPlacement ? 'mt-2' : 'mt-3'}><div className="mb-1 flex items-center justify-between text-[9px] font-bold text-muted-foreground"><span>Attendance progress</span><span>{item.conducted} of {item.planned} planned</span></div><div className={`relative overflow-hidden rounded-full bg-muted ${isFinishedPlacement ? 'h-2' : 'h-2.5'}`}><i className={`block h-full rounded-full transition-[width] duration-500 ${onTarget ? 'bg-emerald-500' : 'bg-rose-500'}`} style={{ width: `${Math.min(100, item.currentPercentage)}%` }} /><span aria-hidden="true" className="absolute inset-y-0 w-0.5 bg-foreground/70" style={{ left: `${Math.min(99, Math.max(0, preferredPercentage))}%` }} /></div>{!isFinishedPlacement && <span className="mt-1 block text-right text-[8px] text-muted-foreground">Target marker · {preferredPercentage}%</span>}</div>
          <div className={`grid grid-cols-3 gap-2 ${isFinishedPlacement ? 'mt-2' : 'mt-3'}`}><div className={`rounded-xl border border-border/70 bg-background/70 ${isFinishedPlacement ? 'px-1.5 py-1.5' : 'px-2 py-2'}`}><span className="block text-[8px] font-bold uppercase tracking-wide text-muted-foreground">Attended</span><strong className="mt-0.5 block text-sm font-black text-emerald-600 dark:text-emerald-300">{item.attended}</strong></div><div className={`rounded-xl border border-border/70 bg-background/70 ${isFinishedPlacement ? 'px-1.5 py-1.5' : 'px-2 py-2'}`}><span className="block text-[8px] font-bold uppercase tracking-wide text-muted-foreground">Missed</span><strong className="mt-0.5 block text-sm font-black text-rose-600 dark:text-rose-300">{item.missed}</strong></div><div className={`rounded-xl border border-border/70 bg-background/70 ${isFinishedPlacement ? 'px-1.5 py-1.5' : 'px-2 py-2'}`}><span className="block text-[8px] font-bold uppercase tracking-wide text-muted-foreground">Remaining</span><strong className="mt-0.5 block text-sm font-black text-foreground">{item.remaining}</strong></div></div>
          {isActivePlacement && <><div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-primary/15 bg-primary/5 px-2.5 py-2 text-[9px]"><span className="font-semibold text-muted-foreground">Predicted maximum</span><strong className="text-sm font-black text-primary">{item.predictedMaximum.toFixed(0)}%</strong></div><div className={`mt-3 rounded-xl border p-3 ${futureAdvisor.tone}`}><div className="flex flex-wrap items-center justify-between gap-1.5"><span className="text-[10px] font-extrabold">Future attendance advisor</span><span className="rounded-full border border-current/20 bg-background/60 px-2 py-0.5 text-[8px] font-black uppercase tracking-wide">{futureAdvisor.label}</span></div><p className="mt-1.5 text-[10px] font-semibold leading-snug">{futureAdvisor.message}</p><div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[9px]"><span className="font-extrabold">{futureAdvisor.forecast}</span><span>Target {preferredPercentage}%</span></div><p className="mt-2 border-t border-current/10 pt-2 text-[9px] text-muted-foreground">Assuming all remaining planned sessions are attended: <b className="text-foreground">{item.predictedMaximum.toFixed(0)}% maximum.</b></p></div></>}
          {isActivePlacement && <p className="mt-2 text-[9px] leading-relaxed text-muted-foreground">Includes this department’s roster-duty marks on configured days.</p>}
          {departmentRosterHistory.length > 0 && (isFinishedPlacement ? <details className="mt-2 rounded-xl border border-amber-500/20 bg-amber-500/5 p-2.5"><summary className="cursor-pointer text-[10px] font-extrabold text-foreground">Roster Duty history ({departmentRosterHistory.length})</summary><div className="mt-2 space-y-1.5">{rosterHistoryRows}</div></details> : <div className="mt-3 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3"><h4 className="text-[10px] font-extrabold text-foreground">Roster Duty attendance history</h4><p className="mb-2 mt-1 text-[9px] text-muted-foreground">Past marks stay visible if a roster day is later changed or removed.</p><div className="space-y-1.5">{rosterHistoryRows}</div></div>)}
        </section>;
      })}
    </ModalSheet>
  </Layout>;
}
