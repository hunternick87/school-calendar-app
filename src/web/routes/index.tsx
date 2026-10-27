import { createFileRoute } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, Copy, ExternalLink, Link2, MapPin, CirclePlus, CircleCheckBig, ListTodo, Menu as MenuIcon, MoreVertical, Plus, RefreshCw, Search, Settings, ShieldCheck, SquarePen, Trash2, Unplug, UsersRound, X } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTheme, type UserTheme } from '../components/theme-provider'
import { authClient } from '../auth-client'

export const Route = createFileRoute('/')({
  // This only seeds the first render; the browser corrects it to the viewer's
  // local calendar date after hydration.
  loader: () => ({ today: isoOf(new Date()) }),
  component: Home,
})

type ItemType = 'Assignment' | 'Test' | 'Project' | 'Class Note'
type View = 'month' | 'week' | 'day' | 'schedule'
type ChecklistEntry = { id: string; title: string; done: boolean }
type Milestone = ChecklistEntry & { date: string }

type CourseMeeting = {
  id: string
  day: number
  label: string
  room: string
  start: number
  end: number
}

type Course = {
  id: string
  code: string
  name: string
  color: string
  meetings: CourseMeeting[]
  semesterId?: string
  external?: boolean
}

type Item = {
  id: string
  title: string
  courseId: string
  date: string
  minutes: number | null
  type: ItemType
  done: boolean
  notes: string
  external?: boolean
  endMinutes?: number | null
  location?: string
  sourceUrl?: string
  // Optional so old planner snapshots remain valid. These are normalized as
  // they load, then saved back in the richer format.
  studyTopics?: string
  studyTasks?: ChecklistEntry[]
  weight?: string
  startDate?: string
  milestones?: Milestone[]
}

type CalendarItem = Item & { milestone?: Milestone; project?: Item }

type GoogleCalendarSummary = { id: string; summary: string; backgroundColor?: string; primary?: boolean; selected?: boolean }
type GoogleEventPayload = { id: string; summary?: string; description?: string; location?: string; htmlLink?: string; calendarId: string; calendarName: string; color: string; start?: { date?: string; dateTime?: string }; end?: { date?: string; dateTime?: string } }

type Meeting = { course: Course; session: CourseMeeting; date: Date; start: number; end: number }
type SemesterBreak = { id: string; name: string; start: string; end: string }
// A semester runs from the week containing `start` through its teaching and
// finals weeks. Courses belong to exactly one semester.
type Semester = { id: string; name: string; start: string; teachingWeeks: number; finalsWeeks: number }
// The single-semester fields are only read from older saved planners, which
// are migrated into `semesters` as they load.
type LegacyPrefs = { semesterStart?: string; teachingWeeks?: number; finalsWeeks?: number }
type Prefs = { weekStart: number; weekends: boolean; semesters: Semester[]; breaks: SemesterBreak[] }
type ManualSchedule = { id: string; name: string; courses: Course[] }
type PlannerSnapshot = { courses: Course[]; items: Item[]; prefs: Prefs; manualSchedules?: ManualSchedule[] }
type SharedSchedule = { userId: string; name: string; courses: Course[]; semesters?: Semester[]; weekStart?: number }
type SharedRecipient = { userId: string; name: string }

type GoogleCalendarData = { calendars: GoogleCalendarSummary[]; events: GoogleEventPayload[] }

const fetchGoogleEvents = async (): Promise<GoogleCalendarData> => {
  const response = await fetch('/api/google-calendar/events', { credentials: 'include' })
  if (!response.ok) throw new Error('Could not load Google Calendar events')
  return response.json() as Promise<GoogleCalendarData>
}

const fetchSharedSchedules = async (): Promise<{ incoming: SharedSchedule[]; outgoing: SharedRecipient[] }> => {
  const response = await fetch('/api/class-schedules', { credentials: 'include' })
  if (!response.ok) throw new Error('Could not load shared schedules')
  return response.json() as Promise<{ incoming: SharedSchedule[]; outgoing: SharedRecipient[] }>
}

const fetchPlanner = async (): Promise<{ data: PlannerSnapshot | null }> => {
  const response = await fetch('/api/planner', { credentials: 'include' })
  if (!response.ok) throw new Error('Could not load your planner')
  return response.json() as Promise<{ data: PlannerSnapshot | null }>
}

/* ---------- date + format helpers ---------- */

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
const WEEKDAY_INITIALS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const ITEM_TYPES: ItemType[] = ['Assignment', 'Test', 'Project', 'Class Note']
const HOUR_HEIGHT = 48

const pad = (n: number) => String(n).padStart(2, '0')
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parseISO = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y!, m! - 1, d!) }
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, 1)
const startOfWeek = (d: Date, weekStart: number) => addDays(d, -(((d.getDay() - weekStart) + 7) % 7))
const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86400000)
const timeInputValue = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`
const minutesOf = (v: string) => { const [h, m] = v.split(':').map(Number); return (h! * 60) + m! }
const detailId = () => `detail-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

function normalizeItem(item: Item): Item {
  if (item.type === 'Class Note') return { ...item, done: false }
  if (item.type === 'Test') return { ...item, studyTopics: item.studyTopics ?? '', studyTasks: item.studyTasks ?? [], weight: item.weight ?? '' }
  if (item.type === 'Project') return { ...item, startDate: item.startDate ?? '', milestones: item.milestones ?? [] }
  return item
}

/* ---------- semesters ---------- */

// Planners saved before multiple semesters existed migrate into this id, so
// their courses and the semester they belong to always line up.
const DEFAULT_SEMESTER_ID = 'semester-default'

function semesterName(start: string) {
  const date = parseISO(start)
  const season = date.getMonth() >= 6 ? 'Fall' : date.getMonth() >= 4 ? 'Summer' : 'Spring'
  return `${season} ${date.getFullYear()}`
}

function newSemester(start: string): Semester {
  return { id: `semester-${Date.now()}`, name: semesterName(start), start, teachingWeeks: 15, finalsWeeks: 1 }
}

// Classes meet from the semester's first day through the end of its final week.
function semesterRange(semester: Semester, weekStart: number) {
  const firstWeek = startOfWeek(parseISO(semester.start), weekStart)
  const weeks = Math.max(1, semester.teachingWeeks) + Math.max(0, semester.finalsWeeks)
  return { start: semester.start, firstWeek: isoOf(firstWeek), end: isoOf(addDays(firstWeek, (weeks * 7) - 1)) }
}

const sortedSemesters = (semesters: Semester[]) => [...semesters].sort((a, b) => a.start.localeCompare(b.start))

function semesterOn(iso: string, semesters: Semester[], weekStart: number) {
  return sortedSemesters(semesters).find(semester => {
    const range = semesterRange(semester, weekStart)
    return iso >= range.start && iso <= range.end
  })
}

// The semester in progress, or once it ends, the next one. After the last
// semester finishes it stays current so the planner never goes empty.
function currentSemester(prefs: Prefs, today: Date) {
  const iso = isoOf(today)
  const sorted = sortedSemesters(prefs.semesters)
  return semesterOn(iso, sorted, prefs.weekStart)
    ?? sorted.find(semester => semester.start > iso)
    ?? sorted[sorted.length - 1]
}

function semesterStatus(semester: Semester, current: Semester | undefined, today: Date, weekStart: number) {
  if (semester.id === current?.id) return 'Current'
  return semesterRange(semester, weekStart).end < isoOf(today) ? 'Past' : 'Upcoming'
}

function normalizePrefs(current: Prefs, stored: Partial<Prefs> & LegacyPrefs): Prefs {
  const { semesterStart, teachingWeeks, finalsWeeks, ...rest } = stored
  const merged = { ...current, ...rest }
  if (Array.isArray(stored.semesters) && stored.semesters.length > 0) return merged
  const start = semesterStart ?? current.semesters[0]?.start ?? isoOf(new Date())
  return { ...merged, semesters: [{ id: DEFAULT_SEMESTER_ID, name: semesterName(start), start, teachingWeeks: teachingWeeks ?? 15, finalsWeeks: finalsWeeks ?? 1 }] }
}

function projectProgress(item: Item) {
  const milestones = item.milestones ?? []
  const complete = milestones.filter(milestone => milestone.done).length
  return { complete, total: milestones.length, percent: milestones.length ? Math.round((complete / milestones.length) * 100) : 0 }
}

function timeLabel(m: number) {
  const hour = Math.floor(m / 60) % 24
  const minute = m % 60
  const suffix = hour >= 12 ? 'PM' : 'AM'
  const h12 = hour % 12 === 0 ? 12 : hour % 12
  return minute === 0 ? `${h12} ${suffix}` : `${h12}:${pad(minute)} ${suffix}`
}

// Chip text flips to dark ink on light course colors so every course stays readable.
function ink(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  return ((r * 299) + (g * 587) + (b * 114)) / 1000 > 150 ? '#1f1f1f' : '#ffffff'
}

/* ---------- course colors ---------- */

const PALETTE = ['#039be5', '#d93025', '#0b8043', '#8e24aa', '#ef6c00', '#3f51b5', '#f6bf26', '#33b679', '#e67c73', '#616161']

/* ---------- app shell ---------- */

type Rect = { top: number; left: number; bottom: number; right: number; width: number; height: number }
type Popup =
  | { kind: 'item'; rect: Rect; item: CalendarItem }
  | { kind: 'meeting'; rect: Rect; meeting: Meeting }
  | { kind: 'day'; rect: Rect; date: Date }

type CalendarProps = {
  today: Date
  cursor: Date
  prefs: Prefs
  itemsByDate: Map<string, CalendarItem[]>
  courseById: Map<string, Course>
  meetingsOn: (date: Date) => Meeting[]
  onCreate: (date: Date, minutes: number | null) => void
  onOpenItem: (item: CalendarItem, el: HTMLElement) => void
  onOpenMeeting: (meeting: Meeting, el: HTMLElement) => void
  onOpenDay: (date: Date, el: HTMLElement) => void
  onPickDay: (date: Date, view?: View) => void
  onShift: (direction: number) => void
  showSemesterWeeks: boolean
}

const rectOf = (el: HTMLElement): Rect => {
  const r = el.getBoundingClientRect()
  return { top: r.top, left: r.left, bottom: r.bottom, right: r.right, width: r.width, height: r.height }
}

function Home() {
  const { today: serverTodayIso } = Route.useLoaderData()
  const [todayIso, setTodayIso] = useState(serverTodayIso)
  const today = useMemo(() => parseISO(todayIso), [todayIso])

  const [courses, setCourses] = useState<Course[]>([])
  const [items, setItems] = useState<Item[]>([])
  const [storageReady, setStorageReady] = useState(false)
  const [hiddenCourses, setHiddenCourses] = useState<string[]>([])
  const [hiddenTypes, setHiddenTypes] = useState<ItemType[]>([])
  const [showClasses, setShowClasses] = useState(true)
  const [showDone, setShowDone] = useState(true)
  const [showSemesterWeeks, setShowSemesterWeeks] = useState(true)
  const [prefs, setPrefs] = useState<Prefs>({ weekStart: 0, weekends: true, semesters: [{ id: DEFAULT_SEMESTER_ID, name: semesterName(serverTodayIso), start: serverTodayIso, teachingWeeks: 15, finalsWeeks: 1 }], breaks: [] })
  const [boardSemesterId, setBoardSemesterId] = useState<string | null>(null)

  const [mode, setMode] = useState<'calendar' | 'tasks'>('calendar')
  const [view, setView] = useState<View>('month')
  const [cursor, setCursor] = useState(today)
  const [miniCursor, setMiniCursor] = useState(today)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [query, setQuery] = useState('')

  const [editor, setEditor] = useState<{ draft: Item; isNew: boolean } | null>(null)
  const [courseDraft, setCourseDraft] = useState<{ draft: Course; isNew: boolean } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const [peopleOpen, setPeopleOpen] = useState(false)
  const [sharedSchedules, setSharedSchedules] = useState<SharedSchedule[]>([])
  const [sharedWith, setSharedWith] = useState<SharedRecipient[]>([])
  const [shownFriends, setShownFriends] = useState<string[]>([])
  const [manualSchedules, setManualSchedules] = useState<ManualSchedule[]>([])
  const [manualPersonOpen, setManualPersonOpen] = useState(false)
  const [manualCourseDraft, setManualCourseDraft] = useState<{ scheduleId: string; state: { draft: Course; isNew: boolean } } | null>(null)
  const [cloudReady, setCloudReady] = useState(false)
  const [syncState, setSyncState] = useState<'local' | 'syncing' | 'saved' | 'offline'>('local')
  const [popup, setPopup] = useState<Popup | null>(null)
  const [googleItems, setGoogleItems] = useState<Item[]>([])
  const [googleCourses, setGoogleCourses] = useState<Course[]>([])
  const lastMonthScroll = useRef(0)
  const { data: sessionData } = authClient.useSession()
  const queryClient = useQueryClient()

  const googleEventsQuery = useQuery({
    queryKey: ['google-calendar-events', sessionData?.user?.id],
    queryFn: fetchGoogleEvents,
    enabled: Boolean(sessionData?.user),
    // Google is the only remote, read-only live feed in the calendar. Polling
    // avoids a stale view while the planner stays open.
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
    refetchIntervalInBackground: false,
  })

  const peopleQuery = useQuery({
    queryKey: ['shared-schedules', sessionData?.user?.id],
    queryFn: fetchSharedSchedules,
    enabled: Boolean(peopleOpen && sessionData?.user),
    staleTime: 60_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  })

  const plannerQuery = useQuery({
    queryKey: ['planner', sessionData?.user?.id],
    queryFn: fetchPlanner,
    enabled: storageReady && Boolean(sessionData?.user),
    staleTime: 60_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  })

  useEffect(() => {
    const localTodayIso = isoOf(new Date())
    setTodayIso(localTodayIso)
    // Correct the untouched first-run semester default too, without changing
    // an actual semester date the user has configured.
    setPrefs(current => {
      const [only] = current.semesters
      if (current.semesters.length !== 1 || only!.id !== DEFAULT_SEMESTER_ID || only!.start !== serverTodayIso) return current
      return { ...current, semesters: [{ ...only!, start: localTodayIso, name: semesterName(localTodayIso) }] }
    })
  }, [serverTodayIso])

  // The sidebar is useful as a persistent rail on larger screens, but it
  // should start out of the way on a phone where it would cover the calendar.
  useEffect(() => {
    const mobile = window.matchMedia('(max-width: 640px)')
    const update = () => setSidebarOpen(!mobile.matches)
    update()
    mobile.addEventListener('change', update)
    return () => mobile.removeEventListener('change', update)
  }, [])

  // Keep the first version private and practical: data stays on this device between refreshes.
  useEffect(() => {
    try {
      const storedCourses = localStorage.getItem('studio-schedule:courses')
      const storedItems = localStorage.getItem('studio-schedule:items')
      const storedPrefs = localStorage.getItem('studio-schedule:preferences')
      const storedManualSchedules = localStorage.getItem('studio-schedule:manual-schedules')
      if (storedCourses) setCourses((JSON.parse(storedCourses) as Array<Course & { days?: number[]; room?: string; start?: number; end?: number }>).map(normalizeCourse))
      if (storedItems) setItems((JSON.parse(storedItems) as Item[]).map(normalizeItem))
      if (storedPrefs) setPrefs(current => normalizePrefs(current, JSON.parse(storedPrefs) as Partial<Prefs> & LegacyPrefs))
      if (storedManualSchedules) setManualSchedules(JSON.parse(storedManualSchedules) as ManualSchedule[])
    } catch { /* A corrupt local value should never stop the planner from opening. */ }
    setStorageReady(true)
  }, [])

  useEffect(() => {
    if (!storageReady) return
    localStorage.setItem('studio-schedule:courses', JSON.stringify(courses))
    localStorage.setItem('studio-schedule:items', JSON.stringify(items))
    localStorage.setItem('studio-schedule:preferences', JSON.stringify(prefs))
    localStorage.setItem('studio-schedule:manual-schedules', JSON.stringify(manualSchedules))
  }, [courses, items, prefs, manualSchedules, storageReady])

  useEffect(() => {
    if (!peopleQuery.data) return
    setSharedSchedules(peopleQuery.data.incoming)
    setSharedWith(peopleQuery.data.outgoing)
    setShownFriends(current => current.filter(id => peopleQuery.data!.incoming.some(schedule => schedule.userId === id)))
  }, [peopleQuery.data])

  // Cloud state is refreshed every minute while the planner is visible. The
  // browser copy seeds an empty account; existing cloud data always wins.
  useEffect(() => {
    if (!storageReady) return
    if (!sessionData?.user) {
      setCloudReady(false)
      setSyncState('local')
      return
    }
    if (plannerQuery.isError) { setSyncState('offline'); return }
    if (!plannerQuery.data) { setSyncState('syncing'); return }
    if (plannerQuery.data.data) {
      setCourses(plannerQuery.data.data.courses.map(normalizeCourse))
      setItems(plannerQuery.data.data.items.map(normalizeItem))
      setPrefs(current => normalizePrefs(current, plannerQuery.data!.data!.prefs as Partial<Prefs> & LegacyPrefs))
      setManualSchedules(plannerQuery.data.data.manualSchedules ?? [])
      setSyncState('saved')
    } else {
      setSyncState('syncing')
    }
    setCloudReady(true)
  }, [storageReady, sessionData?.user?.id, plannerQuery.data, plannerQuery.isError])

  useEffect(() => {
    if (!storageReady || !cloudReady || !sessionData?.user) return
    setSyncState('syncing')
    const save = window.setTimeout(() => {
      const snapshot: PlannerSnapshot = { courses, items, prefs, manualSchedules }
      fetch('/api/planner', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: snapshot }),
      }).then(response => {
        if (!response.ok) throw new Error('Could not save your planner')
        setSyncState('saved')
      }).catch(() => setSyncState('offline'))
    }, 500)
    return () => window.clearTimeout(save)
  }, [courses, items, prefs, manualSchedules, storageReady, cloudReady, sessionData?.user?.id])

  useEffect(() => {
    const data = googleEventsQuery.data
    if (!data) return
    setGoogleCourses(data.calendars.map(calendar => ({ id: `google:${calendar.id}`, code: calendar.summary, name: 'Google Calendar', color: calendar.backgroundColor ?? '#4285f4', meetings: [], external: true })))
    setGoogleItems(data.events.flatMap(event => {
      const startValue = event.start?.dateTime ?? event.start?.date
      if (!startValue) return []
      const timed = Boolean(event.start?.dateTime)
      const start = timed ? new Date(startValue) : parseISO(startValue)
      const end = event.end?.dateTime ? new Date(event.end.dateTime) : null
      return [{
        id: `google:${event.calendarId}:${event.id}`, title: event.summary || '(Untitled event)', courseId: `google:${event.calendarId}`,
        date: isoOf(start), minutes: timed ? start.getHours() * 60 + start.getMinutes() : null,
        endMinutes: end && isoOf(end) === isoOf(start) ? end.getHours() * 60 + end.getMinutes() : null,
        type: 'Assignment' as const, done: false, notes: event.description ?? '', external: true,
        location: event.location, sourceUrl: event.htmlLink,
      }]
    }))
  }, [googleEventsQuery.data])

  useEffect(() => {
    if (!sessionData?.user) { setGoogleItems([]); setGoogleCourses([]); return }
  }, [sessionData?.user?.id])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.has('googleCalendar')) {
      setSettingsOpen(true)
      window.history.replaceState({}, '', window.location.pathname)
    }
  }, [])

  const courseById = useMemo(() => new Map([...courses, ...googleCourses].map(course => [course.id, course])), [courses, googleCourses])

  // The sidebar and task board follow the current semester; the calendar
  // itself keeps coursework from every semester.
  const semester = useMemo(() => currentSemester(prefs, today), [prefs, today])
  const semesterCourses = useMemo(() => courses.filter(course => course.semesterId === semester?.id), [courses, semester])
  const boardSemester = prefs.semesters.find(entry => entry.id === boardSemesterId) ?? semester

  // Coursework dated inside a semester is offered that semester's courses;
  // anything outside every semester falls back to the current one.
  function semesterIdFor(iso: string) {
    return (semesterOn(iso, prefs.semesters, prefs.weekStart) ?? semester)?.id
  }
  const coursesFor = (iso: string) => courses.filter(course => course.semesterId === semesterIdFor(iso))

  const visibleItems = useMemo(
    () => items.filter(item => !hiddenCourses.includes(item.courseId) && !hiddenTypes.includes(item.type) && (item.type === 'Class Note' || showDone || !item.done)),
    [items, hiddenCourses, hiddenTypes, showDone],
  )

  const calendarItems = useMemo(() => [...visibleItems, ...googleItems], [visibleItems, googleItems])

  const itemsByDate = useMemo(() => {
    const map = new Map<string, CalendarItem[]>()
    for (const item of calendarItems) {
      const bucket = map.get(item.date)
      if (bucket) bucket.push(item)
      else map.set(item.date, [item])
      if (item.type !== 'Project' || item.external) continue
      for (const milestone of item.milestones ?? []) {
        if (!milestone.title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(milestone.date) || (!showDone && milestone.done)) continue
        const entry: CalendarItem = {
          ...item,
          id: `${item.id}:milestone:${milestone.id}`,
          title: milestone.title.trim(),
          date: milestone.date,
          minutes: null,
          done: milestone.done,
          milestone,
          project: item,
        }
        const milestoneBucket = map.get(milestone.date)
        if (milestoneBucket) milestoneBucket.push(entry)
        else map.set(milestone.date, [entry])
      }
    }
    for (const bucket of map.values()) bucket.sort((a, b) => (a.minutes ?? -1) - (b.minutes ?? -1) || a.title.localeCompare(b.title))
    return map
  }, [calendarItems, showDone])

  function meetingsOn(date: Date): Meeting[] {
    if (!showClasses) return []
    const iso = isoOf(date)
    // Only the semester these dates fall in has class meetings, and none meet
    // during an academic break.
    const activeSemesterId = semesterOn(iso, prefs.semesters, prefs.weekStart)?.id
    const ownCourses = activeSemesterId && !breakOn(date, prefs) ? courses.filter(course => course.semesterId === activeSemesterId) : []
    const comparisonCourses = sharedSchedules
      .filter(schedule => shownFriends.includes(schedule.userId))
      .flatMap(schedule => {
        // Older shared planners have no semesters; their classes always show.
        const friendSemesterId = schedule.semesters?.length ? semesterOn(iso, schedule.semesters, schedule.weekStart ?? 0)?.id : undefined
        return schedule.courses
          .filter(course => !schedule.semesters?.length || (course.semesterId ?? DEFAULT_SEMESTER_ID) === friendSemesterId)
          .map(course => ({ ...course, id: `shared-${schedule.userId}-${course.id}`, code: `${course.code} · ${schedule.name}`, external: true }))
      })
    const manualComparisonCourses = manualSchedules
      .filter(schedule => shownFriends.includes(`manual-${schedule.id}`))
      .flatMap(schedule => schedule.courses.map(course => ({ ...course, id: `manual-${schedule.id}-${course.id}`, code: `${course.code} · ${schedule.name}`, external: true })))
    return [...ownCourses, ...comparisonCourses, ...manualComparisonCourses]
      .filter(course => !hiddenCourses.includes(course.id))
      .flatMap(course => course.meetings
        .filter(session => session.day === date.getDay())
        .map(session => ({ course, session, date, start: session.start, end: session.end })))
      .sort((a, b) => a.start - b.start)
  }

  const title = useMemo(() => {
    if (view === 'day') return `${MONTHS[cursor.getMonth()]} ${cursor.getDate()}, ${cursor.getFullYear()}`
    if (view === 'week') {
      const start = startOfWeek(cursor, prefs.weekStart)
      const end = addDays(start, 6)
      const left = `${MONTHS[start.getMonth()]!.slice(0, 3)} ${start.getDate()}`
      const right = start.getMonth() === end.getMonth() ? `${end.getDate()}` : `${MONTHS[end.getMonth()]!.slice(0, 3)} ${end.getDate()}`
      return `${left} – ${right}, ${end.getFullYear()}`
    }
    return `${MONTHS[cursor.getMonth()]} ${cursor.getFullYear()}`
  }, [view, cursor, prefs.weekStart])

  function jump(date: Date, nextView?: View) {
    setCursor(date)
    setMiniCursor(date)
    if (nextView) setView(nextView)
    setQuery('')
  }

  function shift(direction: number) {
    const next = view === 'day' ? addDays(cursor, direction)
      : view === 'week' ? addDays(cursor, direction * 7)
        : shiftMonth(cursor, direction)
    jump(next)
  }

  function handleCalendarWheel(event: React.WheelEvent<HTMLElement>) {
    if (mode !== 'calendar' || view !== 'month' || query.trim()) return
    event.preventDefault()
    if (Math.abs(event.deltaY) < 8) return
    const now = Date.now()
    if (now - lastMonthScroll.current < 420) return
    lastMonthScroll.current = now
    shift(event.deltaY > 0 ? 1 : -1)
  }


  function openCreate(date: Date, minutes: number | null, type: ItemType = 'Assignment', courseId?: string) {
    setPopup(null)
    if (courseId === undefined && courses.length === 0) {
      setCourseDraft({ isNew: true, draft: newCourse(0, semester?.id) })
      return
    }
    setEditor({
      isNew: true,
      draft: { id: `item-${Date.now()}`, title: '', courseId: courseId ?? coursesFor(isoOf(date))[0]?.id ?? '', date: isoOf(date), minutes, type, done: false, notes: '' },
    })
  }

  function saveItem(draft: Item, isNew: boolean) {
    setItems(current => isNew ? [...current, normalizeItem(draft)] : current.map(item => item.id === draft.id ? normalizeItem(draft) : item))
    setEditor(null)
    jump(parseISO(draft.date))
  }

  function deleteItem(id: string) {
    setItems(current => current.filter(item => item.id !== id))
    setEditor(null)
    setPopup(null)
  }

  function toggleDone(id: string) {
    setItems(current => current.map(item => item.id === id ? { ...item, done: !item.done } : item))
    setPopup(current => current?.kind === 'item' && current.item.id === id
      ? { ...current, item: { ...current.item, done: !current.item.done } }
      : current)
  }

  function toggleMilestone(projectId: string, milestoneId: string) {
    setItems(current => current.map(item => item.id === projectId
      ? { ...item, milestones: (item.milestones ?? []).map(milestone => milestone.id === milestoneId ? { ...milestone, done: !milestone.done } : milestone) }
      : item))
    setPopup(current => current?.kind === 'item' && current.item.project?.id === projectId && current.item.milestone?.id === milestoneId
      ? { ...current, item: { ...current.item, done: !current.item.done, milestone: { ...current.item.milestone, done: !current.item.milestone.done } } }
      : current)
  }

  function saveCourse(draft: Course, isNew: boolean) {
    setCourses(current => isNew ? [...current, draft] : current.map(course => course.id === draft.id ? draft : course))
    setCourseDraft(null)
  }

  function deleteCourse(id: string) {
    setCourses(current => current.filter(course => course.id !== id))
    setItems(current => current.filter(item => item.courseId !== id))
    setCourseDraft(null)
  }

  // Google Calendar's single-key shortcuts: t/m/w/d/a to move around, c to create, arrows to page.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      const typing = !!target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      if (event.key === 'Escape') {
        setPopup(null); setEditor(null); setCourseDraft(null); setSettingsOpen(false)
        return
      }
      if (typing || editor || courseDraft || settingsOpen) return
      const key = event.key.toLowerCase()
      if (key === 't') jump(today)
      else if (key === 'm') setView('month')
      else if (key === 'w') setView('week')
      else if (key === 'd') setView('day')
      else if (key === 'a') setView('schedule')
      else if (key === 'c') openCreate(cursor, null)
      else if (event.key === 'ArrowLeft' || key === 'p') shift(-1)
      else if (event.key === 'ArrowRight' || key === 'n') shift(1)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const calendarProps: CalendarProps = {
    today, cursor, prefs, itemsByDate, courseById, meetingsOn,
    onCreate: openCreate,
    onOpenItem: (item, el) => setPopup({ kind: 'item', item, rect: rectOf(el) }),
    onOpenMeeting: (meeting, el) => setPopup({ kind: 'meeting', meeting, rect: rectOf(el) }),
    onOpenDay: (date, el) => setPopup({ kind: 'day', date, rect: rectOf(el) }),
    onPickDay: jump,
    onShift: shift,
    showSemesterWeeks,
  }

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    return calendarItems
      .filter(item => item.title.toLowerCase().includes(needle)
        || (courseById.get(item.courseId)?.code.toLowerCase().includes(needle) ?? false)
        || item.type.toLowerCase().includes(needle))
      .sort((a, b) => a.date.localeCompare(b.date) || (a.minutes ?? -1) - (b.minutes ?? -1))
  }, [query, calendarItems, courseById])

  return (
    <div className="gc">
      <TopBar
        title={title}
        dateMark={today.getDate()}
        mode={mode}
        view={view}
        query={query}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen(open => !open)}
        onToday={() => jump(today)}
        onShift={shift}
        onMode={setMode}
        onView={setView}
        onQuery={setQuery}
        onSettings={() => setSettingsOpen(true)}
        peopleOpen={peopleOpen}
        onPeople={() => setPeopleOpen(open => !open)}
        accountName={sessionData?.user?.displayUsername ?? sessionData?.user?.username ?? sessionData?.user?.name ?? null}
        syncState={syncState}
        onAccount={() => setAccountOpen(true)}
      />

      <div className="gc-body">
        {sidebarOpen && <button className="sidebar-scrim" onClick={() => setSidebarOpen(false)} aria-label="Close menu" />}
        <aside className={`gc-sidebar ${sidebarOpen ? '' : 'is-collapsed'}`}>
          <div className="sidebar-inner">
            <CreateButton
              onCreate={type => openCreate(cursor, type === 'Test' ? 780 : null, type)}
              onCourse={() => setCourseDraft({ isNew: true, draft: newCourse(semesterCourses.length, semester?.id) })}
            />

            <MiniCalendar
              today={today}
              cursor={cursor}
              month={miniCursor}
              weekStart={prefs.weekStart}
              itemsByDate={itemsByDate}
              onMonth={direction => setMiniCursor(current => shiftMonth(current, direction))}
              onPick={date => jump(date)}
            />

            <CourseList
              courses={semesterCourses}
              items={items}
              hidden={hiddenCourses}
              onToggle={id => setHiddenCourses(current => current.includes(id) ? current.filter(entry => entry !== id) : [...current, id])}
              onOnly={id => setHiddenCourses(courses.filter(course => course.id !== id).map(course => course.id))}
              onAll={() => setHiddenCourses([])}
              onEdit={course => setCourseDraft({ isNew: false, draft: course })}
              onAdd={() => setCourseDraft({ isNew: true, draft: newCourse(semesterCourses.length, semester?.id) })}
            />

            <FilterList
              hiddenTypes={hiddenTypes}
              showClasses={showClasses}
              showDone={showDone}
              showSemesterWeeks={showSemesterWeeks}
              onType={type => setHiddenTypes(current => current.includes(type) ? current.filter(entry => entry !== type) : [...current, type])}
              onClasses={() => setShowClasses(value => !value)}
              onDone={() => setShowDone(value => !value)}
              onSemesterWeeks={() => setShowSemesterWeeks(value => !value)}
            />

            <TermFooter today={today} items={items} prefs={prefs} semester={semester} />
          </div>
        </aside>

        <main className="gc-main" onWheel={handleCalendarWheel}>
          {query.trim()
            ? <SearchResults
              query={query}
              results={results}
              courseById={courseById}
              today={today}
              onOpen={(item, el) => setPopup({ kind: 'item', item, rect: rectOf(el) })}
              onClear={() => setQuery('')}
            />
            : mode === 'tasks'
              ? <TaskBoard
                today={today}
                semesters={sortedSemesters(prefs.semesters)}
                semester={boardSemester}
                currentSemester={semester}
                weekStart={prefs.weekStart}
                onSemester={id => setBoardSemesterId(id === semester?.id ? null : id)}
                courses={courses.filter(course => course.semesterId === boardSemester?.id && !hiddenCourses.includes(course.id))}
                // Coursework follows its course's semester; work without a
                // course lands in the semester its due date falls in.
                items={visibleItems.filter(item => item.type !== 'Class Note' && (courseById.get(item.courseId)?.semesterId ?? semesterIdFor(item.date)) === boardSemester?.id)}
                onAdd={courseId => openCreate(boardSemester && semesterIdFor(todayIso) !== boardSemester.id ? parseISO(boardSemester.start) : today, null, 'Assignment', courseId)}
                onToggle={toggleDone}
                onOpen={item => setEditor({ isNew: false, draft: item })}
                onCourseSettings={course => setCourseDraft({ isNew: false, draft: course })}
                onAddCourse={() => setCourseDraft({ isNew: true, draft: newCourse(courses.filter(course => course.semesterId === boardSemester?.id).length, boardSemester?.id) })}
              />
              : view === 'month' ? <MonthView {...calendarProps} />
              : view === 'schedule' ? <ScheduleView {...calendarProps} />
                : <TimeGrid {...calendarProps} single={view === 'day'} />}
        </main>
      </div>

      <button className="mobile-create" onClick={() => openCreate(cursor, null, 'Assignment')} aria-label="Create coursework" title="Create coursework">
        <Plus />
      </button>

      {peopleOpen && <PeoplePanel
        schedules={sharedSchedules}
        manualSchedules={manualSchedules}
        sharedWith={sharedWith}
        selected={shownFriends}
        loading={peopleQuery.isLoading || peopleQuery.isFetching}
        onClose={() => setPeopleOpen(false)}
        onToggle={userId => setShownFriends(current => current.includes(userId) ? current.filter(id => id !== userId) : [...current, userId])}
        onAddManual={() => setManualPersonOpen(true)}
        onAddManualCourse={scheduleId => setManualCourseDraft({ scheduleId, state: { isNew: true, draft: newCourse(manualSchedules.flatMap(schedule => schedule.courses).length) } })}
        onDeleteManual={scheduleId => { setManualSchedules(current => current.filter(schedule => schedule.id !== scheduleId)); setShownFriends(current => current.filter(id => id !== `manual-${scheduleId}`)) }}
        onShare={async username => {
          const response = await fetch('/api/class-schedules/shares', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username }) })
          const body = await response.json().catch(() => ({})) as { error?: string }
          if (!response.ok) throw new Error(body.error ?? 'Could not share your schedule')
          await queryClient.invalidateQueries({ queryKey: ['shared-schedules', sessionData?.user?.id] })
        }}
        onRevoke={async userId => {
          const response = await fetch(`/api/class-schedules/shares/${encodeURIComponent(userId)}`, { method: 'DELETE', credentials: 'include' })
          if (!response.ok) throw new Error('Could not remove this share')
          await queryClient.invalidateQueries({ queryKey: ['shared-schedules', sessionData?.user?.id] })
        }}
      />}

      {popup && (
        <>
          <div className="scrim" onClick={() => setPopup(null)} />
          <PopupCard
            popup={popup}
            today={today}
            courseById={courseById}
            itemsByDate={itemsByDate}
            meetingsOn={meetingsOn}
            onClose={() => setPopup(null)}
            onToggleDone={toggleDone}
            onToggleMilestone={toggleMilestone}
            onDelete={deleteItem}
            onEdit={item => { setPopup(null); setEditor({ isNew: false, draft: item }) }}
            onEditCourse={course => { setPopup(null); setCourseDraft({ isNew: false, draft: course }) }}
            onOpenItem={(item, el) => setPopup({ kind: 'item', item, rect: rectOf(el) })}
            onOpenDay={date => { setPopup(null); jump(date, 'day') }}
          />
        </>
      )}

      {editor && (
        <ItemDialog
          key={editor.draft.id}
          state={editor}
          courses={courses}
          semesterIdFor={semesterIdFor}
          onClose={() => setEditor(null)}
          onSave={saveItem}
          onDelete={deleteItem}
        />
      )}

      {courseDraft && (
        <CourseDialog
          key={courseDraft.draft.id}
          state={courseDraft}
          semesters={sortedSemesters(prefs.semesters)}
          onClose={() => setCourseDraft(null)}
          onSave={saveCourse}
          onDelete={deleteCourse}
        />
      )}

      {manualCourseDraft && <CourseDialog
        key={manualCourseDraft.state.draft.id}
        state={manualCourseDraft.state}
        onClose={() => setManualCourseDraft(null)}
        onSave={(course, isNew) => { setManualSchedules(current => current.map(schedule => schedule.id !== manualCourseDraft.scheduleId ? schedule : { ...schedule, courses: isNew ? [...schedule.courses, course] : schedule.courses.map(entry => entry.id === course.id ? course : entry) })); setManualCourseDraft(null) }}
        onDelete={id => { setManualSchedules(current => current.map(schedule => schedule.id !== manualCourseDraft.scheduleId ? schedule : { ...schedule, courses: schedule.courses.filter(course => course.id !== id) })); setManualCourseDraft(null) }}
      />}
      {manualPersonOpen && <ManualPersonDialog onClose={() => setManualPersonOpen(false)} onSave={name => { const scheduleId = `manual-${Date.now()}`; setManualSchedules(current => [...current, { id: scheduleId, name, courses: [] }]); setManualPersonOpen(false); setManualCourseDraft({ scheduleId, state: { isNew: true, draft: newCourse(manualSchedules.flatMap(schedule => schedule.courses).length) } }) }} />}

      {settingsOpen && <SettingsDialog today={today} prefs={prefs} courses={courses} currentSemester={semester} onPrefs={setPrefs} onGoogleChanged={() => void queryClient.invalidateQueries({ queryKey: ['google-calendar-events', sessionData?.user?.id] })} onClose={() => setSettingsOpen(false)} />}
      {!sessionData?.user && <AccountDialog required onClose={() => undefined} />}
      {accountOpen && sessionData?.user && <AccountDialog onClose={() => setAccountOpen(false)} />}
    </div>
  )
}

function shiftMonth(date: Date, direction: number) {
  const anchor = addMonths(date, direction)
  const lastDay = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate()
  return new Date(anchor.getFullYear(), anchor.getMonth(), Math.min(date.getDate(), lastDay))
}

function newCourse(index: number, semesterId?: string): Course {
  return {
    id: `course-${Date.now()}`,
    code: '',
    name: '',
    color: PALETTE[index % PALETTE.length]!,
    meetings: [],
    ...(semesterId ? { semesterId } : {}),
  }
}

function newMeeting(): CourseMeeting {
  return { id: `meeting-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, day: 1, label: 'Lecture', room: '', start: 600, end: 675 }
}

function normalizeCourse(course: Course & { days?: number[]; room?: string; start?: number; end?: number }): Course {
  const semesterId = course.semesterId ?? DEFAULT_SEMESTER_ID
  if (Array.isArray(course.meetings)) return { ...course, semesterId }
  return {
    ...course,
    semesterId,
    meetings: (course.days ?? []).map((day, index) => ({
      id: `legacy-${course.id}-${index}`,
      day,
      label: 'Class',
      room: course.room ?? '',
      start: course.start ?? 600,
      end: course.end ?? 675,
    })),
  }
}

/* ---------- top bar + sidebar ---------- */

const sameDay = (a: Date, b: Date) => isoOf(a) === isoOf(b)

function useDismiss<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null)
  useEffect(() => {
    if (!open) return
    function onDown(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  })
  return ref
}

const VIEW_LABELS: Record<View, string> = { day: 'Day', week: 'Week', month: 'Month', schedule: 'Schedule' }
const VIEW_KEYS: Record<View, string> = { day: 'D', week: 'W', month: 'M', schedule: 'A' }

type TopBarProps = {
  title: string
  dateMark: number
  mode: 'calendar' | 'tasks'
  view: View
  query: string
  sidebarOpen: boolean
  onToggleSidebar: () => void
  onToday: () => void
  onShift: (direction: number) => void
  onMode: (mode: 'calendar' | 'tasks') => void
  onView: (view: View) => void
  onQuery: (query: string) => void
  onSettings: () => void
  peopleOpen: boolean
  onPeople: () => void
  accountName: string | null
  syncState: 'local' | 'syncing' | 'saved' | 'offline'
  onAccount: () => void
}

function TopBar({ title, dateMark, mode, view, query, sidebarOpen, onToggleSidebar, onToday, onShift, onMode, onView, onQuery, onSettings, peopleOpen, onPeople, accountName, syncState, onAccount }: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const menuRef = useDismiss<HTMLDivElement>(menuOpen, () => setMenuOpen(false))
  const searchRef = useRef<HTMLInputElement>(null)

  function openSearch() {
    setSearchOpen(true)
    requestAnimationFrame(() => searchRef.current?.focus())
  }

  return (
    <header className="topbar">
      <button className="icon-btn" onClick={onToggleSidebar} aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'} title="Main menu">
        <MenuIcon />
      </button>

      <div className="brand">
        <span className="brand-mark">{dateMark}</span>
        <span className="brand-name">Coursework</span>
      </div>

      {mode === 'calendar' && (
        <>
          <button className="today-btn" onClick={onToday} title="Today (T)">Today</button>

          <div className="pager">
            <button className="icon-btn sm" onClick={() => onShift(-1)} aria-label="Previous period" title="Previous (P)"><ChevronLeft /></button>
            <button className="icon-btn sm" onClick={() => onShift(1)} aria-label="Next period" title="Next (N)"><ChevronRight /></button>
          </div>
        </>
      )}

      <h1 className="period">{mode === 'tasks' ? 'Tasks' : title}</h1>

      <div className="topbar-right">
        <div className={`search ${searchOpen || query ? 'is-open' : ''}`}>
          <button className="icon-btn" onClick={openSearch} aria-label="Search"><Search /></button>
          <input
            ref={searchRef}
            value={query}
            placeholder="Search coursework"
            onChange={event => onQuery(event.target.value)}
            onBlur={() => { if (!query) setSearchOpen(false) }}
          />
          {query && <button className="icon-btn sm" onClick={() => onQuery('')} aria-label="Clear search"><X /></button>}
        </div>

        <button className="icon-btn utility-control" onClick={onSettings} aria-label="Settings" title="Settings"><Settings /></button>
        <button className={`icon-btn people-button utility-control ${peopleOpen ? 'is-active' : ''}`} onClick={onPeople} aria-label="People and shared schedules" title="People and shared schedules"><UsersRound /></button>

        {mode === 'calendar' && <div className="view-menu" ref={menuRef}>
          <button className="view-btn" onClick={() => setMenuOpen(open => !open)}>
            {VIEW_LABELS[view]} <ChevronDown />
          </button>
          {menuOpen && (
            <div className="menu right">
              {(Object.keys(VIEW_LABELS) as View[]).map(entry => (
                <button key={entry} className={entry === view ? 'is-active' : ''} onClick={() => { onView(entry); setMenuOpen(false) }}>
                  {VIEW_LABELS[entry]} <kbd>{VIEW_KEYS[entry]}</kbd>
                </button>
              ))}
            </div>
          )}
        </div>}

        <div className="mode-toggle">
          <button className={mode === 'calendar' ? 'is-active' : ''} onClick={() => onMode('calendar')} aria-label="Calendar" title="Calendar">
            <CalendarDays />
          </button>
          <button className={mode === 'tasks' ? 'is-active' : ''} onClick={() => onMode('tasks')} aria-label="Tasks" title="Tasks">
            <CircleCheckBig />
          </button>
        </div>

        <button className={`account-button utility-control is-${syncState}`} onClick={onAccount} title={accountName ? `Signed in as ${accountName}` : 'Sign in to sync'}>
          <span className="sync-dot" aria-hidden="true" />
          <span>{accountName ? accountName.slice(0, 2).toUpperCase() : 'IN'}</span>
        </button>
      </div>

      <div className="mobile-actions">
        <button className="icon-btn" onClick={() => setMobileMenuOpen(open => !open)} aria-label="More options" aria-expanded={mobileMenuOpen}><MoreVertical /></button>
        {mobileMenuOpen && <div className="mobile-action-menu">
          <button onClick={() => { onMode('calendar'); setMobileMenuOpen(false) }}><CalendarDays /> Calendar</button>
          <button onClick={() => { onMode('tasks'); setMobileMenuOpen(false) }}><CircleCheckBig /> Tasks</button>
          <button onClick={() => { openSearch(); setMobileMenuOpen(false) }}><Search /> Search</button>
          <button onClick={() => { onPeople(); setMobileMenuOpen(false) }}><UsersRound /> People</button>
          <button onClick={() => { onSettings(); setMobileMenuOpen(false) }}><Settings /> Settings</button>
          <button onClick={() => { onAccount(); setMobileMenuOpen(false) }}><ShieldCheck /> {accountName ? 'Account' : 'Sign in'}</button>
        </div>}
      </div>
    </header>
  )
}

function CreateButton({ onCreate, onCourse }: { onCreate: (type: ItemType) => void; onCourse: () => void }) {
  const [open, setOpen] = useState(false)
  const ref = useDismiss<HTMLDivElement>(open, () => setOpen(false))

  return (
    <div className="create-wrap" ref={ref}>
      <button className="create-btn" onClick={() => setOpen(value => !value)} title="Create (C)">
        <Plus /> <span>Create</span> <ChevronDown className="caret" />
      </button>
      {open && (
        <div className="menu">
          {ITEM_TYPES.map(type => (
            <button key={type} onClick={() => { setOpen(false); onCreate(type) }}>{type}</button>
          ))}
          <div className="menu-sep" />
          <button onClick={() => { setOpen(false); onCourse() }}>Course</button>
        </div>
      )}
    </div>
  )
}

type MiniProps = {
  today: Date
  cursor: Date
  month: Date
  weekStart: number
  itemsByDate: Map<string, CalendarItem[]>
  onMonth: (direction: number) => void
  onPick: (date: Date) => void
}

function MiniCalendar({ today, cursor, month, weekStart, itemsByDate, onMonth, onPick }: MiniProps) {
  const gridStart = startOfWeek(new Date(month.getFullYear(), month.getMonth(), 1), weekStart)
  const days = Array.from({ length: 42 }, (_, index) => addDays(gridStart, index))

  return (
    <div className="mini">
      <div className="mini-head">
        <strong>{MONTHS[month.getMonth()]} {month.getFullYear()}</strong>
        <div>
          <button className="icon-btn sm" onClick={() => onMonth(-1)} aria-label="Previous month"><ChevronLeft /></button>
          <button className="icon-btn sm" onClick={() => onMonth(1)} aria-label="Next month"><ChevronRight /></button>
        </div>
      </div>
      <div className="mini-grid">
        {Array.from({ length: 7 }, (_, index) => (
          <span className="mini-label" key={index}>{WEEKDAY_INITIALS[(weekStart + index) % 7]}</span>
        ))}
        {days.map((day, index) => {
          const outside = day.getMonth() !== month.getMonth()
          const marked = (itemsByDate.get(isoOf(day))?.length ?? 0) > 0
          return (
            <button
              key={isoOf(day)}
              className={`mini-day ${outside ? 'is-out' : ''} ${sameDay(day, today) ? 'is-today' : ''} ${sameDay(day, cursor) ? 'is-selected' : ''}`}
              onClick={() => onPick(day)}
            >
              {day.getDate()}
              {marked && <i className="mini-dot" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

type CourseListProps = {
  courses: Course[]
  items: Item[]
  hidden: string[]
  onToggle: (id: string) => void
  onOnly: (id: string) => void
  onAll: () => void
  onEdit: (course: Course) => void
  onAdd: () => void
}

function CourseList({ courses, items, hidden, onToggle, onOnly, onAll, onEdit, onAdd }: CourseListProps) {
  const [open, setOpen] = useState(true)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const menuRef = useDismiss<HTMLDivElement>(menuFor !== null, () => setMenuFor(null))

  return (
    <section className="side-group">
      <header className="side-head">
        <button className="side-title" onClick={() => setOpen(value => !value)}>
          My courses <ChevronDown className={open ? '' : 'is-flipped'} />
        </button>
        <button className="icon-btn sm" onClick={onAdd} aria-label="Add course" title="Add course"><Plus /></button>
      </header>

      {open && (
        <div className="side-list">
          {courses.map(course => {
            const openItems = items.filter(item => item.courseId === course.id && item.type !== 'Class Note' && !item.done).length
            const checked = !hidden.includes(course.id)
            return (
              <div className={`cal-row ${checked ? '' : 'is-off'}`} key={course.id}>
                <label className="cal-check">
                  <input type="checkbox" checked={checked} onChange={() => onToggle(course.id)} />
                  <span className="box" style={{ '--course': course.color, '--course-ink': ink(course.color) } as React.CSSProperties}><Check /></span>
                  <span className="cal-name" title={course.name}>{course.code}</span>
                </label>
                {openItems > 0 && <span className="cal-count">{openItems}</span>}
                <button className="cal-more" onClick={() => setMenuFor(current => current === course.id ? null : course.id)} aria-label={`Options for ${course.code}`}>
                  <MoreVertical />
                </button>
                {menuFor === course.id && (
                  <div className="menu row-menu" ref={menuRef}>
                    <button onClick={() => { setMenuFor(null); onOnly(course.id) }}>Display this only</button>
                    <button onClick={() => { setMenuFor(null); onAll() }}>Show all courses</button>
                    <div className="menu-sep" />
                    <button onClick={() => { setMenuFor(null); onEdit(course) }}>Course settings</button>
                  </div>
                )}
              </div>
            )
          })}
          {courses.length === 0 && <p className="side-empty">No courses yet. Add one to start planning.</p>}
        </div>
      )}
    </section>
  )
}

type FilterListProps = {
  hiddenTypes: ItemType[]
  showClasses: boolean
  showDone: boolean
  showSemesterWeeks: boolean
  onType: (type: ItemType) => void
  onClasses: () => void
  onDone: () => void
  onSemesterWeeks: () => void
}

function FilterList({ hiddenTypes, showClasses, showDone, showSemesterWeeks, onType, onClasses, onDone, onSemesterWeeks }: FilterListProps) {
  const [open, setOpen] = useState(true)
  const rows: Array<{ label: string; color: string; checked: boolean; onChange: () => void }> = [
    { label: 'Class meetings', color: '#7f8489', checked: showClasses, onChange: onClasses },
    { label: 'Semester weeks', color: '#7192d6', checked: showSemesterWeeks, onChange: onSemesterWeeks },
    ...ITEM_TYPES.map(type => ({ label: type === 'Class Note' ? 'Class notes' : `${type}s`, color: TYPE_COLORS[type], checked: !hiddenTypes.includes(type), onChange: () => onType(type) })),
    { label: 'Completed work', color: '#5f6368', checked: showDone, onChange: onDone },
  ]

  return (
    <section className="side-group">
      <header className="side-head">
        <button className="side-title" onClick={() => setOpen(value => !value)}>
          Filters <ChevronDown className={open ? '' : 'is-flipped'} />
        </button>
      </header>
      {open && (
        <div className="side-list">
          {rows.map(row => (
            <div className={`cal-row ${row.checked ? '' : 'is-off'}`} key={row.label}>
              <label className="cal-check">
                <input type="checkbox" checked={row.checked} onChange={row.onChange} />
                <span className="box" style={{ '--course': row.color, '--course-ink': ink(row.color) } as React.CSSProperties}><Check /></span>
                <span className="cal-name">{row.label}</span>
              </label>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

const TYPE_COLORS: Record<ItemType, string> = { Assignment: '#8ab4f8', Test: '#f28b82', Project: '#fdd663', 'Class Note': '#81c9ad' }

function breakOn(date: Date, prefs: Prefs) {
  const iso = isoOf(date)
  return prefs.breaks.find(entry => iso >= entry.start && iso <= entry.end)
}

function termInfo(today: Date, prefs: Prefs, semester: Semester) {
  const start = parseISO(semester.start)
  const rawWeek = Math.floor(daysBetween(startOfWeek(start, prefs.weekStart), today) / 7) + 1
  const regularWeeks = Math.max(1, semester.teachingWeeks)
  const finalsWeeks = Math.max(0, semester.finalsWeeks)
  const finalWeek = rawWeek - regularWeeks
  const currentBreak = breakOn(today, prefs)
  const status = currentBreak?.name || (isoOf(today) < semester.start ? `Starts ${MONTHS[start.getMonth()]!.slice(0, 3)} ${start.getDate()}` : rawWeek <= regularWeeks ? `Week ${rawWeek} of ${regularWeeks}` : finalWeek <= finalsWeeks ? `Finals week${finalsWeeks > 1 ? ` ${finalWeek}` : ''}` : 'Semester complete')
  return { label: semester.name || semesterName(semester.start), status, progress: Math.min(100, Math.max(0, (rawWeek / Math.max(1, regularWeeks + finalsWeeks)) * 100)) }
}

function TermFooter({ today, items, prefs, semester }: { today: Date; items: Item[]; prefs: Prefs; semester?: Semester }) {
  if (!semester) return null
  const term = termInfo(today, prefs, semester)
  const openItems = items.filter(item => item.type !== 'Class Note' && !item.done && item.date >= isoOf(today)).length

  return (
    <footer className="term">
      <div className="term-top">
        <strong>{term.label}</strong>
        <span>{term.status}</span>
      </div>
      <div className="term-bar"><span style={{ width: `${term.progress}%` }} /></div>
      <p>{openItems} item{openItems === 1 ? '' : 's'} still ahead of you</p>
    </footer>
  )
}

/* ---------- calendar views ---------- */

function EventChip({ item, course, onOpen, showTime = true }: { item: CalendarItem; course?: Course; onOpen: (item: CalendarItem, el: HTMLElement) => void; showTime?: boolean }) {
  const color = course?.color ?? '#5f6368'
  return (
    <button
      className={`chip ${item.done ? 'is-done' : ''}`}
      style={{ '--chip': color } as React.CSSProperties}
      title={item.milestone ? `Milestone · ${item.project?.title} · ${item.title}` : `${item.type === 'Class Note' ? 'Class note · ' : ''}${course?.code ?? 'Course'} · ${item.title}`}
      onClick={event => { event.stopPropagation(); onOpen(item, event.currentTarget) }}
    >
      {item.done && <Check className="chip-check" />}
      {showTime && item.minutes !== null && <span className="chip-time">{timeLabel(item.minutes)}</span>}
      <span className="chip-title">{item.title}</span>
    </button>
  )
}

function semesterWeekLabel(day: Date, prefs: Prefs) {
  for (const semester of sortedSemesters(prefs.semesters)) {
    const week = Math.floor(daysBetween(parseISO(semesterRange(semester, prefs.weekStart).firstWeek), day) / 7) + 1
    if (week < 1) continue
    // The first week names the semester so back-to-back terms stay distinct.
    if (week <= semester.teachingWeeks) return week === 1 ? `${semester.name || semesterName(semester.start)} · Week 1` : `Week ${week}`
    const finalWeek = week - semester.teachingWeeks
    if (finalWeek <= semester.finalsWeeks) return semester.finalsWeeks === 1 ? 'Finals week' : `Finals week ${finalWeek}`
  }
  return null
}

function MonthView({ today, cursor, prefs, itemsByDate, courseById, onCreate, onOpenItem, onOpenDay, onPickDay, onShift, showSemesterWeeks }: CalendarProps) {
  const gridStart = startOfWeek(new Date(cursor.getFullYear(), cursor.getMonth(), 1), prefs.weekStart)
  const monthEnd = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0)
  const weeks = Math.ceil((daysBetween(gridStart, monthEnd) + 1) / 7)
  const allDays = Array.from({ length: weeks * 7 }, (_, index) => addDays(gridStart, index))
  const days = prefs.weekends ? allDays : allDays.filter(day => day.getDay() !== 0 && day.getDay() !== 6)
  const headers = Array.from({ length: 7 }, (_, index) => (prefs.weekStart + index) % 7).filter(day => prefs.weekends || (day !== 0 && day !== 6))

  // Chips per cell follow the row height so the grid never scrolls, the way Google's month grid works.
  const gridRef = useRef<HTMLDivElement>(null)
  const [rowHeight, setRowHeight] = useState(124)
  const swipeStart = useRef<number | null>(null)
  useEffect(() => {
    const element = gridRef.current
    if (!element) return
    const observer = new ResizeObserver(() => setRowHeight(element.clientHeight / weeks))
    observer.observe(element)
    return () => observer.disconnect()
  }, [weeks])
  const maxChips = Math.max(1, Math.floor((rowHeight - 32) / 23))

  return (
    <div
      className="month"
      style={{ '--cols': headers.length } as React.CSSProperties}
      onTouchStart={event => { swipeStart.current = event.changedTouches[0]?.clientX ?? null }}
      onTouchEnd={event => {
        const start = swipeStart.current
        const end = event.changedTouches[0]?.clientX
        swipeStart.current = null
        if (start !== null && end !== undefined && Math.abs(end - start) > 56) onShift(end < start ? 1 : -1)
      }}
    >
      <div className="month-head">
        {headers.map(day => <span key={day}>{WEEKDAYS[day]}</span>)}
      </div>
      <div className="month-grid" ref={gridRef} style={{ '--rows': weeks } as React.CSSProperties}>
        {days.map((day, index) => {
          const key = isoOf(day)
          const dayItems = itemsByDate.get(key) ?? []
          const weekLabel = showSemesterWeeks && day.getDay() === prefs.weekStart ? semesterWeekLabel(day, prefs) : null
          const activeBreak = breakOn(day, prefs)
          const breakLabel = activeBreak?.name
          const columns = headers.length
          const previousBreak = index % columns === 0 ? undefined : breakOn(days[index - 1]!, prefs)
          const nextBreak = (index + 1) % columns === 0 ? undefined : breakOn(days[index + 1]!, prefs)
          const breakStarts = !!activeBreak && previousBreak?.id !== activeBreak.id
          const breakEnds = !!activeBreak && nextBreak?.id !== activeBreak.id
          const itemSlots = Math.max(0, maxChips - (weekLabel ? 1 : 0) - (breakLabel ? 1 : 0))
          const overflow = dayItems.length > itemSlots ? dayItems.length - Math.max(0, itemSlots - 1) : 0
          const shown = overflow ? dayItems.slice(0, Math.max(0, itemSlots - 1)) : dayItems
          const outside = day.getMonth() !== cursor.getMonth()
          return (
            <div className={`m-cell ${outside ? 'is-out' : ''} ${activeBreak ? 'has-break' : ''} ${sameDay(day, today) ? 'is-today' : ''}`} key={key}>
              <button className="m-fill" onClick={() => onCreate(day, null)} aria-label={`Add coursework on ${MONTHS[day.getMonth()]} ${day.getDate()}`} />
              <div className="m-top">
                <button className="m-date" onClick={() => onPickDay(day, 'day')}>
                  {day.getDate() === 1 ? `${MONTHS[day.getMonth()]!.slice(0, 3)} ${day.getDate()}` : day.getDate()}
                </button>
              </div>
              <div className="m-chips">
                {weekLabel && <div className="semester-week-chip"><span />{weekLabel}</div>}
                {breakLabel && <div className={`semester-break-chip ${breakStarts ? 'is-start' : ''} ${breakEnds ? 'is-end' : ''}`}>{breakStarts ? breakLabel : ''}</div>}
                {shown.map(item => <EventChip key={item.id} item={item} course={courseById.get(item.courseId)} onOpen={onOpenItem} />)}
                {overflow > 0 && (
                  <button className="m-more" onClick={event => onOpenDay(day, event.currentTarget)}>{overflow} more</button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

type Block<T> = { start: number; end: number; payload: T }

function packBlocks<T>(blocks: Array<Block<T>>) {
  const sorted = [...blocks].sort((a, b) => a.start - b.start || b.end - a.end)
  const placed: Array<{ block: Block<T>; col: number; cols: number }> = []
  let cluster: Array<{ block: Block<T>; col: number; cols: number }> = []
  let columnEnds: number[] = []

  function flush() {
    for (const entry of cluster) entry.cols = columnEnds.length
    placed.push(...cluster)
    cluster = []
    columnEnds = []
  }

  for (const block of sorted) {
    if (cluster.length && block.start >= Math.max(...columnEnds)) flush()
    let col = columnEnds.findIndex(end => end <= block.start)
    if (col === -1) {
      col = columnEnds.length
      columnEnds.push(block.end)
    } else {
      columnEnds[col] = block.end
    }
    cluster.push({ block, col, cols: 1 })
  }
  flush()
  return placed
}

function TimeGrid({ today, cursor, prefs, itemsByDate, courseById, meetingsOn, onCreate, onOpenItem, onOpenMeeting, onPickDay, single }: CalendarProps & { single: boolean }) {
  const weekDays = Array.from({ length: 7 }, (_, index) => addDays(startOfWeek(cursor, prefs.weekStart), index))
  const days = single ? [cursor] : prefs.weekends ? weekDays : weekDays.filter(day => day.getDay() !== 0 && day.getDay() !== 6)
  const hours = Array.from({ length: 24 }, (_, index) => index)

  const scrollRef = useRef<HTMLDivElement>(null)
  const [nowMinutes, setNowMinutes] = useState<number | null>(null)

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 7.5 * HOUR_HEIGHT })
  }, [])

  useEffect(() => {
    const tick = () => {
      const now = new Date()
      setNowMinutes((now.getHours() * 60) + now.getMinutes())
    }
    tick()
    const id = setInterval(tick, 60000)
    return () => clearInterval(id)
  }, [])

  function createFromClick(event: React.MouseEvent<HTMLDivElement>, day: Date) {
    const target = event.target as HTMLElement
    if (!target.classList.contains('tg-slot') && !target.classList.contains('tg-col')) return
    const rect = event.currentTarget.getBoundingClientRect()
    const raw = ((event.clientY - rect.top) / HOUR_HEIGHT) * 60
    onCreate(day, Math.max(0, Math.min(1410, Math.round(raw / 30) * 30)))
  }

  return (
    <div className={`tg ${single ? 'is-day' : ''}`} style={{ '--cols': days.length } as React.CSSProperties}>
      <div className="tg-head">
        <div className="tg-gutter-cell" />
        {days.map(day => (
          <div className="tg-day-head" key={isoOf(day)}>
            <span className={`tg-dow ${sameDay(day, today) ? 'is-today' : ''}`}>{WEEKDAYS[day.getDay()]}</span>
            <button className={`tg-date ${sameDay(day, today) ? 'is-today' : ''}`} onClick={() => onPickDay(day, 'day')}>{day.getDate()}</button>
          </div>
        ))}
      </div>

      <div className="tg-allday">
        <div className="tg-gutter-cell"><span>All day</span></div>
        {days.map(day => {
          const allDay = (itemsByDate.get(isoOf(day)) ?? []).filter(item => item.minutes === null)
          return (
            <div className="tg-allday-cell" key={isoOf(day)} onClick={() => onCreate(day, null)}>
              {allDay.map(item => <EventChip key={item.id} item={item} course={courseById.get(item.courseId)} onOpen={onOpenItem} showTime={false} />)}
            </div>
          )
        })}
      </div>

      <div className="tg-scroll" ref={scrollRef}>
        <div className="tg-body" style={{ height: 24 * HOUR_HEIGHT }}>
          <div className="tg-gutter">
            {hours.map(hour => <div className="tg-hour" key={hour}><span>{hour === 0 ? '' : timeLabel(hour * 60)}</span></div>)}
          </div>

          {days.map(day => {
            const timed = (itemsByDate.get(isoOf(day)) ?? []).filter(item => item.minutes !== null)
            const blocks: Array<Block<{ kind: 'item'; item: CalendarItem } | { kind: 'meeting'; meeting: Meeting }>> = [
              ...meetingsOn(day).map(meeting => ({ start: meeting.start, end: meeting.end, payload: { kind: 'meeting' as const, meeting } })),
              ...timed.map(item => ({ start: item.minutes!, end: item.endMinutes ?? Math.min(1440, item.minutes! + 30), payload: { kind: 'item' as const, item } })),
            ]

            return (
              <div className="tg-col" key={isoOf(day)} onClick={event => createFromClick(event, day)}>
                {hours.map(hour => <div className="tg-slot" key={hour} />)}

                {packBlocks(blocks).map(({ block, col, cols }) => {
                  const style = {
                    top: (block.start / 60) * HOUR_HEIGHT,
                    height: Math.max(22, ((block.end - block.start) / 60) * HOUR_HEIGHT - 2),
                    left: `calc(${(col / cols) * 100}% + 2px)`,
                    width: `calc(${100 / cols}% - 6px)`,
                  }
                  if (block.payload.kind === 'meeting') {
                    const { meeting } = block.payload
                    return (
                      <button
                        key={`${meeting.course.id}-${block.start}`}
                        className={`tg-meeting ${meeting.course.external ? 'is-external' : ''}`}
                        style={{ ...style, '--chip': meeting.course.color, '--chip-ink': ink(meeting.course.color) } as React.CSSProperties}
                        onClick={event => { event.stopPropagation(); onOpenMeeting(meeting, event.currentTarget) }}
                      >
                        <strong>{meeting.course.code}</strong>
                        <span>{timeLabel(meeting.start)} – {timeLabel(meeting.end)}</span>
                        <span>{meeting.session.label}{meeting.session.room ? ` · ${meeting.session.room}` : ''}</span>
                      </button>
                    )
                  }
                  const { item } = block.payload
                  const course = courseById.get(item.courseId)
                  return (
                    <button
                      key={item.id}
                      className={`tg-item ${item.done ? 'is-done' : ''} ${item.external ? 'is-external' : ''}`}
                      style={{ ...style, '--chip': course?.color ?? '#5f6368' } as React.CSSProperties}
                      onClick={event => { event.stopPropagation(); onOpenItem(item, event.currentTarget) }}
                    >
                      {item.done && <Check className="chip-check" />}
                      <strong>{item.title}</strong>
                      <span>{timeLabel(item.minutes!)} · {course?.code}</span>
                    </button>
                  )
                })}

                {sameDay(day, today) && nowMinutes !== null && (
                  <div className="tg-now" style={{ top: (nowMinutes / 60) * HOUR_HEIGHT }}><i /></div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function AgendaRow({ item, course, onOpen }: { item: CalendarItem; course?: Course; onOpen: (item: CalendarItem, el: HTMLElement) => void }) {
  return (
    <button className={`agenda-row ${item.done ? 'is-done' : ''}`} onClick={event => onOpen(item, event.currentTarget)}>
      <span className="agenda-dot" style={{ background: course?.color ?? '#5f6368' }} />
      <span className="agenda-time">{item.minutes === null ? 'All day' : timeLabel(item.minutes)}</span>
      <span className="agenda-title">{item.title}</span>
      <span className="agenda-course">{course?.code}</span>
      <span className="agenda-type">{item.milestone ? 'Milestone' : item.external ? 'Google' : item.type}</span>
    </button>
  )
}

function ScheduleView({ today, cursor, itemsByDate, courseById, meetingsOn, onOpenItem, onOpenMeeting, onCreate }: CalendarProps) {
  const start = cursor.getMonth() === today.getMonth() && cursor.getFullYear() === today.getFullYear() ? today : new Date(cursor.getFullYear(), cursor.getMonth(), 1)
  const days = Array.from({ length: 120 }, (_, index) => addDays(start, index))
    .map(day => ({ day, items: itemsByDate.get(isoOf(day)) ?? [], meetings: meetingsOn(day) }))
    .filter(entry => entry.items.length > 0)

  if (days.length === 0) {
    return (
      <div className="agenda">
        <div className="agenda-empty">
          <p>Nothing scheduled from {MONTHS[start.getMonth()]} {start.getDate()}.</p>
          <button className="ghost-btn" onClick={() => onCreate(start, null)}><Plus /> Add coursework</button>
        </div>
      </div>
    )
  }

  let lastMonth = -1
  return (
    <div className="agenda">
      {days.map(({ day, items, meetings }) => {
        const showMonth = day.getMonth() !== lastMonth
        lastMonth = day.getMonth()
        return (
          <div className={`agenda-day ${sameDay(day, today) ? 'is-today' : ''}`} key={isoOf(day)}>
            <div className="agenda-date">
              <span className="agenda-month">{showMonth ? MONTHS[day.getMonth()]!.slice(0, 3) : ''}</span>
              <span className="agenda-num">{day.getDate()}</span>
              <span className="agenda-dow">{WEEKDAYS[day.getDay()]}</span>
            </div>
            <div className="agenda-entries">
              {items.map(item => <AgendaRow key={item.id} item={item} course={courseById.get(item.courseId)} onOpen={onOpenItem} />)}
              {meetings.length > 0 && (
                <div className="agenda-classes">
                  {meetings.map(meeting => (
                    <button
                      key={meeting.course.id}
                      className={`agenda-class ${meeting.course.external ? 'is-external' : ''}`}
                      style={{ '--chip': meeting.course.color } as React.CSSProperties}
                      onClick={event => onOpenMeeting(meeting, event.currentTarget)}
                    >
                      {meeting.course.code} · {timeLabel(meeting.start)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

type SearchProps = {
  query: string
  results: Item[]
  courseById: Map<string, Course>
  today: Date
  onOpen: (item: Item, el: HTMLElement) => void
  onClear: () => void
}

function SearchResults({ query, results, courseById, today, onOpen, onClear }: SearchProps) {
  return (
    <div className="agenda">
      <div className="search-head">
        <span>{results.length} result{results.length === 1 ? '' : 's'} for “{query.trim()}”</span>
        <button className="ghost-btn" onClick={onClear}><X /> Clear</button>
      </div>
      {results.map(item => {
        const day = parseISO(item.date)
        const offset = daysBetween(today, day)
        return (
          <div className="agenda-day" key={item.id}>
            <div className="agenda-date">
              <span className="agenda-month">{MONTHS[day.getMonth()]!.slice(0, 3)}</span>
              <span className="agenda-num">{day.getDate()}</span>
              <span className="agenda-dow">{offset === 0 ? 'TODAY' : offset < 0 ? `${-offset}d ago` : `in ${offset}d`}</span>
            </div>
            <div className="agenda-entries">
              <AgendaRow item={item} course={courseById.get(item.courseId)} onOpen={onOpen} />
            </div>
          </div>
        )
      })}
      {results.length === 0 && <div className="agenda-empty"><p>No coursework matches that search.</p></div>}
    </div>
  )
}

/* ---------- task board ---------- */

type Column = { id: string; title: string; color: string; course?: Course }

function taskHeading(date: Date, today: Date) {
  const diff = daysBetween(today, date)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Tomorrow'
  if (diff === -1) return 'Yesterday'
  const day = WEEKDAYS[date.getDay()]!
  return `${day[0]}${day.slice(1).toLowerCase()}, ${MONTHS[date.getMonth()]!.slice(0, 3)} ${date.getDate()}`
}

type TaskBoardProps = {
  today: Date
  semesters: Semester[]
  semester?: Semester
  currentSemester?: Semester
  weekStart: number
  onSemester: (id: string) => void
  courses: Course[]
  items: Item[]
  onAdd: (courseId: string) => void
  onToggle: (id: string) => void
  onOpen: (item: Item) => void
  onCourseSettings: (course: Course) => void
  onAddCourse: () => void
}

function TaskBoard({ today, semesters, semester, currentSemester, weekStart, onSemester, courses, items, onAdd, onToggle, onOpen, onCourseSettings, onAddCourse }: TaskBoardProps) {
  const courseIds = courses.map(course => course.id)
  const columns: Column[] = [
    ...courses.map(course => ({ id: course.id, title: course.code, color: course.color, course })),
    { id: '', title: 'Other', color: '#9aa0a6' },
  ]
  const status = semester ? semesterStatus(semester, currentSemester, today, weekStart) : 'Current'

  return (
    <div className="board-wrap">
      {semesters.length > 1 && semester && (
        <div className="board-bar">
          <ChoicePicker
            compact
            value={semester.id}
            options={semesters.map(entry => ({ value: entry.id, label: `${entry.name || semesterName(entry.start)} · ${semesterStatus(entry, currentSemester, today, weekStart)}` }))}
            onChange={onSemester}
          />
          {status !== 'Current' && <span className="board-note">{status === 'Past' ? 'Past semester — hidden from your sidebar.' : 'Upcoming — these courses join your sidebar when the semester starts.'}</span>}
          {status !== 'Current' && currentSemester && <button type="button" className="text-button" onClick={() => onSemester(currentSemester.id)}>Back to current</button>}
        </div>
      )}
      <div className="board">
        {columns.map(column => (
          <TaskColumn
            key={column.id || 'other'}
            today={today}
            column={column}
            items={items.filter(item => column.id ? item.courseId === column.id : !courseIds.includes(item.courseId))}
            onAdd={onAdd}
            onToggle={onToggle}
            onOpen={onOpen}
            onCourseSettings={onCourseSettings}
          />
        ))}
        <button className="board-new" onClick={onAddCourse}><Plus /> New course</button>
      </div>
    </div>
  )
}

type TaskColumnProps = {
  today: Date
  column: Column
  items: Item[]
  onAdd: (courseId: string) => void
  onToggle: (id: string) => void
  onOpen: (item: Item) => void
  onCourseSettings: (course: Course) => void
}

function TaskColumn({ today, column, items, onAdd, onToggle, onOpen, onCourseSettings }: TaskColumnProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useDismiss<HTMLDivElement>(menuOpen, () => setMenuOpen(false))
  const todayIso = isoOf(today)

  // Open work is grouped under its due date, the way Google Tasks stacks a list.
  const groups: Array<{ date: string; label: string; late: boolean; items: Item[] }> = []
  for (const item of items.filter(entry => !entry.done).sort((a, b) => a.date.localeCompare(b.date) || (a.minutes ?? -1) - (b.minutes ?? -1))) {
    const group = groups[groups.length - 1]
    if (group && group.date === item.date) group.items.push(item)
    else groups.push({ date: item.date, label: taskHeading(parseISO(item.date), today), late: item.date < todayIso, items: [item] })
  }
  const done = items.filter(item => item.done).sort((a, b) => b.date.localeCompare(a.date))

  return (
    <section className="task-col">
      <header className="task-col-head">
        <span className="task-dot" style={{ background: column.color }} />
        <h3 title={column.course?.name}>{column.title}</h3>
        {column.course && (
          <div className="task-menu" ref={menuRef}>
            <button className="icon-btn sm" onClick={() => setMenuOpen(open => !open)} aria-label={`Options for ${column.title}`}><MoreVertical /></button>
            {menuOpen && (
              <div className="menu right">
                <button onClick={() => { setMenuOpen(false); onAdd(column.id) }}>Add a task</button>
                <button onClick={() => { setMenuOpen(false); onCourseSettings(column.course!) }}>Course settings</button>
              </div>
            )}
          </div>
        )}
      </header>

      <button className="task-add" onClick={() => onAdd(column.id)}><CirclePlus /> Add a task</button>

      {items.length === 0 ? (
        <div className="task-empty">
          <span className="task-empty-art"><ListTodo /></span>
          <strong>No tasks yet</strong>
          <p>{column.course ? `Anything you add for ${column.title} shows up here and on the calendar.` : 'Work without a course lands here.'}</p>
        </div>
      ) : (
        <div className="task-list">
          {groups.map(group => (
            <div key={group.date}>
              <div className={`task-group ${group.late ? 'is-late' : ''}`}>{group.label}</div>
              {group.items.map(item => <TaskRow key={item.id} item={item} onToggle={onToggle} onOpen={onOpen} />)}
            </div>
          ))}
          {done.length > 0 && (
            <>
              <div className="task-group is-muted">Completed ({done.length})</div>
              {done.map(item => <TaskRow key={item.id} item={item} onToggle={onToggle} onOpen={onOpen} />)}
            </>
          )}
        </div>
      )}
    </section>
  )
}

function TaskRow({ item, onToggle, onOpen }: { item: Item; onToggle: (id: string) => void; onOpen: (item: Item) => void }) {
  const progress = item.type === 'Project' ? projectProgress(item) : null
  return (
    <div className={`task-row ${item.done ? 'is-done' : ''}`}>
      <button className="task-check" onClick={() => onToggle(item.id)} aria-label={item.done ? `Mark ${item.title} as not done` : `Mark ${item.title} as done`}>
        {item.done && <Check />}
      </button>
      <button className="task-main" onClick={() => onOpen(item)}>
        <span className="task-title">{item.title}</span>
        <span className="task-meta">{item.type}{item.minutes === null ? '' : ` · ${timeLabel(item.minutes)}`}</span>
        {progress && <span className="task-progress"><i><b style={{ width: `${progress.percent}%` }} /></i>{progress.total ? `${progress.complete}/${progress.total} milestones` : 'Add milestones'}</span>}
        {item.notes && <span className="task-notes">{item.notes}</span>}
      </button>
    </div>
  )
}

/* ---------- popovers + dialogs ---------- */

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const longDate = (date: Date) => `${DAY_NAMES[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()}`

function dueLabel(date: Date, today: Date) {
  const diff = daysBetween(today, date)
  if (diff === 0) return 'Due today'
  if (diff === 1) return 'Due tomorrow'
  if (diff === -1) return 'Was due yesterday'
  return diff > 0 ? `Due in ${diff} days` : `Overdue by ${-diff} days`
}

type PopupProps = {
  popup: Popup
  today: Date
  courseById: Map<string, Course>
  itemsByDate: Map<string, CalendarItem[]>
  meetingsOn: (date: Date) => Meeting[]
  onClose: () => void
  onToggleDone: (id: string) => void
  onToggleMilestone: (projectId: string, milestoneId: string) => void
  onDelete: (id: string) => void
  onEdit: (item: Item) => void
  onEditCourse: (course: Course) => void
  onOpenItem: (item: CalendarItem, el: HTMLElement) => void
  onOpenDay: (date: Date) => void
}

function PopupCard({ popup, today, courseById, itemsByDate, meetingsOn, onClose, onToggleDone, onToggleMilestone, onDelete, onEdit, onEditCourse, onOpenItem, onOpenDay }: PopupProps) {
  const width = 336
  const left = Math.min(Math.max(12, popup.rect.left - 8), window.innerWidth - width - 12)
  const belowSpace = window.innerHeight - popup.rect.bottom
  const top = belowSpace > 240 ? popup.rect.bottom + 8 : Math.max(12, popup.rect.top - 248)

  return (
    <div className="popup" style={{ left, top, width }} role="dialog">
      {popup.kind === 'item' && (() => {
        const item = popup.item
        const course = courseById.get(item.courseId)
        const date = parseISO(item.date)
        return (
          <>
            <header className="popup-head">
              <div className="popup-tools">
                {!item.external && <button className="icon-btn sm" onClick={() => onEdit(item.project ?? item)} aria-label={item.milestone ? 'Edit project' : 'Edit'}><SquarePen /></button>}
                {!item.external && !item.milestone && <button className="icon-btn sm" onClick={() => onDelete(item.id)} aria-label="Delete"><Trash2 /></button>}
                <button className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button>
              </div>
            </header>
            <div className="popup-body">
              <div className="popup-title">
                <span className="popup-swatch" style={{ background: course?.color ?? '#5f6368' }} />
                <div>
                  <h2 className={item.done ? 'is-done' : ''}>{item.title}</h2>
                  <p>{longDate(date)}{item.minutes === null ? '' : ` · ${timeLabel(item.minutes)}`}{item.milestone ? ` · ${item.project?.title}` : ''}</p>
                </div>
              </div>
              <p className="popup-meta"><BookOpen /> {course ? `${course.code} · ${course.name}` : 'No course'}</p>
              {item.external
                ? <p className="popup-meta"><RefreshCw /> Read-only · Synced from Google</p>
                : <p className="popup-meta"><Clock3 /> {item.type === 'Class Note' ? 'Class Note' : `${item.done ? 'Completed' : dueLabel(date, today)} · ${item.milestone ? 'Milestone' : item.type}`}</p>}
              {item.location && <p className="popup-meta"><MapPin /> {item.location}</p>}
              {item.type === 'Test' && (item.studyTopics || item.weight || (item.studyTasks?.length ?? 0) > 0) && <div className="popup-details test-summary">
                {item.studyTopics && <p><strong>Topics</strong> {item.studyTopics}</p>}
                {item.weight && <p><strong>Weight</strong> {item.weight}</p>}
                {(item.studyTasks?.length ?? 0) > 0 && <p><strong>Study plan</strong> {item.studyTasks!.filter(task => task.done).length}/{item.studyTasks!.length} complete</p>}
              </div>}
              {item.type === 'Project' && !item.milestone && (() => { const progress = projectProgress(item); return <div className="popup-details project-summary">
                <div className="progress-label"><strong>Milestones</strong><span>{progress.complete}/{progress.total} complete</span></div>
                <div className="progress-track"><span style={{ width: `${progress.percent}%` }} /></div>
                {item.milestones?.slice(0, 4).map(milestone => <p className={milestone.done ? 'is-complete' : ''} key={milestone.id}>{milestone.done ? '✓' : '○'} {milestone.title || 'Untitled milestone'} <span>{milestone.date}</span></p>)}
                {progress.total === 0 && <p className="detail-empty">Add milestones to track this project.</p>}
              </div> })()}
              {item.notes && !item.milestone && <p className="popup-notes">{item.notes}</p>}
              {item.milestone && item.project && <button className={`popup-done ${item.done ? 'is-done' : ''}`} onClick={() => onToggleMilestone(item.project!.id, item.milestone!.id)}>
                <Check /> {item.done ? 'Mark milestone as not done' : 'Mark milestone as done'}
              </button>}
              {!item.external && !item.milestone && item.type !== 'Class Note' && <button className={`popup-done ${item.done ? 'is-done' : ''}`} onClick={() => onToggleDone(item.id)}>
                <Check /> {item.done ? 'Mark as not done' : 'Mark as done'}
              </button>}
              {item.external && item.sourceUrl && <a className="popup-source" href={item.sourceUrl} target="_blank" rel="noreferrer">Open in Google Calendar <ExternalLink /></a>}
            </div>
          </>
        )
      })()}

      {popup.kind === 'meeting' && (
        <>
          <header className="popup-head">
            <div className="popup-tools">
              {!popup.meeting.course.external && <button className="icon-btn sm" onClick={() => onEditCourse(popup.meeting.course)} aria-label="Course settings"><SquarePen /></button>}
              <button className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button>
            </div>
          </header>
          <div className="popup-body">
            <div className="popup-title">
              <span className="popup-swatch" style={{ background: popup.meeting.course.color }} />
              <div>
                <h2>{popup.meeting.course.code}</h2>
                <p>{longDate(popup.meeting.date)} · {timeLabel(popup.meeting.start)} – {timeLabel(popup.meeting.end)}</p>
              </div>
            </div>
            <p className="popup-meta"><BookOpen /> {popup.meeting.course.name}</p>
            <p className="popup-meta"><MapPin /> {popup.meeting.session.label}{popup.meeting.session.room ? ` · ${popup.meeting.session.room}` : ' · Room TBD'}</p>
          </div>
        </>
      )}

      {popup.kind === 'day' && (
        <>
          <header className="popup-head">
            <div className="popup-day">
              <span>{WEEKDAYS[popup.date.getDay()]}</span>
              <strong>{popup.date.getDate()}</strong>
            </div>
            <div className="popup-tools">
              <button className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button>
            </div>
          </header>
          <div className="popup-body popup-list">
            {(itemsByDate.get(isoOf(popup.date)) ?? []).map(item => (
              <EventChip key={item.id} item={item} course={courseById.get(item.courseId)} onOpen={onOpenItem} />
            ))}
            {meetingsOn(popup.date).map(meeting => (
              <div className="popup-class" key={meeting.course.id} style={{ '--chip': meeting.course.color } as React.CSSProperties}>
                {meeting.course.code} · {timeLabel(meeting.start)}
              </div>
            ))}
            <button className="ghost-btn" onClick={() => onOpenDay(popup.date)}>Open day view</button>
          </div>
        </>
      )}
    </div>
  )
}

function Dialog({ children, onClose, wide = false, floating = false, scrollable = false, dismissible = true }: { children: React.ReactNode; onClose: () => void; wide?: boolean; floating?: boolean; scrollable?: boolean; dismissible?: boolean }) {
  return (
    <div className="dialog-backdrop" onMouseDown={event => { if (dismissible && event.target === event.currentTarget) onClose() }}>
      <div className={`dialog ${wide ? 'is-wide' : ''} ${floating ? 'is-floating' : ''} ${scrollable ? 'is-scrollable' : ''}`} role="dialog" aria-modal="true">{children}</div>
    </div>
  )
}

type ItemDialogProps = {
  state: { draft: Item; isNew: boolean }
  courses: Course[]
  semesterIdFor: (iso: string) => string | undefined
  onClose: () => void
  onSave: (draft: Item, isNew: boolean) => void
  onDelete: (id: string) => void
}

function ItemDialog({ state, courses, semesterIdFor, onClose, onSave, onDelete }: ItemDialogProps) {
  const [draft, setDraft] = useState(state.draft)
  // Only the due date's semester is offered, plus whatever course is already chosen.
  const courseChoices = courses.filter(course => course.semesterId === semesterIdFor(draft.date) || course.id === draft.courseId)
  const allDay = draft.minutes === null
  const patch = (values: Partial<Item>) => setDraft(current => ({ ...current, ...values }))
  const studyTasks = draft.studyTasks ?? []
  const milestones = draft.milestones ?? []
  const addStudyTask = () => patch({ studyTasks: [...studyTasks, { id: detailId(), title: '', done: false }] })
  const addMilestone = () => patch({ milestones: [...milestones, { id: detailId(), title: '', date: draft.date, done: false }] })

  function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!draft.title.trim()) return
    onSave({ ...draft, title: draft.title.trim() }, state.isNew)
  }

  return (
    <Dialog onClose={onClose} scrollable>
      <form onSubmit={submit}>
        <header className="dialog-head">
          <h2>{state.isNew ? (draft.type === 'Class Note' ? 'Add class note' : 'Add coursework') : (draft.type === 'Class Note' ? 'Edit class note' : 'Edit coursework')}</h2>
          <button type="button" className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button>
        </header>

        <div className="dialog-body">
          <input
            className="title-input"
            autoFocus
            value={draft.title}
            placeholder={draft.type === 'Class Note' ? 'Online class, guest speaker…' : 'Add a title'}
            onChange={event => patch({ title: event.target.value })}
          />

          <div className="segmented">
            {ITEM_TYPES.map(type => (
              <button key={type} type="button" className={draft.type === type ? 'is-active' : ''} onClick={() => patch({ type, ...(type === 'Class Note' ? { done: false } : {}) })}>{type}</button>
            ))}
          </div>

          <label className="field">
            <span>Course</span>
            <ChoicePicker value={draft.courseId} options={[...courseChoices.map(course => ({ value: course.id, label: `${course.code} · ${course.name}` })), { value: '', label: 'No course' }]} onChange={courseId => patch({ courseId })} />
          </label>

          <div className="field-row">
            <label className="field">
              <span>{draft.type === 'Class Note' ? 'Class date' : 'Due date'}</span>
              <DueDatePicker value={draft.date} onChange={date => patch({ date })} />
            </label>
            <label className="field">
              <span>Time</span>
              {allDay ? <div className="time-disabled">All day</div> : <MeetingTimePicker value={draft.minutes ?? 1439} onChange={minutes => patch({ minutes })} />}
            </label>
          </div>

          <label className="check-line">
            <input type="checkbox" checked={allDay} onChange={event => patch({ minutes: event.target.checked ? null : 1439 })} />
            <span>All day</span>
          </label>

          {draft.type === 'Test' && <section className="detail-panel test-details">
            <div className="detail-panel-head">Study plan</div>
            <div className="field-row">
              <label className="field"><span>Topics / units</span><input value={draft.studyTopics ?? ''} placeholder="Ch. 4–6, derivatives…" onChange={event => patch({ studyTopics: event.target.value })} /></label>
              <label className="field"><span>Weight</span><input value={draft.weight ?? ''} placeholder="20%" onChange={event => patch({ weight: event.target.value })} /></label>
            </div>
            <DetailChecklist entries={studyTasks} empty="No study tasks yet" onChange={studyTasks => patch({ studyTasks })} onAdd={addStudyTask} addLabel="Add study task" />
          </section>}

          {draft.type === 'Project' && <section className="detail-panel project-details">
            <div className="detail-panel-head">Project plan</div>
            <label className="field"><span>Start date</span><DueDatePicker value={draft.startDate || draft.date} onChange={startDate => patch({ startDate })} /></label>
            <MilestoneList milestones={milestones} onChange={milestones => patch({ milestones })} onAdd={addMilestone} />
          </section>}

          <label className="field">
            <span>Notes</span>
            <textarea rows={3} value={draft.notes} placeholder={draft.type === 'Class Note' ? 'Add any details for this class day…' : 'Chapter 4, submit on Gradescope…'} onChange={event => patch({ notes: event.target.value })} />
          </label>
        </div>

        <footer className="dialog-foot">
          {!state.isNew && (
            <button type="button" className="ghost-btn danger" onClick={() => onDelete(draft.id)}><Trash2 /> Delete</button>
          )}
          <div className="spacer" />
          <button type="button" className="ghost-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-btn">Save</button>
        </footer>
      </form>
    </Dialog>
  )
}

function DetailChecklist({ entries, empty, onChange, onAdd, addLabel }: { entries: ChecklistEntry[]; empty: string; onChange: (entries: ChecklistEntry[]) => void; onAdd: () => void; addLabel: string }) {
  const update = (id: string, values: Partial<ChecklistEntry>) => onChange(entries.map(entry => entry.id === id ? { ...entry, ...values } : entry))
  return <div className="detail-list">
    {entries.length === 0 && <p className="detail-empty">{empty}</p>}
    {entries.map(entry => <div className="detail-row" key={entry.id}>
      <input type="checkbox" checked={entry.done} onChange={event => update(entry.id, { done: event.target.checked })} aria-label={`Mark ${entry.title || 'study task'} complete`} />
      <input value={entry.title} placeholder="Study task" onChange={event => update(entry.id, { title: event.target.value })} />
      <button type="button" className="detail-remove" onClick={() => onChange(entries.filter(current => current.id !== entry.id))} aria-label="Remove study task"><X /></button>
    </div>)}
    <button type="button" className="detail-add" onClick={onAdd}><Plus /> {addLabel}</button>
  </div>
}

function MilestoneList({ milestones, onChange, onAdd }: { milestones: Milestone[]; onChange: (milestones: Milestone[]) => void; onAdd: () => void }) {
  const update = (id: string, values: Partial<Milestone>) => onChange(milestones.map(milestone => milestone.id === id ? { ...milestone, ...values } : milestone))
  return <div className="detail-list milestone-list">
    {milestones.length === 0 && <p className="detail-empty">No milestones yet — add the important checkpoints.</p>}
    {milestones.map(milestone => <div className="detail-row milestone-row" key={milestone.id}>
      <input type="checkbox" checked={milestone.done} onChange={event => update(milestone.id, { done: event.target.checked })} aria-label={`Mark ${milestone.title || 'milestone'} complete`} />
      <input value={milestone.title} placeholder="Milestone" onChange={event => update(milestone.id, { title: event.target.value })} />
      <DueDatePicker value={milestone.date} onChange={date => update(milestone.id, { date })} />
      <button type="button" className="detail-remove" onClick={() => onChange(milestones.filter(current => current.id !== milestone.id))} aria-label="Remove milestone"><X /></button>
    </div>)}
    <button type="button" className="detail-add" onClick={onAdd}><Plus /> Add milestone</button>
  </div>
}

type CourseDialogProps = {
  state: { draft: Course; isNew: boolean }
  // Omitted for friends' manually entered schedules, which have no semesters.
  semesters?: Semester[]
  onClose: () => void
  onSave: (draft: Course, isNew: boolean) => void
  onDelete: (id: string) => void
}

function CourseDialog({ state, semesters, onClose, onSave, onDelete }: CourseDialogProps) {
  const [draft, setDraft] = useState(state.draft)
  const patch = (values: Partial<Course>) => setDraft(current => ({ ...current, ...values }))
  const patchMeeting = (id: string, values: Partial<CourseMeeting>) => patch({ meetings: draft.meetings.map(meeting => meeting.id === id ? { ...meeting, ...values } : meeting) })
  const duplicateMeeting = (meeting: CourseMeeting) => patch({ meetings: [...draft.meetings, { ...meeting, id: `meeting-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` }] })

  function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!draft.code.trim()) return
    onSave({ ...draft, code: draft.code.trim(), name: draft.name.trim() || draft.code.trim(), meetings: draft.meetings.map(meeting => ({ ...meeting, end: Math.max(meeting.end, meeting.start + 15) })) }, state.isNew)
  }

  return (
    <Dialog onClose={onClose} wide>
      <form onSubmit={submit}>
        <header className="dialog-head">
          <h2>{state.isNew ? 'Add course' : 'Course settings'}</h2>
          <button type="button" className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button>
        </header>

        <div className="dialog-body">
          <input
            className="title-input"
            autoFocus
            value={draft.code}
            placeholder="Course code"
            onChange={event => patch({ code: event.target.value })}
          />

          <label className="field">
            <span>Course name</span>
            <input value={draft.name} placeholder="Course title" onChange={event => patch({ name: event.target.value })} />
          </label>

          {semesters && semesters.length > 1 && (
            <label className="field">
              <span>Semester</span>
              <ChoicePicker value={draft.semesterId ?? ''} options={semesters.map(semester => ({ value: semester.id, label: semester.name || semesterName(semester.start) }))} onChange={semesterId => patch({ semesterId })} />
            </label>
          )}

          <div className="field">
            <span>Color</span>
            <div className="swatches">
              {PALETTE.map(color => (
                <button
                  key={color}
                  type="button"
                  className={`swatch ${draft.color === color ? 'is-active' : ''}`}
                  style={{ background: color }}
                  onClick={() => patch({ color })}
                  aria-label={`Use color ${color}`}
                >
                  {draft.color === color && <Check />}
                </button>
              ))}
            </div>
          </div>

          <div className="field meetings-field">
            <div className="meetings-heading"><span>Meetings</span><button type="button" className="text-button" onClick={() => patch({ meetings: [...draft.meetings, newMeeting()] })}><Plus /> Add meeting</button></div>
            {draft.meetings.length === 0 && <p className="meeting-empty">Add each lecture, lab, or discussion separately. They can share a day or meet in different rooms.</p>}
            <div className="meeting-list">
              {draft.meetings.map((meeting, index) => <div className="meeting-editor" key={meeting.id}>
                <div className="meeting-number">{index + 1}</div>
                <label><span>Day</span><ChoicePicker value={String(meeting.day)} options={WEEKDAYS.map((day, dayIndex) => ({ value: String(dayIndex), label: day }))} onChange={value => patchMeeting(meeting.id, { day: Number(value) })} /></label>
                <label><span>Type</span><ChoicePicker value={meeting.label} options={['Lecture', 'Lab', 'Discussion', 'Recitation', 'Other'].map(label => ({ value: label, label }))} onChange={label => patchMeeting(meeting.id, { label })} /></label>
                <label><span>Starts</span><MeetingTimePicker value={meeting.start} onChange={start => patchMeeting(meeting.id, { start })} /></label>
                <label><span>Ends</span><MeetingTimePicker value={meeting.end} onChange={end => patchMeeting(meeting.id, { end })} /></label>
                <label className="meeting-room"><span>Room</span><input className="meeting-text-input" value={meeting.room} placeholder="Building / room" onChange={event => patchMeeting(meeting.id, { room: event.target.value })} /></label>
                <button type="button" className="duplicate-meeting" onClick={() => duplicateMeeting(meeting)} aria-label="Duplicate meeting" title="Duplicate meeting"><Copy /></button>
                <button type="button" className="remove-meeting" onClick={() => patch({ meetings: draft.meetings.filter(item => item.id !== meeting.id) })} aria-label="Remove meeting"><Trash2 /></button>
              </div>)}
            </div>
          </div>
        </div>

        <footer className="dialog-foot">
          {!state.isNew && (
            <button type="button" className="ghost-btn danger" onClick={() => onDelete(draft.id)}><Trash2 /> Delete course</button>
          )}
          <div className="spacer" />
          <button type="button" className="ghost-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-btn">Save</button>
        </footer>
      </form>
    </Dialog>
  )
}

function MeetingTimePicker({ value, onChange }: { value: number; onChange: (minutes: number) => void }) {
  const rawHour = Math.floor(value / 60)
  const hour = rawHour % 12 || 12
  const minute = value % 60
  const period = rawHour >= 12 ? 'PM' : 'AM'
  const [text, setText] = useState(formatTypedTime(value))
  const [quickOpen, setQuickOpen] = useState(false)
  useEffect(() => setText(formatTypedTime(value)), [value])
  const commit = () => {
    const parsed = parseTypedTime(text, period)
    if (parsed === null) setText(formatTypedTime(value))
    else onChange(parsed)
  }
  const togglePeriod = () => onChange((value + 720) % 1440)
  const setQuickTime = (nextHour = hour, nextMinute = minute, nextPeriod = period) => onChange(((nextHour % 12) + (nextPeriod === 'PM' ? 12 : 0)) * 60 + nextMinute)
  return <div className="meeting-time-picker">
    <input aria-label="Meeting time" value={text} onChange={event => setText(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(); event.currentTarget.blur() } }} placeholder="10:00 AM" />
    <button type="button" className="period-toggle" onClick={togglePeriod} aria-label="Toggle AM or PM">{period}</button>
    <button type="button" className="quick-time-toggle" onClick={() => setQuickOpen(current => !current)} aria-label="Choose a time in 15-minute intervals"><Clock3 /></button>
    {quickOpen && <div className="quick-time-menu"><div className="quick-time-head"><span>Quick pick</span><button type="button" onClick={() => setQuickOpen(false)}><X /></button></div><div className="quick-section"><span>Hour</span><div className="quick-hours">{Array.from({ length: 12 }, (_, index) => index + 1).map(option => <button type="button" className={option === hour ? 'is-selected' : ''} key={option} onClick={() => setQuickTime(option)}>{option}</button>)}</div></div><div className="quick-section quick-minutes-section"><span>Minutes</span><div className="quick-minutes">{[0, 15, 30, 45].map(option => <button type="button" className={option === minute ? 'is-selected' : ''} key={option} onClick={() => setQuickTime(hour, option)}>{pad(option)}</button>)}</div></div><div className="quick-period"><button type="button" className={period === 'AM' ? 'is-selected' : ''} onClick={() => setQuickTime(hour, minute, 'AM')}>AM</button><button type="button" className={period === 'PM' ? 'is-selected' : ''} onClick={() => setQuickTime(hour, minute, 'PM')}>PM</button></div></div>}
  </div>
}

function DueDatePicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value)
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => parseISO(value))
  useEffect(() => { setText(value); setMonth(parseISO(value)) }, [value])
  const commit = () => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(parseISO(text).getTime())) onChange(text)
    else setText(value)
  }
  const monthStart = new Date(month.getFullYear(), month.getMonth(), 1)
  const first = addDays(monthStart, -monthStart.getDay())
  const selected = parseISO(value)
  return <div className="due-date-picker">
    <input aria-label="Due date" value={text} onChange={event => setText(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(); event.currentTarget.blur() } }} placeholder="YYYY-MM-DD" />
    <button type="button" className="date-toggle" onClick={() => setOpen(current => !current)} aria-label="Open date picker"><CalendarDays /></button>
    {open && <div className="date-menu"><div className="date-menu-head"><button type="button" onClick={() => setMonth(current => addMonths(current, -1))} aria-label="Previous month"><ChevronLeft /></button><strong>{MONTHS[month.getMonth()]} {month.getFullYear()}</strong><button type="button" onClick={() => setMonth(current => addMonths(current, 1))} aria-label="Next month"><ChevronRight /></button></div><div className="date-weekdays">{WEEKDAY_INITIALS.map((day, index) => <span key={`${day}-${index}`}>{day}</span>)}</div><div className="date-grid">{Array.from({ length: 42 }, (_, index) => addDays(first, index)).map(day => { const inMonth = day.getMonth() === month.getMonth(); const active = sameDay(day, selected); return <button type="button" className={`${!inMonth ? 'is-outside' : ''} ${active ? 'is-selected' : ''}`} key={isoOf(day)} onClick={() => { onChange(isoOf(day)); setOpen(false) }}>{day.getDate()}</button> })}</div></div>}
  </div>
}

function formatTypedTime(value: number) {
  const hour = Math.floor(value / 60)
  const minute = value % 60
  return `${hour % 12 || 12}:${pad(minute)} ${hour >= 12 ? 'PM' : 'AM'}`
}

function parseTypedTime(text: string, fallbackPeriod: 'AM' | 'PM') {
  const match = text.trim().toUpperCase().match(/^(\d{1,2})(?::?(\d{2}))?\s*(AM|PM)?$/)
  if (!match) return null
  const rawHour = Number(match[1])
  const minute = Number(match[2] ?? 0)
  if (minute > 59 || rawHour > 23 || rawHour < 0) return null
  if (rawHour > 12 && match[3]) return null
  if (rawHour > 12) return (rawHour * 60) + minute
  const period = (match[3] as 'AM' | 'PM' | undefined) ?? fallbackPeriod
  return ((rawHour % 12) + (period === 'PM' ? 12 : 0)) * 60 + minute
}

function ChoicePicker({ value, options, onChange, compact = false }: { value: string; options: Array<{ value: string; label: string }>; onChange: (value: string) => void; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const selected = options.find(option => option.value === value)?.label ?? value
  return <div className={`choice-picker ${compact ? 'is-compact' : ''}`}>
    <button type="button" className="choice-trigger" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(current => !current)}>{selected}<ChevronDown /></button>
    {open && <div className="choice-menu" role="listbox">{options.map(option => <button type="button" role="option" aria-selected={option.value === value} className={option.value === value ? 'is-selected' : ''} key={option.value} onClick={() => { onChange(option.value); setOpen(false) }}>{option.label}{option.value === value && <Check />}</button>)}</div>}
  </div>
}

const SHORTCUTS: Array<[string, string]> = [
  ['T', 'Jump to today'],
  ['M / W / D / A', 'Month, week, day, schedule'],
  ['← / →', 'Previous or next period'],
  ['C', 'Create coursework'],
  ['Esc', 'Close menus and dialogs'],
]

function PeoplePanel({ schedules, manualSchedules, sharedWith, selected, loading, onClose, onToggle, onAddManual, onAddManualCourse, onDeleteManual, onShare, onRevoke }: {
  schedules: SharedSchedule[]
  manualSchedules: ManualSchedule[]
  sharedWith: SharedRecipient[]
  selected: string[]
  loading: boolean
  onClose: () => void
  onToggle: (userId: string) => void
  onAddManual: () => void
  onAddManualCourse: (scheduleId: string) => void
  onDeleteManual: (scheduleId: string) => void
  onShare: (username: string) => Promise<void>
  onRevoke: (userId: string) => Promise<void>
}) {
  const [username, setUsername] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function share(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!username.trim()) return
    setBusy(true)
    setMessage('')
    try {
      await onShare(username.trim())
      setUsername('')
      setMessage('Schedule shared.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not share your schedule')
    } finally {
      setBusy(false)
    }
  }

  async function revoke(userId: string) {
    setBusy(true)
    setMessage('')
    try {
      await onRevoke(userId)
      setMessage('Sharing removed.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not remove this share')
    } finally {
      setBusy(false)
    }
  }

  return <aside className="people-panel" aria-label="People and shared schedules">
    <header className="people-head"><div><span>People</span><strong>Shared schedules</strong></div><button type="button" className="icon-btn sm" onClick={onClose} aria-label="Close people panel"><X /></button></header>

    <section className="people-section">
      <div className="people-section-head"><span>Show on calendar</span><small>{selected.length ? `${selected.length} on` : 'None'}</small></div>
      {loading && <p className="people-empty">Loading schedules…</p>}
      {!loading && schedules.length === 0 && <p className="people-empty">Nobody has shared their class schedule with you.</p>}
      <div className="people-list">{schedules.map(schedule => <label className="person-toggle" key={schedule.userId}><input type="checkbox" checked={selected.includes(schedule.userId)} onChange={() => onToggle(schedule.userId)} /><span className="person-mark" /><span><strong>{schedule.name}</strong><small>{schedule.courses.length} {schedule.courses.length === 1 ? 'course' : 'courses'}</small></span></label>)}</div>
    </section>

    <section className="people-section manual-schedules-section">
      <div className="people-section-head"><span>Added manually</span><button type="button" className="text-button" onClick={onAddManual}><Plus /> Add</button></div>
      {manualSchedules.length === 0 && <p className="people-empty">Add someone’s classes without needing their account.</p>}
      <div className="people-list">{manualSchedules.map(schedule => <div className="manual-person" key={schedule.id}><label className="person-toggle"><input type="checkbox" checked={selected.includes(`manual-${schedule.id}`)} onChange={() => onToggle(`manual-${schedule.id}`)} /><span className="person-mark" /><span><strong>{schedule.name}</strong><small>{schedule.courses.length} {schedule.courses.length === 1 ? 'course' : 'courses'}</small></span></label><div className="manual-tools"><button type="button" onClick={() => onAddManualCourse(schedule.id)}>Add class</button><button type="button" onClick={() => onDeleteManual(schedule.id)}>Remove</button></div></div>)}</div>
    </section>

    <section className="people-section people-share-section">
      <div className="people-section-head"><span>Share yours</span></div>
      <form className="share-form" onSubmit={share}><input value={username} onChange={event => setUsername(event.target.value)} minLength={3} maxLength={30} placeholder="Friend’s username" aria-label="Friend username" /><button className="primary-btn" disabled={busy} type="submit">Add</button></form>
      {message && <p className="people-message">{message}</p>}
      {sharedWith.length > 0 && <div className="people-list shared-list">{sharedWith.map(person => <div className="shared-person" key={person.userId}><span className="person-mark" /><strong>{person.name}</strong><button type="button" onClick={() => void revoke(person.userId)} disabled={busy}>Remove</button></div>)}</div>}
    </section>
    <footer className="people-foot">Class meetings only · Coursework stays private</footer>
  </aside>
}

function ManualPersonDialog({ onClose, onSave }: { onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState('')
  return <Dialog onClose={onClose}>
    <form onSubmit={event => { event.preventDefault(); if (name.trim()) onSave(name.trim()) }}>
      <header className="dialog-head"><h2>Add someone’s schedule</h2><button type="button" className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button></header>
      <div className="dialog-body"><label className="field"><span>Name</span><input value={name} onChange={event => setName(event.target.value)} placeholder="Friend’s name" autoFocus required /></label><p className="account-note">Next, add their classes and meeting times. This schedule stays private to your account.</p></div>
      <footer className="dialog-foot"><div className="spacer" /><button type="button" className="ghost-btn" onClick={onClose}>Cancel</button><button className="primary-btn" type="submit">Continue</button></footer>
    </form>
  </Dialog>
}

function AccountDialog({ onClose, required = false }: { onClose: () => void; required?: boolean }) {
  const { data: sessionData } = authClient.useSession()
  const [mode, setMode] = useState<'sign-in' | 'create'>('sign-in')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage('')
    setBusy(true)
    const cleanUsername = username.trim()
    const result = mode === 'create'
      // Better Auth's username plugin extends its email/password provider. The
      // server keeps an internal, non-contact address so the app itself stays
      // a username + password sign-up flow.
      ? await authClient.signUp.email({ name: cleanUsername, username: cleanUsername, email: `${cleanUsername.toLowerCase()}@local.coursework`, password })
      : await authClient.signIn.username({ username, password })
    setBusy(false)
    if (result.error) {
      setMessage(result.error.message ?? 'That account could not be used.')
      return
    }
    onClose()
  }

  async function signOut() {
    setBusy(true)
    await authClient.signOut()
    setBusy(false)
    onClose()
  }

  if (sessionData?.user) {
    const name = sessionData.user.displayUsername ?? sessionData.user.username ?? sessionData.user.name
    return <Dialog onClose={onClose}>
      <header className="dialog-head"><h2>Account</h2><button type="button" className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button></header>
      <div className="dialog-body account-body">
        <div className="account-identity"><div className="account-monogram">{name.slice(0, 2).toUpperCase()}</div><div><strong>{name}</strong><span>Username account</span></div></div>
        <p className="account-note">Your planner is saved to this account on this server. Changes sync automatically while you are signed in.</p>
        {sessionData.user.username?.toLowerCase() === 'nick' && <Link className="admin-link" to="/admin"><ShieldCheck /> Open admin console</Link>}
      </div>
      <footer className="dialog-foot"><button type="button" className="ghost-btn danger" onClick={signOut} disabled={busy}>Sign out</button><div className="spacer" /><button type="button" className="primary-btn" onClick={onClose}>Done</button></footer>
    </Dialog>
  }

  return <Dialog onClose={onClose} dismissible={!required}>
    <form onSubmit={submit}>
      <header className="dialog-head"><h2>{mode === 'create' ? 'Create account' : 'Sign in'}</h2>{!required && <button type="button" className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button>}</header>
      <div className="dialog-body account-body">
        <p className="account-note">Sign in to open your planner. Courses, coursework, and semester settings are saved to your account automatically.</p>
        <div className="segmented"><button type="button" className={mode === 'sign-in' ? 'is-active' : ''} onClick={() => { setMode('sign-in'); setMessage('') }}>Sign in</button><button type="button" className={mode === 'create' ? 'is-active' : ''} onClick={() => { setMode('create'); setMessage('') }}>Create account</button></div>
        <label className="field"><span>Username</span><input value={username} onChange={event => setUsername(event.target.value)} autoComplete="username" minLength={3} required placeholder="student_01" /></label>
        <label className="field"><span>Password</span><input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete={mode === 'create' ? 'new-password' : 'current-password'} minLength={8} required placeholder="At least 8 characters" /></label>
        {message && <p className="account-error" role="alert">{message}</p>}
      </div>
      <footer className="dialog-foot"><div className="spacer" />{!required && <button type="button" className="ghost-btn" onClick={onClose}>Cancel</button>}<button type="submit" className="primary-btn" disabled={busy}>{busy ? 'Working…' : mode === 'create' ? 'Create account' : 'Sign in'}</button></footer>
    </form>
  </Dialog>
}

function GoogleCalendarSettings({ onChanged }: { onChanged: () => void }) {
  const [status, setStatus] = useState<{ configured: boolean; connected: boolean; email: string | null } | null>(null)
  const [calendars, setCalendars] = useState<GoogleCalendarSummary[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  async function load() {
    setMessage('')
    const response = await fetch('/api/google-calendar/status', { credentials: 'include' })
    if (!response.ok) return
    const next = await response.json() as { configured: boolean; connected: boolean; email: string | null }
    setStatus(next)
    if (next.connected) {
      const calendarsResponse = await fetch('/api/google-calendar/calendars', { credentials: 'include' })
      const body = await calendarsResponse.json().catch(() => ({})) as { calendars?: GoogleCalendarSummary[]; error?: string }
      if (calendarsResponse.ok) setCalendars(body.calendars ?? [])
      else setMessage(body.error ?? 'Could not load your Google calendars')
    }
  }

  useEffect(() => { void load() }, [])

  async function toggle(id: string) {
    const next = calendars.map(calendar => calendar.id === id ? { ...calendar, selected: !calendar.selected } : calendar)
    setCalendars(next)
    setBusy(true)
    const response = await fetch('/api/google-calendar/calendars', {
      method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ calendarIds: next.filter(calendar => calendar.selected).map(calendar => calendar.id) }),
    })
    setBusy(false)
    if (!response.ok) { setMessage('Could not save that calendar selection'); await load(); return }
    setMessage('Calendar selection saved.')
    onChanged()
  }

  async function disconnect() {
    if (!window.confirm('Disconnect this Google account and remove its events from this planner?')) return
    setBusy(true)
    await fetch('/api/google-calendar', { method: 'DELETE', credentials: 'include' })
    setBusy(false)
    setCalendars([])
    setStatus(current => current ? { ...current, connected: false, email: null } : current)
    onChanged()
  }

  return <section className="google-connect">
    <div className="google-connect-head">
      <div className="google-mark"><CalendarDays /></div>
      <div><strong>School Google Calendar</strong><span>{status?.connected ? status.email : 'Bring professor calendars into your planner'}</span></div>
      {status?.connected && <span className="google-live"><i /> Syncing</span>}
    </div>

    {!status && <div className="google-loading"><RefreshCw /> Checking connection…</div>}
    {status && !status.configured && <div className="google-setup-note"><strong>Server setup needed</strong><span>Add Google OAuth credentials to enable school sign-in.</span></div>}
    {status?.configured && !status.connected && <div className="google-connect-action"><p>Connect with your school account using read-only access. This planner cannot edit or delete Google events.</p><a className="google-button" href="/api/google-calendar/connect"><Link2 /> Connect school account</a></div>}
    {status?.connected && <>
      <div className="google-calendar-list">
        {calendars.map(calendar => <label key={calendar.id} className="google-calendar-row">
          <input type="checkbox" checked={Boolean(calendar.selected)} disabled={busy} onChange={() => void toggle(calendar.id)} />
          <span className="google-calendar-color" style={{ background: calendar.backgroundColor ?? '#4285f4' }} />
          <span><strong>{calendar.summary}</strong><small>{calendar.primary ? 'Primary calendar' : 'Shared calendar'}</small></span>
          {calendar.selected && <Check />}
        </label>)}
        {!calendars.length && !message && <p className="google-empty">No readable calendars were returned by this account.</p>}
      </div>
      <div className="google-connect-foot"><span>{message || 'Changes from Google refresh automatically every five minutes.'}</span><button type="button" disabled={busy} onClick={() => void disconnect()}><Unplug /> Disconnect</button></div>
    </>}
  </section>
}

type SettingsDialogProps = {
  today: Date
  prefs: Prefs
  courses: Course[]
  currentSemester?: Semester
  onPrefs: (prefs: Prefs) => void
  onGoogleChanged: () => void
  onClose: () => void
}

function SettingsDialog({ today, prefs, courses, currentSemester, onPrefs, onGoogleChanged, onClose }: SettingsDialogProps) {
  const { userTheme, setTheme } = useTheme()
  const themes: UserTheme[] = ['light', 'dark', 'system']
  const breakStart = currentSemester?.start ?? isoOf(today)
  const patchBreak = (id: string, values: Partial<SemesterBreak>) => onPrefs({ ...prefs, breaks: prefs.breaks.map(entry => entry.id === id ? { ...entry, ...values } : entry) })
  const addBreak = () => onPrefs({ ...prefs, breaks: [...prefs.breaks, { id: `break-${Date.now()}`, name: 'Break', start: breakStart, end: breakStart }] })
  const semesters = sortedSemesters(prefs.semesters)
  const patchSemester = (id: string, values: Partial<Semester>) => onPrefs({ ...prefs, semesters: prefs.semesters.map(entry => entry.id === id ? { ...entry, ...values } : entry) })
  // A new semester starts the day after the latest one ends; adjust from there.
  const addSemester = () => {
    const last = semesters[semesters.length - 1]
    const start = last ? isoOf(addDays(parseISO(semesterRange(last, prefs.weekStart).end), 1)) : isoOf(today)
    onPrefs({ ...prefs, semesters: [...prefs.semesters, newSemester(start)] })
  }
  const shortDate = (iso: string) => { const date = parseISO(iso); return `${MONTHS[date.getMonth()]!.slice(0, 3)} ${date.getDate()}, ${date.getFullYear()}` }

  return (
    <Dialog onClose={onClose} scrollable>
      <header className="dialog-head">
        <h2>Settings</h2>
        <button type="button" className="icon-btn sm" onClick={onClose} aria-label="Close"><X /></button>
      </header>

      <div className="dialog-body">
        <GoogleCalendarSettings onChanged={onGoogleChanged} />

        <div className="field">
          <span>Appearance</span>
          <div className="segmented">
            {themes.map(theme => (
              <button key={theme} type="button" className={userTheme === theme ? 'is-active' : ''} onClick={() => setTheme(theme)}>
                {theme[0]!.toUpperCase() + theme.slice(1)}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span>Start the week on</span>
          <div className="segmented">
            {[0, 1].map(day => (
              <button key={day} type="button" className={prefs.weekStart === day ? 'is-active' : ''} onClick={() => onPrefs({ ...prefs, weekStart: day })}>
                {DAY_NAMES[day]}
              </button>
            ))}
          </div>
        </div>

        <label className="check-line">
          <input type="checkbox" checked={prefs.weekends} onChange={event => onPrefs({ ...prefs, weekends: event.target.checked })} />
          <span>Show weekends</span>
        </label>

        <div className="field semester-settings">
          <div className="meetings-heading"><span>Semesters</span><button type="button" className="text-button" onClick={addSemester}><Plus /> Add semester</button></div>
          <p>Classes only meet inside a semester's dates. Your sidebar and tasks follow the current semester and switch to the next one when it ends.</p>
          <div className="semester-list">
            {semesters.map(entry => {
              const courseCount = courses.filter(course => course.semesterId === entry.id).length
              const status = semesterStatus(entry, currentSemester, today, prefs.weekStart)
              const removable = semesters.length > 1 && courseCount === 0
              return <div className="semester-editor" key={entry.id}>
                <div className="semester-editor-head">
                  <input value={entry.name} placeholder={semesterName(entry.start)} aria-label="Semester name" onChange={event => patchSemester(entry.id, { name: event.target.value })} />
                  <span className={`semester-tag is-${status.toLowerCase()}`}>{status}</span>
                  <button type="button" className="remove-meeting" disabled={!removable} aria-label="Remove semester" title={removable ? 'Remove semester' : courseCount > 0 ? "Move or delete this semester's courses first" : 'You need at least one semester'} onClick={() => onPrefs({ ...prefs, semesters: prefs.semesters.filter(item => item.id !== entry.id) })}><Trash2 /></button>
                </div>
                <label className="field">
                  <span>First day of classes</span>
                  {/* An untouched auto name follows the start date, e.g. Fall → Spring. */}
                  <DueDatePicker value={entry.start} onChange={start => patchSemester(entry.id, { start, ...(entry.name === semesterName(entry.start) ? { name: semesterName(start) } : {}) })} />
                </label>
                <div className="field-row">
                  <label className="field"><span>Teaching weeks</span><input type="number" min="1" max="30" value={entry.teachingWeeks} onChange={event => patchSemester(entry.id, { teachingWeeks: Math.max(1, Number(event.target.value) || 1) })} /></label>
                  <label className="field"><span>Finals weeks</span><input type="number" min="0" max="4" value={entry.finalsWeeks} onChange={event => patchSemester(entry.id, { finalsWeeks: Math.max(0, Number(event.target.value) || 0) })} /></label>
                </div>
                <p className="semester-meta">Ends {shortDate(semesterRange(entry, prefs.weekStart).end)} · {courseCount} {courseCount === 1 ? 'course' : 'courses'}</p>
              </div>
            })}
          </div>
        </div>

        <div className="field break-settings">
          <div className="meetings-heading"><span>Academic breaks</span><button type="button" className="text-button" onClick={addBreak}><Plus /> Add break</button></div>
          <p>Mark Spring break, Thanksgiving break, or any school closure so it appears on your calendar.</p>
          {prefs.breaks.length === 0 && <p className="break-empty">No breaks added yet.</p>}
          <div className="break-list">{prefs.breaks.map(entry => <div className="break-editor" key={entry.id}><input value={entry.name} aria-label="Break name" onChange={event => patchBreak(entry.id, { name: event.target.value })} /><DueDatePicker value={entry.start} onChange={start => patchBreak(entry.id, { start })} /><DueDatePicker value={entry.end} onChange={end => patchBreak(entry.id, { end })} /><button type="button" className="remove-meeting" aria-label="Remove break" onClick={() => onPrefs({ ...prefs, breaks: prefs.breaks.filter(item => item.id !== entry.id) })}><Trash2 /></button></div>)}</div>
        </div>

        <div className="field">
          <span>Keyboard shortcuts</span>
          <div className="shortcuts">
            {SHORTCUTS.map(([keys, label]) => (
              <div key={keys}><kbd>{keys}</kbd><span>{label}</span></div>
            ))}
          </div>
        </div>
      </div>

      <footer className="dialog-foot">
        <div className="spacer" />
        <button type="button" className="primary-btn" onClick={onClose}>Done</button>
      </footer>
    </Dialog>
  )
}
