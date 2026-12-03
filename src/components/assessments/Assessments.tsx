'use client'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { AssessmentLibrary, downloadCanvas, deleteFailedAttempts } from './AssessmentLibrary'
import { ClassAssessmentGenerator } from './ClassAssessmentGenerator'
import type { AssessmentQuestion } from '@/lib/assessments'

type Question = Omit<AssessmentQuestion, 'correctIndex' | 'explanation' | 'sourceIds'> & Partial<Pick<AssessmentQuestion, 'correctIndex' | 'explanation' | 'sourceIds'>>
type Version = { id: string; mode: string; status: string; from: string; to: string; createdAt: string; submittedAt: string | null; score: number | null; error: string | null }
type Detail = Version & { studentId: string; classWorkspaceId: string; questions: Question[]; answers: number[] | null; approvalMethod: string | null; references?: string; sources?: { id: string; title: string; description: string; contribution: string; tasks: { code: string; description: string; note: string }[] }[] }
type Course = { id: string; name: string; archived: boolean; students: { id: string; name: string }[]; historyStudents: { id: string; name: string }[] }
const field = 'block w-full rounded border bg-background p-2'
async function readResponse(response: Response) { const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Request failed.'); return body }
export function Assessments({ staff, userId, classes }: { staff: boolean; userId: string; classes: Course[] }) {
  const [classId, setClassId] = useState(staff ? 'all' : classes.find(c => !c.archived)?.id || classes[0]?.id || '')
  const course = classes.find(c => c.id === classId)
  const [studentId, setStudentId] = useState(staff ? course?.students[0]?.id || '' : userId)
  const [mode, setMode] = useState(staff ? 'EXAM' : 'PRACTICE')
  const [from, setFrom] = useState(new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10))
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10))
  const [references, setReferences] = useState('')
  const [versions, setVersions] = useState<Version[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const detailPanel = useRef<HTMLElement>(null)
  const [openRequest, setOpenRequest] = useState(0)
  const [detailError, setDetailError] = useState('')
  const [answers, setAnswers] = useState<number[]>(Array(25).fill(-1))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [exportEngine, setExportEngine] = useState('classic')
  const [exportPoints, setExportPoints] = useState(4)
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    setDetail(null); setSelectedId(null); setVersions([]); setError('')
  }, [classId, studentId])
  useEffect(() => {
    if (!classId || !studentId) return
    let canceled = false
    const load = async () => { try { const result = await readResponse(await fetch('/api/assessments?' + new URLSearchParams({ classId, studentId }))); if (!canceled) setVersions(result) } catch (e) { if (!canceled) setError((e as Error).message) } }
    void load(); const timer = setInterval(load, 5000)
    return () => { canceled = true; clearInterval(timer) }
  }, [classId, studentId, refresh])
  useEffect(() => {
    if (!selectedId) return
    // Repeat after the questions arrive: the short loading panel may be too near
    // the page bottom to scroll to the top. Polling the same version never jumps.
    detailPanel.current?.focus({ preventScroll: true })
    detailPanel.current?.scrollIntoView({ block: 'start' })
  }, [selectedId, openRequest, detail?.id])
  useEffect(() => {
    if (!selectedId) return
    setDetailError('')
    let canceled = false, timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const value = await fetch(`/api/assessments/${selectedId}`).then(readResponse)
        if (canceled) return
        setDetail(value); setAnswers(value.answers || Array(25).fill(-1))
        if (['QUEUED', 'GENERATING'].includes(value.status)) timer = setTimeout(load, 5000)
      } catch (e) { if (!canceled) setDetailError((e as Error).message) }
    }
    void load()
    return () => { canceled = true; if (timer) clearTimeout(timer) }
  }, [selectedId, openRequest])
  function openAssessment(id: string) {
    setError('')
    if (id === selectedId && detail) {
      // Returning to the open version must preserve unsaved question edits/answers.
      detailPanel.current?.focus({ preventScroll: true })
      detailPanel.current?.scrollIntoView({ block: 'start' })
      return
    }
    setDetail(null); setDetailError(''); setSelectedId(id); setOpenRequest(n => n + 1)
  }
  async function exportSelectedTest() {
    if (!detail) return
    setBusy(true); setError('')
    try { await downloadCanvas({ classId: detail.classWorkspaceId, ids: [detail.id], format: 'qti', points: exportPoints }) }
    catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  function deletedFailed() {
    if (detail?.status === 'FAILED') { setDetail(null); setSelectedId(null); setDetailError('') }
    setRefresh(n => n + 1)
  }
  async function deleteCurrentFailed() {
    if (!detail || !window.confirm('Permanently delete this failed attempt? Its error and saved evidence snapshot will be removed. Student work and other assessments will be kept. This cannot be undone.')) return
    setBusy(true); setError(''); setNotice('')
    try {
      await deleteFailedAttempts({ classId: detail.classWorkspaceId, id: detail.id })
      deletedFailed(); setNotice('Failed attempt deleted.')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function generate() {
    setBusy(true); setError('')
    try { const result = await readResponse(await fetch('/api/assessments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ classId, studentId, mode, from, to, references }) })); setDetail(result); setSelectedId(result.id); setRefresh(n => n + 1) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  async function act(action: string) {
    if (!detail) return
    setBusy(true); setError('')
    try { const result = await readResponse(await fetch(`/api/assessments/${detail.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, answers, questions: detail.questions }) })); setDetail(result); setRefresh(n => n + 1) } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  function edit(index: number, change: Partial<Question>) { setDetail(d => d && ({ ...d, questions: d.questions.map((q, i) => i === index ? { ...q, ...change } : q) })) }
  const detailCourse = classes.find(c => c.id === detail?.classWorkspaceId)
  const editable = staff && detail?.mode === 'EXAM' && detail.status === 'READY' && !detailCourse?.archived
  return <div className="space-y-6 max-w-5xl mx-auto py-6">
    <h1 className="text-2xl font-bold">{staff ? 'Assessments' : 'Practice tests'}</h1>
    <p>Each new version contains 25 multiple-choice questions about documented student work: 5 concepts, 10 applications, and 10 troubleshooting scenarios. Questions and answers are AI-generated and may contain errors. Practice scores are study feedback, not course grades.</p>
    <div className="grid sm:grid-cols-2 gap-4 rounded border p-4">
      <label>Course<select aria-label="Course" className={field} value={classId} onChange={e => { const id = e.target.value; setClassId(id); setStudentId(staff ? classes.find(c => c.id === id)?.students[0]?.id || '' : userId) }}>{staff && <option value="all">All courses — complete assessment history</option>}{classes.map(c => <option key={c.id} value={c.id}>{c.name}{c.archived ? ' (archived)' : ''}</option>)}</select></label>
      {staff && <><label>Student<select aria-label="Student" className={field} value={studentId} onChange={e => setStudentId(e.target.value)}>{course?.students.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label><label>Test type<select aria-label="Test type" className={field} value={mode} onChange={e => setMode(e.target.value)}><option value="EXAM">Instructor exam draft</option><option value="PRACTICE">Student practice test</option></select></label></>}
      <label>Work from<input className={field} type="date" value={from} onChange={e => setFrom(e.target.value)} /></label><label>Work through<input className={field} type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      {staff && <label className="sm:col-span-2">Optional instructor reference material<textarea className={field} rows={4} maxLength={20000} value={references} onChange={e => setReferences(e.target.value)} placeholder="Paste course notes, excerpts, or expected procedures. Links alone are not fetched." /></label>}
      <p className="sm:col-span-2 text-sm text-muted-foreground">Uses the student’s assigned Doing/Done tickets with recorded activity in this date range, plus their own dated DCWF task notes. Ticket creation for someone else and whole-team reflections do not count as personal work. Up to 30 recent substantive tickets are used, including archived tickets. Questions avoid exact stems from the last five successful versions; topics can recur.</p>
      <Button disabled={busy || !studentId || !classId || course?.archived || versions.some(v => ['QUEUED', 'GENERATING'].includes(v.status))} onClick={generate}>Generate new {mode === 'EXAM' ? 'exam draft' : 'practice test'}</Button>
      {staff && course && <ClassAssessmentGenerator key={course.id} classId={course.id} className={course.name} studentCount={course.students.length} archived={course.archived} mode={mode} from={from} to={to} references={references} busy={busy} onBusy={setBusy} onQueued={() => setRefresh(n => n + 1)} onOpen={openAssessment} />}
      {staff && !course && <p>Choose a specific course to generate a test or download a class batch. The library below can browse all courses.</p>}
      {course?.archived && <p>Archived course: saved tests are read only.</p>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {!selectedId && error && <p role="alert" className="text-destructive">{error}</p>}
    <AssessmentLibrary key={classId} staff={staff} classId={classId} students={course?.historyStudents || Array.from(new Map(classes.flatMap(c => c.historyStudents).map(s => [s.id, s])).values())} refresh={refresh} selectedId={selectedId} onSelect={a => openAssessment(a.id)} onDeleted={deletedFailed} className={course?.name} archived={course?.archived} />
    {selectedId && <section ref={detailPanel} tabIndex={-1} className="space-y-4 scroll-mt-24 rounded border p-4" aria-label="Selected test" aria-busy={!detail && !detailError}>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {detailError && <div role="alert"><p className="text-destructive">Could not load this assessment: {detailError}</p><Button variant="outline" onClick={() => { setDetailError(''); setOpenRequest(n => n + 1) }}>Retry opening assessment</Button></div>}
      {!detail && !detailError && <p role="status">Opening assessment…</p>}
      {detail && <>
      <h2 className="text-xl font-semibold">{detail.mode === 'EXAM' ? 'Instructor exam' : 'Practice test'} · {detail.status}</h2>
      <p className="font-medium">{detailCourse?.historyStudents.find(s => s.id === detail.studentId)?.name || detailCourse?.students.find(s => s.id === detail.studentId)?.name}</p>
      <p className="text-sm">Work range: {detail.from} through {detail.to} · Version {detail.id}</p>
      {['QUEUED', 'GENERATING'].includes(detail.status) && <><p role="status">{detail.status === 'QUEUED' ? 'Queued for the local assessment worker.' : 'Creating and validating 25 questions.'} This can take several minutes. You can leave this page and return. If this stays queued, the operator needs to start the assessment worker.</p>{!detailCourse?.archived && <Button variant="outline" disabled={busy} onClick={() => act('cancel')}>Cancel generation</Button>}</>}
      {detail.error && <p role="status">{detail.error}</p>}
      {detail.submittedAt && <p className="font-semibold">Practice score: {detail.score}/25. Answers are now shown below.</p>}
      {editable && <p>Review the questions below, then choose Accept exam to enable printing and Canvas export. You can save edits or accept the generated version.</p>}
      {editable && <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => act('save')}>Save edits</Button><Button disabled={busy} onClick={() => act('approve')}>Accept exam</Button></div>}
      {detail.status === 'APPROVED' && staff && <div><p>Accepted exam · {detail.approvalMethod === 'EDITED' ? 'Instructor edited' : 'Generated version accepted'}. This version is fixed; generate another to make changes.</p><div className="flex flex-wrap gap-3 mt-2"><Button asChild><a href={`/api/assessments/${detail.id}/export`} target="_blank" rel="noreferrer">Print student exam</a></Button><Button asChild variant="outline"><a href={`/api/assessments/${detail.id}/export?key=1`} target="_blank" rel="noreferrer">Print separate answer key</a></Button></div></div>}
      {staff && (detail.status === 'APPROVED' && detail.mode === 'EXAM' || detail.status === 'READY' && detail.mode === 'PRACTICE') && <div className="space-y-3 rounded border p-3">
        <h3 className="font-semibold">Export this assessment</h3>
        <div className="grid sm:grid-cols-2 gap-3">
          <label>Canvas quiz type<select className={field} value={exportEngine} onChange={e => setExportEngine(e.target.value)}><option value="classic">Classic Quizzes</option><option value="new">New Quizzes</option></select></label>
          <label>Quiz points per question<input className={field} type="number" min={1} max={100} step={1} value={exportPoints} onChange={e => setExportPoints(Number(e.target.value))} /><span className="text-sm">{exportPoints * 25} points total</span></label>
        </div>
        <Button variant="outline" disabled={busy || !Number.isInteger(exportPoints) || exportPoints < 1 || exportPoints > 100} onClick={exportSelectedTest}>Export Canvas quiz ({exportPoints * 25} points)</Button>
        <p className="text-sm">{exportEngine === 'classic' ? 'In Canvas: Course Settings → Import Course Content → QTI .zip file. Upload the downloaded ZIP.' : 'In Canvas: create a New Quiz → Build → Options → Import Content. Upload the downloaded ZIP.'} Both quiz types use the same single-quiz QTI ZIP. Assign the quiz only to this student before publishing.</p>
        <p className="text-sm">For a class batch, use Export to Canvas in the library above. For PDF or paper copies of an accepted exam, choose Print student exam or Print separate answer key, then Save as PDF or print in your browser.</p>
      </div>}
      {detail.status === 'FAILED' && <p>This attempt did not produce a complete assessment and cannot be exported. Review the error above and generate a new version.</p>}
      {staff && detail.status === 'FAILED' && !detailCourse?.archived && <Button variant="destructive" disabled={busy} onClick={deleteCurrentFailed}>Delete failed attempt</Button>}
      {staff && <a className="inline-block underline text-sm" href="/help/instructor-exams">How to review, print, and import assessments into Canvas</a>}
      {detail.questions.map((q, i) => <fieldset className="rounded border p-4 space-y-2" key={i}><legend className="px-2 font-semibold">Question {i + 1} · {q.kind}</legend>
        {editable ? <label>Question {i + 1} text<textarea aria-label={`Question ${i + 1} text`} className={field} value={q.stem} onChange={e => edit(i, { stem: e.target.value })} /></label> : <p className="font-medium">{q.stem}</p>}
        {q.options.map((o, j) => editable ? <label key={j}>Option {'ABCD'[j]}<input className={field} value={o} onChange={e => edit(i, { options: q.options.map((v, k) => k === j ? e.target.value : v) })} /></label> : <label key={j} className="block"><input type="radio" name={`question-${i}`} checked={answers[i] === j} onChange={() => setAnswers(a => a.map((v, k) => k === i ? j : v))} disabled={!!detail.submittedAt || detail.mode === 'EXAM' || staff && detail.studentId !== userId || detailCourse?.archived} /> <span>{'ABCD'[j]}. {o}</span></label>)}
        {editable ? <><label>Correct answer<select className={field} value={q.correctIndex} onChange={e => edit(i, { correctIndex: Number(e.target.value) })}>{q.options.map((_, j) => <option key={j} value={j}>{'ABCD'[j]}</option>)}</select></label><label>Explanation<textarea className={field} value={q.explanation} onChange={e => edit(i, { explanation: e.target.value })} /></label></> : q.correctIndex != null && <p className="rounded bg-muted p-3">Correct: {'ABCD'[q.correctIndex]}. {q.explanation}</p>}
        {staff && q.sourceIds && <p className="text-xs text-muted-foreground">Based on: {q.sourceIds.map(id => detail.sources?.find(s => s.id === id)?.title || id).join('; ')}</p>}
      </fieldset>)}
      {detail.status === 'READY' && detail.mode === 'PRACTICE' && !detail.submittedAt && detail.studentId === userId && !detailCourse?.archived && <Button disabled={busy || answers.some(a => a < 0)} onClick={() => act('submit')}>Submit all 25 answers</Button>}
      {staff && detail.sources && <details><summary className="cursor-pointer">Evidence snapshot and references</summary><p className="whitespace-pre-wrap">{detail.references || 'No instructor references supplied.'}</p>{detail.sources.map(s => <article key={s.id} className="border rounded p-3 my-2"><h3 className="font-semibold">{s.title}</h3><p>{s.contribution}</p><p className="whitespace-pre-wrap">{s.description}</p>{s.tasks.map(t => <p key={t.code}>{t.code}: {t.description} — {t.note}</p>)}</article>)}</details>}
    </>}
    </section>}
  </div>
}
