import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { classAssessmentSchema, queueClassAssessments } from '../src/lib/assessment-batch.server'
import { ASSESSMENT_QUEUE_LIMIT } from '../src/lib/assessment-data.server'
const input = () => ({ classId: 'course', requestId: randomUUID(), mode: 'EXAM', from: '2026-01-01', to: '2026-12-31', references: 'Course references' })
const staff = { id: 'teacher', role: 'ADMIN' }
function fixture(n = 2) {
  const records: any[] = []
  const members = Array.from({ length: n }, (_, i) => ({ user: { id: `student-${i}`, firstName: 'Synthetic', lastName: String(i) } }))
  const db: any = {
    $executeRaw: async () => 0, $queryRaw: async () => [],
    user: { findUnique: async () => ({ role: 'ADMIN' }) },
    classWorkspace: { findUnique: async () => ({ archivedAt: null, members }) },
    ticket: { findMany: async ({ where }: any) => [{ id: where.OR[0].assigneeId + '-ticket', title: 'Synthetic lab', description: 'Configured, tested, and documented SSH authentication in a synthetic lab. '.repeat(12), assigneeId: where.OR[0].assigneeId, status: 'DONE', dcwfTasks: [] }] },
    assessment: {
      findUnique: async ({ where }: any) => records.find(r => r.id === where.id) || null,
      findFirst: async ({ where }: any) => where.id ? records.find(r => r.id.startsWith(where.id.startsWith)) || null : records.find(r => r.studentId === where.studentId && (where.status ? where.status.in.includes(r.status) : true)) || null,
      count: async () => records.filter(r => ['QUEUED', 'GENERATING'].includes(r.status)).length,
      create: async ({ data }: any) => { const r = { ...data, status: 'QUEUED' }; records.push(r); return r },
    },
  }
  db.$transaction = async (fn: any) => fn(db)
  return { db, records, members }
}
test('a class larger than the previous 100-test queue limit is queued with isolated evidence', async () => {
  const { db, records } = fixture(101)
  const result = await queueClassAssessments(db, staff, input())
  assert.equal(result.queued, 101); assert.equal(result.skipped, 0)
  assert.ok(records.every(r => r.sources.length === 1 && r.sources[0].id === r.studentId + '-ticket'))
  assert.ok(records.every(r => r.mode === 'EXAM' && r.status === 'QUEUED' && r.references === 'Course references'))
})
test('replaying the same request reuses completed versions and refuses changed settings', async () => {
  const { db, records } = fixture(), body = input()
  const first = await queueClassAssessments(db, staff, body)
  records.forEach(r => { r.status = 'READY' })
  const again = await queueClassAssessments(db, staff, body)
  assert.equal(again.reused, 2); assert.equal(again.queued, 0); assert.equal(records.length, 2)
  assert.deepEqual(again.students.map(s => s.assessmentId), first.students.map(s => s.assessmentId))
  await assert.rejects(queueClassAssessments(db, staff, { ...body, references: 'Changed' }), /different settings/)
})
test('missing evidence is reported without blocking other students', async () => {
  const { db } = fixture()
  const find = db.ticket.findMany
  db.ticket.findMany = async (args: any) => args.where.OR[0].assigneeId === 'student-0' ? [] : find(args)
  const result = await queueClassAssessments(db, staff, input())
  assert.equal(result.queued, 1); assert.equal(result.skipped, 1)
  assert.match(result.students[0].message, /Not enough documented work/)
})
test('existing pending work and queue capacity are explicit skips', async () => {
  const { db, records } = fixture()
  records.push({ id: 'prior', studentId: 'student-0', status: 'GENERATING' })
  const result = await queueClassAssessments(db, staff, input())
  assert.equal(result.skipped, 1); assert.equal(result.queued, 1)
  const full = fixture(); full.db.assessment.count = async () => ASSESSMENT_QUEUE_LIMIT
  const rejected = await queueClassAssessments(full.db, staff, input())
  assert.equal(rejected.queued, 0); assert.equal(rejected.skipped, 2)
  assert.ok(rejected.students.every(s => /queue is full/.test(s.message)))
})
test('class generation denies nonstaff, stale roles, archived classes and client-supplied rosters', async () => {
  const { db } = fixture()
  for (const role of ['MEMBER', 'TEAM_LEAD', 'OBSERVER']) await assert.rejects(queueClassAssessments(db, { id: 'x', role }, input()))
  assert.equal(classAssessmentSchema.safeParse({ ...input(), studentIds: ['stranger'] }).success, false)
  assert.equal(classAssessmentSchema.safeParse({ ...input(), classId: 'all' }).success, false)
  db.user.findUnique = async () => ({ role: 'MEMBER' })
  await assert.rejects(queueClassAssessments(db, staff, input()), /access is required/)
  db.user.findUnique = async () => ({ role: 'ADMIN' })
  db.classWorkspace.findUnique = async () => ({ archivedAt: new Date(), members: [] })
  await assert.rejects(queueClassAssessments(db, staff, input()), /read only/)
})
test('unexpected database errors fail the request rather than claiming students were queued', async () => {
  const { db } = fixture()
  db.ticket.findMany = async () => { throw new Error('synthetic database failure') }
  await assert.rejects(queueClassAssessments(db, staff, input()), /synthetic database failure/)
})
