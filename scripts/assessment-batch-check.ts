// Owned synthetic fixtures only; this script refuses the NAS and every other database.
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { runAssessmentJob } from '../src/lib/assessment-worker.server'

const base = process.env.GA_BASE_URL, url = new URL(process.env.DATABASE_URL || 'file:///missing')
assert.equal(base, 'http://127.0.0.1:3459'); assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '55439'); assert.equal(url.pathname, '/sanctum_ga_check')
const db = new PrismaClient({ log: [] })
const userIds: string[] = [], classIds: string[] = []
let browser: any
async function main() {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH })
  const tag = randomUUID(), password = randomBytes(24).toString('base64url'), passwordHash = await bcrypt.hash(password, 4)
  async function user(name: string, role: 'ADMIN' | 'MEMBER' | 'TEAM_LEAD' | 'OBSERVER' = 'MEMBER') {
    const u = await db.user.create({ data: { firstName: name, lastName: 'BatchQA', role, passwordHash, email: `${name}-${tag}@example.invalid` } }); userIds.push(u.id); return u
  }
  const staff = await user('Staff', 'ADMIN'), member = await user('Member'), observer = await user('Observer', 'OBSERVER')
  const roster = []
  for (let i = 0; i < 101; i++) roster.push(await user(`Learner${i}`, i === 0 ? 'TEAM_LEAD' : 'MEMBER'))
  const empty = await user('NoEvidence'), pending = await user('Pending'), recent = await user('Recent')
  async function course(name: string, ids: string[]) {
    const c = await db.classWorkspace.create({ data: { name: `${name} ${tag}`, createdById: staff.id, members: { create: ids.map(userId => ({ userId })) } } }); classIds.push(c.id); return c
  }
  const c = await course('Large synthetic class', [...roster, staff, observer, empty, pending, recent].map(u => u.id))
  const team = await db.team.create({ data: { name: 'Batch test team', classWorkspaceId: c.id } })
  const description = 'Configured SSH public-key authentication on an isolated lab server, tested valid and invalid keys, reviewed logs and file permissions, disabled password login after testing recovery access, and recorded the observed outcomes and limitations. '.repeat(4)
  for (const u of roster) await db.ticket.create({ data: { title: `Private synthetic work ${u.firstName}`, description, teamId: team.id, createdById: u.id, assigneeId: u.id, status: 'DONE', completedAt: new Date('2026-12-01') } })
  const saved = (studentId: string, status: string) => db.assessment.create({ data: { studentId, classWorkspaceId: c.id, createdById: staff.id, mode: 'EXAM', status, from: '2026-01-01', to: '2026-12-31', sources: [], promptVersion: 'synthetic' } })
  const prior = await saved(pending.id, 'QUEUED'); await saved(recent.id, 'READY')
  async function login(u: any) {
    const ctx = await browser.newContext({ baseURL: base, extraHTTPHeaders: { Origin: base! } })
    const csrf = await (await ctx.request.get('/api/auth/csrf')).json()
    await ctx.request.post('/api/auth/callback/credentials', { form: { csrfToken: csrf.csrfToken, email: u.email, password, json: 'true' } })
    assert.equal((await (await ctx.request.get('/api/auth/session')).json()).user?.id, u.id)
    return ctx
  }
  const admin = await login(staff), student = await login(member)
  const data = { classId: c.id, requestId: randomUUID(), mode: 'EXAM', from: '2026-01-01', to: '2026-12-31', references: 'Synthetic course notes' }
  const anonymous = await browser.newContext({ baseURL: base })
  assert.equal((await anonymous.request.post('/api/assessments/class', { data })).status(), 401)
  assert.equal((await student.request.post('/api/assessments/class', { data })).status(), 403)
  assert.equal((await admin.request.post('/api/assessments/class', { data, headers: { Origin: 'https://untrusted.example' } })).status(), 403)
  // Concurrent double-click/retry requests must create just one saved version per student.
  const responses = await Promise.all([admin.request.post('/api/assessments/class', { data }), admin.request.post('/api/assessments/class', { data })])
  assert.ok(responses.every(r => r.status() === 202))
  const batches = await Promise.all(responses.map(r => r.json())), first = batches.find(b => b.queued === 101), retry = batches.find(b => b.reused === 101)
  assert.ok(first && retry); assert.equal(first.skipped, 3); assert.equal(first.students.length, 104)
  assert.ok(!first.students.some((s: any) => [staff.id, observer.id].includes(s.studentId)))
  assert.match(first.students.find((s: any) => s.studentId === empty.id).message, /Not enough documented work/)
  assert.match(first.students.find((s: any) => s.studentId === pending.id).message, /already queued/)
  assert.match(first.students.find((s: any) => s.studentId === recent.id).message, /wait a minute/)
  assert.equal(await db.assessment.count({ where: { id: { startsWith: first.batchId } } }), 101)
  const rows = await db.assessment.findMany({ where: { id: { startsWith: first.batchId } } })
  for (const row of rows) {
    const evidence = row.sources as any[]; assert.equal(evidence.length, 1)
    const ticket = await db.ticket.findUniqueOrThrow({ where: { id: evidence[0].id } }); assert.equal(ticket.assigneeId, row.studentId)
  }
  assert.equal((await admin.request.post('/api/assessments/class', { data: { ...data, references: 'different' } })).status(), 409)
  assert.equal((await student.request.get(`/api/assessments/class?classId=${c.id}&batchId=${first.batchId}`)).status(), 403)
  const summary = await (await admin.request.get(`/api/assessments/class?classId=${c.id}&batchId=${first.batchId}`)).json()
  assert.equal(summary.items.length, 101); assert.ok(summary.items.every((i: any) => Object.keys(i).sort().join() === 'id,status'))
  await db.assessment.update({ where: { id: prior.id }, data: { status: 'FAILED' } })
  let calls = 0
  await runAssessmentJob(db, async (_messages, options) => { assert.equal(options?.model, 'nemotron-3-super'); return '{"insufficientEvidence":true}' })
  await runAssessmentJob(db, async (messages, options) => {
    calls++; assert.equal(options?.model, 'nemotron-3-super')
    const p = JSON.parse(messages[1].content)
    return JSON.stringify({ questions: Array.from({ length: p.questionCount }, (_, i) => ({ stem: `Synthetic scenario ${p.batch + i}: which action verifies the SSH configuration?`, optionA: 'Inspect authentication logs', optionB: 'Delete the logs', optionC: 'Ignore the result', optionD: 'Disable authentication', correctIndex: 0, explanation: 'Authentication logs provide observed evidence; the other choices remove or ignore relevant evidence.', kind: p.kind, sourceId: 'S1' })) })
  })
  assert.equal(calls, 5)
  assert.equal(await db.assessment.count({ where: { id: { startsWith: first.batchId }, status: 'READY' } }), 1)
  assert.equal(await db.assessment.count({ where: { id: { startsWith: first.batchId }, status: 'FAILED' } }), 1)
  const replay = await (await admin.request.post('/api/assessments/class', { data })).json(); assert.equal(replay.reused, 101)
  await db.classWorkspace.update({ where: { id: c.id }, data: { archivedAt: new Date() } })
  assert.equal((await admin.request.post('/api/assessments/class', { data: { ...data, requestId: randomUUID() } })).status(), 409)
  const uiStudent = await user('BrowserLearner'), uiClass = await course('Browser class', [staff.id, uiStudent.id])
  const uiTeam = await db.team.create({ data: { name: 'Browser team', classWorkspaceId: uiClass.id } })
  await db.ticket.create({ data: { title: 'Synthetic browser test', description, teamId: uiTeam.id, createdById: uiStudent.id, assigneeId: uiStudent.id, status: 'DONE', completedAt: new Date('2026-12-01') } })
  const page = await admin.newPage(), errors: string[] = []; page.on('pageerror', (e: Error) => errors.push(e.message))
  await page.goto(base + '/assessments'); await page.getByLabel('Course', { exact: true }).selectOption(uiClass.id)
  await page.getByLabel('Work from', { exact: true }).fill('2026-01-01'); await page.getByLabel('Work through', { exact: true }).fill('2026-12-31')
  await page.getByRole('button', { name: 'Generate assessments for entire class', exact: true }).click()
  await page.getByRole('status').filter({ hasText: '1 queued' }).waitFor()
  const generated = await db.assessment.findFirstOrThrow({ where: { classWorkspaceId: uiClass.id } })
  await page.getByRole('region', { name: 'Class generation results' }).getByRole('button', { name: 'Open assessment', exact: true }).click()
  await page.getByRole('heading', { name: 'Instructor exam · QUEUED' }).waitFor()
  await page.reload(); await page.getByLabel('Course', { exact: true }).selectOption(uiClass.id)
  await page.getByRole('button', { name: /Open assessment.*Exam.*QUEUED/ }).waitFor()
  assert.equal(await db.assessment.count({ where: { id: generated.id } }), 1)
  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  assert.deepEqual(errors, [])
  console.log('PASS: 101 students, concurrent retries, completed-version deduplication, staff exclusion, isolated evidence, explicit skips, permission/origin/archive checks, Nemotron request contract, failed-job recovery, UI creation/open/history and mobile layout.')
}
main().catch(e => { console.error(e); process.exitCode = 1 }).finally(async () => {
  await browser?.close()
  await db.assessment.deleteMany({ where: { classWorkspaceId: { in: classIds } } })
  await db.classWorkspace.deleteMany({ where: { id: { in: classIds } } })
  await db.user.deleteMany({ where: { id: { in: userIds } } })
  await db.$disconnect()
})
