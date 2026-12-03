'use client'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ClassAssessmentResult } from '@/lib/assessment-batch.server'

export function ClassAssessmentGenerator({ classId, className, studentCount, archived, mode, from, to, references, busy, onBusy, onQueued, onOpen }: {
  classId: string; className: string; studentCount: number; archived: boolean; mode: string; from: string; to: string; references: string;
  busy: boolean; onBusy: (value: boolean) => void; onQueued: () => void; onOpen: (id: string) => void;
}) {
  const [result, setResult] = useState<ClassAssessmentResult | null>(null)
  const [status, setStatus] = useState<Record<string, string>>({})
  const [error, setError] = useState(''), [progressError, setProgressError] = useState(''), [submitting, setSubmitting] = useState(false)
  const [range, setRange] = useState('')
  const request = useRef<{ fingerprint: string; id: string } | null>(null)
  const submittingRef = useRef(false)
  useEffect(() => {
    if (!result) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const response = await fetch('/api/assessments/class?' + new URLSearchParams({ classId, batchId: result!.batchId }), { signal: controller.signal })
        const body = await response.json()
        if (!response.ok) throw new Error(body.error || 'Could not refresh class progress.')
        if (controller.signal.aborted) return
        setStatus(Object.fromEntries(body.items.map((item: { id: string; status: string }) => [item.id, item.status])))
        setProgressError('')
        if (body.items.some((item: { status: string }) => ['QUEUED', 'GENERATING'].includes(item.status))) timer = setTimeout(load, 5000)
      } catch (e) {
        if (!controller.signal.aborted) { setProgressError((e as Error).message); timer = setTimeout(load, 5000) }
      }
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [classId, result])
  async function generate() {
    if (submittingRef.current || busy) return
    submittingRef.current = true; setSubmitting(true); onBusy(true); setError('')
    const settings = { classId, mode, from, to, references }
    const fingerprint = JSON.stringify(settings)
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() }
    try {
      const response = await fetch('/api/assessments/class', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...settings, requestId: request.current.id }) })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Could not queue this class. Retry with the same settings to avoid duplicate versions.')
      setResult(body); setStatus({}); setRange(`${mode === 'EXAM' ? 'Instructor exams' : 'Practice tests'} · ${from} through ${to}`)
      request.current = null; onQueued()
    } catch (e) { setError((e as Error).message) }
    finally { submittingRef.current = false; setSubmitting(false); onBusy(false) }
  }
  const counts = Object.values(status).reduce<Record<string, number>>((all, value) => ({ ...all, [value]: (all[value] || 0) + 1 }), {})
  return <section className="sm:col-span-2 space-y-3 border-t pt-4" aria-label="Generate assessments for a class">
    <h2 className="font-semibold">Generate for entire class</h2>
    <p className="text-sm">Create a separate personalized 25-question {mode === 'EXAM' ? 'exam draft' : 'practice test'} for each of the {studentCount} enrolled students in <strong>{className}</strong>, using the dates and references above. Staff and observers are excluded.</p>
    <p className="text-sm text-muted-foreground">Tests are generated in the background, one at a time. Students with insufficient documented work or an existing pending test are listed as skipped. A large class can take a while; saved versions remain in the Assessment library if you leave this page. Exam drafts still need acceptance before Canvas export.</p>
    <Button disabled={busy || archived || !studentCount || !from || !to} onClick={generate}>{submitting ? 'Queuing class…' : 'Generate assessments for entire class'}</Button>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {result && <div role="region" className="space-y-2" aria-label="Class generation results">
      <p className="text-sm font-medium">Last class request: {range}</p>
      <p role="status">{result.queued} queued · {result.reused} retained from a retried request · {result.skipped} skipped</p>
      <p className="text-sm" aria-live="polite">{counts.QUEUED || 0} waiting · {counts.GENERATING || 0} generating · {(counts.READY || 0) + (counts.APPROVED || 0)} ready or accepted · {counts.FAILED || 0} failed</p>
      {progressError && <p role="alert">{progressError} Saved assessments are also available in the library.</p>}
      <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left"><th className="p-2">Student</th><th className="p-2">Result</th><th className="p-2">Assessment</th></tr></thead><tbody>
        {result.students.map(s => <tr key={s.studentId} className="border-b"><td className="p-2">{s.name}</td><td className="p-2">{s.assessmentId ? status[s.assessmentId] || s.message : s.message}</td><td className="p-2">{s.assessmentId && <Button variant="outline" onClick={() => onOpen(s.assessmentId!)}>Open assessment</Button>}</td></tr>)}
      </tbody></table></div>
    </div>}
  </section>
}
